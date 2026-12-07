/** Glyph composition from official art (Fase 3S, strategy 2 of the graphics policy).
 * A "source line" is a rectangle of a decoded texture whose text is known (from any official language). Its ink is split
 * into glyphs automatically: the alpha mask is eroded until the number of cores equals the number of visible characters,
 * then every ink pixel (outline, shadow, glow) is assigned to the nearest core by a multi-source flood fill. Accents are
 * kept as separate parts, so a PT letter can be built as base + mark taken from another letter of the same style.
 * Composition keeps the source's own spacing, baseline and draw order; nothing is redrawn or generated.
 * No game text lives here: lines, strings and rectangles come from specs under work/.
 * Engine 2 (Fase 3S.1A, opt-in per spec so the 3S package stays reproducible): marks are also harvested from lines dropped
 * only for scale (resized to the style), missing marks are borrowed from donor styles (recoloured like donor glyphs), marks
 * are placed as sprites resized/mirrored in the base frame, the synthetic fallback uses the measured air of the style, and
 * the composition reports a body box without marks (vertical alignment by letters, not by accents). */

const check = (ok, msg) => { if (!ok) throw Error(msg); };
const DESCENDERS = new Set([...'gjpqyQ,;çÇ']);
const NOBASE = new Set([...'!¡?¿.,:;\'"-–—()/']);

export function crop(rgba, width, [x, y, w, h]) {
  const out = Buffer.alloc(w * h * 4);
  for (let j = 0; j < h; j++) rgba.copy(out, j * w * 4, ((y + j) * width + x) * 4, ((y + j) * width + x + w) * 4);
  return out;
}

function components(mask, w, h) {
  const label = new Int32Array(w * h).fill(-1), comps = [];
  for (let s = 0; s < w * h; s++) {
    if (!mask[s] || label[s] >= 0) continue;
    const id = comps.length, stack = [s], c = { id, x0: w, y0: h, x1: -1, y1: -1, n: 0, px: [] }; label[s] = id;
    while (stack.length) {
      const p = stack.pop(), x = p % w, y = (p - x) / w;
      c.n++; c.px.push(p); c.x0 = Math.min(c.x0, x); c.x1 = Math.max(c.x1, x); c.y0 = Math.min(c.y0, y); c.y1 = Math.max(c.y1, y);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const q = ny * w + nx; if (mask[q] && label[q] < 0) { label[q] = id; stack.push(q); }
      }
    }
    comps.push(c);
  }
  return comps;
}

/** Chamfer-like distance to the nearest transparent pixel (8-neighbour, two passes). */
function insideDistance(alpha, w, h, thr) {
  const d = new Float32Array(w * h), INF = 1e9;
  for (let i = 0; i < w * h; i++) d[i] = alpha[i] > thr ? INF : 0;
  const pass = (x, y, nx, ny, cost) => { if (nx < 0 || ny < 0 || nx >= w || ny >= h) { d[y * w + x] = Math.min(d[y * w + x], cost); return; } d[y * w + x] = Math.min(d[y * w + x], d[ny * w + nx] + cost); };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (d[y * w + x]) { pass(x, y, x - 1, y, 1); pass(x, y, x, y - 1, 1); pass(x, y, x - 1, y - 1, 1.414); pass(x, y, x + 1, y - 1, 1.414); }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) if (d[y * w + x]) { pass(x, y, x + 1, y, 1); pass(x, y, x, y + 1, 1); pass(x, y, x + 1, y + 1, 1.414); pass(x, y, x - 1, y + 1, 1.414); }
  return d;
}

const overlapX = (a, b) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) + 1;

/** Splits a source line into glyphs. Options: alphaThreshold, coreSource ('alpha' | 'luma-high' | 'luma-low'), cuts (manual
 * x positions that force splits). Returns { glyphs, baseline, gap, space, height }. */
export function segmentLine(rgba, width, rect, text, opts = {}) {
  const [, , w, h] = rect, img = crop(rgba, width, rect), alpha = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) alpha[i] = img[i * 4 + 3];
  const chars = [...text].filter(c => c !== ' ');
  // core mask: the fill colour (bright or dark interior) or the whole alpha, then eroded by distance. Without an explicit
  // coreSource, several strategies are tried in order and the first that yields one core per visible character wins.
  const lum = i => 0.299 * img[i * 4] + 0.587 * img[i * 4 + 1] + 0.114 * img[i * 4 + 2];
  const strategies = opts.coreSource ? [{ src: opts.coreSource, thr: opts.lumaThreshold }]
    : [...[170, 150, 190, 130, 210].map(thr => ({ src: 'luma-high', thr })), ...[90, 70, 110].map(thr => ({ src: 'luma-low', thr })), { src: 'alpha' }];
  let found = null;
  for (const st of strategies) {
    if (found) break;
    const base = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
      const a = alpha[i] > (opts.alphaThreshold ?? 160);
      // 'sat-high' (3S.1B, explicit only): coloured fill under a white glow or outline (saturation = max - min channel)
      base[i] = st.src === 'luma-high' ? a && lum(i) >= (st.thr ?? 140) : st.src === 'luma-low' ? a && lum(i) <= (st.thr ?? 100) : st.src === 'sat-high' ? a && Math.max(img[i * 4], img[i * 4 + 1], img[i * 4 + 2]) - Math.min(img[i * 4], img[i * 4 + 1], img[i * 4 + 2]) >= (st.thr ?? 60) : a;
    }
    const dist = insideDistance(base.map(v => v ? 255 : 0), w, h, 0);
    for (let k = opts.minErode ?? 0; k <= (opts.maxErode ?? 12) && !found; k += 0.5) {
      const mask = new Uint8Array(w * h);
      for (let i = 0; i < w * h; i++) mask[i] = dist[i] > k ? 1 : 0;
      if (opts.cuts) for (const cx of opts.cuts) for (let y = 0; y < h; y++) mask[y * w + cx] = 0;
      const raw = components(mask, w, h).filter(c => c.n >= (opts.minArea ?? 3));
      // parts that overlap horizontally belong to one character (dots of i/j, accents, ':' '!' '%')
      const groups = [];
      for (const c of raw.sort((a, b) => a.x0 - b.x0)) {
        const g = groups.find(g => g.parts.some(p => overlapX(p, c) >= Math.min(p.x1 - p.x0, c.x1 - c.x0) * 0.5 + 0.5 && (p.y1 < c.y0 || c.y1 < p.y0 || opts.mergeOverlapping)));
        if (g) { g.parts.push(c); g.x0 = Math.min(g.x0, c.x0); g.x1 = Math.max(g.x1, c.x1); g.y0 = Math.min(g.y0, c.y0); g.y1 = Math.max(g.y1, c.y1); }
        else groups.push({ parts: [c], x0: c.x0, x1: c.x1, y0: c.y0, y1: c.y1 });
      }
      groups.sort((a, b) => a.x0 - b.x0);
      if (opts.debug) console.log(st.src, st.thr ?? '', 'k', k, groups.length, '/', chars.length);
      // plausibility: cores of letters must keep most of the line height (rejects coincidental counts of fragments)
      const hs = groups.map(g => g.y1 - g.y0 + 1).sort((a, b) => a - b);
      if (groups.length === chars.length && hs[hs.length >> 1] >= h * (opts.minCoreRatio ?? 0.3)) found = { k, groups, strategy: st };
      if (groups.length === 0) break;
    }
  }
  check(found, `could not split "${text}" into ${chars.length} glyphs`);
  // assign every visible pixel to the nearest core part (multi-source BFS over visible pixels, then by distance)
  const owner = new Int32Array(w * h).fill(-1), parts = [];
  found.groups.forEach((g, gi) => g.parts.forEach(p => { const pi = parts.length; parts.push({ g: gi, ...p }); for (const q of p.px) owner[q] = pi; }));
  let frontier = [];
  for (let i = 0; i < w * h; i++) if (owner[i] >= 0) frontier.push(i);
  while (frontier.length) {
    const next = [];
    for (const p of frontier) { const x = p % w, y = (p - x) / w;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
        const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const q = ny * w + nx; if (owner[q] < 0 && alpha[q] > 3) { owner[q] = owner[p]; next.push(q); }
      } }
    frontier = next;
  }
  const glyphs = found.groups.map((g, gi) => ({ char: chars[gi], core: { x0: g.x0, x1: g.x1, y0: g.y0, y1: g.y1 }, parts: [] }));
  parts.forEach((p, pi) => glyphs[p.g].parts.push({ pi, core: { x0: p.x0, x1: p.x1, y0: p.y0, y1: p.y1 }, corePx: p.px, pixels: [] }));
  const partRef = parts.map((p, pi) => glyphs[p.g].parts.find(x => x.pi === pi));
  for (let i = 0; i < w * h; i++) if (owner[i] >= 0) partRef[owner[i]].pixels.push(i);
  // metrics
  const bodies = glyphs.filter(g => !DESCENDERS.has(g.char) && !NOBASE.has(g.char));
  const med = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };
  const baseline = med(bodies.map(g => g.core.y1));
  const gaps = [], spaces = [];
  let ci = 0;
  for (let i = 0; i < [...text].length; i++) {
    const c = [...text][i]; if (c === ' ') continue;
    const nextIsSpace = [...text][i + 1] === ' ';
    if (ci + 1 < glyphs.length) (nextIsSpace ? spaces : gaps).push(glyphs[ci + 1].core.x0 - glyphs[ci].core.x1);
    ci++;
  }
  const height = med(bodies.map(g => g.core.y1 - g.core.y0));
  // row profiles of the cores: optical spacing (kerning) is the median minimum row distance between neighbours
  for (const g of glyphs) g.prof = profile(g.parts.flatMap(p => p.corePx), w);
  const pgaps = []; ci = 0;
  for (let i = 0; i < [...text].length; i++) { const c = [...text][i]; if (c === ' ') continue; if (ci + 1 < glyphs.length && [...text][i + 1] !== ' ') { const d = profileGap(glyphs[ci].prof, glyphs[ci + 1].prof, 0); if (d !== null) pgaps.push(d); } ci++; }
  const res = { text, rect, img, w, h, glyphs, baseline, pgap: pgaps.length ? med(pgaps) : null, gap: med(gaps), space: spaces.length ? med(spaces) : null, height, erode: found.k, strategy: found.strategy };
  return opts.trueMetrics ? applyTrueMetrics(res, opts.pgap) : res;
}

function profile(px, w) { const m = new Map(); for (const p of px) { const x = p % w, y = (p - x) / w, r = m.get(y); if (!r) m.set(y, [x, x]); else { r[0] = Math.min(r[0], x); r[1] = Math.max(r[1], x); } } return m; }
/** Minimum row distance between the right edge of profile a and the left edge of b (b shifted down by dy). */
function profileGap(a, b, dy) { let d = null; for (const [y, [x0]] of b) { const r = a.get(y + dy); if (r) { const v = x0 - r[1] - 1; d = d === null ? v : Math.min(d, v); } } return d; }

