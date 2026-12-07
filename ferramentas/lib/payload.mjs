// Diferenças XOR + gzip (formato nnk-ptbr-xor-gzip-v1, o mesmo da beta) entre os originais e o candidato.
// Mesmo método da Fase 4A: a saída é combinada byte a byte com o original repetido, em janelas de 4 MiB, gzip nível 6.
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip, createGunzip } from 'node:zlib';
import { createHash } from 'node:crypto';
import { APP_ID, BUILD_ID, DIR, REFERENCIA_BETA, check, fileSha, readJson, under, log } from './base.mjs';
import { LIVRO } from './livro.mjs';

const WINDOW = 4 * 1024 * 1024;
function readAt(fd, n, pos) { const b = Buffer.allocUnsafe(n); for (let i = 0; i < n;) { const k = fs.readSync(fd, b, i, n - i, pos + i); check(k > 0, 'Leitura incompleta'); i += k; } return b; }
export function xorAt(buf, base, offset) { let j = offset % base.length; for (let i = 0; i < buf.length; i++) { buf[i] ^= base[j]; if (++j === base.length) j = 0; } return buf; }
/** Janelas da diferença: original repetido (arquivos pequenos) ou janela a janela (mesmo tamanho, p. ex. o livro). */
function* delta(src, dst) {
  const a = fs.statSync(src).size, b = fs.statSync(dst).size, fd = fs.openSync(dst, 'r');
  try {
    if (a === b && a > 64 * 1024 * 1024) {
      const fa = fs.openSync(src, 'r');
      try { for (let pos = 0; pos < b; pos += WINDOW) { const n = Math.min(WINDOW, b - pos), out = readAt(fd, n, pos), base = readAt(fa, n, pos); for (let i = 0; i < n; i++) out[i] ^= base[i]; yield out; } }
      finally { fs.closeSync(fa); }
    } else {
      const base = fs.readFileSync(src);
      for (let pos = 0; pos < b; pos += WINDOW) yield xorAt(readAt(fd, Math.min(WINDOW, b - pos), pos), base, pos);
    }
  } finally { fs.closeSync(fd); }
}
/** Confere a diferença gravada contra o original e o candidato, sem gravar a saída. */
async function verify(gz, row, src) {
  const big = row.originalBytes === row.modifiedBytes && row.originalBytes > 64 * 1024 * 1024;
  const base = big ? null : fs.readFileSync(src), fa = big ? fs.openSync(src, 'r') : null, h = createHash('sha256');
  let pos = 0;
  try {
    await pipeline(fs.createReadStream(gz), createGunzip({ chunkSize: 128 * 1024 }), async function (chunks) {
      for await (const chunk of chunks) {
        check(pos + chunk.length <= row.modifiedBytes, 'Saída excedente');
        if (big) { const b = readAt(fa, chunk.length, pos); for (let i = 0; i < chunk.length; i++) chunk[i] ^= b[i]; } else xorAt(chunk, base, pos);
        h.update(chunk); pos += chunk.length;
      }
    });
  } finally { if (fa !== null) fs.closeSync(fa); }
  check(pos === row.modifiedBytes && h.digest('hex') === row.modifiedSha256, `Diferença não confere: ${row.path}`);
}
/** Gera trabalho/payload-<n> com manifest.json e delta/NNNN.gz. A ordem segue a beta; recursos novos vêm depois, em ordem alfabética. */
export async function buildPayload(candidates, out) {
  check(!fs.existsSync(out), `A saída já existe: ${out}`);
  const reference = readJson(REFERENCIA_BETA), order = new Map(reference.files.map((f, i) => [f.path, i]));
  const paths = [...candidates].sort((a, b) => (order.get(a) ?? 1e9) - (order.get(b) ?? 1e9) || a.localeCompare(b));
  fs.mkdirSync(path.join(out, 'delta'), { recursive: true });
  const rows = [];
  for (const p of paths) {
    const src = under(DIR.originais, p), dst = under(path.join(DIR.candidato, 'files'), p);
    const originalSha256 = await fileSha(src), modifiedSha256 = await fileSha(dst);
    if (originalSha256 === modifiedSha256) continue;
    const name = 'delta/' + String(rows.length).padStart(4, '0') + '.gz', gz = path.join(out, name);
    const ref = reference.files.find(f => f.path === p);
    const cached = p === LIVRO && ref && ref.modifiedSha256 === modifiedSha256 ? path.join(DIR.livro, path.basename(ref.patch)) : null;
    if (cached && fs.existsSync(cached) && await fileSha(cached) === ref.patchSha256) fs.copyFileSync(cached, gz, fs.constants.COPYFILE_EXCL);
    else await pipeline(Readable.from(delta(src, dst), { objectMode: false }), createGzip({ level: 6 }), fs.createWriteStream(gz, { flags: 'wx' }));
    const row = { path: p, originalBytes: fs.statSync(src).size, originalSha256, modifiedBytes: fs.statSync(dst).size, modifiedSha256,
      patch: name, patchBytes: fs.statSync(gz).size, patchSha256: await fileSha(gz) };
    await verify(gz, row, src);
    rows.push(row);
    if (rows.length % 100 === 0) log(`Diferenças conferidas: ${rows.length}`);
  }
  const manifest = { format: 'nnk-ptbr-xor-gzip-v1', appId: APP_ID, buildId: BUILD_ID, language: 'english', locale: 'pt-BR', files: rows };
  const bytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  fs.writeFileSync(path.join(out, 'manifest.json'), bytes, { flag: 'wx' });
  return { files: rows.length, manifestSha256: createHash('sha256').update(bytes).digest('hex'), deltaBytes: rows.reduce((a, b) => a + b.patchBytes, 0) };
}
