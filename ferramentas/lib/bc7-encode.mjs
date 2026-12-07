/** BC7 block encoder (Fase 3S), bounded to localized menu sprites.
 * Tries modes 1, 3, 4, 5, 6 and 7 (all partitions for the 2-subset modes) and keeps the block whose DECODED result
 * (lib/bc7.mjs, the reference decoder) has the lowest error. Colour error is weighted by the source alpha, so the colour of
 * fully transparent pixels is free. Only blocks the caller marks as changed are ever encoded; every other block of a
 * texture is copied byte for byte by the caller, which avoids cumulative recompression. */
import { decodeBlock } from './bc7.mjs';

const P2 = [0xcccc,0x8888,0xeeee,0xecc8,0xc880,0xfeec,0xfec8,0xec80,0xc800,0xffec,0xfe80,0xe800,0xffe8,0xff00,0xfff0,0xf000,0xf710,0x008e,0x7100,0x08ce,0x008c,0x7310,0x3100,0x8cce,0x088c,0x3110,0x6666,0x366c,0x17e8,0x0ff0,0x718e,0x399c,0xaaaa,0xf0f0,0x5a5a,0x33cc,0x3c3c,0x55aa,0x9696,0xa55a,0x73ce,0x13c8,0x324c,0x3bdc,0x6996,0xc33c,0x9966,0x0660,0x0272,0x04e4,0x4e40,0x2720,0xc936,0x936c,0x39c6,0x639c,0x9336,0x9cc6,0x817e,0xe718,0xccf0,0x0fcc,0x7744,0xee22];
const A2 = [15,15,15,15,15,15,15,15,15,15,15,15,15,15,15,15,15,2,8,2,2,8,8,15,2,8,2,2,8,8,2,2,15,15,6,8,2,8,15,15,2,8,2,2,2,15,15,6,6,2,6,8,15,15,2,2,15,15,15,15,15,2,2,15];
const WEIGHTS = { 2: [0,21,43,64], 3: [0,9,18,27,37,46,55,64], 4: [0,4,9,13,17,21,26,30,34,38,43,47,51,55,60,64] };
const interp = (a, b, w) => ((64 - w) * a + w * b + 32) >> 6;

class Writer {
  constructor() { this.b = new Uint8Array(16); this.p = 0; }
  put(v, n) { for (let i = 0; i < n; i++) { if ((v >> i) & 1) this.b[this.p >> 3] |= 1 << (this.p & 7); this.p++; } }
}

/** Squared error between source pixels and a decoded block; colour weighted by source alpha. */
function blockError(src, dec) {
  let e = 0;
  for (let i = 0; i < 16; i++) {
    const a = src[i * 4 + 3] / 255, o = i * 4;
    const dr = src[o] - dec[o], dg = src[o + 1] - dec[o + 1], db = src[o + 2] - dec[o + 2], da = src[o + 3] - dec[o + 3];
    e += a * (dr * dr + dg * dg + db * db) + 2 * da * da;
  }
  return e;
}

/** Principal-axis endpoints of a pixel set over the given channels. */
function fitLine(px, ch) {
  const n = px.length, mean = ch.map(c => px.reduce((s, p) => s + p[c], 0) / n);
  const cov = ch.map(() => ch.map(() => 0));
  for (const p of px) { const d = ch.map((c, i) => p[c] - mean[i]); for (let i = 0; i < ch.length; i++) for (let j = 0; j < ch.length; j++) cov[i][j] += d[i] * d[j]; }
  let v = ch.map((_, i) => cov[i][i] + 1e-3);
  for (let it = 0; it < 8; it++) { const nv = ch.map((_, i) => cov[i].reduce((s, x, j) => s + x * v[j], 0)); const m = Math.hypot(...nv) || 1; v = nv.map(x => x / m); }
  let lo = Infinity, hi = -Infinity;
  for (const p of px) { const t = ch.reduce((s, c, i) => s + (p[c] - mean[i]) * v[i], 0); lo = Math.min(lo, t); hi = Math.max(hi, t); }
  return [ch.map((_, i) => mean[i] + v[i] * lo), ch.map((_, i) => mean[i] + v[i] * hi)];
}
const clamp = v => Math.max(0, Math.min(255, v));