/** Pixel list -> sprite {x0,y0,w,h,rgba} in line coordinates. */
function sprite(line, pixelLists) {
  const all = pixelLists.flat(); check(all.length, 'empty glyph');
  let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
  for (const p of all) { const x = p % line.w, y = (p - x) / line.w; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const w = x1 - x0 + 1, h = y1 - y0 + 1, rgba = Buffer.alloc(w * h * 4);
  for (const p of all) { const x = p % line.w, y = (p - x) / line.w; line.img.copy(rgba, ((y - y0) * w + x - x0) * 4, p * 4, p * 4 + 4); }
  return { x0, y0, w, h, rgba };
}

const MARK_OF = { '́': 'acute', '̀': 'grave', '̂': 'circumflex', '̃': 'tilde', '̧': 'cedilla', '̈': 'diaeresis' };

/** Glyph library over several segmented lines of the SAME style. Each entry keeps its line metrics. `donors` are libraries
 * of other styles of the same typeface: a glyph missing here is taken from a donor and repainted in this style. */
export function glyphLibrary(allLines, donors = [], opts = {}) {
  // Cross-check the automatic segmentation: the same character must have the same core size in every line of the style.
  // A line whose glyphs disagree with the others (a shifted split) is dropped; each character keeps its most typical instance.
  const stats = lines => { const m = new Map(); for (const line of lines) for (const g of line.glyphs) { const k = g.char; if (!m.has(k)) m.set(k, []); m.get(k).push({ line, g, w: g.core.x1 - g.core.x0, h: g.core.y1 - g.core.y0 }); } return m; };
  const med = a => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
  const okSize = (i, mw, mh) => Math.abs(i.w - mw) <= Math.max(2, 0.2 * mw) && Math.abs(i.h - mh) <= Math.max(2, 0.2 * mh);
  let lines = allLines;
  for (let round = 0; round < (opts.v2 && opts.sameSize ? 0 : 3); round++) {
    const st = stats(lines), bad = new Set();
    for (const line of lines) {
      let n = 0, ok = 0;
      for (const g of line.glyphs) { const all = st.get(g.char); if (all.length < 2) continue; n++; const self = all.find(i => i.g === g); if (okSize(self, med(all.map(i => i.w)), med(all.map(i => i.h)))) ok++; }
      if (n >= 2 && ok / n < 0.75) bad.add(line);
    }
    if (!bad.size || bad.size === lines.length) break;
    lines = lines.filter(l => !bad.has(l));
  }
  // engine 2 opt-in (3S.1B, sameSize): source lines fall into size classes (true letter height within 10%); only the class that
  // covers most letters of the target text is kept, so a word never mixes letters drawn at different sizes (a translation
  // condensed to fit its box is a class of its own). Missing letters then come from donor styles, as usual.
  if (opts.v2 && opts.sameSize && lines.length > 1) {
    const H = l => l.height + 2 * l.erode, classes = [];
    for (const l of lines) { const c = classes.find(c => Math.abs(H(c[0]) - H(l)) <= Math.max(2, 0.1 * H(c[0]))); if (c) c.push(l); else classes.push([l]); }
    const want = [...(opts.target ?? '')].map(ch => ch.normalize('NFD')[0]).filter(ch => ch.trim());
    const score = c => want.filter(ch => c.some(l => l.glyphs.some(g => g.char === ch))).length + (c.includes(lines[0]) ? 0.5 : 0);
    const keep = classes.sort((p, q) => score(q) - score(p))[0], rest = lines.filter(l => !keep.includes(l));
    lines = keep;
    // the other classes still lend the letters missing from the kept one (repainted and resized like any donor glyph)
    if (rest.length) donors = [glyphLibrary(rest, [], { v2: true }), ...donors];
  }
  const st = stats(lines), lib = new Map(), marks = new Map();
  for (const [ch, all] of st) { const mw = med(all.map(i => i.w)), mh = med(all.map(i => i.h)); const best = [...all].sort((a, b) => (Math.abs(a.w - mw) + Math.abs(a.h - mh)) - (Math.abs(b.w - mw) + Math.abs(b.h - mh)))[0]; lib.set(ch, { line: best.line, g: best.g }); }
  const harvest = (set, kOf, from) => { for (const line of set) for (const g of line.glyphs) {
    const nfd = g.char.normalize('NFD');
    if (nfd.length === 2 && MARK_OF[nfd[1]] && g.parts.length >= 2) {
      // the mark is the part lying entirely above (or, for the cedilla, below) the others
      const kind = MARK_OF[nfd[1]], below = kind === 'cedilla';
      const sorted = [...g.parts].sort((a, b) => below ? b.core.y0 - a.core.y0 : a.core.y1 - b.core.y1);
      const mark = sorted[0], body = sorted.slice(1);
      const upper = nfd[0] === nfd[0].toUpperCase();
      const key = kind + (upper ? ':upper' : ':lower');
      if (!marks.has(key)) marks.set(key, { line, mark, bodyCore: boxOf(body), k: kOf(line), from });
    }
  } };
  harvest(lines, () => 1, 'official');
  // engine 2: a line dropped only because its glyphs are drawn at another size still carries official marks (resized)
  if (opts.v2) { const href = med(lines.map(l => l.height)); harvest(allLines.filter(l => !lines.includes(l)), l => href / l.height, 'official-resized'); }
  return { lib, marks, lines, donors, v2: !!opts.v2, recipes: opts.v2 ? (opts.recipes || {}) : {}, dropped: allLines.filter(l => !lines.includes(l)).map(l => l.text) };
}

const boxOf = parts => ({ x0: Math.min(...parts.map(p => p.core.x0)), x1: Math.max(...parts.map(p => p.core.x1)), y0: Math.min(...parts.map(p => p.core.y0)), y1: Math.max(...parts.map(p => p.core.y1)) });

/** A donor glyph (another style of the same typeface) repainted with the target line's fill, outline and shadow and scaled
 * to its x-height. Shape and antialiasing come from the official donor; only colours are mapped. */
function restyle(dl, parts, tl) {
  const ds = lineStyle(dl), ts = lineStyle(tl), k = ts.xh / ds.xh;
  const sp = sprite(dl, [parts.flatMap(p => p.pixels)]), core = new Set(parts.flatMap(p => p.corePx));
  const dist = new Float32Array(sp.w * sp.h).fill(1e9), q = [];
  for (let j = 0; j < sp.h; j++) for (let i = 0; i < sp.w; i++) if (core.has((sp.y0 + j) * dl.w + sp.x0 + i)) { dist[j * sp.w + i] = 0; q.push(j * sp.w + i); }
  for (let h = 0; h < q.length; h++) { const p = q[h], i = p % sp.w, j = (p - i) / sp.w; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const x = i + dx, y = j + dy; if (x < 0 || y < 0 || x >= sp.w || y >= sp.h) continue; const n = y * sp.w + x; if (dist[n] > dist[p] + 1) { dist[n] = dist[p] + 1; q.push(n); } } }
  const out = Buffer.from(sp.rgba), mix = (a, b, t) => a.map((v, c) => Math.round(v * (1 - t) + b[c] * t));
  for (let j = 0; j < sp.h; j++) for (let i = 0; i < sp.w; i++) {
    const o = (j * sp.w + i) * 4; if (!out[o + 3]) continue;
    const y = sp.y0 + j, ty = Math.round(tl.baseline + (y - dl.baseline) * k), c = [sp.rgba[o], sp.rgba[o + 1], sp.rgba[o + 2]];
    if (dist[j * sp.w + i] <= ds.ow + 1) {
      const f = ds.fillAt(y), ol = ds.outline.slice(0, 3), v = ol.map((x, n) => x - f[n]), len = v.reduce((s, x) => s + x * x, 0) || 1;
      const t = Math.max(0, Math.min(1, c.reduce((s, x, n) => s + (x - f[n]) * v[n], 0) / len));
      const n = mix(ts.fillAt(ty), ts.outline.slice(0, 3), t); out[o] = n[0]; out[o + 1] = n[1]; out[o + 2] = n[2];
    } else { out[o] = ts.shadow[0]; out[o + 1] = ts.shadow[1]; out[o + 2] = ts.shadow[2]; out[o + 3] = Math.min(255, Math.round(out[o + 3] * (ts.shadow[3] || 1) / (ds.shadow[3] || 1))); }
  }
  const s = Math.abs(k - 1) > 0.04 ? scale(out, sp.w, sp.h, k, k) : { rgba: out, w: sp.w, h: sp.h };
  const c0 = boxOf(parts), map = (x, y) => [Math.round((x - c0.x0) * k), Math.round(tl.baseline + (y - dl.baseline) * k)];
  const [px0, py0] = map(sp.x0, sp.y0), [cx0, cy0] = map(c0.x0, c0.y0), [cx1, cy1] = map(c0.x1, c0.y1);
  const prof = new Map();
  for (const p of core) { const x = p % dl.w, y = (p - x) / dl.w, [X, Y] = map(x, y), r = prof.get(Y); if (!r) prof.set(Y, [X, X]); else { r[0] = Math.min(r[0], X); r[1] = Math.max(r[1], X); } }
  return { pieces: [{ sprite: { x0: px0, y0: py0, w: s.w, h: s.h, rgba: s.rgba }, dx: 0, dy: 0, restyled: true }], core: { x0: cx0, x1: cx1, y0: cy0, y1: cy1 }, line: tl, prof, restyled: true };
}

/** Engine 2 recipe "arm-to-bottom" (E from the style's own F): the F's top arm rows (fill, outline above) are repeated at
 * the foot, aligned to the stem's bottom, with the arm's own lower outline/shadow right of the stem. Native pixels only. */
function armToBottom(e) {
  const { line, g } = e, core = new Set(g.parts.flatMap(p => p.corePx)), sp = sprite(line, [g.parts.flatMap(p => p.pixels)]);
  const cm = new Uint8Array(sp.w * sp.h);
  for (const p of core) { const x = p % line.w, y = (p - x) / line.w; cm[(y - sp.y0) * sp.w + x - sp.x0] = 1; }
  const C = { y0: g.core.y0 - sp.y0, y1: g.core.y1 - sp.y0 };
  const span = y => { let a = -1, b = -1; for (let x = 0; x < sp.w; x++) if (cm[y * sp.w + x]) { if (a < 0) a = x; b = x; } return a < 0 ? null : [a, b]; };
  const stem = span(Math.round(C.y1 - (C.y1 - C.y0) * 0.1)); check(stem, 'arm-to-bottom: no stem');
  const stemW = stem[1] - stem[0] + 1, wide = y => { const s = span(y); return s && s[1] - stem[0] + 1 > stemW * 1.6; };
  let ay0 = C.y0; while (ay0 < C.y1 && !wide(ay0)) ay0++;
  let ay1 = ay0; while (ay1 + 1 <= C.y1 && wide(ay1 + 1)) ay1++;
  check(wide(ay0) && ay1 < C.y0 + (C.y1 - C.y0) / 3, 'arm-to-bottom: no top arm');
  const st = lineStyle(line), d = C.y1 - ay1, out = Buffer.from(sp.rgba), cm2 = Uint8Array.from(cm);
  const copyRow = (y, xFrom) => { const ty = y + d; if (ty < 0 || ty >= sp.h) return; for (let x = xFrom; x < sp.w; x++) { sp.rgba.copy(out, (ty * sp.w + x) * 4, (y * sp.w + x) * 4, (y * sp.w + x) * 4 + 4); cm2[ty * sp.w + x] = cm[y * sp.w + x]; } };
  // only right of the stem: the stem keeps its own straight edges (no top-corner rounding or top outline at the foot)
  for (let y = Math.max(0, ay0 - st.ow - 1); y <= ay1; y++) copyRow(y, stem[1] + 1);
  for (let y = ay1 + 1; y <= ay1 + st.ow + Math.max(st.sy, 1) + 2; y++) copyRow(y, stem[1] + st.ow + 1);
  const prof = new Map(); let x1 = -1;
  for (let j = 0; j < sp.h; j++) for (let i = 0; i < sp.w; i++) if (cm2[j * sp.w + i]) { const Y = sp.y0 + j, X = sp.x0 + i, r = prof.get(Y); x1 = Math.max(x1, X); if (!r) prof.set(Y, [X, X]); else { r[0] = Math.min(r[0], X); r[1] = Math.max(r[1], X); } }
  return { pieces: [{ sprite: { x0: sp.x0, y0: sp.y0, w: sp.w, h: sp.h, rgba: out }, dx: 0, dy: 0 }], core: { ...g.core, x1: Math.max(g.core.x1, x1) }, line, prof, how: 'recipe:arm-to-bottom' };
}
const RECIPES = { 'arm-to-bottom': armToBottom };

/** Base glyph for `ch`: own glyph, else a donor glyph repainted in this style. Returns null when none has it. */
function baseGlyph(library, ch, dropDot) {
  const pick = e => { let parts = e.g.parts; if (dropDot && 'ij'.includes(ch) && parts.length > 1) parts = [...parts].sort((a, b) => b.core.y1 - a.core.y1).slice(0, 1); return parts; };
  const own = library.lib.get(ch);
  if (own) { const parts = pick(own); return { pieces: [{ line: own.line, pixels: parts.flatMap(p => p.pixels), dx: 0, dy: 0, glyph: own.g }], core: dropDot ? boxOf(parts) : own.g.core, line: own.line, prof: dropDot ? profile(parts.flatMap(p => p.corePx), own.line.w) : own.g.prof, how: 'own' }; }
  // engine 2: a declared recipe rebuilds a missing letter from the style's own glyph (native pixels) before any donor
  const rc = library.recipes?.[ch];
  if (rc) { const src = library.lib.get(rc.from); check(src && RECIPES[rc.kind], `recipe for "${ch}" needs "${rc.from}" and a known kind`); return RECIPES[rc.kind](src); }
  for (const d of library.donors) { const e = d.lib.get(ch); if (e) return { ...restyle(e.line, pick(e), library.lines[0]), how: 'donor' }; }
  // engine 2 (3S.1B): an official accented capital/letter of the style (or of a donor) without its mark (À → A)
  if (library.v2) for (const [src, d] of [[library, null], ...library.donors.map(x => [x, x])]) for (const [c, e] of src.lib) {
    const nfd = c.normalize('NFD');
    if (nfd.length !== 2 || nfd[0] !== ch || !MARK_OF[nfd[1]] || e.g.parts.length < 2) continue;
    const below = MARK_OF[nfd[1]] === 'cedilla', body = [...e.g.parts].sort((a, b) => below ? a.core.y0 - b.core.y0 : b.core.y1 - a.core.y1).slice(0, e.g.parts.length - 1);
    if (d) return { ...restyle(e.line, body, library.lines[0]), how: 'donor-unaccented' };
    return { pieces: [{ line: e.line, pixels: body.flatMap(p => p.pixels), dx: 0, dy: 0, glyph: e.g }], core: boxOf(body), line: e.line, prof: profile(body.flatMap(p => p.corePx), e.line.w), how: 'unaccented' };
  }
  return null;
}

