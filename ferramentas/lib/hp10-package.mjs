/** HP10 menu packages of the Fase 3P (battle, results, game over, merit shop, shop) and the text-only packages of the Fase 3R.
 * Bounded profile, separate from lib/hp10-codec.mjs (whose mm01/V2 guarantees stay untouched):
 *  - only the pinned English originals below are accepted as bases;
 *  - the LAST member (TEXT_CFG) may be replaced (any size, must round-trip);
 *  - a `.p3igg` texture member may be replaced only by bytes of the SAME size, keeping its `.p3img` descriptor,
 *    and only by copying whole BC7 blocks inside declared, 4-pixel-aligned rectangles of BC7 textures.
 * Everything else (names, descriptors, kalb/kfapak/guib/lia/nutb, padding) is preserved byte for byte. */
import { inspectHp10 } from './hp10-inspect.mjs';
import { parseTextCfg, serializeTextCfg, sha256 } from './text-cfg.mjs';
import { decodeBc7 } from './bc7.mjs';

const check = (ok, msg) => { if (!ok) throw Error(msg); };
const ALIGN = 2048, align = n => Math.ceil(n / ALIGN) * ALIGN;
const freeze = o => Object.freeze(o);
// Hashes confirmed against the clean-build inventory of Fase 1B3 (work/1b3/broad-search.json).
export const P3_PACKAGES = freeze([
  freeze({ path: 'data/menu/gui/battleMenu/battleMenu_04.0.201a_en.mnupak', sha256: 'cf35ee0aa3608682f022e03bbec5a0645f5a49b75c76f49da41b2579120c10bf', members: 8 }),
  freeze({ path: 'data/menu/gui/battleMenu/battleResultMenu_04.0.201a_en.mnupak', sha256: '92c30b7d392fd81ba7e06657161ad685963eb2f4042243502104f6cd44fd3fc4', members: 8 }),
  freeze({ path: 'data/menu/gui/battleMenu/battleGameOver_04.0.201a_en.mnupak', sha256: '622329c3f2a66594bc4672078a1f16f3f276faa022e8cd4e29d27dac6f439de6', members: 7 }),
  freeze({ path: 'data/menu/gui/questshopMenu/questshopMenu.0.201a_en.mnupak', sha256: '9a2c8be68b886895e847a28cf07eb75395fad7cbbe79cd477f06b6c847e13faa', members: 8 }),
  freeze({ path: 'data/menu/gui/shopMenu/shopMenu.0.201a_en.mnupak', sha256: '93b5b9e59e0e7f96f4d8b5b2265a1c78b1a95e78182f2628dee2ac80f7dd7797', members: 7 }),
]);
// Fase 3R: pacotes referenciados pelo executável com a tabela de texto ainda sem tradução (cassino, coliseu, Retiro dos
// Familiares, teclado, seleção de história, guia, extras e aviso de vantagem em batalha). Hashes iguais ao inventário da
// build limpa (Fase 1B3). Perfil só de texto: a superfície de textura destes pacotes nunca é substituída.
export const R3_PACKAGES = freeze([
  freeze({ path: 'data/menu/gui/battleMenu/battleInMenu_04.0.39g_en.mnupak', sha256: '9c424aa3a3129a9d0f6578cabeed2b6c03a04b155ea280dae53d01e621cd01ae', members: 6 }),
  freeze({ path: 'data/menu/gui/casino01/casino01.0.39g_en.mnupak', sha256: '9f5810ec0a276dadb667a6076bc4bdd0d19247d74f39d0e2040ab8a42db59793', members: 8 }),
  freeze({ path: 'data/menu/gui/casino02/casino02.0.39g_en.mnupak', sha256: 'a86a04f0a2d7e6afb12fb4f3fb5e072c014273e975ec1665ce4a1bb77fa97010', members: 8 }),
  freeze({ path: 'data/menu/gui/casino03/casino03.0.39g_en.mnupak', sha256: '1eeba204d8b60c2bf22e4a68ed16c218cd1f27a4360e67fb82bbf620acd7f188', members: 8 }),
  freeze({ path: 'data/menu/gui/casino04/casino04.0.42d_en.mnupak', sha256: '27b6008ae563e0e8175e16597c9efea774a223bd1ffe3bfe5974d9c9d5686441', members: 8 }),
  freeze({ path: 'data/menu/gui/casinoShop/casinoShop.0.201a_en.mnupak', sha256: '89ffea282dbb5f623dd9feebded14d3f52f4fb0588f98b3c6cacd358a812cb91', members: 8 }),
  freeze({ path: 'data/menu/gui/colosseum/colosseum.0.39b_en.mnupak', sha256: '52361d077eebcb015ab3b57ee482d5f5d93aa7f5071208926017e053d12cb9c4', members: 7 }),
  freeze({ path: 'data/menu/gui/extraMenu/ex01.0.35d_en.mnupak', sha256: '0b67e2e0735d9a0e95f0e5a5139ae17fc31ab9af08b12f7e900369514d501436', members: 8 }),
  freeze({ path: 'data/menu/gui/guideMenu/guideMenu.0.40a_en.mnupak', sha256: 'b577d4e8c566c684f36edd71d1e4ccb9219d3e3f98de41fb90c46589f0fb0c8a', members: 8 }),
  freeze({ path: 'data/menu/gui/keyBoard01/keyBoard01.0.201d_en.mnupak', sha256: 'a23b8460f7156e4dc5fb7b0a3e45e8f1549b7c6f0131abbe2892d407a1eb0188', members: 7 }),
  freeze({ path: 'data/menu/gui/manhole/manhole.0.201a_en.mnupak', sha256: 'dcc9aeb8a4dcfea4ba8c77656e9feaba8fe4ed4a44fe066cbd4b584f78eac4fe', members: 8 }),
  freeze({ path: 'data/menu/gui/titleMenu03/titleMenu03.2.06e_en.mnupak', sha256: 'dcc963d4f77916d7ff64ba8a00334e5855a438522f7d01977859e41f8f928ead', members: 8 }),
]);
/** Pacotes cuja tabela de texto (último membro) pode ser reconstruída. */
export const TEXT_PACKAGES = freeze([...P3_PACKAGES, ...R3_PACKAGES]);
// Official art of other languages used as read-only sources of whole words (same sprite rectangles in every language).
export const P3_TEXTURE_SOURCES = freeze([
  freeze({ path: 'data/menu/gui/battleMenu/battleMenu_04.0.201a_es.mnupak', sha256: 'c8a3a930c53341f2a400101332f174df3e21d6cdfed4aaf6cb400108fa9ac828', lang: 'es', for: 'data/menu/gui/battleMenu/battleMenu_04.0.201a_en.mnupak' }),
  freeze({ path: 'data/menu/gui/battleMenu/battleResultMenu_04.0.201a_es.mnupak', sha256: '3336a7df7ae9ed978536737293fd0cdc05543e06d0bbbc2916f3fc190ff79961', lang: 'es', for: 'data/menu/gui/battleMenu/battleResultMenu_04.0.201a_en.mnupak' }),
]);
export const BC7_FORMAT = 0x89; // texture format byte observed for BC7 surfaces in .p3img descriptors

