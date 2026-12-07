// Ciclo completo do instalador gerado numa cópia isolada (pasta temporária do sistema), nunca na instalação real:
// versão, simulação, cancelamento sem escrita, instalação, verificação, restauração exata e recuperação.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { APP_ID, BUILD_ID, EXE, DIR, check, fileSha, under, log } from './base.mjs';

function sh(cmd, args, opts) { const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 600_000, ...opts }); if (r.error) throw r.error; return r; }

export async function testInstaller(distDir, payloadDir, { keep = false } = {}) {
  const m = JSON.parse(fs.readFileSync(path.join(payloadDir, 'manifest.json'), 'utf8'));
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'nnk-teste-'));
  const steamapps = path.join(root, 'Biblioteca de teste', 'steamapps'), game = path.join(steamapps, 'common', 'Ni no Kuni cópia de teste');
  fs.mkdirSync(game, { recursive: true });
  fs.writeFileSync(path.join(steamapps, `appmanifest_${APP_ID}.acf`), `"AppState" { "appid" "${APP_ID}" "installdir" "Ni no Kuni cópia de teste" "buildid" "${BUILD_ID}" "StateFlags" "4" "UserConfig" { "language" "english" } }`);
  fs.copyFileSync(under(DIR.originais, EXE), path.join(game, EXE));
  for (const row of m.files) { const d = path.join(game, row.path); fs.mkdirSync(path.dirname(d), { recursive: true }); fs.copyFileSync(under(DIR.originais, row.path), d); }
  let command, prefix = [];
  const dist = fs.readdirSync(distDir);
  if (process.platform === 'win32') command = path.join(distDir, dist.find(f => f.endsWith('-windows-x64.exe')));
  else {
    const tar = path.join(distDir, dist.find(f => f.endsWith('-linux-x64-gui.tar.gz'))), x = path.join(root, 'pacote');
    fs.mkdirSync(x); execFileSync('tar', ['-xzf', tar, '-C', x]);
    command = '/bin/bash'; prefix = [path.join(x, 'instalar.sh')];
  }
  const run = (args, status = 0, input = '') => {
    const r = sh(command, [...prefix, ...args], { cwd: root, input, env: process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : { PATH: '/usr/bin:/bin' } });
    check(r.status === status, `Instalador ${args.join(' ')} saiu com ${r.status}, esperado ${status}:\n${r.stdout}\n${r.stderr}`);
    return r.stdout;
  };
  const snapshot = async () => { const out = new Map(); for (const row of m.files) out.set(row.path, await fileSha(path.join(game, row.path))); return out; };
  const state = path.join(game, '.nnk-ptbr-beta'), where = ['--game', game, '--action'];
  try {
    log(run(['--version']).trim());
    run([...where, 'plan']);
    run([...where, 'install'], 2, 'N\n');
    check(!fs.existsSync(state), 'Simulação ou cancelamento escreveu no jogo');
    run([...where, 'install'], 0, 'S\n');
    for (const [p, s] of await snapshot()) check(s === m.files.find(f => f.path === p).modifiedSha256, `Saída diferente: ${p}`);
    check(new RegExp(`${m.files.length}/${m.files.length}`).test(run([...where, 'verify'])), 'Verificação sem contagem completa');
    run([...where, 'restore'], 0, 'S\n');
    for (const [p, s] of await snapshot()) check(s === m.files.find(f => f.path === p).originalSha256, `Original não restaurado: ${p}`);
    check(/Base original íntegra/.test(run([...where, 'verify'])), 'Verificação da base falhou');
    check(/Nenhuma interrupção pendente/.test(run([...where, 'recover'])), 'Recuperação inesperada');
    log(`Teste isolado: OK (${m.files.length} arquivos instalados, verificados e restaurados).`);
  } finally {
    if (!keep) fs.rmSync(root, { recursive: true, force: true });
    else log(`Cópia de teste mantida em ${root}`);
  }
}