/** Builds the pieces for a character: own glyph, donor glyph, or base + mark (own mark, mirrored acute, or synthesized). */
function resolveChar(library, ch) {
  const whole = baseGlyph(library, ch, false), nfd = ch.normalize('NFD');
  // engine 2: an accented letter whose base exists in this style is composed (own base + official mark) rather than taken
  // whole from a donor style, so the letter keeps the style's own weight
  const ownBase = library.v2 && whole?.how === 'donor' && nfd.length === 2 && MARK_OF[nfd[1]] && library.lib.has(nfd[0]);
  if (whole && !ownBase) return whole;
  check(nfd.length === 2 && MARK_OF[nfd[1]], `glyph "${ch}" not available in the sources`);
  const baseCh = nfd[0], kind = MARK_OF[nfd[1]], upper = baseCh === baseCh.toUpperCase();
  const base = baseGlyph(library, baseCh, true); check(base, `base glyph "${baseCh}" not available for "${ch}"`);
  if (library.v2) return resolveMark2(library, ch, base, kind, upper);
  const bc = base.core, pieces = [...base.pieces];
  const pick = k => library.marks.get(`${k}:${upper ? 'upper' : 'lower'}`) || library.marks.get(`${k}:${upper ? 'lower' : 'upper'}`);
  const place = (m, mirror = false, shiftX = 0) => {
    // keep the source gap between mark and body, and the mark's horizontal offset relative to the body centre
    const cx = (m.bodyCore.x0 + m.bodyCore.x1) / 2, mcx = (m.mark.core.x0 + m.mark.core.x1) / 2;
    const below = kind === 'cedilla';
    const gapY = below ? m.mark.core.y0 - m.bodyCore.y1 : m.bodyCore.y0 - m.mark.core.y1;
    const tcx = (bc.x0 + bc.x1) / 2 + (mirror ? -(mcx - cx) : (mcx - cx)) + shiftX;
    const ty = below ? bc.y1 + gapY - m.mark.core.y0 : bc.y0 - gapY - m.mark.core.y1;
    return { line: m.line, pixels: m.mark.pixels, dx: Math.round(tcx - mcx), dy: Math.round(ty), mirror, mirrorAxis: mcx, mark: kind };
  };
  let m = pick(kind);
  if (m) pieces.push(place(m));
  else if (kind === 'circumflex' && (m = pick('acute') || pick('grave'))) {
    const half = (m.mark.core.x1 - m.mark.core.x0) * 0.42;
    pieces.push(place(m, false, -half), place(m, true, half));
  } else if (['tilde', 'cedilla', 'acute', 'circumflex'].includes(kind)) pieces.push({ sprite: synthMark(base.line, kind, bc), dx: 0, dy: 0, synthetic: kind, mark: kind });
  else check(false, `no ${kind} mark available for "${ch}"`);
  return { pieces, core: bc, line: base.line, prof: base.prof, how: `${base.how}+${kind}:${m ? (pieces.length - base.pieces.length === 2 ? 'acute-pair' : 'official') : 'synthetic'}` };
}

/** Engine 2 mark: own official mark (or one from a line dropped for scale, resized), else a donor style's official mark
 * recoloured to this style, else (circumflex) an official acute and its mirror image, else a synthetic mark. */
function resolveMark2(library, ch, base, kind, upper) {
  const bc = base.core, pieces = [...base.pieces];
  const find = (marks, k) => marks.get(`${k}:${upper ? 'upper' : 'lower'}`) || marks.get(`${k}:${upper ? 'lower' : 'upper'}`);
  const pick = k => { const own = find(library.marks, k); if (own) return own; for (const d of library.donors) { const m = d.marks && find(d.marks, k); if (m) return { ...m, restyle: true, from: 'donor' }; } return null; };
  let m = pick(kind), how;
  if (m) { pieces.push(markPiece(m, bc, kind, base.line)); how = m.from; }
  else if (kind === 'circumflex' && (m = pick('acute'))) {
    // official acute ("/") and its mirror ("\") meet at the apex; the pair keeps part of the acute's (italic) offset
    pieces.push(markPiece(m, bc, kind, base.line, { shift: -0.3, offset: 0.6 }), markPiece(m, bc, kind, base.line, { mirror: true, shift: 0.3, offset: 0.6 }));
    how = 'acute-pair:' + m.from;
  } else if (['tilde', 'cedilla', 'acute', 'circumflex'].includes(kind)) { pieces.push({ sprite: synthMark(base.line, kind, bc, styleGap(library, base.line), kind === 'cedilla' ? library.cedillaShape ?? null : null), dx: 0, dy: 0, synthetic: kind, mark: kind }); how = 'synthetic'; }
  else check(false, `no ${kind} mark available for "${ch}"`);
  return { pieces, core: bc, line: base.line, prof: base.prof, how: `${base.pieces.some(p => p.restyled) ? 'donor' : 'own'}+${kind}:${how}` };
}

/** Air between an official mark's fill and its letter, scaled to the target line (synthetic marks keep the same air). */
function styleGap(library, tl) {
  for (const m of library.marks.values()) {
    const g = m.mark.core.y1 < m.bodyCore.y0 ? m.bodyCore.y0 - m.mark.core.y1 : m.mark.core.y0 - m.bodyCore.y1;
    if (g >= 0) return g * (m.k ?? 1) * lineStyle(tl).xh / (lineStyle(m.line).xh * (m.k ?? 1));
  }
  for (const d of library.donors) for (const m of (d.marks || new Map()).values()) {
    const g = m.mark.core.y1 < m.bodyCore.y0 ? m.bodyCore.y0 - m.mark.core.y1 : m.mark.core.y0 - m.bodyCore.y1;
    if (g >= 0) return g * lineStyle(tl).xh / lineStyle(m.line).xh;
  }
  return Math.max(2, lineStyle(tl).xh * 0.14);
}

/** A mark as a sprite in the base glyph's line frame: resized (k), recoloured (donor) or mirrored, keeping the official air
 * to the letter and the official horizontal offset (both scaled). */
function markPiece(m, bc, kind, tl, { mirror = false, shift = 0, offset = 1 } = {}) {
  const below = kind === 'cedilla';
  // fill mask of the official mark, transformed exactly like its sprite: in the second drawing pass only the fill is
  // redrawn, so two overlapping halves (circumflex) merge instead of one outline covering the other's fill
  const s0m = sprite(m.line, [m.mark.pixels]), corePx = new Set(m.mark.corePx), mask0 = Buffer.alloc(s0m.w * s0m.h * 4);
  for (let j = 0; j < s0m.h; j++) for (let i = 0; i < s0m.w; i++) if (corePx.has((s0m.y0 + j) * m.line.w + s0m.x0 + i)) mask0[(j * s0m.w + i) * 4 + 3] = 255;
  const kk = m.restyle ? lineStyle(tl).xh / lineStyle(m.line).xh : (m.k ?? 1);
  let mask = mask0, mw = s0m.w;
  if (Math.abs(kk - 1) > 0.04) { const s = scale(mask0, s0m.w, s0m.h, kk, kk); mask = s.rgba; mw = s.w; }
  let sp, core, k;
  if (m.restyle) {
    const r = restyle(m.line, [m.mark], tl); sp = r.pieces[0].sprite; k = lineStyle(tl).xh / lineStyle(m.line).xh;
    core = { x0: r.core.x0 - sp.x0, x1: r.core.x1 - sp.x0, y0: r.core.y0 - sp.y0, y1: r.core.y1 - sp.y0 };
  } else {
    const s0 = sprite(m.line, [m.mark.pixels]); k = m.k ?? 1; sp = s0;
    core = { x0: m.mark.core.x0 - s0.x0, x1: m.mark.core.x1 - s0.x0, y0: m.mark.core.y0 - s0.y0, y1: m.mark.core.y1 - s0.y0 };
    if (Math.abs(k - 1) > 0.04) { const s = scale(s0.rgba, s0.w, s0.h, k, k); sp = { w: s.w, h: s.h, rgba: s.rgba }; core = { x0: core.x0 * k, x1: core.x1 * k, y0: core.y0 * k, y1: core.y1 * k }; }
  }
  let rgba = sp.rgba;
  if (mirror) {
    rgba = Buffer.alloc(sp.rgba.length);
    for (let j = 0; j < sp.h; j++) for (let i = 0; i < sp.w; i++) sp.rgba.copy(rgba, (j * sp.w + (sp.w - 1 - i)) * 4, (j * sp.w + i) * 4, (j * sp.w + i) * 4 + 4);
    core = { ...core, x0: sp.w - 1 - core.x1, x1: sp.w - 1 - core.x0 };
  }
  const coreMask = new Uint8Array(sp.w * sp.h);
  for (let j = 0; j < sp.h; j++) for (let i = 0; i < sp.w; i++) { const si = mirror ? sp.w - 1 - i : i; if (si < mw && (j * mw + si) * 4 + 3 < mask.length && mask[(j * mw + si) * 4 + 3] > 127) coreMask[j * sp.w + i] = 1; }
  const cx = (m.bodyCore.x0 + m.bodyCore.x1) / 2, mcx = (m.mark.core.x0 + m.mark.core.x1) / 2;
  const off = (mcx - cx) * k * offset, gap = (below ? m.mark.core.y0 - m.bodyCore.y1 : m.bodyCore.y0 - m.mark.core.y1) * k;
  const tcx = (bc.x0 + bc.x1) / 2 + off + shift * (core.x1 - core.x0);
  const x0 = Math.round(tcx - (core.x0 + core.x1) / 2), y0 = below ? Math.round(bc.y1 + gap - core.y0) : Math.round(bc.y0 - gap - core.y1);
  return { sprite: { x0, y0, w: sp.w, h: sp.h, rgba }, dx: 0, dy: 0, mark: kind, coreMask };
}

const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };
/** Style of a line measured on its own glyphs: fill colour by row, outline width/colour, shadow offset/colour. Used only to
 * draw a missing diacritic (tilde, cedilla, acute, circumflex) in the same finish; letters themselves are never redrawn. */
export function lineStyle(line) {
  if (line._style) return line._style;
  const { w, h, img } = line, core = new Uint8Array(w * h);
  for (const g of line.glyphs) for (const p of g.parts) for (const q of p.corePx) core[q] = 1;
  const A = i => img[i * 4 + 3], rows = new Map(), left = [], up = [], outl = [], shR = [], shB = [], shC = [];
  for (let i = 0; i < w * h; i++) if (core[i]) { const y = (i / w) | 0; if (!rows.has(y)) rows.set(y, []); rows.get(y).push([img[i * 4], img[i * 4 + 1], img[i * 4 + 2]]); }
  for (let y = 0; y < h; y++) for (let x = 1; x < w; x++) {
    const i = y * w + x;
    if (core[i] && !core[i - 1]) { let n = 0; while (x - 1 - n >= 0 && !core[i - 1 - n] && A(i - 1 - n) > 200) { if (n < 3) outl.push(i - 1 - n); n++; } left.push(n); }
    if (!core[i] && core[i - 1]) { let n = 0; while (x + n < w && !core[i + n] && A(i + n) > 30) n++; shR.push(n); }
  }
  for (let x = 0; x < w; x++) for (let y = 1; y < h; y++) {
    const i = y * w + x;
    if (core[i] && !core[i - w]) { let n = 0; while (y - 1 - n >= 0 && !core[i - w * (n + 1)] && A(i - w * (n + 1)) > 200) n++; up.push(n); }
    if (!core[i] && core[i - w]) { let n = 0; while (y + n < h && !core[i + w * n] && A(i + w * n) > 30) n++; shB.push(n); if (n > 1) shC.push(i + w * (n - 1)); }
  }
  const ow = Math.max(1, Math.round((median(left) + median(up)) / 2));
  const col = list => [0, 1, 2, 3].map(c => median(list.map(i => img[i * 4 + c])));
  const fillRows = new Map([...rows].map(([y, l]) => [y, [0, 1, 2].map(c => median(l.map(p => p[c])))]));
  const style = { ow, outline: col(outl), sx: Math.max(0, median(shR) - ow), sy: Math.max(0, median(shB) - ow), shadow: shC.length ? col(shC) : [0, 0, 0, 0],
    fillAt: y => { let best = null, bd = Infinity; for (const [ry, c] of fillRows) { const d = Math.abs(ry - y); if (d < bd) { bd = d; best = c; } } return best || [255, 255, 255]; } };
  const runs = []; for (let y = 0; y < h; y++) { let n = 0; for (let x = 0; x < w; x++) { if (core[y * w + x]) n++; else if (n) { runs.push(n); n = 0; } } }
  style.stem = Math.max(2, median(runs));
  const xs = line.glyphs.filter(g => 'acemnorsuvwxz'.includes(g.char)).map(g => g.core.y1 - g.core.y0 + 1);
  style.xh = xs.length ? median(xs) : line.height * 0.7;
  return (line._style = style);
}

