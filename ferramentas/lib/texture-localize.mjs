/** Applies graphic localization ops to one decoded BC7 texture (Fase 3S). Generic engine; the ops (texts, rectangles) come
 * from specs under work/3s/specs, outside Git.
 * Op kinds:
 *  - compose: clears the English sprite inside `rect` (border must be transparent) and draws `pt` composed from glyphs of
 *    the official art (lib/glyph-compose.mjs). Width limit = widest ink of the same sprite among the official languages
 *    (`area`, default `rect`), never less than the English one; wider compositions are condensed horizontally down to
 *    `minScale` (default 0.8) and the factor is reported.
 *  - copy: copies whole BC7 blocks of `rect` from another official language (hp10-package copyTextureBlocks semantics).
 *  - recolor-free text on an opaque background is handled by `background: 'columns'` (each cleared column is refilled with
 *    a column of the same background taken from `bgFrom` x positions) — used for bars and pills.
 * Only the 4x4 blocks touched by an op are re-encoded; every other block keeps its original bytes.
 * Engine 2 (Fase 3S.1A; spec field `engine: 2`, default 1 = exactly the 3S behaviour, so the installed 3S stays reproducible):
 *  - a touched block whose pixels did not change keeps its original bytes (no needless BC7 re-encode of icons/neighbours);
 *  - source lines of automatic styles cover the whole connected sprite, never a sprite clipped by the op rectangle;
 *  - glyph libraries harvest resized official marks and borrow donor marks (lib/glyph-compose.mjs);
 *  - single-line labels without a baseline sit on the English baseline measured on the English text (srcRect when an icon
 *    shares the rectangle); when it cannot be measured, they are aligned by their letters (body box without diacritics):
 *    bottom to bottom when both texts have (or lack) descenders, centre to centre otherwise. An accent never pushes a word. */
import { decodeBc7 } from './bc7.mjs';
import { encodeBlocks } from './bc7-encode.mjs';
import { segmentLine, glyphLibrary, compose, inkBox, scale, over, crop } from './glyph-compose.mjs';

const check = (ok, msg) => { if (!ok) throw Error(msg); };

