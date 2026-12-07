// Compila os instaladores (Go) com um payload: EXE Windows, TAR.GZ Linux/Steam Deck, LEIA-ME e SHA256SUMS.
// Mesma receita do empacotador da beta: Go local, -trimpath, CGO desligado, GOAMD64=v1, tag beta_release e manifesto fixado.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { RAIZ, TRABALHO, check, fileSha, sha256, log } from './base.mjs';

const INSTALADOR = path.join(RAIZ, 'instalador');
const FILES = ['go.mod', 'main.go', 'desktop.go', 'payload.go', 'payload_release.go', 'files.go', 'steam.go', 'transaction.go', 'platform_windows.go', 'platform_linux.go'];
export const GO_VERSION = 'go1.25.5';

export function findGo(explicit) {
  const candidates = [explicit, process.env.NNK_GO, 'go'].filter(Boolean);
  for (const go of candidates) {
    try { const v = execFileSync(go, ['version'], { encoding: 'utf8', env: { ...process.env, GOTOOLCHAIN: 'local' } }).trim(); return { go, version: v }; } catch { /* próximo */ }
  }
  throw new Error('Go não encontrado. Instale o Go 1.25.5 ou informe -Go <caminho do go>.');
}
function versionOf(goPath) { return execFileSync(goPath, ['env', 'GOVERSION'], { encoding: 'utf8', env: { ...process.env, GOTOOLCHAIN: 'local' } }).trim(); }

/** historico: monta o EXE pela receita da 4ABC (main.go de instalador/receita-4abc, sem desktop.go), para conferir o EXE publicado. */
export function buildInstallers(payloadDir, out, { go: goArg, version = '0.1.0-beta.1', historico = false } = {}) {
  check(!fs.existsSync(out), `A saída já existe: ${out}`);
  const { go } = findGo(goArg), goVersion = versionOf(go);
  if (goVersion !== GO_VERSION) log(`Aviso: ${goVersion} em uso; a reprodução byte a byte dos instaladores da beta exige ${GO_VERSION}.`);
  const manifest = fs.readFileSync(path.join(payloadDir, 'manifest.json')), pin = sha256(manifest), m = JSON.parse(manifest);
  const stage = fs.mkdtempSync(path.join(TRABALHO, 'build-')), src = path.join(stage, 'src'), linux = path.join(stage, 'linux'), dist = path.join(stage, 'dist');
  for (const d of [src, linux, dist, path.join(src, 'payload', 'delta')]) fs.mkdirSync(d, { recursive: true });
  for (const f of FILES) {
    if (historico && f === 'desktop.go') continue;
    if (historico && f === 'main.go') fs.writeFileSync(path.join(src, f), fs.readFileSync(path.join(INSTALADOR, 'receita-4abc/main.go.txt'), 'utf8').replace(/\r\n/g, '\n'));
    else fs.copyFileSync(path.join(INSTALADOR, f), path.join(src, f));
  }
  fs.writeFileSync(path.join(src, 'payload/manifest.json'), manifest);
  for (const row of m.files) fs.copyFileSync(path.join(payloadDir, row.patch), path.join(src, 'payload', row.patch));
  const env = { ...process.env, GOTOOLCHAIN: 'local', GOPROXY: 'off', GOSUMDB: 'off', CGO_ENABLED: '0', GOFLAGS: '', GOARCH: 'amd64', GOAMD64: 'v1', GOCACHE: path.join(TRABALHO, 'go-cache'), GOWORK: 'off' };
  const run = (args, os) => execFileSync(go, args, { cwd: src, env: { ...env, GOOS: os }, stdio: 'inherit' });
  const windowsName = `ninokuni-ptbr-${version}-windows-x64.exe`, linuxName = `ninokuni-ptbr-${version}-linux-x64-gui.tar.gz`;
  const build = (os, dest) => run(['build', '-buildvcs=false', '-trimpath', '-tags', 'beta_release', '-ldflags', '-buildid= -s -w -X main.manifestPin=' + pin, '-o', dest, '.'], os);
  build('windows', path.join(dist, windowsName));
  const files = [windowsName];
  if (!historico) {
    build('linux', path.join(linux, 'ninokuni-ptbr'));
    const launcher = fs.readFileSync(path.join(INSTALADOR, 'instalar.sh'), 'utf8').replace(/\r\n/g, '\n');
    check(launcher.startsWith('#!'), 'instalar.sh sem shebang');
    fs.writeFileSync(path.join(linux, 'instalar.sh'), launcher);
    const goroot = execFileSync(go, ['env', 'GOROOT'], { cwd: src, env, encoding: 'utf8' }).trim();
    const notes = fs.readFileSync(path.join(INSTALADOR, 'LEIA-ME.txt'), 'utf8').replace(/\r\n/g, '\n') + '\nManifesto das duas plataformas: ' + pin + '\n\n' +
      'LICENÇA DA BIBLIOTECA PADRÃO GO\n' + fs.readFileSync(path.join(goroot, 'LICENSE'), 'utf8') + '\nCONCESSÃO DE PATENTES DO GO\n' + fs.readFileSync(path.join(goroot, 'PATENTS'), 'utf8');
    fs.writeFileSync(path.join(dist, 'LEIA-ME.txt'), notes);
    fs.writeFileSync(path.join(linux, 'LEIA-ME.txt'), notes);
    run(['run', path.join(INSTALADOR, 'tar/tar.go'), linux, path.join(dist, linuxName)], process.platform === 'win32' ? 'windows' : 'linux');
    files.push(linuxName, 'LEIA-ME.txt');
  }
  return { stage, dist, files, pin, windowsName, linuxName, async finish() {
    const sums = [];
    for (const f of files) sums.push(await fileSha(path.join(dist, f)) + '  ' + f);
    fs.writeFileSync(path.join(dist, 'SHA256SUMS'), sums.join('\n') + '\n');
    fs.renameSync(dist, out);
    return sums;
  } };
}
