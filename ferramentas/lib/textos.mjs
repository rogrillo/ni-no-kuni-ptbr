// Tabelas de tradução (traducao/textos/**.json) → recursos TEXT_CFG, e edição por planilha CSV.
// A tabela guarda só o português, pelo índice da entrada no conjunto de strings do original; o inglês vem da sua instalação.
import fs from 'node:fs';
import path from 'node:path';
import { parseTextCfg, serializeTextCfg, validateProtected, protectedTokens } from './text-cfg.mjs';
import { inspectHp10 } from './hp10-inspect.mjs';
import { RAIZ, DIR, check, sha256, listJson, readJson, writeFile, json, original, log } from './base.mjs';

export const TEXTOS = path.join(RAIZ, 'traducao/textos');
const EXCECOES = path.join(RAIZ, 'traducao/excecoes-tokens.json');

export function loadTables(filter = null) {
  return listJson(TEXTOS).map(f => ({ file: f, doc: readJson(f) }))
    .filter(t => !filter || t.doc.recurso.includes(filter));
}
let exceptions = null;
function exceptionFor(doc, e) {
  if (!exceptions) exceptions = new Map((fs.existsSync(EXCECOES) ? readJson(EXCECOES).itens : []).map(x => [`${x.recurso}#${x.i}`, x]));
  const x = exceptions.get(`${doc.recurso}#${e.i}`);
  return x && x.ptSha256 === sha256(Buffer.from(e.pt, 'utf8')) ? x : null;
}
/** Bytes TEXT_CFG originais da tabela (arquivo inteiro ou membro de pacote). */
export function originalText(doc, bytes = original(doc.recurso)) {
  check(sha256(bytes) === doc.original.sha256, `Original diferente do esperado: ${doc.recurso}`);
  if (!doc.membro) return bytes;
  const m = inspectHp10(bytes).members.find(x => x.name === doc.membro);
  check(m, `Membro ${doc.membro} ausente em ${doc.recurso}`);
  return m.bytes;
}
/** Problemas de tokens (tags, códigos de controle, placeholders) que não são exceções registradas. */
export function tokenProblems(doc, model) {
  const out = [];
  for (const e of doc.entradas) {
    const o = model.strings[e.i]?.text;
    if (o === undefined) continue; // entrada nova do layout (conjunto separado da gramática)
    const errors = validateProtected(o, e.pt);
    if (errors.length && !exceptionFor(doc, e)) out.push(`${doc.recurso} #${e.i}: ${errors.join('; ')}`);
  }
  return out;
}
/** Reconstrói o TEXT_CFG: original + entradas da tabela (+ layout, quando a tabela separa entradas do conjunto). */
export function rebuildText(doc, bytes) {
  const A = parseTextCfg(bytes, doc.recurso), C = structuredClone(A);
  if (doc.layout) {
    check(doc.layout.refs.length === A.records.length, `Layout incompatível: ${doc.recurso}`);
    C.strings = Array.from({ length: doc.layout.strings }, (_, i) => ({ index: i, offset: 0, text: A.strings[i]?.text }));
    C.records.forEach((r, i) => { let k = 0; for (const q of r.fields) if (q.type === 0) q.stringIndex = doc.layout.refs[i][k++]; check(k === doc.layout.refs[i].length, `Layout incompatível: ${doc.recurso}`); });
  }
  const seen = new Set();
  for (const e of doc.entradas) {
    check(Number.isInteger(e.i) && e.i >= 0 && e.i < C.strings.length && !seen.has(e.i), `Índice inválido ${e.i} em ${doc.recurso}`);
    check(typeof e.pt === 'string' && !e.pt.includes('\0'), `Texto inválido #${e.i} em ${doc.recurso}`);
    seen.add(e.i); C.strings[e.i].text = e.pt;
  }
  check(C.strings.every(s => typeof s.text === 'string'), `Entrada nova sem texto em ${doc.recurso}`);
  return { bytes: serializeTextCfg(C), model: A };
}

// ---------------- edição por CSV
const cell = v => { const s = String(v ?? ''); return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s; };
function parseCsv(text) {
  const rows = []; let row = [], v = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { v += '"'; i++; } else if (c === '"') q = false; else v += c; continue; }
    if (c === '"') q = true; else if (c === ',') { row.push(v); v = ''; } else if (c === '\n') { row.push(v.replace(/\r$/, '')); rows.push(row); row = []; v = ''; } else v += c;
  }
  if (v !== '' || row.length) { row.push(v); rows.push(row); }
  return rows;
}
const COLS = ['recurso', 'membro', 'i', 'refs', 'ingles', 'portugues', 'estado'];
/** Planilha com inglês (da sua cópia) e português lado a lado. Fica em trabalho/edicao, fora do Git. */
export function exportCsv(filter, { all = false } = {}) {
  check(filter, 'Informe um filtro de recurso, p. ex. "eva0010" ou "item_text".');
  const lines = [COLS.join(',')];
  for (const { doc } of loadTables(filter)) {
    const A = parseTextCfg(originalText(doc), doc.recurso), byI = new Map(doc.entradas.map(e => [e.i, e]));
    const indexes = all ? A.strings.map(s => s.index) : doc.entradas.map(e => e.i);
    for (const i of indexes) {
      const e = byI.get(i), en = A.strings[i]?.text ?? '';
      if (all && !e && (!en.trim() || /^LAST_UPDATE/.test(en))) continue;
      lines.push([doc.recurso, doc.membro ?? '', i, (e?.refs ?? []).join(' '), en, e?.pt ?? '', e?.estado ?? 'sem-traducao'].map(cell).join(','));
    }
  }
  const out = path.join(DIR.edicao, filter.replace(/[^\w.-]+/g, '_') + '.csv');
  writeFile(out, '﻿' + lines.join('\r\n') + '\r\n');
  log(`${lines.length - 1} linha(s) em ${out}`);
  return out;
}
/** Importa a planilha: só a coluna portugues é lida. Linhas alteradas passam a needs_review com o ator informado. */
export function importCsv(file, ator) {
  check(ator, 'Informe quem revisou (--ator).');
  const rows = parseCsv(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
  check(rows[0]?.join(',') === COLS.join(','), 'Cabeçalho da planilha inesperado.');
  const tables = new Map(loadTables().map(t => [t.doc.recurso, t]));
  const changed = new Map(), problems = [];
  for (const r of rows.slice(1)) {
    if (r.length < COLS.length) continue;
    const [recurso, , i, , ingles, pt] = r, t = tables.get(recurso);
    check(t, `Recurso desconhecido na planilha: ${recurso}`);
    const idx = Number(i), entries = t.doc.entradas, cur = entries.find(e => e.i === idx);
    if ((cur?.pt ?? '') === pt) continue;
    if (!pt) { problems.push(`${recurso} #${idx}: português vazio (para remover, edite a tabela)`); continue; }
    const errors = validateProtected(ingles, pt);
    if (errors.length) { problems.push(`${recurso} #${idx}: ${errors.join('; ')}`); continue; }
    if (cur) Object.assign(cur, { pt, estado: 'needs_review', revisao: (cur.revisao ?? 0) + 1, ator });
    else { entries.push({ i: idx, pt, estado: 'needs_review', revisao: 1, ator }); entries.sort((a, b) => a.i - b.i); }
    changed.set(recurso, t);
  }
  if (problems.length) throw new Error('Planilha recusada, nada foi gravado:\n' + problems.join('\n'));
  for (const t of changed.values()) writeFile(t.file, json(t.doc));
  log(`${changed.size} tabela(s) atualizada(s).`);
  return changed.size;
}
export { protectedTokens };
