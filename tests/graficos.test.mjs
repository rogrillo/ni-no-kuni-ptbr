// Fase 3S: codificador BC7, composição de glifos e aplicação de operações gráficas (rápido, sem instalação).
// Fase 3S.1C: fundo da caixa por linha (bgMode 'row'/'row-any') e pixcopy com corte de colunas.
// Fase 3S.1C.1: cedilha sintética em gancho (opt-in) e descontaminação do recorte, isolada por operação.
// Fase 3S.1C.2: trueMetrics, normalizeColor isolado, alphaRebuild (Gemini) e cobertura/gradiente neutros em contorno saturado (Claude).
// Usa texturas sintéticas; nenhum trecho do jogo é versionado.
import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeBlock, decodeBc7 } from '../ferramentas/lib/bc7.mjs';
import { encodeBlock, encodeBlocks } from '../ferramentas/lib/bc7-encode.mjs';
import { segmentLine, glyphLibrary, compose, inkBox } from '../ferramentas/lib/glyph-compose.mjs';
import { localizeTexture, opaqueBackground, matte } from '../ferramentas/lib/texture-localize.mjs';

const err = (a, b) => { let m = 0; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i])); return m; };

test('BC7 encoder: decodes back close to the source for opaque, transparent and edge blocks', () => {
  const blocks = [];
  const flat = new Uint8Array(64); for (let i = 0; i < 16; i++) flat.set([200, 120, 40, 255], i * 4); blocks.push(flat);
  const clear = new Uint8Array(64); blocks.push(clear);
  const edge = new Uint8Array(64); for (let i = 0; i < 16; i++) edge.set((i & 3) < 2 ? [250, 240, 220, 255] : [60, 30, 10, 255], i * 4); blocks.push(edge);
  const fade = new Uint8Array(64); for (let i = 0; i < 16; i++) fade.set([255, 255, 255, (i & 3) * 85], i * 4); blocks.push(fade);
  for (const b of blocks) {
    const enc = encodeBlock(b); assert.equal(enc.length, 16);
    const dec = decodeBlock(enc);
    for (let i = 0; i < 16; i++) { assert.ok(Math.abs(dec[i * 4 + 3] - b[i * 4 + 3]) <= 8, 'alpha'); if (b[i * 4 + 3] > 0) for (let c = 0; c < 3; c++) assert.ok(Math.abs(dec[i * 4 + c] - b[i * 4 + c]) <= 12, 'colour'); }
  }
  assert.deepEqual(encodeBlock(edge), encodeBlock(edge), 'deterministic');
});

// synthetic "font": blocky letters drawn as opaque white with a dark 2-px outline on transparency
const W = 128, H = 32;
function canvas() { return Buffer.alloc(W * H * 4); }
function rect(img, x, y, w, h, c) { for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) img.set(c, (j * W + i) * 4); }
function letter(img, x, kind) {
  rect(img, x - 2, 6, 14, 22, [40, 20, 10, 255]); // outline
  rect(img, x, 8, 10, 18, [250, 250, 240, 255]); // fill
  if (kind === 'O') rect(img, x + 3, 12, 4, 10, [40, 20, 10, 255]);
}
test('glyph segmentation and composition reuse the source glyphs, spacing and baseline', () => {
  const img = canvas(); letter(img, 10, 'I'); letter(img, 30, 'O'); letter(img, 50, 'I');
  const line = segmentLine(img, W, [0, 0, 72, H], 'IOI');
  assert.equal(line.glyphs.length, 3);
  const lib = glyphLibrary([line]);
  const out = compose(lib, 'OIO', { reference: line });
  const box = inkBox(out.rgba, out.w, out.h, 3);
  assert.ok(box.w >= 52 && box.w <= 60, `width ${box.w}`);
  assert.throws(() => compose(lib, 'X', { reference: line }), /not available/);
});

