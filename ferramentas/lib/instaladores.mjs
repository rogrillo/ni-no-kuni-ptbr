// Compila os instaladores (Go) com um payload: EXE Windows, TAR.GZ Linux/Steam Deck, LEIA-ME e SHA256SUMS.
// Mesma receita do empacotador da beta: Go local, -trimpath, CGO desligado, GOAMD64=v1, tag beta_release e manifesto fixado.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { RAIZ, TRABALHO, VERSAO_BETA, VERSAO_ANTERIOR, REFERENCIA_ANTERIOR, MANIFESTO_ANTERIOR, check, fileSha, referencia, sha256, log } from './base.mjs';

const INSTALADOR = path.join(RAIZ, 'instalador');
const FILES = ['go.mod', 'main.go', 'desktop.go', 'payload.go', 'payload_release.go', 'files.go', 'steam.go', 'transaction.go', 'upgrade.go', 'platform_windows.go', 'platform_linux.go'];
// Fontes congeladas da beta.1 (arquivos alterados depois dela), para a receita histórica.
const BETA1 = new Set(['main.go', 'desktop.go', 'payload.go', 'payload_release.go', 'transaction.go']);
export const GO_VERSION = 'go1.25.5';

export function findGo(explicit) {
  const candidates = [explicit, process.env.NNK_GO, 'go'].filter(Boolean);
  for (const go of candidates) {
    try { const v = execFileSync(go, ['version'], { encoding: 'utf8', env: { ...process.env, GOTOOLCHAIN: 'local' } }).trim(); return { go, version: v }; } catch { /* próximo */ }
  }
  throw new Error('Go não encontrado. Instale o Go 1.25.5 ou informe -Go <caminho do go>.');
}
function versionOf(goPath) { return execFileSync(goPath, ['env', 'GOVERSION'], { encoding: 'utf8', env: { ...process.env, GOTOOLCHAIN: 'local' } }).trim(); }

/**
 * Instaladores da versão vigente: o executável traz o payload e o manifesto da beta anterior (payload/anterior), com o qual
 * atualiza uma instalação dela. historico: monta o EXE da beta.1 pela receita da 4ABC (fontes de instalador/receita-beta1,
 * main.go de instalador/receita-4abc, sem desktop.go e sem atualização), para conferir o EXE publicado.
 */
export function buildInstallers(payloadDir, out, { go: goArg, version, historico = false } = {}) {
  version ??= historico ? VERSAO_ANTERIOR : VERSAO_BETA;
  check(!fs.existsSync(out), `A saída já existe: ${out}`);
  const { go } = findGo(goArg), goVersion = versionOf(go);
  if (goVersion !== GO_VERSION) log(`Aviso: ${goVersion} em uso; a reprodução byte a byte dos instaladores da beta exige ${GO_VERSION}.`);
  const manifest = fs.readFileSync(path.join(payloadDir, 'manifest.json')), pin = sha256(manifest), m = JSON.parse(manifest);
  const stage = fs.mkdtempSync(path.join(TRABALHO, 'build-')), src = path.join(stage, 'src'), linux = path.join(stage, 'linux'), dist = path.join(stage, 'dist');
  for (const d of [src, linux, dist, path.join(src, 'payload', 'delta'), path.join(src, 'payload', 'anterior')]) fs.mkdirSync(d, { recursive: true });
  for (const f of FILES) {
    if (historico && (f === 'desktop.go' || f === 'upgrade.go')) continue;
    if (historico && f === 'main.go') fs.writeFileSync(path.join(src, f), fs.readFileSync(path.join(INSTALADOR, 'receita-4abc/main.go.txt'), 'utf8').replace(/\r\n/g, '\n'));
    else if (historico && BETA1.has(f)) fs.writeFileSync(path.join(src, f), fs.readFileSync(path.join(INSTALADOR, 'receita-beta1', f + '.txt'), 'utf8').replace(/\r\n/g, '\n'));
    else fs.copyFileSync(path.join(INSTALADOR, f), path.join(src, f));
  }
  fs.writeFileSync(path.join(src, 'payload/manifest.json'), manifest);
  if (!historico) fs.writeFileSync(path.join(src, 'payload/anterior/manifest.json'), referencia(REFERENCIA_ANTERIOR, MANIFESTO_ANTERIOR).bytes);
  for (const row of m.files) fs.copyFileSync(path.join(payloadDir, row.patch), path.join(src, 'payload', row.patch));
  const env = { ...process.env, GOTOOLCHAIN: 'local', GOPROXY: 'off', GOSUMDB: 'off', CGO_ENABLED: '0', GOFLAGS: '', GOARCH: 'amd64', GOAMD64: 'v1', GOCACHE: path.join(TRABALHO, 'go-cache'), GOWORK: 'off' };
  const run = (args, os) => execFileSync(go, args, { cwd: src, env: { ...env, GOOS: os }, stdio: 'inherit' });
  const windowsName = `ninokuni-ptbr-${version}-windows-x64.exe`, linuxName = `ninokuni-ptbr-${version}-linux-x64-gui.tar.gz`;
  const build = (os, dest) => run(['build', '-buildvcs=false', '-trimpath', '-tags', 'beta_release', '-ldflags', '-buildid= -s -w -X main.manifestPin=' + pin, '-o', dest, '.'], os);
  build('windows', path.join(dist, windowsName));
  let files = [windowsName];
  if (!historico) {
    build('linux', path.join(linux, 'ninokuni-ptbr'));
    const launcher = fs.readFileSync(path.join(INSTALADOR, 'instalar.sh'), 'utf8').replace(/\r\n/g, '\n');
    check(launcher.startsWith('#!'), 'instalar.sh sem shebang');
    fs.writeFileSync(path.join(linux, 'instalar.sh'), launcher);
    const goroot = execFileSync(go, ['env', 'GOROOT'], { cwd: src, env, encoding: 'utf8' }).trim();
    const lf = f => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
    // Mesmo texto do empacotador privado da beta.2 (scripts/beta/beta2-4h.mjs).
    const notes = lf(path.join(INSTALADOR, 'LEIA-ME.txt')) + '\nManifesto das duas plataformas: ' + pin + '\nAtualiza a partir da ' + VERSAO_ANTERIOR + ' (manifesto ' + MANIFESTO_ANTERIOR + ').\n\n' +
      'LICENÇA DA BIBLIOTECA PADRÃO GO\n' + lf(path.join(goroot, 'LICENSE')) + '\nCONCESSÃO DE PATENTES DO GO\n' + lf(path.join(goroot, 'PATENTS'));
    fs.writeFileSync(path.join(dist, 'LEIA-ME.txt'), notes);
    fs.writeFileSync(path.join(linux, 'LEIA-ME.txt'), notes);
    fs.writeFileSync(path.join(dist, 'NOVIDADES.txt'), lf(path.join(INSTALADOR, 'NOVIDADES.txt')));
    run(['run', path.join(INSTALADOR, 'tar/tar.go'), linux, path.join(dist, linuxName)], process.platform === 'win32' ? 'windows' : 'linux');
    files = ['LEIA-ME.txt', 'NOVIDADES.txt', linuxName, windowsName];
  }
  return { stage, dist, files, pin, windowsName, linuxName, async finish() {
    const sums = [];
    for (const f of files) sums.push(await fileSha(path.join(dist, f)) + '  ' + f);
    fs.writeFileSync(path.join(dist, 'SHA256SUMS'), sums.join('\n') + '\n');
    fs.renameSync(dist, out);
    return sums;
  } };
}
