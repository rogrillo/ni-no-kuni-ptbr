// Compêndio do Mago (data/book/en/BigData/gvd.dat, 1,9 GB).
// A composição das páginas depende de transcrições inglesas do livro, que não são redistribuídas. Por isso o livro traduzido é
// obtido da diferença XOR já publicada dentro do instalador da beta (anexo da release v0.1.0-beta.1), conferida por SHA-256.
// A beta.2 não altera o livro: a diferença é a mesma nas duas, e a correspondência é conferida aqui.
// Não é fonte editável: corrigir o livro exige as ferramentas de ferramentas/livro e as transcrições privadas (docs/DESENVOLVIMENTO.md).
import fs from 'node:fs';
import path from 'node:path';
import { createGunzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { createHash } from 'node:crypto';
import { DIR, REFERENCIA_ANTERIOR, MANIFESTO_ANTERIOR, check, fileSha, referencia, under, log } from './base.mjs';

export const LIVRO = 'data/book/en/BigData/gvd.dat';
export const EXE_BETA = { nome: 'ninokuni-ptbr-0.1.0-beta.1-windows-x64.exe', sha256: '690ca5c24d73ac69a8b11428086ae60569b4f959bd0763f696741eef155899b7', bytes: 81728000,
  url: 'https://github.com/rogrillo/ni-no-kuni-ptbr/releases/download/v0.1.0-beta.1/ninokuni-ptbr-0.1.0-beta.1-windows-x64.exe' };
// O livro vem do EXE da beta.1, portanto a linha de referência é a do manifesto dela.
const bookRow = () => referencia(REFERENCIA_ANTERIOR, MANIFESTO_ANTERIOR).manifest.files.find(f => f.path === LIVRO);
/** A beta de referência tem de levar exatamente o mesmo livro (mesma base, saída e diferença). */
export function sameBook(row) {
  const old = bookRow();
  return !!row && ['originalSha256', 'originalBytes', 'modifiedSha256', 'modifiedBytes', 'patchSha256', 'patchBytes'].every(k => row[k] === old[k]);
}

/** Baixa o instalador publicado (anônimo) e confere o SHA-256. */
export async function download(dest = path.join(DIR.livro, EXE_BETA.nome)) {
  if (fs.existsSync(dest) && await fileSha(dest) === EXE_BETA.sha256) return dest;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  log(`Baixando ${EXE_BETA.url}`);
  const res = await fetch(EXE_BETA.url, { redirect: 'follow' });
  check(res.ok, `Download falhou: HTTP ${res.status}`);
  await pipeline(res.body, fs.createWriteStream(dest + '.tmp'));
  check(await fileSha(dest + '.tmp') === EXE_BETA.sha256, 'O instalador baixado não confere com o SHA-256 publicado.');
  fs.renameSync(dest + '.tmp', dest);
  return dest;
}
/** Localiza a diferença do livro embutida no executável (cabeçalho gzip, tamanho e ISIZE do manifesto, depois SHA-256). */
export async function extractDelta(exe) {
  check(await fileSha(exe) === EXE_BETA.sha256, `Instalador inesperado: ${exe}. Use o EXE da release v0.1.0-beta.1.`);
  const row = bookRow(), out = path.join(DIR.livro, path.basename(row.patch));
  if (fs.existsSync(out) && await fileSha(out) === row.patchSha256) return out;
  const b = fs.readFileSync(exe), magic = Buffer.from([0x1f, 0x8b, 0x08]);
  for (let at = b.indexOf(magic); at >= 0; at = b.indexOf(magic, at + 1)) {
    const end = at + row.patchBytes;
    if (end > b.length || b.readUInt32LE(end - 4) !== row.modifiedBytes % 2 ** 32) continue;
    const slice = b.subarray(at, end);
    if (createHash('sha256').update(slice).digest('hex') !== row.patchSha256) continue;
    fs.mkdirSync(DIR.livro, { recursive: true });
    fs.writeFileSync(out + '.tmp', slice); fs.renameSync(out + '.tmp', out);
    return out;
  }
  throw new Error('Diferença do livro não encontrada no instalador.');
}
/** original XOR diferença → livro traduzido, em fluxo; grava só se o SHA-256 final conferir. */
export async function applyBook(gz, dest) {
  const row = bookRow(), src = under(DIR.originais, LIVRO);
  check(fs.statSync(src).size === row.originalBytes, 'Livro original com tamanho inesperado');
  const fd = fs.openSync(src, 'r'), h = createHash('sha256'), tmp = dest + '.tmp';
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const outFd = fs.openSync(tmp, 'w');
  let pos = 0;
  try {
    await pipeline(fs.createReadStream(gz), createGunzip({ chunkSize: 1 << 20 }), async function (chunks) {
      for await (const chunk of chunks) {
        check(pos + chunk.length <= row.modifiedBytes, 'Saída excedente');
        const base = Buffer.allocUnsafe(chunk.length);
        for (let i = 0; i < chunk.length;) { const k = fs.readSync(fd, base, i, chunk.length - i, pos + i); check(k > 0, 'Leitura incompleta'); i += k; }
        for (let i = 0; i < chunk.length; i++) chunk[i] ^= base[i];
        h.update(chunk); fs.writeSync(outFd, chunk); pos += chunk.length;
      }
    });
  } finally { fs.closeSync(fd); fs.closeSync(outFd); }
  check(pos === row.modifiedBytes && h.digest('hex') === row.modifiedSha256, 'Livro reconstruído não confere com a beta.');
  fs.renameSync(tmp, dest);
  return row.modifiedSha256;
}