test('texture ops touch only the declared blocks and roll back a pending op', () => {
  const img = canvas(); letter(img, 10, 'I'); letter(img, 30, 'O'); letter(img, 90, 'I');
  const blocks = []; for (let by = 0; by < H / 4; by++) for (let bx = 0; bx < W / 4; bx++) blocks.push([bx, by]);
  const data = encodeBlocks(Buffer.alloc(W * H), img, W, blocks), rgba = decodeBc7(data, W, H);
  const tex = { width: W, height: H, data, rgba };
  const styles = { s: [['en', [0, 0, 48, H], 'IO']] };
  const ops = [
    { id: 'ok', rect: [80, 0, 48, H], en: 'I', pt: 'O', style: 's', noBaseline: true },
    { id: 'bad', rect: [0, 0, 48, H], en: 'IO', pt: 'Z', style: 's' },
  ];
  const r = localizeTexture(tex, {}, styles, ops);
  assert.deepEqual(r.report.map(o => o.kind), ['compose', 'pending']);
  const bw = W / 4;
  for (let b = 0; b < (W / 4) * (H / 4); b++) {
    const x = (b % bw) * 4;
    if (x < 76) assert.ok(r.data.subarray(b * 16, b * 16 + 16).equals(data.subarray(b * 16, b * 16 + 16)), `block ${b} outside the op changed`);
  }
  assert.ok(err(r.rgba.subarray(0, 4), rgba.subarray(0, 4)) === 0);
});