/** Draws a diacritic centreline (polyline in line coordinates) with the line's fill, outline and shadow. */
function strokeSprite(line, pts, thick) {
  const st = lineStyle(line), r = thick / 2, R = r + st.ow, pad = Math.ceil(R + Math.max(st.sx, st.sy) + 2);
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const x0 = Math.floor(Math.min(...xs) - pad), y0 = Math.floor(Math.min(...ys) - pad), w = Math.ceil(Math.max(...xs) + pad) - x0, h = Math.ceil(Math.max(...ys) + pad) - y0;
  const dist = (x, y) => { let d = Infinity; for (let k = 0; k + 1 < pts.length; k++) { const [ax, ay] = pts[k], [bx, by] = pts[k + 1], vx = bx - ax, vy = by - ay, t = Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / (vx * vx + vy * vy || 1))); d = Math.min(d, Math.hypot(x - ax - t * vx, y - ay - t * vy)); } return d; };
  const cov = (rad, d) => Math.max(0, Math.min(1, rad - d + 0.5));
  const rgba = Buffer.alloc(w * h * 4);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const X = x0 + i + 0.5, Y = y0 + j + 0.5, o = (j * w + i) * 4;
    const layers = [[st.shadow.slice(0, 3), cov(R, dist(X - st.sx, Y - st.sy)) * st.shadow[3] / 255], [st.outline.slice(0, 3), cov(R, dist(X, Y))], [st.fillAt(Math.round(Y)), cov(r, dist(X, Y))]];
    let a = 0, c = [0, 0, 0];
    for (const [lc, la] of layers) { if (la <= 0) continue; const oa = la + a * (1 - la); c = c.map((v, k) => (lc[k] * la + v * a * (1 - la)) / oa); a = oa; }
    rgba[o] = Math.round(c[0]); rgba[o + 1] = Math.round(c[1]); rgba[o + 2] = Math.round(c[2]); rgba[o + 3] = Math.round(a * 255);
  }
  return { x0, y0, w, h, rgba };
}
/** 3S.1C.1: like strokeSprite, but the stroke narrows along the path (radius × (1 − taper·u), u = arc position 0…1), so a
 * hook ends in a fine point like a pen-drawn cedilla. Used only by the opt-in 'hook' cedilla. */
function taperSprite(line, pts, thick, taper) {
  const st = lineStyle(line), r = thick / 2, R = r + st.ow, pad = Math.ceil(R + Math.max(st.sx, st.sy) + 2);
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const x0 = Math.floor(Math.min(...xs) - pad), y0 = Math.floor(Math.min(...ys) - pad), w = Math.ceil(Math.max(...xs) + pad) - x0, h = Math.ceil(Math.max(...ys) + pad) - y0;
  const len = [0]; for (let k = 1; k < pts.length; k++) len.push(len[k - 1] + Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]));
  const total = len.at(-1) || 1;
  // smallest (distance − local radius): the pixel's coverage edge against the tapered stroke grown by `grow`
  const edge = (x, y, grow) => { let e = Infinity; for (let k = 0; k + 1 < pts.length; k++) { const [ax, ay] = pts[k], [bx, by] = pts[k + 1], vx = bx - ax, vy = by - ay, t = Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / (vx * vx + vy * vy || 1))); const d = Math.hypot(x - ax - t * vx, y - ay - t * vy), u = (len[k] + t * (len[k + 1] - len[k])) / total; e = Math.min(e, d - (r * (1 - taper * u) + grow)); } return e; };
  const cov = e => Math.max(0, Math.min(1, 0.5 - e));
  const rgba = Buffer.alloc(w * h * 4);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const X = x0 + i + 0.5, Y = y0 + j + 0.5, o = (j * w + i) * 4;
    const layers = [[st.shadow.slice(0, 3), cov(edge(X - st.sx, Y - st.sy, st.ow)) * st.shadow[3] / 255], [st.outline.slice(0, 3), cov(edge(X, Y, st.ow))], [st.fillAt(Math.round(Y)), cov(edge(X, Y, 0))]];
    let a = 0, c = [0, 0, 0];
    for (const [lc, la] of layers) { if (la <= 0) continue; const oa = la + a * (1 - la); c = c.map((v, k) => (lc[k] * la + v * a * (1 - la)) / oa); a = oa; }
    rgba[o] = Math.round(c[0]); rgba[o + 1] = Math.round(c[1]); rgba[o + 2] = Math.round(c[2]); rgba[o + 3] = Math.round(a * 255);
  }
  return { x0, y0, w, h, rgba };
}

/** Synthesized mark over/under the base core box `bc`, sized from the line's x-height and stem. */
function synthMark(line, kind, bc, measuredGap = null, shape = null) {
  const st = lineStyle(line), xh = st.xh, cx = (bc.x0 + bc.x1) / 2, v2 = measuredGap !== null;
  // engine 2: the official air between mark and letter, a stroke closer to the letters' and a flatter, narrower tilde
  const t = v2 ? Math.max(2, st.stem * 0.62) : Math.max(2, st.stem * 0.55), gap = v2 ? Math.max(1, measuredGap) : Math.max(2, xh * 0.14) + st.ow;
  if (kind === 'tilde') {
    const W = v2 ? Math.max(xh * 0.62, (bc.x1 - bc.x0) * 0.66) : Math.max(xh * 0.75, (bc.x1 - bc.x0) * 0.8), A = v2 ? Math.max(1.2, xh * 0.075) : Math.max(1.5, xh * 0.11), yb = bc.y0 - gap - A - t / 2, pts = [];
    for (let k = 0; k <= 16; k++) { const u = k / 16; pts.push([cx - W / 2 + u * W, yb - A * Math.sin(u * 2 * Math.PI) * 0.9 - (u - 0.5) * A * 0.6]); }
    return strokeSprite(line, pts, t);
  }
  if (kind === 'acute') { const L = xh * 0.36; return strokeSprite(line, [[cx - L * 0.35, bc.y0 - gap - t / 2], [cx + L * 0.35, bc.y0 - gap - L * 0.75]], t * 1.1); }
  if (kind === 'circumflex') { const L = xh * 0.3, yb = bc.y0 - gap - t / 2; return strokeSprite(line, [[cx - L * 0.8, yb], [cx, yb - L * 0.7], [cx + L * 0.8, yb]], t); }
  if (shape === 'hook') {
    // 3S.1C.1, opt-in (op.cedilla = 'hook'): a finer, compact cedilla attached under the centre of the letter (short stem, small
    // bowl to the right, tail ending under the stem), so it reads as part of the c instead of a separate blob
    const s2 = xh * 0.62, y2 = bc.y1, t2 = Math.max(2, st.stem * 0.62), x = cx + s2 * 0.04, pts = [];
    // stem down from the letter, then a smooth bowl to the right that sweeps back left under the stem (sampled arc)
    pts.push([x, y2 - t2 * 0.5], [x, y2 + s2 * 0.18]);
    for (let k = 0; k <= 10; k++) { const a = -Math.PI / 2 + (k / 10) * Math.PI * 1.15; pts.push([x + s2 * 0.12 + Math.cos(a) * s2 * 0.24, y2 + s2 * 0.46 + Math.sin(a) * s2 * 0.26]); }
    pts.push([x - s2 * 0.24, y2 + s2 * 0.76]);
    return taperSprite(line, pts, t2, 0.65);
  }
  const s = xh * 0.42, y = bc.y1; // cedilla: short hook under the base
  return strokeSprite(line, [[cx, y - t * 0.2], [cx, y + s * 0.35], [cx + s * 0.32, y + s * 0.5], [cx + s * 0.28, y + s * 0.8], [cx - s * 0.18, y + s * 0.9]], t * 0.8);
}

function over(dst, dw, dh, x, y, src, sw, sh) {
  for (let j = 0; j < sh; j++) for (let i = 0; i < sw; i++) {
    const tx = x + i, ty = y + j; if (tx < 0 || ty < 0 || tx >= dw || ty >= dh) continue;
    const s = (j * sw + i) * 4, d = (ty * dw + tx) * 4, sa = src[s + 3] / 255; if (!sa) continue;
    const da = dst[d + 3] / 255, oa = sa + da * (1 - sa);
    for (let c = 0; c < 3; c++) dst[d + c] = Math.round((src[s + c] * sa + dst[d + c] * da * (1 - sa)) / oa);
    dst[d + 3] = Math.round(oa * 255);
  }
}

/** Composes `text` with a glyph library. Returns {rgba, w, h, baseline, inkBox}. Spacing: the reference line's gap, plus
 * `tracking` pixels. Spaces use the measured space or 0.32 × line height. */
export function compose(library, text, { reference, tracking = 0, space = null, runs = false, heal = false, pairKern = null, alphaRebuild = null, maxWidth = null } = {}) {
  const ref = reference || [...library.lib.values()][0].line;
  if (alphaRebuild) return composeAlphaRebuild(library, text, { ref, tracking, space, runs, pairKern, alphaRebuild, maxWidth });
  const gap = ref.gap + tracking, spaceW = space ?? ref.space ?? Math.round(ref.height * 0.32 + ref.gap);
  const pad = Math.ceil(ref.h), H = ref.h + 2 * pad, placed = [];
  const pgap = (ref.pgap ?? ref.gap) + tracking;
  const chs = [...text], runAt = runs ? officialRuns(library, chs) : [];
  let cursor = pad, prev = null; // prev: right profile of the previous glyph in composite coordinates
  for (let i = 0; i < chs.length; i++) {
    const ch = chs[i];
    if (ch === ' ') { cursor += spaceW - gap; prev = null; continue; }
    const run = runAt[i], r = run ? runChar(library, ch, run) : resolveChar(library, ch);
    const dy = ref.baseline - r.line.baseline + pad;
    const pk = pairKern && i > 0 && chs[i - 1] !== ' ' ? (pairKern[chs[i - 1] + ch] ?? 0) : 0;
    let dx = cursor - r.core.x0;
    // inside an official run every glyph keeps the source line's own offsets (same frame shift as the run's first glyph)
    if (run && !run.first) dx = placed.at(-1).dx;
    else if (prev) { let need = null; for (const [y, [x0]] of r.prof) { const R = prev.get(y + dy); if (R !== undefined) { const v = R + 1 + pgap + pk - x0; need = need === null ? v : Math.max(need, v); } } if (need !== null) dx = need; }
    placed.push({ r, dx, dy, ch });
    prev = new Map(); for (const [y, [, x1]] of r.prof) prev.set(y + dy, x1 + dx);
    cursor = r.core.x1 + dx + 1 + gap;
  }
  const W = cursor + pad, out = Buffer.alloc(W * H * 4);
  // pass 1: whole glyphs (outline/shadow) left to right; pass 2: cores again so no neighbour covers a fill
  const drawPiece = (pl, piece, coreOnly) => {
    const sp = piece.sprite || sprite(piece.line, [piece.pixels]);
    let rgba = sp.rgba;
    if (piece.mirror) { rgba = Buffer.alloc(sp.rgba.length); for (let j = 0; j < sp.h; j++) for (let i = 0; i < sp.w; i++) sp.rgba.copy(rgba, (j * sp.w + (sp.w - 1 - i)) * 4, (j * sp.w + i) * 4, (j * sp.w + i) * 4 + 4); }
    if (coreOnly) { rgba = Buffer.from(rgba); for (let i = 0; i < sp.w * sp.h; i++) if (piece.coreMask ? !piece.coreMask[i] : rgba[i * 4 + 3] < 250) rgba[i * 4 + 3] = 0; }
    const ox = piece.mirror ? Math.round(2 * piece.mirrorAxis - (sp.x0 + sp.w - 1)) : sp.x0;
    // piece.dx/dy map the piece's own line frame into the base glyph's line frame; pl.dx/dy place that frame
    over(out, W, H, ox + pl.dx + piece.dx, sp.y0 + pl.dy + piece.dy, rgba, sp.w, sp.h);
  };
  if (heal) trimForeignHalo(placed, library);
  for (const pl of placed) for (const piece of pl.r.pieces) drawPiece(pl, piece, false);
  // body box: ink of the letters without diacritics (vertical alignment must not be pushed by accents)
  const full = Buffer.from(out); out.fill(0);
  for (const pl of placed) for (const piece of pl.r.pieces) if (!piece.mark) drawPiece(pl, piece, false);
  const bodyBox = inkBox(out, W, H, 3); full.copy(out);
  for (const pl of placed) for (const piece of pl.r.pieces) drawPiece(pl, piece, true);
  const healed = heal ? healSeams(out, W, H, library) : 0;
  const chars = placed.map(pl => ({ ch: pl.ch, how: pl.r.how ?? 'synthetic-mark' }));
  return { rgba: out, w: W, h: H, baseline: ref.baseline + pad, inkBox: inkBox(out, W, H, 3), bodyBox, chars, ...(heal ? { healed } : {}) };
}