function inkIn(rgba, width, [x, y, w, h], thr = 8) {
  let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
  for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) if (rgba[(j * width + i) * 4 + 3] > thr) { x0 = Math.min(x0, i); x1 = Math.max(x1, i); y0 = Math.min(y0, j); y1 = Math.max(y1, j); }
  return x1 < 0 ? null : { x0, y0, x1, y1, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

function borderClear(rgba, width, height, [x, y, w, h], label) {
  const ink = (i, j) => rgba[(j * width + i) * 4 + 3] > 3; // alpha 1-3 = BC7 noise around sprites
  for (let i = x; i < x + w; i++) check(!(y > 0 && ink(i, y)) && !(y + h < height && ink(i, y + h - 1)), `${label}: ink crosses the top/bottom border of ${[x, y, w, h]}`);
  for (let j = y; j < y + h; j++) check(!(x > 0 && ink(x, j)) && !(x + w < width && ink(x + w - 1, j)), `${label}: ink crosses the left/right border of ${[x, y, w, h]}`);
}

/** Engine 2: the ink box of the whole sprite that has ink inside `rect`, grown side by side while ink continues past the
 * border (up to `margin` px, opt-in per op with `sourceMargin`, never into another op's rectangle), so a glyph-source line is not a sprite clipped by its op
 * rectangle and never swallows a neighbouring sprite. */
function spriteBox(rgba, width, height, rect, margin = 8, thr = 3, others = []) {
  const b = inkIn(rgba, width, rect, thr); if (!b) return null;
  const foreign = (i, j) => others.some(([x, y, w, h]) => i >= x && j >= y && i < x + w && j < y + h);
  const ink = (i, j) => i >= 0 && j >= 0 && i < width && j < height && rgba[(j * width + i) * 4 + 3] > thr && !foreign(i, j);
  const lim = { x0: rect[0] - margin, y0: rect[1] - margin, x1: rect[0] + rect[2] - 1 + margin, y1: rect[1] + rect[3] - 1 + margin };
  for (let grew = true; grew;) {
    grew = false;
    if (b.x0 > lim.x0) for (let j = b.y0; j <= b.y1; j++) if (ink(b.x0, j) && ink(b.x0 - 1, j)) { b.x0--; grew = true; break; }
    if (b.x1 < lim.x1) for (let j = b.y0; j <= b.y1; j++) if (ink(b.x1, j) && ink(b.x1 + 1, j)) { b.x1++; grew = true; break; }
    if (b.y0 > lim.y0) for (let i = b.x0; i <= b.x1; i++) if (ink(i, b.y0) && ink(i, b.y0 - 1)) { b.y0--; grew = true; break; }
    if (b.y1 < lim.y1) for (let i = b.x0; i <= b.x1; i++) if (ink(i, b.y1) && ink(i, b.y1 + 1)) { b.y1++; grew = true; break; }
  }
  b.w = b.x1 - b.x0 + 1; b.h = b.y1 - b.y0 + 1;
  return b;
}
const DESC = /[gjpqyQ,;çÇ]/;

/** Clears the English text inside `rect` while keeping art shared by the official versions (icons, badges, bars):
 * a pixel that the English art shares with at least one other language is kept; where the English differs, the value
 * agreed by at least two other languages (the background under their texts) is restored; anything else becomes
 * transparent (op.background === 'recover' instead fills it from the nearest restored neighbours). With `op.keep`
 * (list of rectangles, e.g. icons beside the text) those pixels stay untouched and the rest of `rect` is cleared. */
function recoverShared(rgba, width, rect, langs, op) {
  const others = Object.entries(langs).filter(([k]) => k !== 'en0').map(([, v]) => v), tol = op.tolerance ?? 14, [x, y, w, h] = rect;
  const same = (a, ai, b, bi) => { const aa = a[ai + 3], ba = b[bi + 3]; if (aa < 8 && ba < 8) return true; if (Math.abs(aa - ba) > tol) return false; return Math.abs(a[ai] - b[bi]) <= tol && Math.abs(a[ai + 1] - b[bi + 1]) <= tol && Math.abs(a[ai + 2] - b[bi + 2]) <= tol; };
  const inKeep = (i, j) => !op.keep || op.keep.some(([kx, ky, kw, kh]) => i >= kx && j >= ky && i < kx + kw && j < ky + kh);
  const unknown = [];
  for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) {
    const o = (j * width + i) * 4;
    if (op.keep) {
      if (!inKeep(i, j)) { rgba.fill(0, o, o + 4); continue; }
      if (op.keepMode !== 'shared') continue; // keep rectangles (icons) stay byte-identical
      // keepMode 'shared': the icon is identical in every version; a pixel is kept only if ALL versions agree, otherwise the
      // value agreed by at least three other versions is restored, else it is cleared (a letter touching the icon)
      if (others.every(a => same(rgba, o, a, o))) continue;
      let fixedK = false;
      for (let a = 0; a < others.length && !fixedK; a++) if (others.filter(b => same(others[a], o, b, o)).length >= 3) { others[a].copy(rgba, o, o, o + 4); fixedK = true; }
      if (!fixedK) rgba.fill(0, o, o + 4);
      continue;
    }
    if (others.some(a => same(rgba, o, a, o))) continue; // shared art
    let fixed = false;
    for (let a = 0; a < others.length && !fixed; a++) for (let b = a + 1; b < others.length && !fixed; b++) if (same(others[a], o, others[b], o)) { others[a].copy(rgba, o, o, o + 4); fixed = true; }
    if (!fixed) { if (op.background === 'recover') unknown.push(o); else rgba.fill(0, o, o + 4); }
  }
  // inpaint the remaining pixels from known neighbours (several passes)
  let todo = new Set(unknown);
  for (let pass = 0; pass < 64 && todo.size; pass++) {
    const next = new Set();
    for (const o of todo) {
      const p = o / 4, i = p % width, j = (p - i) / width; let acc = [0, 0, 0, 0], n = 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const q = ((j + dy) * width + i + dx) * 4; if (i + dx < 0 || i + dx >= width || q < 0 || q >= rgba.length || todo.has(q)) continue; for (let c = 0; c < 4; c++) acc[c] += rgba[q + c]; n++; }
      if (n) for (let c = 0; c < 4; c++) rgba[o + c] = Math.round(acc[c] / n); else next.add(o);
    }
    todo = next;
  }
}

/** Engine 2 (3S.1B): background under the texts of an opaque sprite (box, pill, parchment strip). In each row, the span where
 * any official version differs from the English (the union of their texts, plus 2 px) is rebuilt by interpolating between
 * the English pixels just outside the span, which every version shares (boxes are lit by rows); everything else is kept. */
