// Pacotes HP10 de menu: texto (último membro) e texturas BC7 (membros .p3igg, mesmo tamanho).
// As texturas são recompostas a partir dos originais com graficos/especificacoes (motor das fases 3S–3S.1C.2), depois das cópias
// de blocos da 3P (graficos/copias-3p.json). A arte oficial em es/fr/it/de é lida da sua cópia do jogo, só para leitura.
import fs from 'node:fs';
import path from 'node:path';
import { inspectHp10 } from './hp10-inspect.mjs';
import { textureTable, packageTextures, parseHp10Package, copyTextureBlocks, BC7_FORMAT } from './hp10-package.mjs';
import { parseTextCfg, serializeTextCfg } from './text-cfg.mjs';
import { decodeBc7 } from './bc7.mjs';
import { localizeTexture, applyCopies } from './texture-localize.mjs';
import { RAIZ, check, readJson, original, sha256 } from './base.mjs';

export const ESPECIFICACOES = path.join(RAIZ, 'graficos/especificacoes');
export const LANGS = Object.freeze(['es', 'fr', 'it', 'de']);
export const langPath = (p, l) => p.replace(/_en\.(mnupak|imgpak)$/, `_${l}.$1`);

/** Especificações agrupadas por pacote: arquivos em ordem alfabética, ordem interna preservada. */
export function loadSpecs(dir = ESPECIFICACOES) {
  const byPackage = new Map();
  for (const f of readDir(dir)) {
    for (const spec of [readJson(path.join(dir, f))].flat()) {
      if (spec.disabled) continue;
      if (!byPackage.has(spec.package)) byPackage.set(spec.package, []);
      byPackage.get(spec.package).push({ ...spec, file: f });
    }
  }
  return byPackage;
}
function readDir(dir) { return fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort() : []; }
export const recipes = () => readJson(path.join(RAIZ, 'graficos/receitas.json')).pacotes;
export const copies3p = () => readJson(path.join(RAIZ, 'graficos/copias-3p.json')).ops;

export function packageTextureSet(bytes) {
  const p = inspectHp10(bytes), out = [];
  for (const img of p.members.filter(m => m.name.endsWith('.p3img'))) {
    const igg = p.members.find(m => m.name === img.name.replace(/\.p3img$/, '.p3igg'));
    if (!igg) continue;
    let table; try { table = textureTable(img.bytes); } catch { continue; }
    for (const t of table) out.push({ ...t, member: igg, descriptor: img });
  }
  return { hp10: p, textures: out };
}

/** Base gráfica de um pacote: original + cópias de blocos da 3P. É também a arte "en" para glifos de outras texturas. */
const baseCache = new Map();
export function graphicBase(relative) {
  if (baseCache.has(relative)) return baseCache.get(relative);
  const bytes = Buffer.from(original(relative)), ops = copies3p().filter(o => o.package === relative);
  if (ops.length) {
    const archive = parseHp10Package(bytes, relative), es = parseHp10Package(original(langPath(relative, 'es')), relative);
    const tex = packageTextures(archive), src = packageTextures(es);
    let surface = Buffer.from(tex.surface.bytes);
    for (const op of ops) {
      check(op.source === 'es', 'Cópia 3P só aceita a arte em espanhol');
      surface = copyTextureBlocks(surface, src.surface.bytes, tex.table.find(t => t.name === op.texture) ?? check(false, `Textura ${op.texture}?`), op.rect);
    }
    surface.copy(bytes, tex.surface.start);
  }
  baseCache.set(relative, bytes);
  return bytes;
}
const artCache = new Map();
function artLoader(src, lang) {
  const key = src + '@' + lang;
  if (!artCache.has(key)) {
    const [pkg, name] = src.split('|');
    const bytes = lang === 'en' ? graphicBase(pkg) : original(langPath(pkg, lang));
    const t = packageTextureSet(bytes).textures.find(x => x.name === name); check(t, `Textura ${name} ausente em ${pkg}`);
    artCache.set(key, { width: t.width, height: t.height, rgba: decodeBc7(t.member.bytes.subarray(t.offset, t.offset + t.size), t.width, t.height) });
  }
  return artCache.get(key);
}