/** Official runs (opt-in): for each PT character, the longest stretch of consecutive characters (spaces included, at least two
 * letters) that follows the same sequence in one kept source line of the style. An accented PT letter matches its base letter
 * of the source (the official mark is added on top). Returns, per index, {line, gi, first} or undefined. */
function officialRuns(library, chs) {
  const out = [], seqs = library.lines.map(line => { let gi = 0; return { line, seq: [...line.text].map(c => c === ' ' ? { ch: ' ' } : { ch: c, gi: gi++ }) }; });
  const same = (pt, src) => pt === src || (pt.normalize('NFD').length === 2 && MARK_OF[pt.normalize('NFD')[1]] && pt.normalize('NFD')[0] === src);
  for (let i = 0; i < chs.length;) {
    if (chs[i] === ' ') { i++; continue; }
    let best = null;
    for (const { line, seq } of seqs) for (let p = 0; p < seq.length; p++) {
      if (seq[p].ch === ' ' || !same(chs[i], seq[p].ch)) continue;
      let n = 0; while (i + n < chs.length && p + n < seq.length && (chs[i + n] === ' ' ? seq[p + n].ch === ' ' : seq[p + n].ch !== ' ' && same(chs[i + n], seq[p + n].ch))) n++;
      while (n && chs[i + n - 1] === ' ') n--;
      const letters = chs.slice(i, i + n).filter(c => c !== ' ').length;
      if (letters >= 2 && (!best || letters > best.letters)) best = { line, seq, p, n, letters };
    }
    if (!best) { i++; continue; }
    for (let k = 0; k < best.n; k++) if (chs[i + k] !== ' ') out[i + k] = { line: best.line, gi: best.seq[best.p + k].gi, first: k === 0 };
    i += best.n;
  }
  return out;
}

/** A run member: the glyph instance of the run's source line (dot dropped and official mark added for an accented letter). */
function runChar(library, ch, run) {
  const g = run.line.glyphs[run.gi], nfd = ch.normalize('NFD'), accented = ch !== g.char;
  let parts = g.parts;
  if (accented && 'ij'.includes(g.char) && parts.length > 1) parts = [...parts].sort((a, b) => b.core.y1 - a.core.y1).slice(0, 1);
  const base = { pieces: [{ line: run.line, pixels: parts.flatMap(p => p.pixels), dx: 0, dy: 0, glyph: g }], core: accented ? boxOf(parts) : g.core, line: run.line,
    prof: accented ? profile(parts.flatMap(p => p.corePx), run.line.w) : g.prof, how: 'run' };
  if (!accented) return base;
  const r = resolveMark2(library, ch, base, MARK_OF[nfd[1]], nfd[0] === nfd[0].toUpperCase());
  return { ...r, how: 'run+' + r.how.split('+')[1] };
}

/** With heal: each glyph keeps only the halo pixels nearest to its OWN fill. Pixels that, in the source line, lie nearer to a
 * neighbour's fill (the merged halo between two letters, e.g. a d next to the dot of an i) are dropped unless that neighbour is
 * drawn beside it in the same frame (an official run); healSeams then gives the letter its own official halo there. */
function trimForeignHalo(placed, library) {
  const iso = halo(library);
  placed.forEach((pl, i) => {
    let a = i, b = i; const same = q => q && q.dx === pl.dx && q.dy === pl.dy;
    while (same(placed[a - 1])) a--; while (same(placed[b + 1])) b++;
    const pieces = pl.r.pieces.map(piece => {
      if (!piece.line || !piece.glyph || piece.dx || piece.dy) return piece;
      const L = piece.line, nf = nearestGlyphFill(L, iso), own = L.glyphs.indexOf(piece.glyph), mates = new Set([own]);
      for (let k = a; k <= b; k++) for (const p of placed[k].r.pieces) if (p.line === L && p.glyph && !p.dx && !p.dy) mates.add(L.glyphs.indexOf(p.glyph));
      const pixels = piece.pixels.filter(p => nf[p] === -1 || mates.has(nf[p]));
      return pixels.length === piece.pixels.length ? piece : { ...piece, pixels };
    });
    pl.r = { ...pl.r, pieces };
  });
}
/** Per pixel of a source line: index of the glyph that owns the nearest fill pixel within the halo reach (-1 when none; -2
 * when it is a fill of the surrounding art outside the line rectangle, i.e. a neighbouring line cut by the rectangle). */
function nearestGlyphFill(L, iso) {
  if (L._nf) return L._nf;
  const owner = new Int32Array(L.w * L.h).fill(-1);
  L.glyphs.forEach((g, gi) => { for (const p of g.parts) for (const q of p.pixels) owner[q] = gi; });
  const fill = fillMask(L.img, L.w, L.h, iso.isFill), r = Math.ceil(iso.reach) + 1, nf = new Int32Array(L.w * L.h).fill(-1);
  const A = L.art, [rx, ry] = L.rect, AH = A ? A.rgba.length / 4 / A.width : 0;
  const outsideFill = (X, Y) => { const gx = rx + X, gy = ry + Y; if (!A || gx < 0 || gy < 0 || gx >= A.width || gy >= AH) return false; const i = gy * A.width + gx; return A.rgba[i * 4 + 3] > 128 && iso.isFill(lum3(A.rgba, i)); };
  for (let y = 0; y < L.h; y++) for (let x = 0; x < L.w; x++) {
    let best = Infinity;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const X = x + dx, Y = y + dy, d = dx * dx + dy * dy; if (d >= best) continue;
      if (X < 0 || Y < 0 || X >= L.w || Y >= L.h) { if (outsideFill(X, Y)) { best = d; nf[y * L.w + x] = -2; } continue; }
      const q = Y * L.w + X; if (fill[q] && owner[q] >= 0) { best = d; nf[y * L.w + x] = owner[q]; }
    }
  }
  return (L._nf = nf);
}

/** Seam healing (opt-in): where glyph sprites meet, the outline/shadow halo of the official art was split between neighbours
 * of the SOURCE line, so a new neighbour can leave a notch, a slit or a straight cut. The halo is measured on the style's own
 * official lines as a function of the distance to the fill and of the direction (octant, so a drop shadow is kept), and every
 * pixel that is clearly thinner than that official halo gets it underneath (the composed pixel stays on top). Fill and outline
 * pixels are never changed; nothing is added farther from the letters than the official halo reaches. */
function healSeams(out, W, H, library) {
  const prof = halo(library);
  const fill = fillMask(out, W, H, prof.isFill), R = prof.reach, dist = nearestFill(fill, W, H, R);
  let n = 0;
  for (let i = 0; i < W * H; i++) {
    if (fill[i] || dist.d[i] > R) continue;
    const want = prof.at(dist.d[i], dist.o[i]); if (!want) continue;
    const a = out[i * 4 + 3]; if (want.a - a <= 40) continue;
    const sa = a / 255, ba = want.a / 255, oa = sa + ba * (1 - sa);
    for (let c = 0; c < 3; c++) out[i * 4 + c] = Math.round((out[i * 4 + c] * sa + want.c[c] * ba * (1 - sa)) / oa);
    out[i * 4 + 3] = Math.round(oa * 255); n++;
  }
  return n;
}
const lum3 = (img, i) => 0.299 * img[i * 4] + 0.587 * img[i * 4 + 1] + 0.114 * img[i * 4 + 2];
function fillMask(img, w, h, isFill) { const m = new Uint8Array(w * h); for (let i = 0; i < w * h; i++) m[i] = img[i * 4 + 3] > 128 && isFill(lum3(img, i)) ? 1 : 0; return m; }
/** Nearest fill pixel within radius R: Euclidean distance and octant of the direction fill → pixel. */
function nearestFill(fill, w, h, R) {
  const d = new Float32Array(w * h).fill(Infinity), o = new Uint8Array(w * h), r = Math.ceil(R);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; if (fill[i]) { d[i] = 0; continue; }
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= w || Y >= h || !fill[Y * w + X]) continue;
      const v = Math.hypot(dx, dy); if (v < d[i]) { d[i] = v; o[i] = (Math.round(Math.atan2(-dy, -dx) / (Math.PI / 4)) + 8) % 8; }
    }
  }
  return { d, o };
}
/** Official halo of the style: per (distance bin of 0.5 px, octant) the lower-quartile alpha and the median colour of the
 * non-fill pixels of the kept source lines (pixels near a line rectangle's edge are skipped: they may be cut). */
function halo(library) {
  if (library._halo) return library._halo;
  const lines = library.lines, st = lineStyle(lines[0]);
  const fillL = median([...Array(lines[0].h).keys()].map(y => st.fillAt(y)).map(c => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]));
  const olL = 0.299 * st.outline[0] + 0.587 * st.outline[1] + 0.114 * st.outline[2], T = (fillL + olL) / 2;
  const isFill = fillL >= olL ? v => v >= T : v => v <= T, R = st.ow + Math.max(st.sx, st.sy) + 3, bins = new Map();
  for (const line of lines) {
    const fill = fillMask(line.img, line.w, line.h, isFill), nf = nearestFill(fill, line.w, line.h, R), e = Math.ceil(R);
    for (let y = e; y < line.h - e; y++) for (let x = e; x < line.w - e; x++) {
      const i = y * line.w + x; if (fill[i] || nf.d[i] > R) continue;
      const k = `${Math.round(nf.d[i] * 2)}:${nf.o[i]}`; if (!bins.has(k)) bins.set(k, []);
      bins.get(k).push([line.img[i * 4], line.img[i * 4 + 1], line.img[i * 4 + 2], line.img[i * 4 + 3]]);
    }
  }
  const table = new Map();
  for (const [k, px] of bins) {
    if (px.length < 4) continue;
    const al = px.map(p => p[3]).sort((a, b) => a - b), opaque = px.filter(p => p[3] > 0);
    table.set(k, { a: al[Math.floor(al.length / 4)], c: [0, 1, 2].map(c => median(opaque.map(p => p[c]))) });
  }
  return (library._halo = { isFill, reach: R, at: (d, o) => table.get(`${Math.round(d * 2)}:${o}`) ?? null });
}

