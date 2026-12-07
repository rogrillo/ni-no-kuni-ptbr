#!/usr/bin/env node
// Orquestrador do desenvolvimento: da cópia original do jogo ao candidato traduzido e aos instaladores.
// Uso normal: .\nnk.ps1 [etapa] [opções]  (ou node ferramentas/nnk.mjs [etapa] [opções]). Ajuda: node ferramentas/nnk.mjs ajuda
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { RAIZ, TRABALHO, DIR, REFERENCIA_BETA, MANIFESTO_BETA, VERSAO_BETA, VERSAO_ANTERIOR, MANIFESTO_ANTERIOR, referencia, check, sha256, fileSha, readJson, writeFile, json, original, under, log } from './lib/base.mjs';
import { extract, findGame } from './lib/jogo.mjs';
import { loadTables, originalText, rebuildText, tokenProblems, exportCsv, importCsv } from './lib/textos.mjs';
import { loadSpecs, recipes, buildGraphic, graphicKey, replacePackageText, graphicBase } from './lib/graficos.mjs';
import { buildFontRepair } from './lib/font-repair.mjs';
import { LIVRO, download, extractDelta, applyBook, sameBook } from './lib/livro.mjs';
import { buildPayload } from './lib/payload.mjs';
import { buildInstallers, findGo } from './lib/instaladores.mjs';
import { testInstaller } from './lib/testar.mjs';

const AJUDA = `Etapas (cada uma pode rodar sozinha; "tudo" roda na ordem):
  ambiente                     confere Node, Go e Git
  extrair [--jogo <pasta>]     copia e confere os originais em trabalho/originais (somente leitura no jogo)
  textos [--recurso <filtro>]  tabelas de traducao/textos -> recursos de texto
  fontes                       acentos e til das duas fontes
  graficos [--pacote <filtro>] texturas dos menus pelas especificações (incremental)
  livro [--instalador <exe> | --baixar]  Compêndio a partir da diferença publicada na beta
  candidato                    textos + fontes + graficos + livro
  conferir                     compara o candidato com os arquivos da beta de referência (referencia/)
  payload                      diferenças XOR+gzip do candidato (trabalho/payload-N)
  instaladores [--go <go>] [--versao <v>]   EXE + TAR.GZ + LEIA-ME + SHA256SUMS (trabalho/dist-N)
  instaladores --historico --payload <payload da beta.1>   só o EXE da beta.1 pela receita da 4ABC (trabalho/historico-N)
  testar [--dist <pasta>] [--manter]   ciclo do instalador numa cópia isolada (temporária)
  tudo                         extrair, candidato, conferir, payload, instaladores, testar
  texto exportar <filtro> [--todas]      planilha inglês/português em trabalho/edicao
  texto importar <arquivo.csv> --ator <nome>   grava a coluna portugues nas tabelas
  simular|instalar|verificar|restaurar|recuperar --jogo <pasta>   roda o instalador gerado (ele pede confirmação)`;

function parse(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i];
    if (v.startsWith('--')) { const k = v.slice(2); if (['baixar', 'historico', 'todas', 'manter', 'forcar'].includes(k)) a[k] = true; else { check(argv[i + 1] !== undefined, `Falta o valor de ${v}`); a[k] = argv[++i]; } }
    else a._.push(v);
  }
  return a;
}
const filesDir = path.join(DIR.candidato, 'files');
const stateFile = path.join(DIR.candidato, 'estado.json');
const loadState = () => fs.existsSync(stateFile) ? readJson(stateFile) : {};
const saveState = s => writeFile(stateFile, json(s));
function put(state, p, bytes, key) { writeFile(under(filesDir, p), bytes); state[p] = { key, sha256: sha256(bytes) }; }
const fresh = (state, p, key) => state[p]?.key === key && fs.existsSync(under(filesDir, p));
const nextDir = prefix => { for (let n = 1; ; n++) { const d = path.join(TRABALHO, `${prefix}-${String(n).padStart(2, '0')}`); if (!fs.existsSync(d)) return d; } };
const latest = prefix => fs.existsSync(TRABALHO) ? fs.readdirSync(TRABALHO).filter(d => d.startsWith(prefix + '-')).sort().map(d => path.join(TRABALHO, d)).filter(d => fs.existsSync(path.join(d, prefix === 'payload' ? 'manifest.json' : 'SHA256SUMS'))).at(-1) : null;
const toolKey = sha256(Buffer.concat(['lib/text-cfg.mjs', 'lib/textos.mjs', 'lib/graficos.mjs', 'lib/texture-localize.mjs', 'lib/glyph-compose.mjs', 'lib/bc7-encode.mjs', 'lib/hp10-package.mjs'].map(f => fs.readFileSync(path.join(RAIZ, 'ferramentas', f)))));