// Fase 3S.1A — motor gráfico 2 (opcional por especificação; o padrão continua idêntico ao da 3S).
test('engine 2: a touched block whose pixels did not change keeps its original bytes; engine 1 re-encodes it', () => {
  const img = canvas(); letter(img, 10, 'I'); letter(img, 30, 'O'); letter(img, 90, 'I');
  const blocks = []; for (let by = 0; by < H / 4; by++) for (let bx = 0; bx < W / 4; bx++) blocks.push([bx, by]);
  const data = encodeBlocks(Buffer.alloc(W * H), img, W, blocks);
  // an "original" encoding of the empty area that the encoder would not reproduce byte for byte: mode-6 block, alpha 0
  const empty = Buffer.from([0x40, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  for (let by = 0; by < H / 4; by++) for (let bx = 27; bx < W / 4; bx++) empty.copy(data, (by * (W / 4) + bx) * 16); // right of the letter at x=88..101
  const rgba = decodeBc7(data, W, H), tex = { width: W, height: H, data, rgba };
  const styles = { s: [['en', [0, 0, 48, H], 'IO']] }, ops = [{ id: 'x', rect: [72, 0, 56, H], en: 'I', pt: 'O', style: 's', noBaseline: true }];
  const r1 = localizeTexture(tex, {}, styles, ops), r2 = localizeTexture(tex, {}, styles, ops, null, { engine: 2 });
  assert.deepEqual(r1.rgba, r2.rgba, 'same pixels before encoding');
  assert.ok(r2.blocks.keptUnchanged > 0 && r2.blocks.encoded < r1.blocks.encoded);
  const bw = W / 4;
  for (let by = 0; by < H / 4; by++) for (let bx = 0; bx < bw; bx++) {
    let same = true; for (let j = 0; j < 4; j++) { const o = ((by * 4 + j) * W + bx * 4) * 4; if (!r2.rgba.subarray(o, o + 16).equals(rgba.subarray(o, o + 16))) same = false; }
    if (same) assert.ok(r2.data.subarray((by * bw + bx) * 16, (by * bw + bx) * 16 + 16).equals(data.subarray((by * bw + bx) * 16, (by * bw + bx) * 16 + 16)), `unchanged block ${bx},${by} re-encoded`);
  }
});

test('engine 2: recipe arm-to-bottom rebuilds E from the style\'s own F (native pixels, foot as wide as the top arm)', () => {
  const img = canvas();
  const F = x => { rect(img, x - 2, 6, 18, 6, [40, 20, 10, 255]); rect(img, x - 2, 6, 6, 22, [40, 20, 10, 255]); rect(img, x - 2, 14, 14, 6, [40, 20, 10, 255]);
    rect(img, x, 8, 14, 2, [250, 250, 240, 255]); rect(img, x, 8, 2, 18, [250, 250, 240, 255]); rect(img, x, 16, 10, 2, [250, 250, 240, 255]); };
  F(10); letter(img, 40, 'I');
  const line = segmentLine(img, W, [0, 0, 60, H], 'FI', { coreSource: 'luma-high' });
  const lib1 = glyphLibrary([line]);
  assert.throws(() => compose(lib1, 'E', { reference: line }), /not available/, 'engine 1 has no recipes');
  const lib2 = glyphLibrary([line], [], { v2: true, recipes: { E: { from: 'F', kind: 'arm-to-bottom' } } });
  const out = compose(lib2, 'E', { reference: line });
  assert.equal(out.chars[0].how, 'recipe:arm-to-bottom');
  const fill = y => { let n = 0; for (let x = 0; x < out.w; x++) { const o = (y * out.w + x) * 4; if (out.rgba[o] > 200 && out.rgba[o + 3] > 200) n++; } return n; };
  const rows = []; for (let y = 0; y < out.h; y++) if (fill(y)) rows.push(fill(y));
  assert.ok(rows[0] >= 12 && rows.at(-1) >= 12, `top ${rows[0]} / foot ${rows.at(-1)}`);
});

// Fase 3S.1A.1 — acabamento dos rótulos compostos (opções do motor 2, desligadas por padrão).
test('engine 2 runs: letters that follow each other in an official line keep its native pixels (outline and shadow between them)', () => {
  const img = canvas(); letter(img, 10, 'I'); letter(img, 23, 'O'); letter(img, 36, 'I'); // merged outlines (1 px of fill-to-fill air less than two outlines)
  const line = segmentLine(img, W, [0, 0, 60, H], 'IOI'), lib = glyphLibrary([line], [], { v2: true });
  assert.deepEqual(compose(lib, 'IO', { reference: line, runs: false, heal: false }).rgba, compose(lib, 'IO', { reference: line }).rgba, 'options off = previous behaviour');
  const out = compose(lib, 'OI', { reference: line, runs: true });
  assert.deepEqual(out.chars.map(c => c.how), ['run', 'run']);
  // the composed O+I equals the source region from the O's left fill to the I's right outline, pixel for pixel (aligned on
  // the first fill pixel: the shared outline column between I and O may belong to either glyph)
  let fx = -1, fy = -1; for (let y = 0; y < out.h && fx < 0; y++) for (let x = 0; x < out.w; x++) if (out.rgba[(y * out.w + x) * 4] > 200 && out.rgba[(y * out.w + x) * 4 + 3] > 200) { fx = x; fy = y; break; }
  const dx = fx - 23, dy = fy - 8;
  for (let y = 6; y < 28; y++) for (let x = 23; x < 48; x++) {
    const s = (y * W + x) * 4, d = ((y + dy) * out.w + x + dx) * 4;
    assert.deepEqual([...out.rgba.subarray(d, d + 4)], [...img.subarray(s, s + 4)], `pixel ${x},${y}`);
  }
});

test('engine 2 heal: halo pixels of a neighbouring line cut by the source rectangle are dropped and the letter gets its own halo', () => {
  const img = canvas();
  rect(img, 0, 0, 60, 10, [40, 20, 10, 255]); rect(img, 4, 0, 50, 8, [250, 250, 240, 255]); // line above: fill to row 7, outline rows 8-9 (touching the I's halo)
  rect(img, 10, 10, 14, 18, [40, 20, 10, 255]); rect(img, 12, 12, 10, 14, [250, 250, 240, 255]); // I (fill 12..21 x 12..25, 2-px outline)
  letter(img, 34, 'O');
  const art = Buffer.from(img), line = segmentLine(art, W, [0, 8, 60, 24], 'IO');
  Object.defineProperty(line, 'art', { value: { rgba: art, width: W } });
  const full = segmentLine(img, W, [26, 4, 34, 28], 'O'), lib = glyphLibrary([line, full], [], { v2: true });
  const wide = o => { const b = inkBox(o.rgba, o.w, o.h, 3); return b.w; };
  const plain = compose(lib, 'I', { reference: line }), healed = compose(lib, 'I', { reference: line, heal: true });
  assert.ok(wide(plain) > 14, `without heal the cut rows of the line above stay glued to the I (${wide(plain)} px)`);
  assert.ok(wide(healed) <= 15, `with heal only the I and its own halo remain (${wide(healed)} px)`);
});

test('engine 2 fit "tracking": a label slightly wider than the budget is narrowed by whole pixels, never resampled', () => {
  const img = canvas(); letter(img, 10, 'I'); letter(img, 30, 'O'); letter(img, 90, 'I');
  const blocks = []; for (let by = 0; by < H / 4; by++) for (let bx = 0; bx < W / 4; bx++) blocks.push([bx, by]);
  const data = encodeBlocks(Buffer.alloc(W * H), img, W, blocks), rgba = decodeBc7(data, W, H), tex = { width: W, height: H, data, rgba };
  const styles = { s: [['en', [0, 0, 48, H], 'IO']] }, op = { id: 'x', rect: [72, 0, 56, H], en: 'I', pt: 'II', style: 's', noBaseline: true };
  const natural = localizeTexture(tex, {}, styles, [{ ...op, maxWidth: 200 }], null, { engine: 2 }).report[0].placed[2];
  const r = localizeTexture(tex, {}, styles, [{ ...op, maxWidth: natural - 1, fit: 'tracking' }], null, { engine: 2 }).report[0];
  assert.equal(r.kind, 'compose'); assert.equal(r.scaleX, 1); assert.ok(r.tracking < 0 && r.placed[2] <= natural - 1, JSON.stringify(r));
  const old = localizeTexture(tex, {}, styles, [{ ...op, maxWidth: natural - 1 }], null, { engine: 2 }).report[0];
  assert.ok(old.scaleX < 1, 'without the option the label is resampled (previous behaviour)');
});

// Fase 3S.1B — produção em escala (opções do motor 2, desligadas por padrão).
test('engine 2 opaque: text drawn over a box shared by the versions is matted, recomposed and put back over the rebuilt box', () => {
  const box = () => { const img = canvas(); rect(img, 0, 0, W, H, [190, 60, 20, 255]); return img; };
  const en = box(); letter(en, 30, 'I'); letter(en, 50, 'O');
  const es = box(); letter(es, 20, 'O'); letter(es, 40, 'I'); letter(es, 60, 'O');
  const blocks = []; for (let by = 0; by < H / 4; by++) for (let bx = 0; bx < W / 4; bx++) blocks.push([bx, by]);
  const data = encodeBlocks(Buffer.alloc(W * H), en, W, blocks), rgba = decodeBc7(data, W, H), tex = { width: W, height: H, data, rgba };
  const esArt = decodeBc7(encodeBlocks(Buffer.alloc(W * H), es, W, blocks), W, H);
  const op = { id: 'x', rect: [10, 2, 80, 28], en: 'IO', pt: 'OIO', langs: { en: 'IO', es: 'OIO' }, noBaseline: true, runs: true, opaque: true };
  const r = localizeTexture(tex, { es: esArt }, {}, [op], null, { engine: 2 });
  assert.equal(r.report[0].kind, 'compose', JSON.stringify(r.report[0]));
  // the box outside the letters keeps its colour (no hole, no transparency); the corner far from the text is untouched
  for (const [x, y] of [[12, 3], [88, 28], [100, 15]]) { const o = (y * W + x) * 4; assert.ok(r.rgba[o + 3] > 250 && Math.abs(r.rgba[o] - rgba[o]) < 24, `box pixel ${x},${y}`); }
  assert.equal(localizeTexture(tex, { es: esArt }, {}, [{ ...op, opaque: false }], null, { engine: 2 }).report[0].kind, 'pending', 'without the option the opaque box is not a glyph source');
});

test('engine 2 pixcopy from another position and letters taken from an accented official letter', () => {
  const img = canvas(); letter(img, 10, 'I'); letter(img, 30, 'O');
  const blocks = []; for (let by = 0; by < H / 4; by++) for (let bx = 0; bx < W / 4; bx++) blocks.push([bx, by]);
  const data = encodeBlocks(Buffer.alloc(W * H), img, W, blocks), rgba = decodeBc7(data, W, H), tex = { width: W, height: H, data, rgba };
  const r = localizeTexture(tex, {}, {}, [{ id: 'cell', kind: 'pixcopy', source: 'en', rect: [64, 0, 32, 32], from: [24, 0], en: '', pt: 'O' }], null, { engine: 2 });
  for (let y = 0; y < H; y++) for (let x = 0; x < 32; x++) { const s = (y * W + 24 + x) * 4, d = (y * W + 64 + x) * 4; assert.deepEqual([...r.rgba.subarray(d, d + 4)], [...rgba.subarray(s, s + 4)]); }
  // an accented letter ("Í": body + mark above) lends its body when the plain letter is missing from every source
  const acc = canvas(); letter(acc, 10, 'O'); rect(acc, 30, 6, 14, 22, [40, 20, 10, 255]); rect(acc, 32, 8, 10, 18, [250, 250, 240, 255]); rect(acc, 33, 0, 8, 5, [40, 20, 10, 255]); rect(acc, 34, 1, 6, 3, [250, 250, 240, 255]);
  const line = segmentLine(acc, W, [0, 0, 60, H], 'OÍ'), lib = glyphLibrary([line], [], { v2: true });
  const out = compose(lib, 'IO', { reference: line });
  assert.equal(out.chars[0].how, 'unaccented'); assert.throws(() => compose(glyphLibrary([line]), 'IO', { reference: line }), /not available/, 'engine 1 never strips marks');
});

test('engine 2 bgMode row: a version whose text spans the whole box no longer drags the rebuilt background; the default interpolation is unchanged', () => {
  // box with a vertical gradient; the English text is short, the other version runs to the box edge (like "Reißzahn")
  const box = () => { const img = canvas(); for (let y = 0; y < H; y++) rect(img, 0, y, W, 1, [150 + y, 70, 30, 255]); return img; };
  const en = box(); letter(en, 40, 'I'); letter(en, 60, 'O');
  const de = box(); for (let x = 4; x < W - 12; x += 20) letter(de, x, x % 40 ? 'O' : 'I');
  const langs = { de };
  for (const mode of ['row', 'row-any']) {
    const bg = opaqueBackground(en, W, [0, 0, W, H], langs, 12, mode);
    for (const [x, y] of [[44, 10], [64, 16], [100, 20]]) { const o = (y * W + x) * 4; assert.ok(Math.abs(bg[o] - (150 + y)) <= 2 && bg[o + 1] === 70 && bg[o + 3] === 255, `${mode}: box colour at ${x},${y}`); }
  }
  // light text drawn at the same spot in every version is not taken as box by 'row' (it is by 'row-any', meant for dark text)
  const same = box(); for (let x = 4; x < W - 12; x += 20) rect(same, x, 0, 6, H, [250, 245, 230, 255]); const other = Buffer.from(same); letter(other, 50, 'O');
  const row = opaqueBackground(same, W, [0, 0, W, H], { de: other }, 12, 'row'); assert.ok(row[(10 * W + 52) * 4] < 200, 'the mode ignores light pixels shared by every version');
  assert.deepEqual(opaqueBackground(en, W, [0, 0, W, H], langs, 12), opaqueBackground(en, W, [0, 0, W, H], langs, 12, null), 'without the option nothing changes');
});

test('engine 2 pixcopy cut: the official sprite without the given columns, centred on transparent pixels, native bytes elsewhere', () => {
  const img = canvas(); letter(img, 10, 'I'); letter(img, 30, 'O'); letter(img, 50, 'O');
  const blocks = []; for (let by = 0; by < H / 4; by++) for (let bx = 0; bx < W / 4; bx++) blocks.push([bx, by]);
  const data = encodeBlocks(Buffer.alloc(W * H), img, W, blocks), rgba = decodeBc7(data, W, H), tex = { width: W, height: H, data, rgba };
  const op = { id: 'cut', kind: 'pixcopy', source: 'en', rect: [4, 0, 72, 32], en: 'IOO', pt: 'IO', cut: [28, 48], noBorderCheck: true };
  const r = localizeTexture(tex, {}, {}, [op], null, { engine: 2 });
  const cols = [...Array(72).keys()].map(i => 4 + i).filter(c => c < 28 || c >= 48), off = Math.floor((72 - cols.length) / 2);
  for (let y = 0; y < H; y++) {
    for (let k = 0; k < off; k++) assert.equal(r.rgba[(y * W + 4 + k) * 4 + 3] <= 8, true, 'left margin transparent');
    cols.forEach((c, k) => { const s = (y * W + c) * 4, d = (y * W + 4 + off + k) * 4; for (let ch = 0; ch < 4; ch++) assert.ok(Math.abs(r.rgba[d + ch] - rgba[s + ch]) <= 8, `column ${c}`); });
  }
  assert.equal(r.report[0].kind, 'pixcopy'); assert.deepEqual(r.report[0].cut, [28, 48]);
  const bad = localizeTexture(tex, {}, {}, [{ ...op, cut: [2, 30] }], null, { engine: 2 }).report[0];
  assert.equal(bad.kind, 'pending'); assert.match(bad.error, /cut outside/);
});

test('engine 2 cedilla "hook": opt-in shape for a synthetic cedilla; unset keeps the original shape and leaves no state behind', () => {
  const img = canvas(); letter(img, 10, 'I'); letter(img, 30, 'O');
  const line = segmentLine(img, W, [0, 0, 60, H], 'Ic'), lib = glyphLibrary([line], [], { v2: true });
  const draw = shape => { lib.cedillaShape = shape; const o = compose(lib, 'ç', { reference: line }); return { o, ink: inkBox(o.rgba, o.w, o.h) }; };
  const before = draw(null), hook = draw('hook'), after = draw(null);
  assert.ok(before.o.rgba.equals(after.o.rgba), 'turning the option off restores the original cedilla exactly');
  assert.ok(!hook.o.rgba.equals(before.o.rgba), 'the hook is a different shape');
  assert.equal(hook.o.chars[0].how.endsWith('cedilla:synthetic'), true);
  // the hook hangs under the letter and touches it (no detached blob)
  const baseBottom = before.o.baseline;
  assert.ok(hook.ink.y1 > baseBottom, 'the cedilla goes below the baseline');
  let joined = false; for (let x = 0; x < hook.o.w && !joined; x++) { const a = y => hook.o.rgba[(y * hook.o.w + x) * 4 + 3]; joined = a(baseBottom - 1) > 0 && a(baseBottom + 1) > 0; }
  assert.ok(joined, 'the cedilla is attached to the letter');
});

test('matte decontaminate: an edge pixel mixed with the box colour keeps its coverage as alpha and the text colour, only with the option', () => {
  const F = [235, 217, 175, 255], B = [40, 80, 200, 255], mix = [0, 1, 2].map(c => Math.round((F[c] + B[c]) / 2)).concat(255);
  const src = Buffer.from([...F, ...mix, ...B, ...F, ...F, ...F]), bg = Buffer.from([...B, ...B, ...B, ...B, ...B, ...B]);
  const plain = Buffer.from(src); matte(plain, src, bg, 6, [0, 0, 6, 1]);
  assert.deepEqual([...plain.subarray(4, 7)], mix.slice(0, 3), 'without the option the colour stays mixed');
  const clean = Buffer.from(src); matte(clean, src, bg, 6, [0, 0, 6, 1], [24, 64], true);
  for (let c = 0; c < 3; c++) assert.ok(Math.abs(clean[4 + c] - F[c]) <= 2, 'edge pixel takes the text colour');
  assert.ok(Math.abs(clean[7] - 128) <= 8, `edge alpha is the coverage (${clean[7]})`);
  assert.equal(clean[11], 0, 'the box stays transparent'); assert.equal(clean[3], 255, 'the core stays opaque');
});

test('engine 2 decontaminate is isolated per op: another op borrowing the same box reads the shared, untouched cutout', () => {
  const box = () => { const img = canvas(); rect(img, 0, 0, W, H, [190, 60, 20, 255]); return img; };
  const en = box(); letter(en, 12, 'I'); letter(en, 32, 'O'); letter(en, 76, 'I'); letter(en, 96, 'O');
  const es = box(); for (const x of [4, 24, 44, 68, 88, 108]) letter(es, x, x === 24 || x === 88 ? 'I' : 'O');
  const blocks = []; for (let by = 0; by < H / 4; by++) for (let bx = 0; bx < W / 4; bx++) blocks.push([bx, by]);
  const data = encodeBlocks(Buffer.alloc(W * H), en, W, blocks), rgba = decodeBc7(data, W, H), tex = { width: W, height: H, data, rgba };
  const esArt = decodeBc7(encodeBlocks(Buffer.alloc(W * H), es, W, blocks), W, H);
  const A = { id: 'a', rect: [2, 2, 60, 28], en: 'IO', pt: 'OI', langs: { en: 'IO', es: 'OIO' }, noBaseline: true, opaque: true, bgMode: 'row' };
  const B = { id: 'b', rect: [66, 2, 60, 28], en: 'IO', pt: 'OI', langs: { en: 'IO', es: 'OIO' }, noBaseline: true, opaque: true, bgMode: 'row', extraLines: [['es', [2, 2, 60, 28], 'OIO']] };
  const run = decon => localizeTexture(tex, { es: esArt }, {}, [{ ...B, decontaminate: decon }, A], null, { engine: 2 });
  const off = run(false), on = run(true);
  assert.equal(on.report.find(r => r.id === 'a').kind, 'compose'); assert.equal(on.report.find(r => r.id === 'b').kind, 'compose');
  for (let y = 0; y < H; y++) for (let x = 0; x < 64; x++) { const o = (y * W + x) * 4; assert.deepEqual([...on.rgba.subarray(o, o + 4)], [...off.rgba.subarray(o, o + 4)], `op a pixel ${x},${y}`); }
});

// Fase 3S.1C.2 — métricas sem erosão (trueMetrics), normalização de cor por operação e reconstrução por canal alfa (alphaRebuild).
test('engine 2 trueMetrics and normalizeColor: un-eroded baseline/x-height alignment and isolated colour normalization', () => {
  const box = rgb => { const img = canvas(); rect(img, 0, 0, W, H, rgb); return img; };
  const en = box([190, 60, 20, 255]);
  // Two touching letters in ES (need erosion k > 0 to split) shifted 1 px higher than EN, on a differently tinted box
  rect(en, 12, 8, 8, 18, [242, 226, 198, 255]); rect(en, 30, 8, 8, 18, [242, 226, 198, 255]);
  rect(en, 76, 8, 8, 18, [40, 90, 180, 255]); // blue second pill on the right
  const es = box([190, 60, 20, 255]);
  rect(es, 8, 7, 8, 18, [242, 226, 198, 255]); rect(es, 16, 12, 1, 8, [242, 226, 198, 200]); rect(es, 17, 7, 8, 18, [242, 226, 198, 255]);
  rect(es, 72, 4, 52, 24, [40, 90, 180, 255]); rect(es, 80, 8, 8, 18, [224, 212, 186, 255]); rect(es, 96, 8, 8, 18, [224, 212, 186, 255]);
  rect(en, 72, 4, 52, 24, [40, 90, 180, 255]); rect(en, 80, 8, 8, 18, [224, 212, 186, 255]); rect(en, 96, 8, 8, 18, [224, 212, 186, 255]);
  const blocks = []; for (let by = 0; by < H / 4; by++) for (let bx = 0; bx < W / 4; bx++) blocks.push([bx, by]);
  const data = encodeBlocks(Buffer.alloc(W * H), en, W, blocks), rgba = decodeBc7(data, W, H), tex = { width: W, height: H, data, rgba };
  const esArt = decodeBc7(encodeBlocks(Buffer.alloc(W * H), es, W, blocks), W, H);
  const esMatted = canvas();
  rect(esMatted, 8, 7, 8, 18, [242, 226, 198, 255]); rect(esMatted, 16, 12, 1, 2, [242, 226, 198, 255]); rect(esMatted, 17, 7, 8, 18, [242, 226, 198, 255]);
  const segDefault = segmentLine(esMatted, W, [4, 2, 32, 28], 'ab');
  const segTrue = segmentLine(esMatted, W, [4, 2, 32, 28], 'ab', { trueMetrics: true });
  assert.ok(segDefault.erode > 0, 'touching bridge requires erosion to split');
  assert.equal(segTrue.erode, 0);
  assert.ok(segTrue.baseline > segDefault.baseline, 'un-eroded baseline is never shrunk upward by erosion');
  const opClean = { id: 'p1', rect: [4, 2, 56, 28], en: 'II', pt: 'ab', langs: { en: 'II', es: 'ab' }, opaque: true, bgMode: 'row', decontaminate: true, normalizeColor: true, trueMetrics: true, extraLines: [['es', [74, 4, 48, 24], 'cd']] };
  const opUntouched = { id: 'p2', rect: [74, 4, 48, 24], en: 'II', pt: 'II', langs: { en: 'II', es: 'II' }, opaque: true, bgMode: 'row' };
  const rOn = localizeTexture(tex, { es: esArt }, {}, [opClean, opUntouched], null, { engine: 2 });
  const rOff = localizeTexture(tex, { es: esArt }, {}, [opUntouched], null, { engine: 2 });
  assert.equal(rOn.report[0].kind, 'compose');
  for (let y = 0; y < H; y++) for (let x = 72; x < W; x++) { const o = (y * W + x) * 4; assert.deepEqual([...rOn.rgba.subarray(o, o + 4)], [...rOff.rgba.subarray(o, o + 4)], `untouched op pixel ${x},${y}`); }
});

test('engine 2 alphaRebuild: fuses serif cedilla into glyph coverage without inner dark seam and rebuilds stroked badges cleanly', () => {
  const img = canvas(); letter(img, 10, 'O'); letter(img, 34, 'I');
  const line = segmentLine(img, W, [0, 0, 60, H], 'co'), lib = glyphLibrary([line], [], { v2: true });
  const fused = compose(lib, 'çõ', { reference: line, runs: true, alphaRebuild: { mode: 'styled', strokeW: 2.2 } });
  const plain = compose(lib, 'co', { reference: line });
  assert.ok(fused.inkBox.h > plain.inkBox.h, 'cedilla and tilde extend vertical ink');
  assert.ok(fused.bodyBox.h < fused.inkBox.h, 'bodyBox excludes fused diacritics for baseline alignment');
  // At the bottom of c where the neck joins, interior fill stays light (no dark outline wall cutting across the join)
  let neckLight = false;
  const joinY = fused.baseline;
  for (let x = 0; x < fused.w; x++) { const o = (joinY * fused.w + x) * 4; if (fused.rgba[o] > 200 && fused.rgba[o + 3] > 240) neckLight = true; }
  assert.equal(neckLight, true, 'the cedilla neck shares the inner fill across the baseline without an outline wall');
  // Stroked mode (coloured fill inside a light outer border)
  const badge = canvas();
  rect(badge, 6, 4, 20, 24, [245, 235, 210, 255]); rect(badge, 10, 8, 12, 16, [130, 148, 10, 255]);
  rect(badge, 32, 4, 16, 24, [245, 235, 210, 255]); rect(badge, 36, 8, 8, 16, [130, 148, 10, 255]);
  const bLine = segmentLine(badge, W, [0, 0, 56, H], 'Do', { coreSource: 'sat-high' }), bLib = glyphLibrary([bLine], [], { v2: true });
  const st = compose(bLib, 'Doo', { reference: bLine, alphaRebuild: { mode: 'stroked', strokeW: 3.0, pgap: 2, harmonize: true }, maxWidth: 48 });
  assert.ok(st.inkBox.w <= 48, `stroked badge fits maxWidth (${st.inkBox.w})`);
  assert.deepEqual(st.bleedRgb.length, 3);
});

// Fase 3S.1C.2 (correções do Claude sobre o alphaRebuild): num estilo de contorno saturado em volta de preenchimento neutro (o
// menu de título selecionado), a cobertura vem da saturação do pixel e o gradiente só usa linhas neutras; o descendente de um
// glifo-fonte não herda o tom do contorno, mesmo quando suas últimas linhas trazem a franja azul e a linha de referência não tem descendentes.
test('engine 2 alphaRebuild styled: a descender on a saturated outline keeps a neutral fill (no outline tint)', () => {
  const blue = [8, 65, 153, 255], HH = 48, WW = 96, img = Buffer.alloc(WW * HH * 4);
  const r = (x, y, w, h, c) => { for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) img.set(c, (j * WW + i) * 4); };
  const fill = y => { const g = y < 14 ? 252 : y < 20 ? 196 : 238; return [g, g, g, 255]; }; // white top, grey band, light bottom
  const glyph = (x, bottom) => { r(x - 3, 5, 16, bottom - 2, blue); for (let y = 8; y < bottom; y++) r(x, y, 10, 1, fill(Math.min(y, 25))); };
  glyph(10, 26); glyph(40, 38); // "I" on the baseline, "j" with a descender
  r(40, 37, 10, 1, [200, 212, 236, 255]); // the descender's last row carries the outline's fringe
  const line = segmentLine(img, WW, [0, 0, 64, HH], 'Ij'), lib = glyphLibrary([line], [], { v2: true });
  const o = compose(lib, 'jI', { reference: line, alphaRebuild: { mode: 'styled', strokeW: 3, shadow: false } });
  let worst = 0;
  for (let y = 0; y < o.h; y++) for (let x = 0; x < o.w; x++) {
    const p = (y * o.w + x) * 4; if (o.rgba[p + 3] < 255) continue;
    const L = q => (o.rgba[q] + o.rgba[q + 1] + o.rgba[q + 2]) / 3, c = [o.rgba[p], o.rgba[p + 1], o.rgba[p + 2]];
    // interior fill pixels only (the anti-aliased edge legitimately mixes in the outline)
    if (x > 1 && y > 1 && x < o.w - 2 && y < o.h - 2 && [-2, 2].every(d => L(p + d * 4) > 150 && L(p + d * o.w * 4) > 150) && L(p) > 150) worst = Math.max(worst, Math.max(...c) - Math.min(...c)); // light (fill) pixels only
  }
  assert.ok(worst <= 16, `fill pixels stay neutral (max chroma ${worst})`);
});
