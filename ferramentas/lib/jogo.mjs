// Localiza a instalação original do jogo e copia para trabalho/originais os arquivos exigidos pela reconstrução.
// Somente leitura na pasta do jogo. Cada arquivo é conferido contra referencia/originais.json.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APP_ID, BUILD_ID, EXE, DIR, check, fileSha, under, originais, log } from './base.mjs';

function steamRoots() {
  const roots = [];
  if (process.env.NNK_STEAM) roots.push(process.env.NNK_STEAM);
  if (process.platform === 'win32') {
    for (const v of [process.env['ProgramFiles(x86)'], process.env.ProgramFiles]) if (v) roots.push(path.join(v, 'Steam'));
  } else {
    const home = os.homedir();
    roots.push(path.join(home, '.local/share/Steam'), path.join(home, '.steam/steam'), path.join(home, '.var/app/com.valvesoftware.Steam/.local/share/Steam'));
  }
  return roots.filter(r => fs.existsSync(path.join(r, 'steamapps')));
}
const field = (text, name) => new RegExp(`"${name}"\\s+"([^"]*)"`, 'i').exec(text)?.[1];
/** Pasta do jogo: informada, ou a biblioteca Steam que tem o appmanifest do jogo. */
export function findGame(explicit) {
  if (explicit) {
    const dir = path.resolve(explicit);
    check(fs.existsSync(path.join(dir, EXE)), `Jogo não encontrado em ${dir}. Informe a pasta que contém ${EXE}.`);
    return dir;
  }
  for (const steam of steamRoots()) {
    const vdf = path.join(steam, 'steamapps/libraryfolders.vdf');
    const libs = fs.existsSync(vdf) ? [...fs.readFileSync(vdf, 'utf8').matchAll(/"path"\s+"([^"]+)"/g)].map(m => m[1].replace(/\\\\/g, '\\')) : [];
    for (const lib of [steam, ...libs]) {
      const acf = path.join(lib, 'steamapps', `appmanifest_${APP_ID}.acf`);
      if (!fs.existsSync(acf)) continue;
      const dir = field(fs.readFileSync(acf, 'utf8'), 'installdir');
      const game = dir && path.join(lib, 'steamapps/common', dir);
      if (game && fs.existsSync(path.join(game, EXE))) return game;
    }
  }
  throw new Error('Instalação Steam do jogo não encontrada. Use -Jogo <pasta do jogo>.');
}
/** Build e idioma pelo appmanifest, quando existir (cópias manuais podem não ter). */
export function steamInfo(game) {
  const acf = path.join(path.dirname(path.dirname(game)), `appmanifest_${APP_ID}.acf`);
  if (!fs.existsSync(acf)) return { known: false };
  const t = fs.readFileSync(acf, 'utf8');
  return { known: true, build: field(t, 'buildid'), language: field(t, 'language') ?? 'english' };
}

/** Copia e confere os originais exigidos. Arquivo divergente interrompe sem sobrescrever o que já foi conferido. */
export async function extract(explicit) {
  const game = findGame(explicit), info = steamInfo(game), list = originais();
  log(`Jogo: ${game}`);
  if (info.known) {
    check(info.build === BUILD_ID, `Build ${info.build} instalada; a reconstrução exige a build ${BUILD_ID}.`);
    check(info.language === 'english', `Idioma ${info.language}; configure o jogo em English.`);
  } else log('Aviso: appmanifest ausente; build e idioma serão conferidos só pelos hashes.');
  let copied = 0, kept = 0;
  const bad = [];
  for (const f of list.arquivos) {
    const src = under(game, f.path), dst = under(DIR.originais, f.path);
    if (fs.existsSync(dst) && fs.statSync(dst).size === f.bytes && await fileSha(dst) === f.sha256) { kept++; continue; }
    if (!fs.existsSync(src)) { bad.push(`${f.path}: ausente`); continue; }
    if (fs.statSync(src).size !== f.bytes || await fileSha(src) !== f.sha256) { bad.push(`${f.path}: difere do original`); continue; }
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst + '.tmp'); fs.renameSync(dst + '.tmp', dst);
    copied++;
  }
  if (bad.length) {
    log(bad.slice(0, 20).join('\n') + (bad.length > 20 ? `\n… e mais ${bad.length - 20}` : ''));
    throw new Error(`${bad.length} arquivo(s) não conferem com a instalação original em inglês da build ${BUILD_ID}. ` +
      'Uma instalação com tradução aplicada não serve: restaure o original (o instalador da beta tem Restaurar) ou use uma cópia limpa.');
  }
  log(`Originais conferidos: ${list.arquivos.length} (${copied} copiados, ${kept} já presentes).`);
  return { game, copied, kept };
}