/** Quantizes an endpoint (array over channels) to `bits` (+ optional p-bit). Returns {q, p, value}. */
function quantize(e, bits, withP, p = null) {
  const opts = withP ? (p === null ? [0, 1] : [p]) : [null];
  let best = null;
  for (const pb of opts) {
    const total = bits + (withP ? 1 : 0), q = [], val = [];
    for (const x of e) {
      let qi;
      if (withP) { qi = Math.round((clamp(x) / 255 * ((1 << total) - 1) - pb) / 2); qi = Math.max(0, Math.min((1 << bits) - 1, qi)); }
      else qi = Math.max(0, Math.min((1 << bits) - 1, Math.round(clamp(x) / 255 * ((1 << bits) - 1))));
      const full = withP ? (qi << 1) | pb : qi;
      q.push(qi); val.push(expandBits(full, total));
    }
    const err = e.reduce((s, x, i) => s + (clamp(x) - val[i]) ** 2, 0);
    if (!best || err < best.err) best = { q, p: pb, value: val, err };
  }
  return best;
}
function expandBits(v, bits) { v <<= 8 - bits; return v | (v >> bits); }

// Mode table: subsets, partition bits, rotation bits, isb bits, colour bits, alpha bits, endpoint p, shared p, index bits, index2 bits
const MODES = { 1: [2, 6, 0, 0, 6, 0, 0, 1, 3, 0], 3: [2, 6, 0, 0, 7, 0, 1, 0, 2, 0], 4: [1, 0, 2, 1, 5, 6, 0, 0, 2, 3], 5: [1, 0, 2, 0, 7, 8, 0, 0, 2, 2], 6: [1, 0, 0, 0, 7, 7, 1, 0, 4, 0], 7: [2, 6, 0, 0, 5, 5, 1, 0, 2, 0] };

function pack(mode, part, isb, ep, pbits, idx, idx2) {
  const [NS, PB, RB, ISB, CB, AB, EPB, SPB, IB, IB2] = MODES[mode];
  const w = new Writer(); w.put(1 << mode, mode + 1); w.put(part, PB); w.put(0, RB); w.put(isb, ISB);
  for (let c = 0; c < 3; c++) for (const e of ep) w.put(e[c], CB);
  if (AB) for (const e of ep) w.put(e[3], AB);
  if (EPB) for (const p of pbits) w.put(p, 1);
  if (SPB) for (const p of pbits) w.put(p, 1);
  const anchors = NS === 2 ? [0, A2[part]] : [0];
  for (let i = 0; i < 16; i++) w.put(idx[i], anchors.includes(i) ? IB - 1 : IB);
  if (IB2) for (let i = 0; i < 16; i++) w.put(idx2[i], i === 0 ? IB2 - 1 : IB2);
  return w.b;
}

/** Encodes one subset line: returns quantized endpoints (2 entries over 4 channels), p-bits, indices for its pixels. */
function encodeLines(mode, px, subsetOf, NS) {
  const [, , , , CB, AB, EPB, SPB, IB] = MODES[mode];
  const ch = AB ? [0, 1, 2, 3] : [0, 1, 2];
  const eps = [], pbits = [], values = [];
  for (let s = 0; s < NS; s++) {
    const pts = px.filter((_, i) => subsetOf[i] === s);
    const [a, b] = pts.length ? fitLine(pts, ch) : [ch.map(() => 0), ch.map(() => 0)];
    if (SPB) {
      let best = null;
      for (const p of [0, 1]) { const qa = quantize(a, CB, true, p), qb = quantize(b, CB, true, p); if (!best || qa.err + qb.err < best.err) best = { err: qa.err + qb.err, qa, qb, p }; }
      eps.push(best.qa, best.qb); pbits.push(best.p);
    } else {
      // colour and alpha share bits only in modes 6/7 (CB === AB); quantize per endpoint with its own p-bit
      const qa = quantizeRgba(a, CB, AB, EPB), qb = quantizeRgba(b, CB, AB, EPB);
      eps.push(qa, qb); if (EPB) pbits.push(qa.p, qb.p);
    }
  }
  for (const e of eps) values.push(AB ? e.value : [...e.value, 255]);
  return { eps, pbits, values };
}
function quantizeRgba(e, CB, AB, EPB) {
  if (!AB) return quantize(e, CB, !!EPB);
  if (CB === AB) return quantize(e, CB, !!EPB); // modes 6/7: same width for alpha, one p-bit per endpoint
  const c = quantize(e.slice(0, 3), CB, false), a = quantize([e[3]], AB, false);
  return { q: [...c.q, a.q[0]], p: null, value: [...c.value, a.value[0]], err: c.err + a.err };
}

function nearest(px, pal) {
  let bi = 0, be = Infinity;
  for (let i = 0; i < pal.length; i++) { const d = px.reduce((s, x, c) => s + (x - pal[i][c]) ** 2, 0); if (d < be) { be = d; bi = i; } }
  return bi;
}