export function inkBox(rgba, w, h, thr = 0) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (rgba[(y * w + x) * 4 + 3] > thr) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  return x1 < 0 ? null : { x0, y0, x1, y1, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** Horizontal (and optional vertical) resampling with premultiplied alpha (box filter for shrink). */
export function scale(rgba, w, h, sx, sy = 1) {
  const W = Math.max(1, Math.round(w * sx)), H = Math.max(1, Math.round(h * sy)), out = Buffer.alloc(W * H * 4);
  for (let Y = 0; Y < H; Y++) for (let X = 0; X < W; X++) {
    const xa = X / sx, xb = (X + 1) / sx, ya = Y / sy, yb = (Y + 1) / sy;
    let acc = [0, 0, 0, 0], area = 0;
    for (let y = Math.floor(ya); y < Math.ceil(yb) && y < h; y++) for (let x = Math.floor(xa); x < Math.ceil(xb) && x < w; x++) {
      const wx = Math.min(x + 1, xb) - Math.max(x, xa), wy = Math.min(y + 1, yb) - Math.max(y, ya), a = wx * wy; if (a <= 0) continue;
      const o = (y * w + x) * 4, al = rgba[o + 3] / 255;
      acc[0] += rgba[o] * al * a; acc[1] += rgba[o + 1] * al * a; acc[2] += rgba[o + 2] * al * a; acc[3] += al * a; area += a;
    }
    const o = (Y * W + X) * 4, A = acc[3] / (area || 1);
    if (A > 0) { out[o] = Math.round(acc[0] / acc[3]); out[o + 1] = Math.round(acc[1] / acc[3]); out[o + 2] = Math.round(acc[2] / acc[3]); }
    out[o + 3] = Math.round(A * 255);
  }
  return { rgba: out, w: W, h: H };
}

export { over };

// ---------------- Fase 3S.1C.2 — opt-in un-eroded metrics & alpha-channel SDF reconstruction ----------------
const FLAT_BASE = new Set([...'EFHIKLMNPRTVWXYZbdfhiklmnrt']);
const ROUND_BASE = new Set([...'CGJOUQaceosu']);
const XH_CHARS = 'acemnorsuvwxz';

/** Opt-in (`trueMetrics: true`): recomputes each glyph's core box, baseline, x-height and row profile on its un-eroded ink
 *  coverage (alpha >= 115), so lines split with different erosion radii share an exact typographic baseline and size class. */
function applyTrueMetrics(seg, pgapOverride = null) {
  for (const g of seg.glyphs) {
    let x0 = seg.w, x1 = -1, y0 = seg.h, y1 = -1;
    const prof = new Map();
    for (const p of g.parts) for (const q of p.pixels) if (seg.img[q * 4 + 3] >= 115) {
      const x = q % seg.w, y = (q - x) / seg.w;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      const r = prof.get(y); if (!r) prof.set(y, [x, x]); else { r[0] = Math.min(r[0], x); r[1] = Math.max(r[1], x); }
    }
    if (x1 >= x0) { g.core = { x0, x1, y0, y1 }; g.prof = prof; }
    const colBots = [];
    for (let x = g.core.x0; x <= g.core.x1; x++) {
      let yb = -1;
      for (let y = g.core.y1; y >= g.core.y0; y--) if (seg.img[(y * seg.w + x) * 4 + 3] >= 160) { yb = y; break; }
      if (yb >= 0 && Math.abs(yb - g.core.y1) <= 1) colBots.push(yb + (yb + 1 < seg.h ? seg.img[((yb + 1) * seg.w + x) * 4 + 3] / 255 : 0));
    }
    colBots.sort((a, b) => b - a);
    g._subBot = colBots.length ? colBots[Math.min(colBots.length - 1, Math.floor(colBots.length * 0.25))] : g.core.y1;
  }
  const flatG = seg.glyphs.filter(g => FLAT_BASE.has(g.char));
  const bodyG = seg.glyphs.filter(g => !DESCENDERS.has(g.char) && !NOBASE.has(g.char));
  const xhG = seg.glyphs.filter(g => XH_CHARS.includes(g.char));
  const subBase = flatG.length ? median(flatG.map(g => g._subBot)) : median(bodyG.map(g => g._subBot - (ROUND_BASE.has(g.char) ? 0.30 : 0)));
  seg.baseline = Math.round(subBase);
  seg.height = xhG.length ? median(xhG.map(g => g.core.y1 - g.core.y0)) : median(bodyG.map(g => g.core.y1 - g.core.y0));
  seg.erode = 0;
  const pgaps = [], gaps = []; let ci = 0;
  for (let i = 0; i < [...seg.text].length; i++) {
    if (seg.text[i] === ' ') continue;
    if (ci + 1 < seg.glyphs.length && seg.text[i + 1] !== ' ') {
      gaps.push(seg.glyphs[ci + 1].core.x0 - seg.glyphs[ci].core.x1);
      const d = profileGap(seg.glyphs[ci].prof, seg.glyphs[ci + 1].prof, 0);
      if (d !== null) pgaps.push(d);
    }
    ci++;
  }
  if (gaps.length) seg.gap = median(gaps);
  seg.pgap = pgapOverride !== null && pgapOverride !== undefined ? pgapOverride : (pgaps.length ? median(pgaps) : seg.pgap);
  return seg;
}

/** Subpixel Euclidean signed distance field from an anti-aliased inner coverage buffer cov[W*H] in [0..1]. */
function subpixelSdf(cov, W, H, maxDist = 10) {
  const pts = [];
  const hasIn = (x, y) => { for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const nx = x + dx, ny = y + dy; if (nx >= 0 && ny >= 0 && nx < W && ny < H && cov[ny * W + nx] >= 0.5) return true; } return false; };
  const hasOut = (x, y) => { for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= W || ny >= H || cov[ny * W + nx] < 0.5) return true; } return false; };
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x, c = cov[i];
    if (c > 0.04 && c < 0.96 && hasIn(x, y) && hasOut(x, y)) {
      const gx = (cov[i - W + 1] + 2 * cov[i + 1] + cov[i + W + 1]) - (cov[i - W - 1] + 2 * cov[i - 1] + cov[i + W - 1]);
      const gy = (cov[i + W - 1] + 2 * cov[i + W] + cov[i + W + 1]) - (cov[i - W - 1] + 2 * cov[i - W] + cov[i - W + 1]);
      const gm = Math.hypot(gx, gy), shift = Math.max(-0.6, Math.min(0.6, 0.5 - c));
      pts.push(gm > 1e-3 ? [x + (gx / gm) * shift, y + (gy / gm) * shift] : [x, y]);
    } else if (c >= 0.96) {
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (cov[(y + dy) * W + (x + dx)] <= 0.04) pts.push([x + dx * 0.5, y + dy * 0.5]);
    }
  }
  const R = Math.ceil(maxDist) + 1, minD2 = new Float32Array(W * H).fill(maxDist * maxDist);
  for (const [cx, cy] of pts) {
    const x0 = Math.max(0, Math.floor(cx - R)), x1 = Math.min(W - 1, Math.ceil(cx + R));
    const y0 = Math.max(0, Math.floor(cy - R)), y1 = Math.min(H - 1, Math.ceil(cy + R));
    for (let y = y0; y <= y1; y++) { const dy2 = (y - cy) * (y - cy); for (let x = x0; x <= x1; x++) { const d2 = (x - cx) * (x - cx) + dy2; if (d2 < minD2[y * W + x]) minD2[y * W + x] = d2; } }
  }
  const sdf = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) { const d = Math.sqrt(minD2[i]); sdf[i] = cov[i] >= 0.5 ? -d : d; }
  return sdf;
}

function cleanFillGradient(line) {
  if (line._cleanFill) return line._cleanFill;
  const { w, h, img } = line, raw = new Array(h).fill(null), core = new Uint8Array(w * h), inner = new Uint8Array(w * h);
  for (const g of line.glyphs) for (const p of g.parts) for (const q of p.corePx) core[q] = 1;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; if (core[i] && core[i - 1] && core[i + 1] && core[i - w] && core[i + w]) inner[i] = 1; }
  for (let y = 0; y < h; y++) {
    const rI = [], gI = [], bI = [], rC = [], gC = [], bC = [];
    for (let x = 0; x < w; x++) { const i = y * w + x; if (inner[i]) { rI.push(img[i * 4]); gI.push(img[i * 4 + 1]); bI.push(img[i * 4 + 2]); } if (core[i]) { rC.push(img[i * 4]); gC.push(img[i * 4 + 1]); bC.push(img[i * 4 + 2]); } }
    if (rI.length >= 2) raw[y] = [median(rI), median(gI), median(bI)];
    // only fully interior pixels: the core fallback at the bottom serifs mixes in the outline colour (descenders came out tinted)
  }
  // a neutral fill (chrome/grey gradient) keeps only neutral rows: the last serif rows still carry the outline's tint
  const chroma = c => Math.max(...c) - Math.min(...c), rows = raw.filter(Boolean);
  if (rows.length && median(rows.map(chroma)) <= 6) for (let y = 0; y < h; y++) if (raw[y] && chroma(raw[y]) > 8) raw[y] = null;
  const filled = new Array(h);
  for (let y = 0; y < h; y++) {
    if (raw[y]) { filled[y] = raw[y]; continue; }
    for (let d = 1; d < h; d++) { if (raw[y - d]) { filled[y] = raw[y - d]; break; } if (raw[y + d]) { filled[y] = raw[y + d]; break; } }
    if (!filled[y]) filled[y] = [250, 250, 248];
  }
  const smooth = new Array(h), weights = [1, 2, 3, 2, 1];
  for (let y = 0; y < h; y++) {
    let sr = 0, sg = 0, sb = 0, sw = 0;
    for (let d = -2; d <= 2; d++) { const yy = Math.max(0, Math.min(h - 1, y + d)), wt = weights[d + 2]; sr += filled[yy][0] * wt; sg += filled[yy][1] * wt; sb += filled[yy][2] * wt; sw += wt; }
    smooth[y] = [Math.round(sr / sw), Math.round(sg / sw), Math.round(sb / sw)];
  }
  return (line._cleanFill = y => smooth[Math.max(0, Math.min(h - 1, Math.round(y)))]);
}

function measureStyledLayer(line) {
  const st = lineStyle(line), { w, h, img } = line, core = new Uint8Array(w * h);
  for (const g of line.glyphs) for (const p of g.parts) for (const q of p.corePx) core[q] = 1;
  const olR = [], olG = [], olB = [], shR = [], shG = [], shB = [], shA = [];
  for (let y = 2; y < h - 4; y++) for (let x = 2; x < w - 6; x++) {
    const i = y * w + x;
    if (!core[i] && (core[i - 1] || core[i + 1] || core[i - w] || core[i + w])) {
      // Sample 2 px outside core for pure outline colour
      for (const [dx, dy] of [[-2, 0], [2, 0], [0, -2], [0, 2]]) {
        const q = (y + dy) * w + (x + dx);
        if (q >= 0 && q < w * h && !core[q] && img[q * 4 + 3] >= 245) { olR.push(img[q * 4]); olG.push(img[q * 4 + 1]); olB.push(img[q * 4 + 2]); }
      }
    }
    if (core[i] && !core[i + 1]) {
      // Sample shadow to the bottom-right outside the outline
      const q = (y + 2) * w + Math.min(w - 1, x + st.ow + 2);
      if (!core[q] && img[q * 4 + 3] >= 35 && img[q * 4 + 3] <= 245) { shR.push(img[q * 4]); shG.push(img[q * 4 + 1]); shB.push(img[q * 4 + 2]); shA.push(img[q * 4 + 3]); }
    }
  }
  const outlineRgb = olR.length ? [median(olR), median(olG), median(olB)] : st.outline.slice(0, 3);
  shA.sort((a, b) => a - b);
  const shadowRgb = shR.length ? [median(shR), median(shG), median(shB)] : st.shadow.slice(0, 3);
  const shadowAlpha = shA.length ? shA[Math.floor(shA.length * 0.7)] : st.shadow[3];
  return { outlineRgb, shadowRgb, shadowAlpha, stem: st.stem, xh: st.xh };
}

function extractFillLineClean(line, outlineRgb, fillAtFn) {
  const { w, h, img } = line, cov = new Float32Array(w * h), nearCore = new Uint8Array(w * h);
  for (const g of line.glyphs) for (const p of g.parts) for (const q of p.corePx) {
    const cx = q % w, cy = (q - cx) / w;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const nx = cx + dx, ny = cy + dy; if (nx >= 0 && ny >= 0 && nx < w && ny < h) nearCore[ny * w + nx] = 1; }
  }
  const sat = c => Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]), oc = sat(outlineRgb), fc = sat(fillAtFn(Math.round(h / 2)));
  for (let y = 0; y < h; y++) {
    const f = fillAtFn(y), vr = f[0] - outlineRgb[0], vg = f[1] - outlineRgb[1], vb = f[2] - outlineRgb[2], vv = vr * vr + vg * vg + vb * vb || 1;
    for (let x = 0; x < w; x++) {
      const i = y * w + x; if (!nearCore[i] || img[i * 4 + 3] < 240) continue;
      const o = i * 4;
      let t = ((img[o] - outlineRgb[0]) * vr + (img[o + 1] - outlineRgb[1]) * vg + (img[o + 2] - outlineRgb[2]) * vb) / vv;
      // saturated outline around a neutral fill (the blue selected style): the pixel's own saturation measures how much
      // outline it holds, whatever the brightness of the fill gradient at that row (descenders came out tinted)
      if (oc > 60 && fc <= 12) t = Math.max(t, 1 - (Math.max(img[o], img[o + 1], img[o + 2]) - Math.min(img[o], img[o + 1], img[o + 2])) / oc);
      cov[i] = t <= 0.03 ? 0 : t >= 0.97 ? 1 : t;
    }
  }
  return cov;
}

