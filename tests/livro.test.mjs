// Fase 3S.2A — Compêndio do Mago: testes rápidos (sintéticos; o teste do livro real só roda com NNK_BOOK).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {block, png, readPng, indexBook, crop} from '../ferramentas/livro/lib/compendio-book.mjs';
import {languageBlocks, dilateBlocks, recoverPaper, textBoxes} from '../ferramentas/livro/lib/compendio-paper.mjs';
import {splitByComponents, markFromGlyph, fitSpacing, buildAtlas, glyphFor, layoutLine} from '../ferramentas/livro/lib/compendio-glyphs.mjs';

test('BC3 usa os quatro índices RGB mesmo se a primeira cor for menor', () => {
  const d = Buffer.alloc(16), r = Buffer.alloc(64);
  d[0] = 255; d.writeUInt16LE(0x001f, 8); d.writeUInt16LE(0xf800, 10); d[12] = 0xe4;
  block(d, 0, r, 0, 16);
  assert.deepEqual([...r.subarray(0, 16)], [0, 0, 255, 255, 255, 0, 0, 255, 85, 0, 170, 255, 170, 0, 85, 255]);
});

test('PNG grava e relê RGBA sem perda; recorte copia as linhas certas', () => {
  const W = 5, H = 3, rgba = Buffer.alloc(W * H * 4);
  for (let i = 0; i < rgba.length; i++) rgba[i] = (i * 37) & 255;
  const back = readPng(png({width: W, height: H, rgba}));
  assert.equal(back.width, W); assert.equal(back.height, H);
  assert(back.rgba.equals(rgba));
  const c = crop(back, [1, 1, 3, 2]);
  assert(c.rgba.subarray(0, 12).equals(rgba.subarray((1 * W + 1) * 4, (1 * W + 4) * 4)));
});

// papel sintético com textura leve; "tinta" = traços escuros
const paper = (W, H) => { const b = Buffer.alloc(W * H * 4); for (let p = 0; p < W * H; p++) { const t = ((p * 7919) % 13) - 6; b[p * 4] = 228 + t; b[p * 4 + 1] = 208 + t; b[p * 4 + 2] = 168 + t; b[p * 4 + 3] = 255; } return b; };
const ink = (b, W, [x0, y0, w, h], v = 40) => { for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) { const i = (y * W + x) * 4; b[i] = v; b[i + 1] = v - 10; b[i + 2] = v - 20; } };

test('recoverPaper remove a tinta inglesa e não toca blocos sem idioma', () => {
  const W = 64, H = 48, base = paper(W, H);
  const en = {width: W, height: H, rgba: Buffer.from(base)}, es = {width: W, height: H, rgba: Buffer.from(base)}, fr = {width: W, height: H, rgba: Buffer.from(base)};
  // texto inglês e textos estrangeiros em lugares diferentes da mesma linha
  ink(en.rgba, W, [8, 12, 2, 10]); ink(en.rgba, W, [12, 16, 10, 2]); ink(en.rgba, W, [30, 12, 2, 10]);
  ink(es.rgba, W, [20, 12, 2, 10]); ink(fr.rgba, W, [40, 14, 6, 2]);
  const blocks = dilateBlocks(languageBlocks(en, [es, fr]), 1);
  assert(textBoxes(blocks, 3, 2, 1).length >= 1);
  const r = recoverPaper(en, [{lang: 'es', img: es, exact: true}, {lang: 'fr', img: fr, exact: true}], blocks, {cleanTol: 12, twinTol: 30});
  let worst = 0;
  for (let p = 0; p < W * H; p++) for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(r.img.rgba[p * 4 + c] - base[p * 4 + c]));
  assert(worst <= 24, 'resto de tinta: ' + worst);
  // fora da máscara os pixels continuam byte a byte
  for (let y = 36; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4; assert.equal(r.img.rgba[i], en.rgba[i]); }
});

test('splitByComponents separa par com crenagem (colunas sobrepostas) por componente', () => {
  // "V" inclinado e "e" que entra sob o braço: colunas 6–9 têm tinta das duas letras
  const w = 20, h = 12, alpha = new Float32Array(w * h);
  for (let y = 0; y < 8; y++) for (let x = 1 + (y >> 1); x < 4 + (y >> 1) + 2; x++) alpha[y * w + x] = 1; // V (diagonal)
  for (let y = 9; y < 12; y++) for (let x = 7; x < 13; x++) alpha[y * w + x] = 1;                       // e, sob o braço
  const run = [{x0: 1, x1: 7}, {x0: 7, x1: 13}];
  const out = splitByComponents({alpha, w, h}, [0, h], run);
  assert(out && out.length === 2);
  assert(out[0].x1 > 7, 'o V mantém o braço que passa da coluna de corte');
  assert.equal(out[1].x0, 7);
  // cada peça só tem a própria tinta
  const m = g => g.alpha.reduce((s, v) => s + v, 0);
  assert.equal(m(out[1]), 18);
});

