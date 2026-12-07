import test from 'node:test';
import assert from 'node:assert/strict';
import {replaceRGB} from '../ferramentas/livro/lib/bc3-rgb.mjs';

const raw = Buffer.from('ff000000000000000000ffffffffffff', 'hex');
const decoded = Buffer.alloc(64);
for (let i = 0; i < 64; i += 4) decoded.set([170, 170, 170, 255], i);

test('identidade mantém os 16 bytes e devolve cópia', () => {
  const r = replaceRGB(raw, decoded, decoded);
  assert.deepEqual(r, raw); assert.notEqual(r, raw);
});
test('rejeita alterações de alfa e entradas truncadas', () => {
  const p = Buffer.from(decoded); p[7] = 1;
  assert.throws(() => replaceRGB(raw, decoded, p), /Alfa/);
  assert.throws(() => replaceRGB(raw.subarray(1), decoded, decoded));
  assert.throws(() => replaceRGB(raw, decoded, p.subarray(1)));
});
test('preto e branco exatos, índices em ordem, alfa intacto, resultado repetível', () => {
  const p = Buffer.from(decoded);
  for (let i = 0; i < 16; i++) p.fill(i % 2 ? 255 : 0, 4 * i, 4 * i + 3);
  const r = replaceRGB(raw, decoded, p);
  assert.deepEqual(r, replaceRGB(raw, decoded, p));
  assert.deepEqual(r.subarray(0, 8), raw.subarray(0, 8));
  const palette = [r.readUInt16LE(8), r.readUInt16LE(10)];
  for (let i = 0; i < 16; i++) assert.equal(palette[(r.readUInt32LE(12) >>> (2 * i)) & 3], i % 2 ? 65535 : 0);
});
test('cor uniforme representável sem degeneração da paleta', () => {
  for (const [rgb, code] of [[[255, 0, 0], 0xf800], [[0, 255, 0], 0x07e0], [[0, 0, 255], 31]]) {
    const p = Buffer.from(decoded);
    for (let i = 0; i < 64; i += 4) p.set(rgb, i);
    const r = replaceRGB(raw, decoded, p);
    assert.equal(r.readUInt16LE(8), code); assert.equal(r.readUInt32LE(12), 0);
  }
});