function rasterSamplesCov(cov, W, H, samples, bx0, bx1, by0, by1) {
  for (let y = Math.max(0, by0); y <= Math.min(H - 1, by1); y++) for (let x = Math.max(0, bx0); x <= Math.min(W - 1, bx1); x++) {
    let hit = 0;
    for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) {
      const px = x - 0.375 + sx * 0.25, py = y - 0.375 + sy * 0.25;
      for (let k = 0; k < samples.length; k++) { const dx = px - samples[k][0], dy = py - samples[k][1]; if (dx * dx + dy * dy <= samples[k][2] * samples[k][2]) { hit++; break; } }
    }
    if (hit > 0) cov[y * W + x] = Math.max(cov[y * W + x], hit / 16);
  }
}

function drawSerifCedillaCov(cov, W, H, bc, stem, xh) {
  let botY = bc.y1; const cx = (bc.x0 + bc.x1) / 2;
  for (let y = Math.min(H - 1, Math.ceil(bc.y1 + 3)); y >= bc.y0; y--) {
    let hit = false; for (let x = Math.floor(cx - 4); x <= Math.ceil(cx + 4); x++) if (x >= 0 && x < W && cov[y * W + x] > 0.5) { hit = true; break; }
    if (hit) { botY = y; break; }
  }
  const x0 = cx - xh * 0.01;
  const seg1 = [[x0, botY - stem * 0.25], [x0 - xh * 0.012, botY - stem * 0.04], [x0 - xh * 0.030, botY + xh * 0.045], [x0 - xh * 0.042, botY + xh * 0.105]];
  const seg2 = [[x0 - xh * 0.042, botY + xh * 0.105], [x0 + xh * 0.195, botY + xh * 0.125], [x0 + xh * 0.205, botY + xh * 0.385], [x0 - xh * 0.145, botY + xh * 0.390]];
  const bez = (P, t) => { const u = 1 - t; return [u * u * u * P[0][0] + 3 * u * u * t * P[1][0] + 3 * u * t * t * P[2][0] + t * t * t * P[3][0], u * u * u * P[0][1] + 3 * u * u * t * P[1][1] + 3 * u * t * t * P[2][1] + t * t * t * P[3][1]]; };
  const samples = [];
  for (let k = 0; k <= 24; k++) { const t = k / 24, [px, py] = bez(seg1, t); samples.push([px, py, (stem * 0.135) * (t < 0.35 ? 1 + (0.35 - t) * 0.9 : 1)]); }
  for (let k = 0; k <= 48; k++) { const t = k / 48, [px, py] = bez(seg2, t), bell = Math.sin(Math.PI * Math.pow(t, 0.86)); samples.push([px, py, stem * (0.070 + 0.065 * (1 - t) + 0.185 * bell)]); }
  rasterSamplesCov(cov, W, H, samples, Math.floor(cx - xh * 0.5), Math.ceil(cx + xh * 0.5), Math.floor(botY - stem), Math.ceil(botY + xh * 0.55));
}

function drawSerifTildeCov(cov, W, H, bc, stem, xh, gapY) {
  let topY = bc.y0; const cx = (bc.x0 + bc.x1) / 2;
  for (let y = Math.max(0, Math.floor(bc.y0 - 2)); y <= bc.y1; y++) {
    let hit = false; for (let x = Math.floor(cx - 5); x <= Math.ceil(cx + 5); x++) if (x >= 0 && x < W && cov[y * W + x] > 0.5) { hit = true; break; }
    if (hit) { topY = y; break; }
  }
  const tw = Math.max(xh * 0.62, (bc.x1 - bc.x0) * 0.68), amp = xh * 0.082, yc = topY - gapY - stem * 0.28 - amp * 0.5, samples = [];
  for (let k = 0; k <= 40; k++) { const u = k / 40; samples.push([cx - tw / 2 + u * tw, yc - amp * Math.sin(u * 2 * Math.PI) * 0.92 - (u - 0.5) * amp * 0.45, stem * (0.155 + 0.125 * Math.sin(u * Math.PI))]); }
  rasterSamplesCov(cov, W, H, samples, Math.floor(cx - tw * 0.7), Math.ceil(cx + tw * 0.7), Math.floor(yc - amp * 2 - stem), Math.ceil(yc + amp * 2 + stem));
}

function renderStyledFromCov(cov, W, H, { fillAt, outlineRgb, strokeW, shadow = null, bleedRgb = null }) {
  const maxD = strokeW + (shadow ? Math.hypot(shadow.sx, shadow.sy) + 4 : 3);
  const sdf = subpixelSdf(cov, W, H, maxD), out = Buffer.alloc(W * H * 4), bleed = bleedRgb || (shadow ? shadow.rgb : outlineRgb);
  let shAlpha = null;
  if (shadow) {
    const sil = new Float32Array(W * H), tmp = new Float32Array(W * H), blurred = new Float32Array(W * H), k = [0.22, 0.56, 0.22];
    for (let i = 0; i < W * H; i++) sil[i] = Math.max(0, Math.min(1, strokeW + 0.5 - sdf[i]));
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let s = 0; for (let d = -1; d <= 1; d++) s += sil[y * W + Math.max(0, Math.min(W - 1, x + d))] * k[d + 1]; tmp[y * W + x] = s; }
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let s = 0; for (let d = -1; d <= 1; d++) s += tmp[Math.max(0, Math.min(H - 1, y + d)) * W + x] * k[d + 1]; blurred[y * W + x] = s; }
    shAlpha = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const sx = x - shadow.sx, sy = y - shadow.sy, x0 = Math.floor(sx), y0 = Math.floor(sy), fx = sx - x0, fy = sy - y0;
      if (x0 < 0 || y0 < 0 || x0 + 1 >= W || y0 + 1 >= H) continue;
      shAlpha[y * W + x] = ((1 - fy) * ((1 - fx) * blurred[y0 * W + x0] + fx * blurred[y0 * W + x0 + 1]) + fy * ((1 - fx) * blurred[(y0 + 1) * W + x0] + fx * blurred[(y0 + 1) * W + x0 + 1])) * (shadow.alpha / 255);
    }
  }
  for (let y = 0; y < H; y++) {
    const fill = fillAt(y);
    for (let x = 0; x < W; x++) {
      const i = y * W + x, o = i * 4, strokeA = Math.max(0, Math.min(1, strokeW + 0.5 - sdf[i])), fillA = cov[i];
      const fgR = outlineRgb[0] * (1 - fillA) + fill[0] * fillA, fgG = outlineRgb[1] * (1 - fillA) + fill[1] * fillA, fgB = outlineRgb[2] * (1 - fillA) + fill[2] * fillA;
      let a = strokeA, r = fgR, g = fgG, b = fgB;
      if (shAlpha && shAlpha[i] > 0) {
        const sa = shAlpha[i], oa = strokeA + sa * (1 - strokeA);
        if (oa > 0) { r = (fgR * strokeA + shadow.rgb[0] * sa * (1 - strokeA)) / oa; g = (fgG * strokeA + shadow.rgb[1] * sa * (1 - strokeA)) / oa; b = (fgB * strokeA + shadow.rgb[2] * sa * (1 - strokeA)) / oa; a = oa; }
      }
      if (a <= 2 / 255) { out[o] = bleed[0]; out[o + 1] = bleed[1]; out[o + 2] = bleed[2]; out[o + 3] = 0; }
      else { out[o] = Math.round(r); out[o + 1] = Math.round(g); out[o + 2] = Math.round(b); out[o + 3] = Math.round(a * 255); }
    }
  }
  return out;
}

/** Opt-in alpha-channel reconstruction (`alphaRebuild`): composes pure inner glyph coverage [0..1] (fusing diacritics directly
 *  into the glyph mask) and reconstructs a unified subpixel-antialiased stroke (+ optional soft drop-shadow and bleed colour). */
function composeAlphaRebuild(library, text, { ref, tracking = 0, space = null, runs = false, pairKern = null, alphaRebuild, maxWidth = null }) {
  if (alphaRebuild.mode === 'stroked') return composeStrokedRebuild(library, text, { ref, tracking, alphaRebuild, maxWidth });
  const meas = measureStyledLayer(ref), fillFn = cleanFillGradient(ref);
  const outlineRgb = alphaRebuild.outlineRgb ?? meas.outlineRgb;
  const strokeW = alphaRebuild.strokeW ?? 3.1;
  const shadow = alphaRebuild.shadow === false ? null : {
    rgb: alphaRebuild.shadowRgb ?? meas.shadowRgb,
    alpha: alphaRebuild.shadowAlpha ?? Math.max(185, Math.min(220, meas.shadowAlpha || 195)),
    sx: alphaRebuild.sx ?? 2.2,
    sy: alphaRebuild.sy ?? 2.6,
  };
  const covCache = new Map();
  const covOf = line => {
    if (!covCache.has(line)) covCache.set(line, extractFillLineClean(line, measureStyledLayer(line).outlineRgb, cleanFillGradient(line)));
    return covCache.get(line);
  };
  const profOf = (line, pixels) => {
    const lc = covOf(line), m = new Map();
    for (const q of pixels) if (lc[q] >= 0.45) { const x = q % line.w, y = (q - x) / line.w, r = m.get(y); if (!r) m.set(y, [x, x]); else { r[0] = Math.min(r[0], x); r[1] = Math.max(r[1], x); } }
    return m;
  };
  // Measure native fill-to-fill pgap on ref
  const refPgap = (() => {
    const gs = []; let ci = 0;
    const ps = ref.glyphs.map(g => profOf(ref, g.parts.flatMap(p => p.pixels)));
    for (let i = 0; i < [...ref.text].length; i++) {
      if (ref.text[i] === ' ') continue;
      if (ci + 1 < ps.length && ref.text[i + 1] !== ' ') { const d = profileGap(ps[ci], ps[ci + 1], 0); if (d !== null) gs.push(d); }
      ci++;
    }
    return gs.length ? median(gs) : (ref.pgap ?? ref.gap);
  })();
  const gap = ref.gap + tracking, pgap = (alphaRebuild.pgap ?? refPgap) + tracking;
  const spaceW = space ?? ref.space ?? Math.round(ref.height * 0.34 + ref.gap);
  const pad = Math.ceil(ref.h), H = ref.h + 2 * pad, chs = [...text], runAt = runs ? officialRuns(library, chs) : [], placed = [];
  let cursor = pad, prev = null;
  for (let i = 0; i < chs.length; i++) {
    const ch = chs[i];
    if (ch === ' ') { cursor += spaceW - gap; prev = null; continue; }
    const run = runAt[i], nfd = ch.normalize('NFD'), hasMark = nfd.length === 2 && MARK_OF[nfd[1]];
    let line, parts, how;
    if (run) {
      const g = run.line.glyphs[run.gi]; line = run.line; parts = g.parts;
      if (hasMark && ch !== g.char && 'ij'.includes(g.char) && parts.length > 1) parts = [...parts].sort((a, b) => b.core.y1 - a.core.y1).slice(0, 1);
      how = ch !== g.char ? `run+${MARK_OF[nfd[1]]}:fused` : 'run';
    } else {
      const whole = library.lib.get(ch);
      if (whole) { line = whole.line; parts = whole.g.parts; how = 'own'; }
      else {
        check(hasMark, `glyph "${ch}" not available in the sources`);
        const base = library.lib.get(nfd[0]); check(base, `base glyph "${nfd[0]}" not available for "${ch}"`);
        line = base.line; parts = base.g.parts;
        if ('ij'.includes(nfd[0]) && parts.length > 1) parts = [...parts].sort((a, b) => b.core.y1 - a.core.y1).slice(0, 1);
        how = `own+${MARK_OF[nfd[1]]}:fused`;
      }
    }
    const pixels = parts.flatMap(p => p.pixels), core = boxOf(parts), prof = profOf(line, pixels);
    const dy = ref.baseline - line.baseline + pad;
    const pk = pairKern && i > 0 && chs[i - 1] !== ' ' ? (pairKern[chs[i - 1] + ch] ?? 0) : 0;
    let dx = cursor - core.x0;
    if (run && !run.first) dx = placed.at(-1).dx;
    else if (prev) { let need = null; for (const [y, [x0]] of prof) { const R = prev.get(y + dy); if (R !== undefined) { const v = R + 1 + pgap + pk - x0; need = need === null ? v : Math.max(need, v); } } if (need !== null) dx = need; }
    placed.push({ ch, line, pixels, core, dx, dy, how, synthMark: hasMark && (!run || ch !== run.line.glyphs[run.gi].char) && !library.lib.has(ch) ? MARK_OF[nfd[1]] : null });
    prev = new Map(); for (const [y, [, x1]] of prof) prev.set(y + dy, x1 + dx);
    cursor = core.x1 + dx + 1 + gap;
  }
  const W = cursor + pad, cov = new Float32Array(W * H);
  for (const pl of placed) {
    const lc = covOf(pl.line);
    for (const q of pl.pixels) {
      const x = q % pl.line.w, y = (q - x) / pl.line.w, tx = x + pl.dx, ty = y + pl.dy;
      if (tx >= 0 && tx < W && ty >= 0 && ty < H && lc[q] > cov[ty * W + tx]) cov[ty * W + tx] = lc[q];
    }
  }
  const covBody = Float32Array.from(cov);
  for (const pl of placed) if (pl.synthMark) {
    const bc = { x0: pl.core.x0 + pl.dx, x1: pl.core.x1 + pl.dx, y0: pl.core.y0 + pl.dy, y1: pl.core.y1 + pl.dy };
    if (pl.synthMark === 'cedilla') drawSerifCedillaCov(cov, W, H, bc, meas.stem, meas.xh);
    else if (pl.synthMark === 'tilde') drawSerifTildeCov(cov, W, H, bc, meas.stem, meas.xh, Math.max(4, styleGap(library, ref)));
    else {
      // Official mark (e.g. acute) projected into coverage space
      const upper = pl.ch.normalize('NFD')[0] === pl.ch.normalize('NFD')[0].toUpperCase();
      const m = library.marks.get(`${pl.synthMark}:${upper ? 'upper' : 'lower'}`) || library.marks.get(`${pl.synthMark}:${upper ? 'lower' : 'upper'}`);
      check(m, `no ${pl.synthMark} mark available for "${pl.ch}"`);
      const mc = covOf(m.line), cx = (m.bodyCore.x0 + m.bodyCore.x1) / 2, mcx = (m.mark.core.x0 + m.mark.core.x1) / 2;
      const gapY = m.bodyCore.y0 - m.mark.core.y1, mdx = Math.round((bc.x0 + bc.x1) / 2 + (mcx - cx) - mcx), mdy = Math.round(bc.y0 - gapY - m.mark.core.y1);
      for (const q of m.mark.pixels) { const x = q % m.line.w, y = (q - x) / m.line.w, tx = x + mdx, ty = y + mdy; if (tx >= 0 && tx < W && ty >= 0 && ty < H && mc[q] > cov[ty * W + tx]) cov[ty * W + tx] = mc[q]; }
    }
  }
  const out = renderStyledFromCov(cov, W, H, { fillAt: y => fillFn(y - pad), outlineRgb, strokeW, shadow });
  const outBody = renderStyledFromCov(covBody, W, H, { fillAt: y => fillFn(y - pad), outlineRgb, strokeW, shadow });
  const bleedRgb = shadow ? shadow.rgb : outlineRgb;
  return { rgba: out, w: W, h: H, baseline: ref.baseline + pad, inkBox: inkBox(out, W, H, 3), bodyBox: inkBox(outBody, W, H, 3), chars: placed.map(p => ({ ch: p.ch, how: p.how })), bleedRgb };
}

