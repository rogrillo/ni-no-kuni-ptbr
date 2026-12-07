// Fase 3S.2B — atualização seletiva RGB de blocos BC3 que já possuem alfa (incorporado de 3S2B/bc3-rgb.mjs).
// Não substitui o codificador de alfa. Entrada em RGBA de 8 bits, 16 pixels em ordem de linhas.
import {Buffer} from 'node:buffer';

const clamp = (x, n) => Math.min(n, Math.max(0, Math.round(x)));
const pack = (r, g, b) => (clamp(r * 31 / 255, 31) << 11) | (clamp(g * 63 / 255, 63) << 5) | clamp(b * 31 / 255, 31);
const unpack = v => {
  const r = v >> 11, g = (v >> 5) & 63, b = v & 31;
  return [r << 3 | r >> 2, g << 2 | g >> 4, b << 3 | b >> 2];
};

// Minimiza erro RGB medido depois da quantização 565. BC3 tem quatro cores
// inclusive quando o primeiro extremo é menor que o segundo.
function fit(p, a, b) {
  const x = unpack(a), y = unpack(b), pal = [...x, ...y];
  for (let k = 1; k <= 2; k++) for (let j = 0; j < 3; j++) pal.push(Math.floor(((3 - k) * x[j] + k * y[j]) / 3));
  let error = 0, bits = 0;
  for (let i = 0; i < 16; i++) {
    let best = Infinity, n = 0;
    for (let j = 0; j < 4; j++) {
      const d = (p[4 * i] - pal[3 * j]) ** 2 + (p[4 * i + 1] - pal[3 * j + 1]) ** 2 + (p[4 * i + 2] - pal[3 * j + 2]) ** 2;
      if (d < best) { best = d; n = j; }
    }
    error += best; bits |= n << (2 * i);
  }
  return {a, b, bits: bits >>> 0, error};
}
function improve(p, start) {
  let best = start;
  for (let iter = 0; iter < 6; iter++) {
    let aa = 0, ab = 0, bb = 0;
    const u = [0, 0, 0], v = [0, 0, 0], weights = [3, 0, 2, 1];
    for (let i = 0; i < 16; i++) {
      const s = weights[(best.bits >>> (2 * i)) & 3], t = 3 - s;
      aa += s * s; ab += s * t; bb += t * t;
      for (let j = 0; j < 3; j++) { u[j] += 3 * s * p[4 * i + j]; v[j] += 3 * t * p[4 * i + j]; }
    }
    const det = aa * bb - ab * ab;
    if (!det) break;
    const a = pack(...u.map((x, j) => (bb * x - ab * v[j]) / det));
    const b = pack(...v.map((x, j) => (aa * x - ab * u[j]) / det));
    const next = fit(p, a, b);
    if (next.error >= best.error) break;
    best = next;
  }
  return best;
}
export function replaceRGB(raw, original, target) {
  if (!Buffer.isBuffer(raw) || raw.length !== 16 || !Buffer.isBuffer(original) || original.length !== 64 ||
    !Buffer.isBuffer(target) || target.length !== 64) throw Error('Esperados 16 bytes BC3 e dois blocos RGBA de 64 bytes');
  if (original.equals(target)) return Buffer.from(raw);
  let lo = Infinity, hi = -Infinity, min = 0, max = 0, far = -1, left = 0, right = 0;
  const at = i => pack(target[i], target[i + 1], target[i + 2]);
  for (let i = 0; i < 64; i += 4) {
    if (original[i + 3] !== target[i + 3]) throw Error('Alfa alterado');
    const y = target[i] + 2 * target[i + 1] + target[i + 2];
    if (y < lo) { lo = y; min = i; }
    if (y > hi) { hi = y; max = i; }
    for (let j = 0; j < i; j += 4) {
      const d = (target[i] - target[j]) ** 2 + (target[i + 1] - target[j + 1]) ** 2 + (target[i + 2] - target[j + 2]) ** 2;
      if (d > far) { far = d; left = i; right = j; }
    }
  }
  let best = improve(target, fit(target, at(min), at(max)));
  for (const [a, b] of [[at(left), at(right)], [raw.readUInt16LE(8), raw.readUInt16LE(10)]]) {
    const c = improve(target, fit(target, a, b));
    if (c.error < best.error) best = c;
  }
  // Busca local em cada canal para reduzir o erro de arredondamento nos tons de papel.
  for (const side of ['a', 'b']) for (const [step, mask] of [[2048, 0xf800], [32, 0x07e0], [1, 31]]) {
    const base = best[side];
    for (const delta of [-step, step]) {
      const z = base + delta;
      if ((z & ~mask) !== (base & ~mask)) continue;
      const c = fit(target, side === 'a' ? z : best.a, side === 'b' ? z : best.b);
      if (c.error < best.error) best = c;
    }
  }
  const out = Buffer.from(raw);
  out.writeUInt16LE(best.a, 8); out.writeUInt16LE(best.b, 10); out.writeUInt32LE(best.bits, 12);
  return out;
}
