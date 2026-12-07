// Tabelas de tradução sobre um TEXT_CFG sintético (sem dados do jogo): reconstrução, layout, tokens e exceções.
import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';
import { parseTextCfg } from '../ferramentas/lib/text-cfg.mjs';
import { rebuildText, tokenProblems } from '../ferramentas/lib/textos.mjs';
import { xorAt } from '../ferramentas/lib/payload.mjs';

const align = (n, a) => Math.ceil(n / a) * a;
const nameHash = s => (~crc32(Buffer.from(s, 'utf8'))) >>> 0;
/** Monta um TEXT_CFG mínimo: registros (chave escalar + texto) que apontam para o conjunto de strings. */
function makeCfg(strings, refs) {
  const type = 'TEST_TEXT_INFO', records = [];
  refs.forEach((ref, i) => {
    const count = 2, size = align(5 + Math.ceil(count / 4), 4), h = Buffer.alloc(size);
    h.writeUInt32LE(nameHash(type)); h[4] = count; h[5] = 0b0001; // campo 0 escalar (1), campo 1 texto (0)
    const f = Buffer.alloc(16); f.writeBigUInt64LE(BigInt(i), 0); records.push(Buffer.concat([h, f]), ref);
  });
  const offsets = []; let len = 0;
  const pool = Buffer.concat(strings.map(s => { offsets.push(len); const b = Buffer.from(s + '\0', 'utf8'); len += b.length; return b; }));
  const recs = Buffer.concat(records.map(r => typeof r === 'number' ? (() => { const b = Buffer.alloc(0); return b; })() : r));
  // grava os deslocamentos de texto
  let cursor = 0; const out = [];
  for (const r of records) { if (typeof r === 'number') { const last = out.at(-1); last.writeBigUInt64LE(BigInt(offsets[r]), last.length - 8); continue; } out.push(Buffer.from(r)); cursor += r.length; }
  const body = Buffer.concat(out), poolOffset = align(16 + body.length, 16);
  const head = Buffer.alloc(16); [refs.length, poolOffset, pool.length, strings.length].forEach((v, i) => head.writeUInt32LE(v, i * 4));
  const poolEnd = poolOffset + pool.length, auxOffset = align(poolEnd, 16);
  const names = Buffer.from(type + '\0', 'utf8'), entries = Buffer.alloc(8); entries.writeUInt32LE(nameHash(type));
  const auxBody = Buffer.concat([entries, names]), auxSize = align(16 + auxBody.length, 16), aux = Buffer.alloc(auxSize);
  aux.writeUInt32LE(auxSize, 0); aux.writeUInt32LE(1, 4); aux.writeUInt32LE(24, 8); aux.writeUInt32LE(names.length, 12); auxBody.copy(aux, 16);
  const footer = Buffer.alloc(16); Buffer.from([1, 0x74, 0x32, 0x62]).copy(footer);
  return Buffer.concat([head, body, Buffer.alloc(poolOffset - 16 - body.length), pool, Buffer.alloc(auxOffset - poolEnd, 0xff), aux, footer]);
}
const doc = entradas => ({ recurso: 'teste.cfg.bin', membro: null, entradas });

test('o TEXT_CFG sintético é válido', () => {
  const m = parseTextCfg(makeCfg(['Hello <A>', 'Bye'], [0, 1]));
  assert.deepEqual(m.strings.map(s => s.text), ['Hello <A>', 'Bye']);
});
test('a tabela troca só as entradas indicadas e faz ida e volta', () => {
  const base = makeCfg(['Hello <A>', 'Bye'], [0, 1]);
  const { bytes } = rebuildText(doc([{ i: 1, pt: 'Tchau' }]), base);
  assert.deepEqual(parseTextCfg(bytes).strings.map(s => s.text), ['Hello <A>', 'Tchau']);
  assert.ok(rebuildText(doc([]), base).bytes.equals(base), 'tabela vazia reproduz o original');
});
test('layout acrescenta entradas e redireciona referências', () => {
  const base = makeCfg(['Shared', 'Other'], [0, 0]);
  const { bytes } = rebuildText({ ...doc([{ i: 0, pt: 'Comum' }, { i: 2, pt: 'Separada' }]), layout: { strings: 3, refs: [[0], [2]] } }, base);
  const m = parseTextCfg(bytes);
  assert.deepEqual(m.strings.map(s => s.text), ['Comum', 'Other', 'Separada']);
  assert.deepEqual(m.records.map(r => r.fields[1].stringIndex), [0, 2]);
});
test('índices inválidos e entradas novas sem texto são recusados', () => {
  const base = makeCfg(['A', 'B'], [0, 1]);
  assert.throws(() => rebuildText(doc([{ i: 5, pt: 'x' }]), base), /Índice inválido/);
  assert.throws(() => rebuildText(doc([{ i: 0, pt: 'x' }, { i: 0, pt: 'y' }]), base), /Índice inválido/);
  assert.throws(() => rebuildText({ ...doc([]), layout: { strings: 3, refs: [[0], [1]] } }, base), /sem texto/);
});
test('tags alteradas são apontadas, salvo exceção registrada para o texto exato', () => {
  const base = makeCfg(['Hello <A>', 'Bye'], [0, 1]), d = doc([{ i: 0, pt: 'Olá' }]);
  const { model } = rebuildText(d, base);
  assert.equal(tokenProblems(d, model).length, 1);
  assert.equal(tokenProblems(doc([{ i: 0, pt: 'Olá <A>' }]), model).length, 0);
});
test('a diferença XOR é simétrica com o original repetido', () => {
  const base = Buffer.from([1, 2, 3]), out = Buffer.from([9, 9, 9, 9, 9]);
  const d = xorAt(Buffer.from(out), base, 0);
  assert.deepEqual(xorAt(d, base, 0), out);
});