function tryTwoOrSix(mode, src, part) {
  const [NS, , , , , AB, , , IB] = MODES[mode];
  const px = [...Array(16)].map((_, i) => [src[i * 4], src[i * 4 + 1], src[i * 4 + 2], src[i * 4 + 3]]);
  const subsetOf = [...Array(16)].map((_, i) => NS === 1 ? 0 : (P2[part] >> i) & 1);
  const { eps, pbits, values } = encodeLines(mode, px, subsetOf, NS);
  const W = WEIGHTS[IB], idx = new Array(16);
  const pals = [...Array(NS)].map((_, s) => W.map(w => [0, 1, 2, 3].map(c => interp(values[2 * s][c], values[2 * s + 1][c], w))));
  for (let i = 0; i < 16; i++) idx[i] = nearest(AB ? px[i] : px[i].slice(0, 3), pals[subsetOf[i]].map(p => AB ? p : p.slice(0, 3)));
  // anchor fix-up: the anchor index of each subset must have its MSB clear (swap endpoints and invert indices)
  const anchors = NS === 2 ? [0, A2[part]] : [0], top = 1 << (IB - 1), max = (1 << IB) - 1;
  for (let s = 0; s < NS; s++) if (idx[anchors[s]] & top) {
    [eps[2 * s], eps[2 * s + 1]] = [eps[2 * s + 1], eps[2 * s]];
    if (pbits.length === 2 * NS) [pbits[2 * s], pbits[2 * s + 1]] = [pbits[2 * s + 1], pbits[2 * s]];
    for (let i = 0; i < 16; i++) if (subsetOf[i] === s) idx[i] = max - idx[i];
  }
  return pack(mode, part, 0, eps.map(e => e.q), pbits, idx, null);
}

function trySeparateAlpha(mode, src, isb) {
  const [, , , , CB, AB, , , IB, IB2] = MODES[mode];
  const px = [...Array(16)].map((_, i) => [src[i * 4], src[i * 4 + 1], src[i * 4 + 2], src[i * 4 + 3]]);
  const weighted = px.filter(p => p[3] > 0);
  const [c0, c1] = fitLine(weighted.length ? weighted : px, [0, 1, 2]);
  const al = px.map(p => p[3]), a0 = Math.min(...al), a1 = Math.max(...al);
  let qc0 = quantize(c0, CB, false), qc1 = quantize(c1, CB, false), qa0 = quantize([a0], AB, false), qa1 = quantize([a1], AB, false);
  const cBits = isb ? IB2 : IB, aBits = isb ? IB : IB2;
  const Wc = WEIGHTS[cBits], Wa = WEIGHTS[aBits];
  const palC = Wc.map(w => [0, 1, 2].map(c => interp(qc0.value[c], qc1.value[c], w))), palA = Wa.map(w => interp(qa0.value[0], qa1.value[0], w));
  let ci = px.map(p => nearest(p.slice(0, 3), palC)), ai = px.map(p => nearest([p[3]], palA.map(v => [v])));
  // index 0 is the anchor of both index sets
  if (ci[0] & (1 << (cBits - 1))) { [qc0, qc1] = [qc1, qc0]; ci = ci.map(i => (1 << cBits) - 1 - i); }
  if (ai[0] & (1 << (aBits - 1))) { [qa0, qa1] = [qa1, qa0]; ai = ai.map(i => (1 << aBits) - 1 - i); }
  const ep = [[...qc0.q, qa0.q[0]], [...qc1.q, qa1.q[0]]];
  return pack(mode, 0, isb, ep, [], isb ? ai : ci, isb ? ci : ai);
}

/** Encodes 64 RGBA bytes (row-major 4x4) into a 16-byte BC7 block. */
export function encodeBlock(src) {
  let best = null, bestErr = Infinity;
  const consider = b => { const e = blockError(src, decodeBlock(b)); if (e < bestErr) { bestErr = e; best = b; } };
  let opaque = true; for (let i = 3; i < 64; i += 4) if (src[i] !== 255) { opaque = false; break; }
  consider(tryTwoOrSix(6, src, 0));
  consider(trySeparateAlpha(5, src, 0));
  consider(trySeparateAlpha(4, src, 0)); consider(trySeparateAlpha(4, src, 1));
  if (bestErr > 0) for (let part = 0; part < 64; part++) {
    consider(tryTwoOrSix(7, src, part));
    if (opaque) { consider(tryTwoOrSix(1, src, part)); consider(tryTwoOrSix(3, src, part)); }
  }
  return Buffer.from(best);
}

/** Re-encodes only the blocks listed in `blocks` ([bx, by] pairs) of a BC7 surface from an RGBA image. */
export function encodeBlocks(surface, rgba, width, blocks) {
  const out = Buffer.from(surface), bw = width / 4, px = new Uint8Array(64);
  for (const [bx, by] of blocks) {
    for (let i = 0; i < 16; i++) { const o = ((by * 4 + (i >> 2)) * width + bx * 4 + (i & 3)) * 4; for (let c = 0; c < 4; c++) px[i * 4 + c] = rgba[o + c]; }
    encodeBlock(px).copy(out, (by * bw + bx) * 16);
  }
  return out;
}