/** Stroked badge reconstruction (`alphaRebuild: { mode: 'stroked' }`): extracts pure inner fill coverage per glyph, harmonizes
 *  glyph proportions across the style's lines, condenses horizontally in coverage space if needed, and applies a unified stroke. */
function composeStrokedRebuild(library, text, { ref, tracking = 0, alphaRebuild, maxWidth = null }) {
  // Measure fillRgb (corePx median) and strokeRgb (opaque non-core ring 2 px outside corePx) directly on ref
  const coreSet = new Uint8Array(ref.w * ref.h);
  for (const g of ref.glyphs) for (const p of g.parts) for (const q of p.corePx) coreSet[q] = 1;
  const fR = [], fG = [], fB = [], sR = [], sG = [], sB = [];
  for (let y = 2; y < ref.h - 2; y++) for (let x = 2; x < ref.w - 2; x++) {
    const i = y * ref.w + x;
    if (coreSet[i]) { fR.push(ref.img[i * 4]); fG.push(ref.img[i * 4 + 1]); fB.push(ref.img[i * 4 + 2]); }
    else if ((coreSet[i - 2] || coreSet[i + 2] || coreSet[i - 2 * ref.w] || coreSet[i + 2 * ref.w]) && !coreSet[i - 1] && !coreSet[i + 1] && ref.img[i * 4 + 3] >= 245) {
      sR.push(ref.img[i * 4]); sG.push(ref.img[i * 4 + 1]); sB.push(ref.img[i * 4 + 2]);
    }
  }
  const fillRgb = alphaRebuild.fillRgb ?? [median(fR), median(fG), median(fB)];
  const strokeRgb = alphaRebuild.strokeRgb ?? [median(sR), median(sG), median(sB)];
  const strokeW = alphaRebuild.strokeW ?? 3.35;
  const vr = fillRgb[0] - strokeRgb[0], vg = fillRgb[1] - strokeRgb[1], vb = fillRgb[2] - strokeRgb[2], vv = vr * vr + vg * vg + vb * vb || 1;
  const extractGlyph = (line, g, dropTop = false) => {
    let parts = g.parts;
    if (dropTop && parts.length > 1) parts = [...parts].sort((a, b) => b.core.y1 - a.core.y1).slice(0, 1);
    const near = new Uint8Array(line.w * line.h);
    for (const p of parts) for (const q of p.corePx) {
      const cx = q % line.w, cy = (q - cx) / line.w;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const nx = cx + dx, ny = cy + dy; if (nx >= 0 && ny >= 0 && nx < line.w && ny < line.h) near[ny * line.w + nx] = 1; }
    }
    let x0 = line.w, x1 = -1, y0 = line.h, y1 = -1;
    const cFull = new Float32Array(line.w * line.h);
    for (let i = 0; i < line.w * line.h; i++) {
      if (!near[i] || line.img[i * 4 + 3] < 200) continue;
      const t = ((line.img[i * 4] - strokeRgb[0]) * vr + (line.img[i * 4 + 1] - strokeRgb[1]) * vg + (line.img[i * 4 + 2] - strokeRgb[2]) * vb) / vv;
      if (t > 0.04) { cFull[i] = Math.min(1, t); const x = i % line.w, y = (i - x) / line.w; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    }
    const gw = x1 - x0 + 1, gh = y1 - y0 + 1, rgba = Buffer.alloc(gw * gh * 4);
    for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) rgba[(j * gw + i) * 4 + 3] = Math.round(cFull[(y0 + j) * line.w + (x0 + i)] * 255);
    return { rgba, w: gw, h: gh, x0, y0, y1 };
  };
  // Collect all lines (kept + donors) so condensed 9-letter glyphs like Sconfitto's 'o'/'t' are available directly without restyle
  const allLines = [...library.lines, ...library.donors.flatMap(d => d.lines || [])];
  const findChar = ch => {
    // Prefer condensed line when multiple lines have `ch` (keeps 9-letter proportions crisp)
    const cands = [];
    for (const l of allLines) for (const g of l.glyphs) {
      if (g.char === ch) cands.push({ l, g, drop: false, how: 'own' });
      else { const nfd = g.char.normalize('NFD'); if (nfd.length === 2 && nfd[0] === ch && MARK_OF[nfd[1]] && g.parts.length >= 2) cands.push({ l, g, drop: true, how: 'unaccented' }); }
    }
    check(cands.length, `glyph "${ch}" not available in stroked sources`);
    cands.sort((a, b) => (a.drop !== b.drop ? (a.drop ? 1 : -1) : (a.g.core.x1 - a.g.core.x0) - (b.g.core.x1 - b.g.core.x0)));
    const pick = cands[0];
    return { ...extractGlyph(pick.l, pick.g, pick.drop), ch, how: pick.how };
  };
  // Measure target cap height and target bowl width across allLines for optional harmonization
  const capHs = [], bowlWs = [];
  for (const l of allLines) for (const g of l.glyphs) {
    if (g.char >= 'A' && g.char <= 'Z' && g.parts.length === 1) capHs.push(extractGlyph(l, g).h);
    if ('oadec'.includes(g.char)) bowlWs.push(extractGlyph(l, g).w);
  }
  const targetCapH = capHs.length ? Math.max(...capHs) : null;
  bowlWs.sort((a, b) => a - b);
  const targetBowlW = bowlWs.length ? bowlWs[Math.floor(bowlWs.length * 0.35)] : null;
  const scaleCov = (g, sx, sy) => {
    if (Math.abs(sx - 1) < 0.02 && Math.abs(sy - 1) < 0.02) return g;
    const s = scale(g.rgba, g.w, g.h, sx, sy);
    return { ...g, rgba: s.rgba, w: s.w, h: s.h };
  };
  const seq = [...text].map(ch => {
    let g = findChar(ch);
    if (alphaRebuild.harmonize) {
      const sy = ch >= 'A' && ch <= 'Z' && targetCapH && g.h < targetCapH ? targetCapH / g.h : 1;
      const sx = 'eado'.includes(ch) && targetBowlW && g.w > targetBowlW + 1 ? targetBowlW / g.w : 1;
      g = scaleCov(g, sx, sy);
    }
    return g;
  });
  const baseRow = Math.ceil(ref.h) + 8, H = baseRow + Math.ceil(ref.h);
  const prof = g => {
    const m = new Map();
    for (let j = 0; j < g.h; j++) for (let i = 0; i < g.w; i++) if (g.rgba[(j * g.w + i) * 4 + 3] >= 115) {
      const Y = baseRow - (g.h - 1 - j), r = m.get(Y);
      if (!r) m.set(Y, [i, i]); else { r[0] = Math.min(r[0], i); r[1] = Math.max(r[1], i); }
    }
    return m;
  };
  const pgap = (alphaRebuild.pgap ?? 2) + tracking, padX = Math.ceil(strokeW) + 6, xs = [padX];
  let prev = new Map();
  for (const [y, [a, b]] of prof(seq[0])) prev.set(y, [a + padX, b + padX]);
  for (let k = 1; k < seq.length; k++) {
    const pr = prof(seq[k]); let dx = -Infinity;
    for (const [y, [x0]] of pr) for (const dy of [-1, 0, 1]) { const R = prev.get(y + dy); if (R) dx = Math.max(dx, R[1] + 1 + pgap - x0); }
    if (dx === -Infinity) dx = xs.at(-1) + seq[k - 1].w + pgap;
    xs.push(dx); prev = new Map();
    for (const [y, [a, b]] of pr) prev.set(y, [a + dx, b + dx]);
  }
  const totalFillW = xs.at(-1) + seq.at(-1).w - xs[0];
  const wantFillW = maxWidth ? maxWidth - Math.ceil(strokeW * 2) - 2 : totalFillW;
  const condX = totalFillW > wantFillW ? wantFillW / totalFillW : 1;
  const W0 = xs.at(-1) + seq.at(-1).w + padX;
  let fullRgba = Buffer.alloc(W0 * H * 4);
  seq.forEach((g, k) => over(fullRgba, W0, H, Math.round(xs[k]), baseRow - (g.h - 1), g.rgba, g.w, g.h));
  let CW = W0;
  if (condX < 1) { const s = scale(fullRgba, W0, H, condX, 1); fullRgba = s.rgba; CW = s.w; }
  const cov = new Float32Array(CW * H);
  for (let i = 0; i < CW * H; i++) cov[i] = fullRgba[i * 4 + 3] / 255;
  const out = renderStyledFromCov(cov, CW, H, { fillAt: () => fillRgb, outlineRgb: strokeRgb, strokeW, bleedRgb: strokeRgb });
  const ib = inkBox(out, CW, H, 3);
  return { rgba: out, w: CW, h: H, baseline: baseRow, inkBox: ib, bodyBox: ib, chars: seq.map(g => ({ ch: g.ch, how: g.how })), bleedRgb: strokeRgb, preCondenseX: condX };
}