export function opaqueBackground(base, width, [x, y, w, h], langs, tol = 12, mode = null) {
  const others = Object.entries(langs).filter(([k]) => k !== 'en0').map(([, v]) => v), out = Buffer.from(base), spans = [];
  // 3S.1C, opt-in `bgMode: 'row'`: flat boxes (category pills). Each row's background is its dominant colour, measured only
  // on pixels where every version agrees (proven box, never text) and smoothed over ±2 rows, so the rebuilt box carries
  // neither interpolation residue nor text colour, and the matte leaves no halo around borrowed glyphs. Without the option
  // the interpolation below is unchanged.
  // 'row-any': the same without the light-text filter, for dark text on a light box (e.g. the red NEW on a cream pill).
  if (mode === 'row' || mode === 'row-any') {
    const differs = o => others.some(b => [0, 1, 2, 3].some(c => Math.abs(base[o + c] - b[o + c]) > tol)), rows = [];
    for (let j = 0; j < h; j++) {
      const row = (y + j) * width, bins = new Map();
      let first = -1, last = -1;
      for (let i = 0; i < w; i++) {
        const o = (row + x + i) * 4;
        if (differs(o)) { if (first < 0) first = i; last = i; continue; }
        // light text drawn at the same spot in every version is not box either (the mode is for light text on a box)
        if (mode === 'row' && 0.299 * base[o] + 0.587 * base[o + 1] + 0.114 * base[o + 2] > 170) continue;
        const k = (base[o] >> 3) << 10 | (base[o + 1] >> 3) << 5 | base[o + 2] >> 3, b = bins.get(k) ?? [0, 0, 0, 0, 0];
        b[0]++; for (let c = 0; c < 4; c++) b[c + 1] += base[o + c]; bins.set(k, b);
      }
      let best = null; for (const b of bins.values()) if (!best || b[0] > best[0]) best = b;
      rows[j] = { first, last, px: best && best[0] >= 3 ? [1, 2, 3, 4].map(c => best[c] / best[0]) : null };
    }
    const med = a => { const s = [...a].sort((p, q) => p - q); return s[s.length >> 1]; };
    for (let j = 0; j < h; j++) {
      const r = rows[j]; if (r.first < 0) continue;
      let near = [-2, -1, 0, 1, 2].map(d => rows[j + d]?.px).filter(Boolean);
      for (let d = 3; !near.length && d < h; d++) near = [rows[j - d]?.px, rows[j + d]?.px].filter(Boolean);
      if (!near.length) continue;
      const px = [0, 1, 2, 3].map(c => Math.round(med(near.map(p => p[c]))));
      // only the stretch where some version has text (±3 px), as in the interpolation: box ends and borders stay native
      for (let i = Math.max(0, r.first - 3); i <= Math.min(w - 1, r.last + 3); i++) { const o = ((y + j) * width + x + i) * 4; for (let c = 0; c < 4; c++) out[o + c] = px[c]; }
    }
    return out;
  }
  for (let j = 0; j < h; j++) {
    const row = (y + j) * width;
    let first = -1, last = -1;
    for (let i = 0; i < w; i++) { const o = (row + x + i) * 4; if (others.some(b => [0, 1, 2, 3].some(c => Math.abs(base[o + c] - b[o + c]) > tol))) { if (first < 0) first = i; last = i; } }
    if (first < 0) continue;
    const l = Math.max(0, first - 3), r = Math.min(w - 1, last + 3), px = i => { const o = (row + x + i) * 4; return [0, 1, 2, 3].map(c => base[o + c]); };
    const avg = (i, d) => { const p = [px(i), px(Math.max(0, Math.min(w - 1, i + d)))]; return [0, 1, 2, 3].map(c => (p[0][c] + p[1][c]) / 2); };
    spans[j] = { l, r, L: avg(l, -1), R: avg(r, 1) };
  }
  // endpoints smoothed over ±2 rows (median per channel), so the rebuilt box keeps its vertical gradient without row streaks
  const med = a => { const s = [...a].sort((p, q) => p - q); return s[s.length >> 1]; };
  for (let j = 0; j < h; j++) {
    const sp = spans[j]; if (!sp) continue;
    const near = [-2, -1, 0, 1, 2].map(d => spans[j + d]).filter(Boolean), row = (y + j) * width;
    const L = [0, 1, 2, 3].map(c => med(near.map(n => n.L[c]))), R = [0, 1, 2, 3].map(c => med(near.map(n => n.R[c])));
    for (let i = sp.l + 1; i < sp.r; i++) { const t = (i - sp.l) / (sp.r - sp.l), o = (row + x + i) * 4; for (let c = 0; c < 4; c++) out[o + c] = Math.round(L[c] * (1 - t) + R[c] * t); }
  }
  return out;
}

/** Engine 2 (3S.1B), text on an opaque background: inside `r`, a pixel that matches the recovered background `bg` becomes
 * transparent and one that differs keeps its colour with an alpha that grows with the difference (lo..hi), so the text of
 * every official version becomes a transparent layer that the glyph engine can segment, compose and heal. */
export function matte(dst, src, bg, width, [x, y, w, h], [lo, hi] = [24, 64], decontaminate = false) {
  for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) {
    const o = (j * width + i) * 4; let d = Math.abs(src[o + 3] - bg[o + 3]);
    for (let c = 0; c < 3; c++) d = Math.max(d, Math.abs(src[o + c] - bg[o + c]) * Math.min(src[o + 3], bg[o + 3]) / 255);
    const a = d <= lo ? 0 : d >= hi ? 255 : Math.round(255 * (d - lo) / (hi - lo));
    dst[o + 3] = Math.min(src[o + 3], a);
  }
  if (!decontaminate) return;
  // 3S.1C.1, opt-in: edge pixels of the text are a mix of the text colour F and the box colour B. With F taken per row from the
  // pixels farthest from B (the text core), each pixel's coverage is its projection on B→F; it keeps that coverage as alpha and
  // F as colour, so a letter borrowed from a box of another colour carries no fringe of that colour.
  const dist = o => Math.hypot(src[o] - bg[o], src[o + 1] - bg[o + 1], src[o + 2] - bg[o + 2]);
  const med = a => { const v = [...a].sort((p, q) => p - q); return v[v.length >> 1]; };
  const rowsF = [];
  for (let j = y; j < y + h; j++) {
    const px = []; for (let i = x; i < x + w; i++) { const o = (j * width + i) * 4; if (dst[o + 3] === 255) px.push(o); }
    if (px.length < 2) { rowsF.push(null); continue; }
    const far = px.map(o => [dist(o), o]).sort((p, q) => q[0] - p[0]), top = far.slice(0, Math.max(1, far.length >> 1)).map(([, o]) => o);
    rowsF.push([0, 1, 2].map(c => med(top.map(o => src[o + c]))));
  }
  for (let j = y; j < y + h; j++) {
    let F = rowsF[j - y]; for (let d = 1; !F && d < h; d++) F = rowsF[j - y - d] ?? rowsF[j - y + d];
    if (!F) continue;
    for (let i = x; i < x + w; i++) {
      const o = (j * width + i) * 4; if (!dst[o + 3]) continue;
      const v = [0, 1, 2].map(c => F[c] - bg[o + c]), vv = v[0] * v[0] + v[1] * v[1] + v[2] * v[2]; if (vv < 1) continue;
      const cov = Math.max(0, Math.min(1, ([0, 1, 2].reduce((n, c) => n + (src[o + c] - bg[o + c]) * v[c], 0)) / vv));
      dst[o] = F[0]; dst[o + 1] = F[1]; dst[o + 2] = F[2]; dst[o + 3] = Math.min(dst[o + 3], Math.round(cov * 255));
    }
  }
}

