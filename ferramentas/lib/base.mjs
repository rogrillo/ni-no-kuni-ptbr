// Caminhos, hashes e escrita segura da área de trabalho local (trabalho/, fora do Git).
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const TRABALHO = path.join(RAIZ, 'trabalho');
export const DIR = {
  originais: path.join(TRABALHO, 'originais'),
  candidato: path.join(TRABALHO, 'candidato'),
  cache: path.join(TRABALHO, 'cache'),
  livro: path.join(TRABALHO, 'livro'),
  payload: path.join(TRABALHO, 'payload'),
  dist: path.join(TRABALHO, 'dist'),
  edicao: path.join(TRABALHO, 'edicao'),
};
export const APP_ID = '798460';
export const BUILD_ID = '4428219';
export const EXE = 'NinoKuni_WotWW_Remastered.exe';
// Beta de referência (a vigente) e a anterior: o instalador novo atualiza a partir dela e o livro vem do instalador dela.
export const VERSAO_BETA = '0.1.0-beta.2';
export const REFERENCIA_BETA = path.join(RAIZ, `referencia/beta-${VERSAO_BETA}.manifest.json`);
export const MANIFESTO_BETA = '23e0a7e9f57fc5e33f1a735990771473aa665d91b6003db69b00378ba962d4be';
export const VERSAO_ANTERIOR = '0.1.0-beta.1';
export const REFERENCIA_ANTERIOR = path.join(RAIZ, `referencia/beta-${VERSAO_ANTERIOR}.manifest.json`);
export const MANIFESTO_ANTERIOR = '272cf8aa0b36eb5744a1af2dc1cd025c07b6920159b905253cef39daa5908408';
/** Manifesto de referência conferido pelo SHA-256 fixado. */
export function referencia(file = REFERENCIA_BETA, pin = MANIFESTO_BETA) {
  const bytes = fs.readFileSync(file);
  check(sha256(bytes) === pin, `Manifesto de referência alterado: ${path.basename(file)}`);
  return { bytes, manifest: JSON.parse(bytes) };
}

export function check(ok, msg) { if (!ok) throw new Error(msg); }
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export async function fileSha(file) {
  const h = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) h.update(chunk);
  return h.digest('hex');
}
/** Caminho relativo do jogo, sempre com '/', sem travessia. */
export function rel(p) {
  check(typeof p === 'string' && p && !p.includes('\0') && !p.includes('\\') && !path.isAbsolute(p), 'Caminho inválido: ' + p);
  check(!p.split('/').some(s => s === '' || s === '.' || s === '..'), 'Caminho inválido: ' + p);
  return p;
}
/** Junta um caminho do jogo a uma raiz e confere que o resultado fica dentro dela. */
export function under(root, p) {
  const full = path.resolve(root, rel(p));
  check(full.startsWith(path.resolve(root) + path.sep), 'Caminho fora da raiz: ' + p);
  return full;
}
export function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
/** Grava por arquivo temporário + renomeação, criando as pastas. */
export function writeFile(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, bytes);
  fs.renameSync(tmp, file);
}
export const json = v => JSON.stringify(v, null, 1) + '\n';
export function log(...a) { console.log(...a); }
/** Lista os .json de uma pasta, recursivamente, em ordem estável. */
export function listJson(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listJson(f)); else if (e.name.endsWith('.json')) out.push(f);
  }
  return out;
}
export function originais() { return readJson(path.join(RAIZ, 'referencia/originais.json')); }
export function original(p) { return fs.readFileSync(under(DIR.originais, p)); }