/** Canonical layout check (2048 alignment, sequential names, zero padding, last member = English TEXT_CFG). */
export function parseHp10Package(bytes, sourcePath) {
  const b = Buffer.from(bytes), p = inspectHp10(b);
  check(p.alignment === ALIGN && p.dataBase === ALIGN && p.namesBase === 32 + p.count * 32 && p.count >= 2 && p.count <= 16, 'Unsupported HP10 package layout');
  let nameCursor = p.namesBase, offset = 0;
  const members = p.members.map(m => {
    check(b.readUInt32LE(m.indexOffset + 24) === nameCursor - p.namesBase, 'Nonsequential HP10 names');
    nameCursor += Buffer.byteLength(m.name, 'utf8') + 1;
    check(m.relativePayloadOffset === offset, 'Noncanonical HP10 member alignment');
    const end = m.start + m.size, next = p.members[m.index + 1]?.start ?? b.length;
    check(b.subarray(end, next).every(v => v === 0), 'Unknown HP10 member padding');
    offset += align(m.size);
    return { index: m.index, name: m.name, start: m.start, size: m.size, sha256: m.sha256, bytes: m.bytes };
  });
  check(nameCursor === p.headerEnd && b.subarray(p.headerEnd, p.dataBase).every(v => v === 0), 'Unknown HP10 names trailer/header padding');
  const last = members.at(-1);
  // English bases are the only writable profile (serializeHp10Package); other languages are read-only texture sources.
  check(/\/text\/bin\/[^/]+_[a-z]{2}\.cfg\.bin$/.test(last.name) && last.start + last.size === b.length, 'Last HP10 member is not a text table');
  check(b.readUInt32LE(8) === offset, 'HP10 aligned payload total mismatch');
  return { sourcePath, sha256: p.sha256, count: p.count, members, textIndex: last.index };
}