/** @param tex {width,height,data(surface slice),rgba} base texture; @param langs {lang: rgba} official art (read-only);
 *  @param styles {name: [[lang, rect, text, opts?], ...]}; returns {data, rgba, report[], blocks} */
export function localizeTexture(tex, langs, styles, ops, artLoader = null, { engine = 1 } = {}) {
  const { width, height } = tex, rgba = Buffer.from(tex.rgba), touched = new Set(), report = [], v2 = engine >= 2;
  const libCache = new Map(), warnings = [];
  // automatic styles: an op with `langs` ({en, es, ...} official texts of the same sprite) uses that sprite in every language as
  // its glyph source; the other automatic styles of the texture are donors for missing letters
  styles = { ...styles }; const auto = [];
  // engine 2 (3S.1B): ops with `opaque` (text drawn over a box, parchment or badge shared by the versions) read their glyph
  // sources and English ink from matted copies: background recovered by consensus, text kept as a transparent layer
  const matted = {}, mattedOf = new Map(); // mattedOf: op → its own decontaminated cutouts (3S.1C.1)
  if (v2 && ops.some(o => o.opaque)) {
    const srcs = { en: tex.rgba, ...langs };
    for (const [l, a] of Object.entries(srcs)) if (a && l !== 'en0') matted[l] = Buffer.from(a);
    const cut = (dst, op, decon) => {
      const r = op.srcRect || op.rect, bg = opaqueBackground(tex.rgba, width, r, langs, op.tolerance, op.bgMode);
      for (const l of Object.keys(dst)) matte(dst[l], srcs[l], bg, width, r, op.matte, decon);
      // 3S.1C (`bgMode: 'row'` only): the extra source lines of the op are matted on their own box too, so a letter borrowed
      // from another sprite never brings that sprite's box along (without the option, nothing changes)
      if (op.bgMode === 'row' || op.bgMode === 'row-any') for (const [, xr] of op.extraLines ?? []) {
        const xbg = opaqueBackground(tex.rgba, width, xr, langs, op.tolerance, op.bgMode);
        for (const l of Object.keys(dst)) matte(dst[l], srcs[l], xbg, width, xr, op.matte, decon);
      }
    };
    for (const op of ops.filter(o => o.opaque)) {
      if (op.isolate) {
        const r = op.srcRect || op.rect, bg = opaqueBackground(tex.rgba, width, r, langs, op.tolerance, op.bgMode);
        for (const l of Object.keys(matted)) matte(matted[l], srcs[l], bg, width, r, undefined, false);
      } else cut(matted, op, false);
    }
    // 3S.1C.1, opt-in `decontaminate`: the op gets its own copy of the shared cutouts, re-cut with decontamination (the edge
    // pixels lose the colour of the box they came from); the other ops keep reading the shared cutouts, unchanged
    const med = a => { const s = [...a].sort((p, q) => p - q); return s[s.length >> 1]; };
    for (const op of ops.filter(o => o.opaque && o.decontaminate)) {
      const own = Object.fromEntries(Object.entries(matted).map(([l, a]) => [l, Buffer.from(a)]));
      cut(own, op, true);
      // 3S.1C.2, opt-in `normalizeColor`: unifies borrowed glyph core colour with the target box's own text colour
      if (op.normalizeColor) {
        const [rx, ry, rw, rh] = op.srcRect || op.rect, rs = [], gs = [], bs = [];
        for (let j = ry; j < ry + rh; j++) for (let i = rx; i < rx + rw; i++) { const o = (j * width + i) * 4; if (own.en[o + 3] === 255) { rs.push(own.en[o]); gs.push(own.en[o + 1]); bs.push(own.en[o + 2]); } }
        if (rs.length) {
          const F = [med(rs), med(gs), med(bs)], rects = [op.srcRect || op.rect, ...(op.extraLines ?? []).map(([, xr]) => xr)];
          for (const a of Object.values(own)) for (const [x, y, w, h] of rects) for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) { const o = (j * width + i) * 4; if (a[o + 3] > 0) { a[o] = F[0]; a[o + 1] = F[1]; a[o + 2] = F[2]; } }
        }
      }
      mattedOf.set(op, own);
    }
  }
  const artOf = (l, opaque, op = null) => { const m = (op && mattedOf.get(op)) || matted; return opaque && m[l] ? m[l] : l === 'en' ? tex.rgba : langs[l]; };
  for (const op of ops.filter(o => o.langs)) {
    const lines = [];
    const baseSeg = { ...(op.segment || {}), ...(v2 && op.trueMetrics ? { trueMetrics: true, ...(op.pgap !== undefined ? { pgap: op.pgap } : {}) } : {}) };
    // fixed source order (never the object key order, which canonical serialization sorts): the first line is the style reference
    const ORDER = ['en', 'en0', 'es', 'fr', 'it', 'de'];
    for (const [l, text] of Object.entries(op.langs).sort(([a], [b]) => ORDER.indexOf(a) - ORDER.indexOf(b))) {
      const art = artOf(l, op.opaque, op); if (!art || !text) continue;
      const b = v2 ? spriteBox(art, width, height, op.srcRect || op.rect, op.sourceMargin ?? 0, 3, ops.filter(o => o !== op && o.rect).map(o => o.rect)) : inkIn(art, width, op.srcRect || op.rect, 3); if (!b) continue;
      const box = q => [Math.max(0, q.x0 - 1), Math.max(0, q.y0 - 1), Math.min(width - q.x0 + 1, q.w + 2), Math.min(height - q.y0 + 1, q.h + 2)];
      // engine 2: the whole-sprite box first; if it cannot be split exactly (a neighbour came in), the rectangle's own ink box
      const plain = v2 ? inkIn(art, width, op.srcRect || op.rect, 3) : null;
      const fallback = plain && (plain.x0 !== b.x0 || plain.y0 !== b.y0 || plain.w !== b.w || plain.h !== b.h) ? box(plain) : null;
      lines.push([l, box(b), text, fallback ? { ...baseSeg, fallbackRect: fallback } : baseSeg]);
    }
    // engine 2 (3S.1B): extraLines = other official sprites of the same texture in the same typeface (e.g. a letter missing
    // from every version of this sprite but present in a neighbouring button), [lang, rect, text, opts?]
    if (v2) for (const [l, r, t, xo] of op.extraLines || []) { const art = artOf(l, op.opaque, op); if (art) lines.push([l, r, t, { ...baseSeg, ...(xo || {}) }]); }
    styles[op.style = op.style || op.id] = { lines, donors: op.donors || ['*'], recipes: op.recipes, opaque: !!op.opaque, sameSize: !!op.sameSize, target: op.pt, ...(mattedOf.has(op) ? { owner: op } : {}) }; if (!op.isolate) auto.push(op.style);
  }
  const library = (name, noDonors = false) => {
    const key = name + (noDonors ? '#own' : '');
    if (!libCache.has(key)) {
      // a style is a list of source lines, or {lines, donors}; a line may come from another texture (opts.src = "package|texture")
      const st = styles[name]; check(st, `unknown style ${name}`);
      const entries = Array.isArray(st) ? st : st.lines, donorNames = Array.isArray(st) ? [] : (st.donors || []);
      libCache.set(key, null); // cycle guard
      // a source line that cannot be split into one glyph per character is skipped (reported), never guessed
      // engine 2: each line remembers its whole art, so the seam options can tell a neighbour line's halo cut by the rectangle
      const seg = (a, w, rc, t, o) => { const l = segmentLine(a, w, rc, t, o); if (v2) Object.defineProperty(l, 'art', { value: { rgba: a, width: w } }); return l; };
      const lines = entries.map(([lang, rect, text, o]) => {
        try {
          if (o?.src) { check(artLoader, 'cross-texture source needs an art loader'); const a = artLoader(o.src, lang); return seg(a.rgba, a.width, rect, text, o); }
          const art = artOf(lang, !Array.isArray(st) && st.opaque, !Array.isArray(st) ? st.owner : null); check(art, `no ${lang} art for style ${name}`);
          if (o?.fallbackRect) { try { return seg(art, width, rect, text, o); } catch { return seg(art, width, o.fallbackRect, text, o); } }
          return seg(art, width, rect, text, o || {});
        } catch (e) { warnings.push(`style ${name}: ${lang} "${text}" skipped (${e.message})`); return null; }
      }).filter(Boolean);
      check(lines.length, `style ${name}: no usable source line`);
      const names = donorNames.flatMap(d => d === '*' ? auto.filter(a => a !== name) : [d]);
      // a donor style that cannot be built is skipped (reported) instead of failing the op that only borrows from it (engine 2)
      const donors = noDonors ? [] : names.map(d => { try { const x = library(d, true); return x ? x.lib : null; } catch (e) { if (!v2) throw e; warnings.push(`style ${name}: donor ${d} skipped (${e.message})`); return null; } }).filter(Boolean);
      const glib = glyphLibrary(lines, donors, { v2, recipes: Array.isArray(st) ? undefined : st.recipes, sameSize: !Array.isArray(st) && st.sameSize, target: !Array.isArray(st) ? st.target : undefined });
      for (const t of glib.dropped) warnings.push(`style ${name}: "${t}" dropped (glyph sizes disagree with the other lines)`);
      libCache.set(key, { lines: glib.lines, lib: glib });
    }
    return libCache.get(key);
  };
  const touch = (x0, y0, x1, y1) => { for (let by = Math.max(0, y0 >> 2); by <= Math.min(height / 4 - 1, y1 >> 2); by++) for (let bx = Math.max(0, x0 >> 2); bx <= Math.min(width / 4 - 1, x1 >> 2); bx++) touched.add(by * (width / 4) + bx); };
  for (const op of ops) {
    // an op that cannot be produced faithfully is rolled back and reported as pending (never half-applied)
    const keep = Buffer.from(rgba), keepTouched = new Set(touched);
    try {
    const label = op.id || `${op.en}`;
    if (op.kind === 'copy') {
      const [x, y, w, h] = op.rect, src = langs[op.source];
      check(src && [x, y, w, h].every(v => v % 4 === 0), `${label}: copy needs a 4-aligned rect and source art`);
      borderClear(rgba, width, height, op.rect, label + ' (target)'); borderClear(src, width, height, op.rect, label + ' (source)');
      for (let j = y; j < y + h; j++) src.copy(rgba, (j * width + x) * 4, (j * width + x) * 4, (j * width + x + w) * 4);
      for (let by = y / 4; by < (y + h) / 4; by++) for (let bx = x / 4; bx < (x + w) / 4; bx++) touched.add(-(by * (width / 4) + bx) - 1); // copied verbatim
      report.push({ id: label, kind: 'copy', source: op.source, rect: op.rect });
      continue;
    }
    if (op.kind === 'pixcopy') {
      // pixel copy of a whole sprite from another official language (no 4-pixel alignment needed); touched blocks re-encoded
      // engine 2 (3S.1B): `from` = source position (the same sprite slot elsewhere, e.g. a letter cell); source 'en' = English art
      const [x, y, w, h] = op.rect, src = op.source === 'en' ? tex.rgba : langs[op.source], [sx, sy] = v2 && op.from ? op.from : [x, y]; check(src, `${label}: no ${op.source} art`);
      if (!op.noBorderCheck) { borderClear(rgba, width, height, op.rect, label + ' (target)'); borderClear(src, width, height, [sx, sy, w, h], label + ' (source)'); }
      if (v2 && op.cut) {
        // 3S.1C, opt-in `cut: [c0, c1]` (texture columns of the source): the official sprite without those columns, centred in
        // the rectangle on transparent pixels (e.g. NUOVO without the U = NOVO on the same pill; native pixels, no resampling)
        const [c0, c1] = op.cut; check(c0 > sx && c1 < sx + w && c1 > c0, `${label}: cut outside the source sprite`);
        const cols = [...Array(w).keys()].map(i => sx + i).filter(c => c < c0 || c >= c1), off = Math.floor((w - cols.length) / 2);
        for (let j = 0; j < h; j++) {
          rgba.fill(0, ((y + j) * width + x) * 4, ((y + j) * width + x + w) * 4);
          cols.forEach((c, k) => src.copy(rgba, ((y + j) * width + x + off + k) * 4, ((sy + j) * width + c) * 4, ((sy + j) * width + c) * 4 + 4));
        }
      } else for (let j = 0; j < h; j++) src.copy(rgba, ((y + j) * width + x) * 4, ((sy + j) * width + sx) * 4, ((sy + j) * width + sx + w) * 4);
      touch(x, y, x + w - 1, y + h - 1);
      report.push({ id: label, kind: 'pixcopy', source: op.source, en: op.en, pt: op.pt, rect: op.rect, ...(op.cut ? { cut: op.cut } : {}) });
      continue;
    }
    check(op.kind === 'compose' || !op.kind, `${label}: unknown op kind`);
    const rect = op.rect, area = op.area || rect;
    // opaque ops measure the English text on its matted layer (the box/parchment around it is not ink)
    const opq = v2 && !!op.opaque, M = mattedOf.get(op) || matted, enArt = opq ? M.en : rgba;
    const enInk = inkIn(enArt, width, rect); check(enInk, `${label}: no English ink in ${rect}`);
    // engine 2: vertical reference = the English TEXT (srcRect when an icon shares the rectangle), never the icon
    const enText = v2 && op.srcRect ? inkIn(enArt, width, op.srcRect) || enInk : enInk;
    const shared = op.background === 'recover' || op.keep || opq;
    if (!op.background && !op.keep && !op.noBorderCheck && !opq) borderClear(rgba, width, height, rect, label);
    // widest official rendering of the same sprite (budget criterion of the project: max official width)
    let maxW = enInk.w, widest = 'en';
    for (const [l, art] of Object.entries(langs)) { const b = inkIn(opq && M[l] ? M[l] : art, width, area); if (b && b.w > maxW) { maxW = b.w; widest = l; } }
    if (op.maxWidth) maxW = op.maxWidth;
    const { lines, lib } = library(op.style);
    // 3S.1C.1, opt-in: shape of a synthetic cedilla for this op's style ('hook'); unset keeps the original shape
    if (v2) lib.cedillaShape = op.cedilla ?? null;
    const ref = lines[op.refLine ?? 0];
    // one composition per text line; multi-line labels keep the English line pitch (or op.pitch)
    // engine 2 opt-ins (3S.1A.1): `runs` keeps official runs of letters with their native spacing, `heal` closes the halo where
    // glyph sprites meet, `fit: 'tracking'` narrows the joins by whole pixels (down to op.minTracking, default -2) before any
    // horizontal resampling, so a label that is just too wide stays pixel-sharp
    const v2opts = v2 ? { runs: !!op.runs, heal: !!op.heal, ...(op.pairKern ? { pairKern: op.pairKern } : {}), ...(op.alphaRebuild ? { alphaRebuild: op.alphaRebuild, maxWidth: maxW } : {}) } : {};
    const k = op.uniformScale ?? 1, composeAll = tr => op.pt.split('\n').map(t => { const o = compose(lib, t, { reference: ref, tracking: tr, space: op.space ?? null, ...v2opts }); return { o, ib: o.inkBox }; });
    const ptLines = op.pt.split('\n');
    let tracking = op.tracking ?? 0, parts = composeAll(tracking);
    if (v2 && op.fit === 'tracking') while (Math.max(...parts.map(p => p.ib.w)) * k > maxW && tracking > (op.minTracking ?? -2)) parts = composeAll(--tracking);
    const widestLine = Math.max(...parts.map(p => p.ib.w));
    const preCond = Math.min(1, ...parts.map(p => p.o.preCondenseX ?? 1));
    if (preCond < 1) check(preCond >= (op.minScale ?? 0.8), `${label}: "${op.pt}" needs ${preCond.toFixed(2)}x (limit ${op.minScale ?? 0.8})`);
    // uniformScale: the same glyphs drawn smaller/larger (e.g. the small copy of a title); then horizontal condensation if needed
    let sx = k;
    if (widestLine * k > maxW) { sx = maxW / widestLine; check(sx / k >= (op.minScale ?? 0.8), `${label}: "${op.pt}" needs ${(sx / k).toFixed(2)}x (limit ${op.minScale ?? 0.8})`); }
    const sy = (op.scaleY ?? 1) * k;
    const bleed = v2 && op.alphaRebuild ? parts[0]?.o?.bleedRgb : null;
    // clear the English sprite
    if (op.background === 'columns') {
      const [bx0] = op.bgFrom; for (let j = rect[1]; j < rect[1] + rect[3]; j++) for (let i = rect[0]; i < rect[0] + rect[2]; i++) { const s = (j * width + bx0) * 4, d = (j * width + i) * 4; tex.rgba.copy(rgba, d, s, s + 4); }
    } else if (opq) { const bg = opaqueBackground(rgba, width, rect, langs, op.tolerance, op.bgMode); for (let j = rect[1]; j < rect[1] + rect[3]; j++) bg.copy(rgba, (j * width + rect[0]) * 4, (j * width + rect[0]) * 4, (j * width + rect[0] + rect[2]) * 4); }
    else if (shared) recoverShared(rgba, width, rect, langs, op);
    else if (bleed) {
      for (let j = rect[1]; j < rect[1] + rect[3]; j++) for (let i = rect[0]; i < rect[0] + rect[2]; i++) {
        const d = (j * width + i) * 4;
        if (rgba[d + 3] > 0) { rgba[d] = bleed[0]; rgba[d + 1] = bleed[1]; rgba[d + 2] = bleed[2]; rgba[d + 3] = 0; }
      }
    } else for (let j = rect[1]; j < rect[1] + rect[3]; j++) rgba.fill(0, (j * width + rect[0]) * 4, (j * width + rect[0] + rect[2]) * 4);
    // vertical placement: English baseline (single line) when it can be segmented, else the English ink box
    const enSegOpts = v2 && (op.trueMetrics || op.alphaRebuild) ? { ...(op.segment || {}), ...(op.enOpts || {}), ...(op.trueMetrics ? { trueMetrics: true } : {}) } : (op.enOpts || {});
    let enBase = null;
    if (ptLines.length === 1 && !op.noBaseline) try { const l = segmentLine(opq ? M.en : tex.rgba, width, rect, op.en, enSegOpts); enBase = rect[1] + l.baseline; } catch { /* box alignment */ }
    const pitch = op.pitch ?? (ptLines.length > 1 ? Math.round(enInk.h / ptLines.length) : 0);
    const align = op.align || 'center';
    const anchor = op.anchor ?? (align === 'left' ? enInk.x0 : align === 'right' ? enInk.x1 + 1 : Math.round((enInk.x0 + enInk.x1 + 1) / 2));
    const lim = op.bounds || [0, 0, width, height], placedAll = [];
    const blockH = parts.length > 1 ? pitch * (parts.length - 1) + parts.at(-1).ib.h : null;
    // engine 2: the English baseline measured on its own glyphs (text box only); PT letters sit on it, accents go up
    let enBase2 = null;
    if (v2 && enBase === null && ptLines.length === 1 && op.y === undefined) try { const l = segmentLine(opq ? M.en : tex.rgba, width, [enText.x0 - 1, enText.y0 - 1, enText.w + 2, enText.h + 2], op.en, enSegOpts); enBase2 = enText.y0 - 1 + l.baseline; } catch { /* body alignment */ }
    parts.forEach((p, k) => {
      let img = crop(p.o.rgba, p.o.w, [p.ib.x0, p.ib.y0, p.ib.w, p.ib.h]), iw = p.ib.w, ih = p.ib.h;
      const baseFromTop = p.o.baseline - p.ib.y0;
      if (sx !== 1 || sy !== 1) { const s = scale(img, iw, ih, sx, sy); img = s.rgba; iw = s.w; ih = s.h; }
      let ty;
      if (op.y !== undefined) ty = op.y + k * pitch;
      else if (parts.length > 1) ty = Math.round((enInk.y0 + enInk.y1 + 1) / 2 - blockH / 2) + k * pitch + (op.dy ?? 0);
      else if (enBase2 !== null) ty = enBase2 - Math.round(baseFromTop * sy) + (op.dy ?? 0);
      else if (v2 && enBase === null && p.o.bodyBox) {
        // engine 2: align the letters (body box without diacritics), never the accents
        const bt = Math.round((p.o.bodyBox.y0 - p.ib.y0) * sy), bb = Math.round((p.o.bodyBox.y1 + 1 - p.ib.y0) * sy);
        ty = (DESC.test(op.en) === DESC.test(ptLines[k]) ? enText.y1 + 1 - bb : Math.round((enText.y0 + enText.y1 + 1) / 2 - (bt + bb) / 2)) + (op.dy ?? 0);
      }
      else ty = (enBase !== null ? enBase - Math.round(baseFromTop * sy) : Math.round((enInk.y0 + enInk.y1 + 1) / 2 - ih / 2)) + (op.dy ?? 0);
      const tx = align === 'left' ? anchor : align === 'right' ? anchor - iw : Math.round(anchor - iw / 2);
      check(tx >= lim[0] && ty >= lim[1] && tx + iw <= lim[0] + lim[2] && ty + ih <= lim[1] + lim[3], `${label}: "${ptLines[k]}" leaves its bounds (${tx},${ty},${iw}x${ih})`);
      over(rgba, width, height, tx, ty, img, iw, ih);
      if (bleed) for (let j = ty; j < ty + ih; j++) for (let i = tx; i < tx + iw; i++) { const d = (j * width + i) * 4; if (rgba[d + 3] === 0) { rgba[d] = bleed[0]; rgba[d + 1] = bleed[1]; rgba[d + 2] = bleed[2]; } }
      touch(tx, ty, tx + iw - 1, ty + ih - 1); placedAll.push([tx, ty, iw, ih]);
    });
    touch(rect[0], rect[1], rect[0] + rect[2] - 1, rect[1] + rect[3] - 1);
    const x0 = Math.min(...placedAll.map(p => p[0])), y0 = Math.min(...placedAll.map(p => p[1])), x1 = Math.max(...placedAll.map(p => p[0] + p[2])), y1 = Math.max(...placedAll.map(p => p[1] + p[3]));
    const effScaleX = Number(((sx / k) * preCond).toFixed(3));
    report.push({ id: label, kind: 'compose', en: op.en, pt: op.pt, style: op.style, rect, placed: [x0, y0, x1 - x0, y1 - y0], enWidth: enInk.w, maxWidth: maxW, widest, scaleX: effScaleX, uniformScale: k, ...(v2 && (op.runs || op.heal || op.fit) ? { tracking, healed: parts.map(p => p.o.healed ?? 0) } : {}), chars: parts.flatMap(p => p.o.chars ?? []).filter(c => c.how !== 'own'), synthetic: [...op.pt].filter(c => !lib.lib.has(c) && !' \n'.includes(c)).join('') || null });
    } catch (e) {
      keep.copy(rgba); touched.clear(); for (const b of keepTouched) touched.add(b);
      report.push({ id: op.id || op.en, kind: 'pending', en: op.en, pt: op.pt, rect: op.rect, error: e.message });
    }
  }
  // encode: composed blocks re-encoded; copied blocks take the source bytes verbatim; everything else untouched
  let enc = [...touched].filter(b => b >= 0).map(b => [b % (width / 4), Math.floor(b / (width / 4))]);
  // engine 2: a touched block whose 16 pixels are unchanged keeps its original bytes (no needless re-encode)
  let unchanged = 0;
  if (v2) enc = enc.filter(([bx, by]) => { for (let j = 0; j < 4; j++) { const o = ((by * 4 + j) * width + bx * 4) * 4; if (!rgba.subarray(o, o + 16).equals(tex.rgba.subarray(o, o + 16))) return true; } unchanged++; return false; });
  const data = encodeBlocks(tex.data, rgba, width, enc);
  return { data, rgba, report, warnings, blocks: { encoded: enc.length, copied: [...touched].filter(b => b < 0).length, ...(v2 ? { keptUnchanged: unchanged } : {}) } };
}

/** Copies verbatim BC7 blocks of copy-ops from a source surface (called after localizeTexture for copy ops). */
export function applyCopies(data, width, ops, sourceSurfaces) {
  const out = Buffer.from(data), bw = width / 4;
  for (const op of ops.filter(o => o.kind === 'copy')) {
    const [x, y, w, h] = op.rect, src = sourceSurfaces[op.source];
    for (let by = y / 4; by < (y + h) / 4; by++) for (let bx = x / 4; bx < (x + w) / 4; bx++) { const at = (by * bw + bx) * 16; src.copy(out, at, at, at + 16); }
  }
  return out;
}

export { decodeBc7 };