/** Aplica as especificações de um pacote sobre a base gráfica. recipe.base === 'traduzida' habilita a arte inglesa limpa (en0),
 * como na base que a 3S recebeu desses pacotes. Só os membros .p3igg mudam. */
export function buildGraphic(relative, specs, recipe) {
  const base = graphicBase(relative), bytes = Buffer.from(base), { textures } = packageTextureSet(bytes), report = [];
  const art = Object.fromEntries(LANGS.map(l => [l, packageTextureSet(original(langPath(relative, l))).textures]));
  if (recipe.base === 'traduzida') art.en0 = packageTextureSet(original(relative)).textures;
  for (const spec of specs) {
    const t = textures.find(x => x.name === spec.texture); check(t, `Textura ${spec.texture} ausente em ${relative}`);
    check(t.format === BC7_FORMAT && t.size === t.width * t.height, `Textura ${spec.texture} não é BC7`);
    const at = t.member.start + t.offset, data = bytes.subarray(at, at + t.size);
    const langs = {}, surfaces = {};
    for (const l of Object.keys(art)) {
      const o = art[l].find(x => x.name === t.name && x.width === t.width && x.height === t.height && x.format === t.format);
      if (!o) continue;
      surfaces[l] = o.member.bytes.subarray(o.offset, o.offset + o.size); langs[l] = decodeBc7(surfaces[l], t.width, t.height);
    }
    const tex = { width: t.width, height: t.height, data, rgba: decodeBc7(data, t.width, t.height) };
    const r = localizeTexture(tex, langs, spec.styles || {}, spec.ops, artLoader, { engine: spec.engine ?? 1 });
    const out = applyCopies(r.data, t.width, spec.ops, surfaces);
    check(out.length === t.size, 'Tamanho da textura mudou');
    out.copy(bytes, at);
    report.push({ texture: spec.texture, warnings: r.warnings, blocks: r.blocks, pending: (r.report ?? []).filter(x => x.kind === 'pending').map(x => x.id) });
  }
  const a = inspectHp10(base), b = inspectHp10(bytes);
  check(a.count === b.count && bytes.length === base.length, 'Estrutura HP10 mudou');
  for (let i = 0; i < a.count; i++) {
    check(a.members[i].name === b.members[i].name && a.members[i].start === b.members[i].start && a.members[i].size === b.members[i].size, 'Layout HP10 mudou');
    if (!b.members[i].name.endsWith('.p3igg')) check(a.members[i].sha256 === b.members[i].sha256, `Membro não gráfico mudou: ${a.members[i].name}`);
  }
  return { bytes, report };
}

const ALIGN = 2048, align = n => Math.ceil(n / ALIGN) * ALIGN;
/** Troca o último membro (tabela de texto) de um pacote canônico; os demais bytes ficam idênticos. */
export function replacePackageText(bytes, memberName, text) {
  const model = parseHp10Package(bytes, memberName), last = model.members[model.textIndex];
  check(last.name === memberName, `A tabela de texto não é o último membro: ${memberName}`);
  check(serializeTextCfg(parseTextCfg(text, memberName)).equals(text), 'A tabela nova não faz ida e volta');
  const head = Buffer.from(bytes.subarray(0, last.start));
  head.writeUInt32LE((last.start - ALIGN) + align(text.length), 8);
  head.writeUInt32LE(text.length, 32 + last.index * 32 + 20);
  const out = Buffer.concat([head, text]);
  const after = parseHp10Package(out, memberName);
  for (const [i, m] of model.members.entries()) if (i !== model.textIndex) check(after.members[i].sha256 === m.sha256, `Membro alterado: ${m.name}`);
  return out;
}
/** Chave do cache incremental de um pacote gráfico. */
export function graphicKey(relative, specs, recipe) {
  return sha256(Buffer.from(JSON.stringify({ relative, specs, recipe, copies: copies3p().filter(o => o.package === relative) })));
}