test('markFromGlyph recorta o acento acima da altura-x e mede o vão', () => {
  const xh = 10, w = 8, h = 16, alpha = new Float32Array(w * h);
  for (let y = 6; y < 16; y++) for (let x = 1; x < 7; x++) alpha[y * w + x] = 1; // corpo: topo em −10
  for (let y = 0; y < 3; y++) for (let x = 3 + y; x < 5 + y; x++) alpha[y * w + x] = 1; // acento
  const m = markFromGlyph({ch: 'é', w, h, top: -16, xh, alpha, src: 't'}, 'acute');
  assert(m && m.real && m.type === 'acute');
  assert.equal(m.h, 3);
  assert(Math.abs(m.gap - 0.3) < 1e-9, 'vão de 3 px = 0,3 xh: ' + m.gap);
});

test('fitSpacing descarta pares desalinhados e limita os lados', () => {
  const inst = [];
  for (let i = 0; i < 6; i++) inst.push({ch: 'a', nextCh: 'b', gapAfter: 1, xh: 10});
  inst.push({ch: 'a', nextCh: 'b', gapAfter: 30, xh: 10}); // vão de 3 xh: desalinhamento
  inst.push({ch: 'Q', nextCh: 'u', gapAfter: -20, xh: 10}); // sobreposição exagerada: fora
  const s = fitSpacing(inst);
  assert.equal(s.pairs, 6);
  assert(s.R.a + s.L.b > 0.07 && s.R.a + s.L.b < 0.13);
  assert(s.R.Q === undefined);
  for (const v of [...Object.values(s.R), ...Object.values(s.L)]) assert(v >= -0.6 && v <= 0.35);
});

// atlas sintético: E, e acento de "é"; uma instância de "É" sem acento (recorte cortado) deve cair
function glyph(ch, w, top, h, extra = {}) { const a = new Float32Array(w * h).fill(1); return {ch, w, h, top, xh: 10, alpha: a, src: 's', q: 3, ...extra}; }
function accented(ch, bodyTop, bodyH) {
  const w = 8, h = bodyH + 5, alpha = new Float32Array(w * h);
  for (let y = 5; y < h; y++) for (let x = 1; x < 7; x++) alpha[y * w + x] = 1;
  for (let y = 0; y < 3; y++) for (let x = 3; x < 6; x++) alpha[y * w + x] = 1;
  return {ch, w, h, top: bodyTop - 5, xh: 10, alpha, src: 's', q: 3, cap: 14};
}
test('buildAtlas rejeita maiúscula acentuada sem acento; glyphFor compõe com a marca real', () => {
  const inst = [glyph('E', 8, -14, 14, {cap: 14}), glyph('E', 8, -14, 14, {cap: 14}), glyph('É', 8, -14, 14, {cap: 14}), accented('é', -10, 10), accented('é', -10, 10)];
  const atlas = buildAtlas(inst);
  assert(!atlas.byCh.has('É'), 'É sem acento ficou no atlas');
  assert(atlas.markBy.get('acute')?.some(m => m.real));
  const g = glyphFor(atlas, 'É', 10);
  assert(g && g.composed, 'É composto de E + acento');
  assert(g.top < -14, 'acento acima da versal');
});

test('glyphFor prefere letra-base + acento a pré-composta fora de escala', () => {
  const big = accented('á', -16, 16); big.xh = 16; // pré-composta de doador em corpo maior
  const inst = [glyph('a', 7, -10, 10), glyph('a', 7, -10, 10), big, accented('é', -10, 10)];
  const atlas = buildAtlas(inst);
  const g = glyphFor(atlas, 'á', 10);
  assert(g.composed, 'deveria compor a + acento');
  const line = layoutLine(atlas, 'aá', 10);
  assert.equal(line.missing?.length ?? 0, 0);
});

const book = process.env.NNK_BOOK;
test('livro real: índice EN com 171 aberturas LR e 90 multiplano', {skip: !book}, t => {
  const dir = path.join(book, 'en', 'BigData'), fd = fs.openSync(path.join(dir, 'gvd.dat'), 'r');
  t.after(() => fs.closeSync(fd));
  const idx = indexBook(dir, fd, false), lr = idx.images.filter(i => /^LR\d{4}$/.test(i.name));
  assert.equal(lr.length, 171);
  assert.equal(lr.filter(i => i.levels[1].some(tl => tl.a !== tl.b)).length, 90);
});