function ambiente(a) {
  const node = process.versions.node, major = Number(node.split('.')[0]);
  log(`Node ${node}${major >= 22 ? '' : '  (exige 22 ou mais novo; reprodução byte a byte dos instaladores: 24.x)'}`);
  check(major >= 22, 'Atualize o Node para a versão 22 ou mais nova.');
  try { log(findGo(a.go).version); } catch (e) { log(`Go: ${e.message} (só necessário para gerar instaladores)`); }
  const git = spawnSync('git', ['--version'], { encoding: 'utf8' }); log(git.status === 0 ? git.stdout.trim() : 'Git não encontrado');
}

/** Textos: arquivos inteiros e tabelas de texto dos pacotes. Os pacotes gráficos recebem o texto na etapa de gráficos. */
function textos(a, state = loadState()) {
  const graphic = recipes(), problems = [];
  let built = 0, kept = 0;
  for (const { file, doc } of loadTables(a.recurso)) {
    const key = sha256(Buffer.from(fs.readFileSync(file, 'utf8') + toolKey));
    if (graphic[doc.recurso]) continue; // montado em graficos()
    if (fresh(state, doc.recurso, key)) { kept++; continue; }
    const pkg = original(doc.recurso), { bytes, model } = rebuildText(doc, originalText(doc, pkg));
    problems.push(...tokenProblems(doc, model));
    put(state, doc.recurso, doc.membro ? replacePackageText(pkg, doc.membro, bytes) : bytes, key); built++;
  }
  saveState(state);
  if (problems.length) throw new Error(`Tags, códigos de controle ou placeholders alterados (${problems.length}):\n` + problems.slice(0, 30).join('\n'));
  log(`Textos: ${built} reconstruídos, ${kept} sem mudança.`);
}
function fontes(a, state = loadState()) {
  const paths = ['data/font/ft_noto.cfg.bin', 'data/font/ft_noto.p3igg', 'data/font/ft_noto_bree.cfg.bin', 'data/font/ft_noto_bree.p3igg', 'data/font/ft_noto.p3img', 'data/font/ft_noto_bree.p3img'];
  const key = sha256(Buffer.from(fs.readFileSync(path.join(RAIZ, 'ferramentas/lib/font-repair.mjs'), 'utf8')));
  if (paths.slice(0, 4).every(p => fresh(state, p, key))) { log('Fontes: sem mudança.'); return; }
  const r = buildFontRepair(new Map(paths.map(p => [p, original(p)])));
  for (const [p, b] of r.files) put(state, p, b, key);
  saveState(state); log('Fontes: 4 arquivos reconstruídos.');
}
function graficos(a, state = loadState()) {
  const specs = loadSpecs(), rec = recipes(), tables = new Map(loadTables().map(t => [t.doc.recurso, t]));
  let built = 0, kept = 0;
  for (const [p, recipe] of Object.entries(rec)) {
    if (a.pacote && !p.includes(a.pacote)) continue;
    const t = tables.get(p), key = sha256(Buffer.from(graphicKey(p, specs.get(p) ?? [], recipe) + (t ? fs.readFileSync(t.file, 'utf8') : '') + toolKey));
    if (fresh(state, p, key)) { kept++; continue; }
    const t0 = Date.now(), r = buildGraphic(p, specs.get(p) ?? [], recipe);
    const pending = r.report.flatMap(x => x.pending);
    check(!pending.length, `Operações gráficas pendentes em ${p}: ${pending.join(', ')}`);
    let bytes = r.bytes;
    if (t) { const text = rebuildText(t.doc, originalText(t.doc)); bytes = replacePackageText(bytes, t.doc.membro, text.bytes); }
    put(state, p, bytes, key); built++;
    log(`  ${p.split('/').pop()} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    saveState(state);
  }
  saveState(state); log(`Gráficos: ${built} recompostos, ${kept} sem mudança.`);
}
async function livro(a, state = loadState()) {
  const row = referencia().manifest.files.find(f => f.path === LIVRO), dest = under(filesDir, LIVRO);
  check(sameBook(row), `O livro da beta ${VERSAO_BETA} difere do publicado na ${VERSAO_ANTERIOR}; esta etapa não o reconstrói.`);
  if (state[LIVRO]?.sha256 === row.modifiedSha256 && fs.existsSync(dest) && fs.statSync(dest).size === row.modifiedBytes) { log('Livro: sem mudança.'); return; }
  const exe = a.instalador ? path.resolve(a.instalador) : await download();
  const gz = await extractDelta(exe);
  log('Livro: aplicando a diferença publicada (1,9 GB)…');
  state[LIVRO] = { key: 'beta-0.1.0-beta.1', sha256: await applyBook(gz, dest) };
  saveState(state); log('Livro: conferido com a beta.');
}
async function conferir() {
  const ref = referencia().manifest, state = loadState(), out = { iguais: 0, diferentes: [], ausentes: [] };
  for (const f of ref.files) {
    const p = under(filesDir, f.path);
    if (!fs.existsSync(p)) { out.ausentes.push(f.path); continue; }
    const s = state[f.path]?.sha256 && f.path === LIVRO ? state[f.path].sha256 : await fileSha(p);
    if (s === f.modifiedSha256) out.iguais++; else out.diferentes.push(f.path);
  }
  writeFile(path.join(DIR.candidato, 'conferencia.json'), json(out));
  log(`Conferência com a beta ${VERSAO_BETA}: ${out.iguais}/${ref.files.length} idênticos, ${out.diferentes.length} diferentes, ${out.ausentes.length} ausentes.`);
  for (const p of [...out.diferentes, ...out.ausentes].slice(0, 20)) log(`  ${out.ausentes.includes(p) ? 'ausente' : 'diferente'}: ${p}`);
  return out;
}
async function payload() {
  const state = loadState(), paths = Object.keys(state).filter(p => fs.existsSync(under(filesDir, p)) && !p.endsWith('.p3img'));
  const out = nextDir('payload'), r = await buildPayload(paths, out);
  log(`Payload: ${out} (${r.files} diferenças, ${(r.deltaBytes / 2 ** 20).toFixed(1)} MiB, manifesto ${r.manifestSha256})`);
  if (r.manifestSha256 === MANIFESTO_BETA) log(`O manifesto é idêntico ao da beta ${VERSAO_BETA}.`);
  return out;
}
async function instaladores(a) {
  const p = a.payload ? path.resolve(a.payload) : latest('payload'); check(p, 'Rode a etapa payload antes.');
  if (a.historico) check(sha256(fs.readFileSync(path.join(p, 'manifest.json'))) === MANIFESTO_ANTERIOR,
    `A receita histórica monta o EXE da ${VERSAO_ANTERIOR} e exige o payload dela (manifesto ${MANIFESTO_ANTERIOR.slice(0, 8)}…). Gere-o num checkout da tag v${VERSAO_ANTERIOR} e informe --payload.`);
  const out = nextDir(a.historico ? 'historico' : 'dist'), b = buildInstallers(p, out, { go: a.go, version: a.versao, historico: a.historico });
  const sums = await b.finish();
  log(`Instaladores em ${out}:\n${sums.join('\n')}`);
  return out;
}
async function testar(a) {
  const d = a.dist ? path.resolve(a.dist) : latest('dist'), p = a.payload ? path.resolve(a.payload) : latest('payload');
  check(d && p, 'Gere o payload e os instaladores antes.');
  await testInstaller(d, p, { keep: a.manter });
}
function operar(action, a) {
  const d = latest('dist'); check(d, 'Gere os instaladores antes.');
  const game = findGame(a.jogo), bin = process.platform === 'win32' ? fs.readdirSync(d).find(f => f.endsWith('.exe')) : null;
  check(bin || process.platform !== 'win32', 'Instalador Windows ausente.');
  log(`Instalador: ${d}\nJogo: ${game}\nO instalador confere os arquivos e pede confirmação antes de escrever.`);
  const r = process.platform === 'win32' ? spawnSync(path.join(d, bin), ['--game', game, '--action', action], { stdio: 'inherit' })
    : (() => { const x = fs.mkdtempSync(path.join(TRABALHO, 'linux-')); spawnSync('tar', ['-xzf', path.join(d, fs.readdirSync(d).find(f => f.endsWith('.tar.gz'))), '-C', x]); return spawnSync(path.join(x, 'ninokuni-ptbr'), ['--game', game, '--action', action], { stdio: 'inherit' }); })();
  return r.status ?? 1;
}

async function main(argv) {
  const a = parse(argv), [etapa = 'ajuda', ...rest] = a._;
  fs.mkdirSync(TRABALHO, { recursive: true });
  const acoes = { simular: 'plan', instalar: 'install', verificar: 'verify', restaurar: 'restore', recuperar: 'recover' };
  switch (etapa) {
    case 'ajuda': log(AJUDA); return 0;
    case 'ambiente': ambiente(a); return 0;
    case 'extrair': await extract(a.jogo); return 0;
    case 'textos': textos(a); return 0;
    case 'fontes': fontes(a); return 0;
    case 'graficos': graficos(a); return 0;
    case 'livro': await livro(a); return 0;
    case 'candidato': textos(a); fontes(a); graficos(a); await livro(a); return 0;
    case 'conferir': { const r = await conferir(); return r.diferentes.length || r.ausentes.length ? 3 : 0; }
    case 'payload': await payload(); return 0;
    case 'instaladores': await instaladores(a); return 0;
    case 'testar': await testar(a); return 0;
    case 'tudo': {
      ambiente(a); await extract(a.jogo); textos(a); fontes(a); graficos(a); await livro(a);
      const r = await conferir(); const p = await payload(); a.payload = p; const d = await instaladores(a); a.dist = d; await testar(a);
      const n = referencia().manifest.files.length;
      if (r.diferentes.length || r.ausentes.length) log(`O candidato difere da beta ${VERSAO_BETA} (esperado quando você alterou traduções ou gráficos). Lista em trabalho/candidato/conferencia.json.`);
      else log(`Reprodução da beta ${VERSAO_BETA}: ${n}/${n} arquivos idênticos.`);
      return 0;
    }
    case 'texto':
      if (rest[0] === 'exportar') { exportCsv(rest[1], { all: a.todas }); return 0; }
      if (rest[0] === 'importar') { importCsv(path.resolve(rest[1]), a.ator); return 0; }
      throw new Error('Use: texto exportar <filtro> | texto importar <arquivo.csv> --ator <nome>');
    default:
      if (acoes[etapa]) return operar(acoes[etapa], a);
      throw new Error(`Etapa desconhecida: ${etapa}\n\n${AJUDA}`);
  }
}
main(process.argv.slice(2)).then(code => { process.exitCode = code; }, e => { console.error('ERRO: ' + e.message); process.exitCode = 1; });