/** Texture table of a `.p3img` descriptor (48-byte rows after the first QBIG marker). Read-only. */
export function textureTable(p3img) {
  const h = Buffer.from(p3img);
  check(h.subarray(0, 4).toString('latin1') === 'img\0', 'Not a p3img descriptor');
  const base = h.readUInt32LE(4), firstTag = h.indexOf('QBIG', 0, 'latin1');
  check(firstTag >= 12, 'Unsupported p3img descriptor');
  const rows = [];
  for (let e = firstTag - 12; e + 48 <= h.length; e += 48) {
    const nameOffset = h.readUInt32LE(e); if (!nameOffset) break;
    const end = h.indexOf(0, base + nameOffset); check(end > base + nameOffset, 'Invalid p3img name');
    rows.push({ name: h.toString('latin1', base + nameOffset, end), offset: h.readUInt32LE(e + 4), size: h.readUInt32LE(e + 8), format: h[e + 16], width: h.readUInt16LE(e + 24), height: h.readUInt16LE(e + 26) });
  }
  check(rows.length > 0, 'Empty p3img descriptor');
  return rows;
}
/** The (single) texture pair of a package: descriptor member + surface member. */
export function packageTextures(model) {
  const img = model.members.filter(m => m.name.endsWith('.p3img'));
  check(img.length === 1, 'Expected exactly one p3img descriptor');
  const igg = model.members.find(m => m.name === img[0].name.replace(/\.p3img$/, '.p3igg'));
  check(igg, 'Missing p3igg surface');
  const table = textureTable(img[0].bytes);
  for (const t of table) check(t.offset + t.size <= igg.size, 'Texture outside the p3igg surface');
  return { descriptor: img[0], surface: igg, table };
}

const inkAt = (rgba, w, x, y) => rgba[(y * w + x) * 4 + 3] > 0;
/** Copies whole BC7 blocks of `rect` [x,y,w,h] from `source` surface into `target` surface. The rectangle border must be
 * fully transparent in BOTH images, so no other sprite is cut or overwritten. Returns a new surface buffer. */
export function copyTextureBlocks(targetSurface, sourceSurface, texture, rect) {
  const [x, y, w, h] = rect;
  check(texture.format === BC7_FORMAT && texture.size === texture.width * texture.height, `Texture ${texture.name} is not a BC7 surface`);
  check([x, y, w, h].every(v => Number.isInteger(v) && v % 4 === 0) && w > 0 && h > 0 && x + w <= texture.width && y + h <= texture.height, `Rectangle must be 4-aligned and inside ${texture.name}`);
  const slice = s => s.subarray(texture.offset, texture.offset + texture.size);
  // A side lying on the texture edge has no neighbour beyond it and is not checked.
  const top = y > 0, bottom = y + h < texture.height, left = x > 0, right = x + w < texture.width;
  for (const [label, surface] of [['target', targetSurface], ['source', sourceSurface]]) {
    const rgba = decodeBc7(slice(surface), texture.width, texture.height), bad = `${label} ink crosses the rectangle border (${texture.name} ${rect})`;
    for (let i = x; i < x + w; i++) check(!(top && inkAt(rgba, texture.width, i, y)) && !(bottom && inkAt(rgba, texture.width, i, y + h - 1)), bad);
    for (let j = y; j < y + h; j++) check(!(left && inkAt(rgba, texture.width, x, j)) && !(right && inkAt(rgba, texture.width, x + w - 1, j)), bad);
  }
  const out = Buffer.from(targetSurface), blocksPerRow = texture.width / 4;
  for (let by = y / 4; by < (y + h) / 4; by++) for (let bx = x / 4; bx < (x + w) / 4; bx++) {
    const at = texture.offset + (by * blocksPerRow + bx) * 16;
    sourceSurface.copy(out, at, at, at + 16);
  }
  return out;
}

/** Rebuilds a pinned package with a new text table and/or same-size texture surface. */
export function serializeHp10Package(bytes, { text = null, surface = null } = {}) {
  const base = Buffer.from(bytes), profile = TEXT_PACKAGES.find(p => p.sha256 === sha256(base));
  check(profile, 'HP10 package is not a pinned 3P original (nor a pinned 3R text package)');
  check(!surface || P3_PACKAGES.includes(profile), 'Texture replacement is only allowed in the pinned 3P packages');
  const model = parseHp10Package(base, profile.path);
  check(model.count === profile.members, 'Pinned HP10 member count differs');
  const out = Buffer.from(base);
  if (surface) {
    const { surface: igg } = packageTextures(model);
    check(Buffer.isBuffer(surface) && surface.length === igg.size, 'Texture surface must keep its exact size');
    surface.copy(out, igg.start);
  }
  if (!text) return out;
  const textModel = parseTextCfg(text, profile.path + '::' + model.members[model.textIndex].name);
  check(serializeTextCfg(textModel).equals(text), 'Replacement text does not round-trip');
  const last = model.members[model.textIndex], head = out.subarray(0, last.start);
  head.writeUInt32LE((last.start - ALIGN) + align(text.length), 8);
  head.writeUInt32LE(text.length, 32 + last.index * 32 + 20);
  const rebuilt = Buffer.concat([head, text]);
  parseHp10Package(rebuilt, profile.path);
  return rebuilt;
}
