// Fase 3S.2A — leitor do Compêndio do Mago (data/book/<idioma>/BigData), somente leitura.
// Base: leitor do Codex (investigação inicial da 3S.2A), incorporado sem mudança de comportamento:
// TGDT0100 (content.dat big-endian, gvd.dat little-endian), índice gvd.dat.imd, membros GVEW
// (JPEG0100 = um plano, GVMP0100 = dois planos A/B por endereço), DDS 256×256 DXT5/BC3.
// Acrescentados: PNG de leitura (para pranchas e receitas), abertura por idioma e recorte de região.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {crc32, deflateSync, inflateSync} from 'node:zlib';

function check(ok, msg) { if (!ok) throw Error(msg); }
export const sha256 = b => createHash('sha256').update(b).digest('hex');
const ascii = (b, at, n) => b.toString('latin1', at, at + n);
export const BOOK_LANGS = ['en', 'es', 'fr', 'it', 'de', 'ja', 'ns', 'ru'];
export const DDS_BYTES = 65664;
export const SPREAD = {width: 2063, height: 1528};

function read(fd, at, n) {
  check(Number.isSafeInteger(at) && at >= 0 && n > 0 && n <= 16 * 1024 * 1024, 'Faixa inválida');
  const b = Buffer.alloc(n);
  let pos = 0;
  while (pos < n) {
    const got = fs.readSync(fd, b, pos, n - pos, at + pos);
    check(got > 0, 'Fim inesperado em ' + (at + pos));
    pos += got;
  }
  return b;
}
function directory(header, size, be) {
  const u = i => be ? header.readUInt32BE(i) : header.readUInt32LE(i);
  check(ascii(header, 0, 8) === 'TGDT0100', 'Assinatura TGDT desconhecida');
  const count = u(8), base = u(12), entries = new Map();
  check(count > 0 && 16 + count * 16 <= base && base <= header.length, 'Diretório TGDT inválido');
  let prevEnd = base;
  for (let i = 0; i < count; i++) {
    const j = 16 + i * 16, nameAt = base + u(j), len = u(j + 4), at = base + u(j + 8), sizeOf = u(j + 12);
    check(len > 0 && nameAt + len < header.length && header[nameAt + len] === 0 && at >= prevEnd && sizeOf > 0 && at + sizeOf <= size, 'Limites TGDT ' + i);
    const name = ascii(header, nameAt, len);
    check(/^[a-zA-Z0-9_.-]+$/.test(name) && !entries.has(name), 'Nome inválido ou duplicado');
    entries.set(name, {at, size: sizeOf});
    prevEnd = at + sizeOf;
  }
  return entries;
}
/** content.dat: diretório TGDT big-endian com content.flst e um XML por imagem. */
export function contentFiles(content) {
  const files = directory(content, content.length, true), out = new Map();
  for (const [name, {at, size}] of files) out.set(name, content.toString('utf8', at, at + size));
  return out;
}
function xmlIndex(content) {
  const files = directory(content, content.length, true);
  const entry = files.get('content.flst');
  check(entry, 'Falta content.flst');
  const xml = content.toString('utf8', entry.at, entry.at + entry.size), result = new Map();
  for (const [tag] of xml.matchAll(/<image\s[^>]*>/g)) {
    const attrs = Object.fromEntries([...tag.matchAll(/(\w+)="([^"]*)"/g)].map(([, k, v]) => [k, v]));
    const {source, id, width, height, tile_type} = attrs;
    check(source && id && !result.has(source) && files.has(source.replace(/\.gvd$/, '.xml')), 'Referência XML inválida ' + source);
    result.set(source, {id, width: +width, height: +height, tile_type});
  }
  return result;
}
function checkDDS(d) {
  check(ascii(d, 0, 4) === 'DDS ' && d.readUInt32LE(4) === 124 && d.readUInt32LE(12) === 256 &&
    d.readUInt32LE(16) === 256 && ascii(d, 84, 4) === 'DXT5', 'DDS inesperado');
}
export function indexBook(dir, fd, verifyDDS = false) {
  const content = fs.readFileSync(path.join(dir, 'content.dat')), im = fs.readFileSync(path.join(dir, 'gvd.dat.imd'));
  const xml = xmlIndex(content), length = fs.fstatSync(fd).size;
  const base = read(fd, 0, 16).readUInt32LE(12);
  const files = directory(read(fd, 0, base + read(fd, 0, 32).readUInt32LE(24)), length, false);
  const u = i => im.readUInt32LE(i), f = i => im.readFloatLE(i);
  check(u(0) === files.size && xml.size === files.size && u(4) === 0, 'Contagens ou cabeçalho IMD divergentes');
  let pos = 8, tiles = 0, payloads = 0;
  const images = [];
  for (const [name, entry] of files) {
    const {at, size} = entry, meta = xml.get(name), head = read(fd, at, 32);
    const height = u(pos), width = u(pos + 4), count = u(pos + 8), end = pos + 16 + count * 40;
    check(end + 33 <= im.length && im.indexOf(0, end) >= end && im.indexOf(0, end) < end + 33 && ascii(im, end, im.indexOf(0, end) - end) === name, 'Nome IMD ' + name);
    check(meta && meta.width === width && meta.height === height && width > 0 && height > 0 && width * height <= 60000000, 'Dimensões ' + name);
    const kind = ascii(head, 8, 8), multi = kind === 'GVMP0100';
    check(ascii(head, 0, 8) === 'GVEW0100' && (multi || kind === 'JPEG0100') && head.readUInt32LE(16) === width &&
      head.readUInt32LE(20) === height && meta.tile_type === (multi ? 'multiplane' : 'normal'), 'GVEW/XML ' + name);
    const levels = {}, seen = new Set();
    let last = 0;
    for (let j = 0; j < count; j++) {
      const t = pos + 16 + 40 * j, scale = u(t + 16) / 256, x = f(t) / scale, y = f(t + 4) / scale, w = f(t + 8), h = f(t + 12);
      const W = Math.floor(width / scale), H = Math.floor(height / scale);
      check(Number.isInteger(Math.log2(scale)) && scale >= 1 && x >= 0 && y >= 0 && x % 256 === 0 && y % 256 === 0 &&
        w > 0 && h > 0 && w === Math.min(256, W - x) && h === Math.min(256, H - y), 'Geometria ' + name + ' #' + j);
      const key = [scale, x, y].join('/');
      check(!seen.has(key), 'Bloco repetido ' + key);
      seen.add(key);
      const a = u(t + 20), b = u(t + 28), bytes = DDS_BYTES, start = a - (multi ? 32 : 0);
      check(u(t + 24) === bytes && u(t + 32) === bytes && (b === a || (multi && b === a + bytes)) &&
        start >= at + 32 && (!last || start === last) && b + bytes <= at + size && u(t + 36) === b + bytes - start, 'Faixa DDS ' + name + ' #' + j);
      if (multi) {
        const d = read(fd, start, 32);
        check(ascii(d, 0, 4) === 'GVMP' && d.readUInt32LE(4) === 2 && d.readUInt32LE(8) === 32 &&
          d.readUInt32LE(12) === bytes && d.readUInt32LE(16) === b - start &&
          (a === b || d.readUInt32LE(20) === bytes), 'GVMP ' + name + ' #' + j);
      }
      if (verifyDDS) for (const addr of new Set([a, b])) checkDDS(read(fd, addr, 128));
      last = b + bytes;
      (levels[scale] ??= []).push({x, y, w, h, a, b});
      tiles++; payloads += a === b ? 1 : 2;
    }
    check(last === at + size, 'Fim de membro divergente ' + name);
    let scale = 1;
    for (const [s, list] of Object.entries(levels)) {
      check(+s === scale && list.length === Math.ceil(Math.floor(width / scale) / 256) * Math.ceil(Math.floor(height / scale) / 256), 'Nível incompleto ' + name);
      scale *= 2;
    }
    check(levels[scale / 2]?.length === 1, 'Último nível ausente ' + name);
    images.push({name: name.slice(0, -4), ...meta, kind, at, size, levels});
    pos = end + 33;
  }
  check(pos === im.length, 'Dados IMD não interpretados');
  return {contentSHA256: sha256(content), imdSHA256: sha256(im), bytes: length, verifiedDDSHeaders: verifyDDS, tiles, payloads, images};
}

// BC3/DXT5. RGB565 sempre usa quatro cores em BC3. Índices alfa de 3 bits.
export function block(buf, at, rgba, p, stride) {
  const a = [buf[at], buf[at + 1]], n = a[0] > a[1] ? 7 : 5;
  for (let i = 1; i < n; i++) a.push(Math.floor(((n - i) * a[0] + i * a[1]) / n));
  if (n === 5) a.push(0, 255);
  const rgb = v => { const r = v >> 11, g = v >> 5 & 63, b = v & 31; return [r << 3 | r >> 2, g << 2 | g >> 4, b << 3 | b >> 2]; };
  const c = [rgb(buf.readUInt16LE(at + 8)), rgb(buf.readUInt16LE(at + 10))];
  for (let k = 1; k <= 2; k++) c.push(c[0].map((v, j) => Math.floor(((3 - k) * v + k * c[1][j]) / 3)));
  let colors = buf.readUInt32LE(at + 12), alpha = 0;
  for (let i = 0; i < 16; i++) {
    if (i % 8 === 0) alpha = buf.readUIntLE(at + 2 + (i === 8 ? 3 : 0), 3);
    const q = p + (i >> 2) * stride + (i & 3) * 4, color = c[colors & 3];
    rgba[q] = color[0]; rgba[q + 1] = color[1]; rgba[q + 2] = color[2]; rgba[q + 3] = a[alpha & 7];
    colors >>>= 2; alpha >>>= 3;
  }
}
export function render(fd, img, scale, plane) {
  check(img?.levels[scale] && ['a', 'b'].includes(plane), 'Imagem, redução ou plano inválido');
  const width = Math.floor(img.width / scale), height = Math.floor(img.height / scale);
  const rgba = Buffer.alloc(width * height * 4), tile = Buffer.alloc(256 * 256 * 4);
  for (const {x, y, w, h, ...offsets} of img.levels[scale]) {
    const d = read(fd, offsets[plane], DDS_BYTES); checkDDS(d);
    for (let r = 0; r < h; r += 4) for (let c = 0; c < w; c += 4) block(d, 128 + 256 * r + 4 * c, tile, 1024 * r + 4 * c, 1024);
    for (let r = 0; r < h; r++) tile.copy(rgba, 4 * ((y + r) * width + x), 1024 * r, 1024 * r + 4 * w);
  }
  return {width, height, rgba};
}
/** Lê os bytes DDS brutos de um endereço (para comparação entre edições e futura regravação). */
export const readDDS = (fd, addr) => { const d = read(fd, addr, DDS_BYTES); checkDDS(d); return d; };

/** Abre o livro de um idioma; devolve índice + fd. Feche com book.close(). */
export function openBook(bookRoot, lang = 'en', verifyDDS = false) {
  check(BOOK_LANGS.includes(lang), 'Idioma de livro desconhecido ' + lang);
  const dir = path.join(bookRoot, lang, 'BigData'), fd = fs.openSync(path.join(dir, 'gvd.dat'), 'r');
  try {
    const index = indexBook(dir, fd, verifyDDS), byName = new Map(index.images.map(i => [i.name, i]));
    return {
      lang, dir, fd, index,
      image: name => { const i = byName.get(name); check(i, 'Imagem inexistente ' + name); return i; },
      render: (name, scale = 1, plane = 'a') => render(fd, byName.get(name), scale, plane),
      planesDiffer: (name, scale = 1) => byName.get(name).levels[scale].some(t => t.a !== t.b),
      close: () => fs.closeSync(fd),
    };
  } catch (e) { fs.closeSync(fd); throw e; }
}
export function defaultBookRoot() {
  return process.env.NNK_BOOK || 'C:/Program Files (x86)/Steam/steamapps/common/Ni no Kuni Wrath of the White Witch™ Remastered/data/book';
}

// PNG: gravação RGBA 8 bits (do Codex) e leitura RGBA/RGB 8 bits sem entrelaçamento.
function be(v) { const b = Buffer.alloc(4); b.writeUInt32BE(v); return b; }
function chunk(tag, bytes) {
  const type = Buffer.from(tag);
  return Buffer.concat([be(bytes.length), type, bytes, be(crc32(bytes, crc32(type)))]);
}
export function png({width, height, rgba}) {
  const stride = 4 * width, raw = Buffer.alloc((1 + stride) * height);
  for (let i = 0; i < height; i++) rgba.copy(raw, 1 + i * (stride + 1), i * stride, (i + 1) * stride);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([be(width), be(height), Buffer.from([8, 6, 0, 0, 0])])),
    chunk('IDAT', deflateSync(raw, {level: 3})), chunk('IEND', Buffer.alloc(0))]);
}
export function readPng(bytes) {
  const b = Buffer.from(bytes);
  check(b.toString('hex', 0, 8) === '89504e470d0a1a0a', 'PNG inválido');
  let pos = 8, width = 0, height = 0, ct = 0;
  const idat = [];
  while (pos < b.length) {
    const n = b.readUInt32BE(pos), tag = b.toString('ascii', pos + 4, pos + 8), data = b.subarray(pos + 8, pos + 8 + n);
    if (tag === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4); ct = data[9];
      check(data[8] === 8 && (ct === 6 || ct === 2) && data[12] === 0, 'PNG não suportado (só RGB/RGBA 8 bits)');
    } else if (tag === 'IDAT') idat.push(data);
    else if (tag === 'IEND') break;
    pos += 12 + n;
  }
  const bpp = ct === 6 ? 4 : 3, stride = width * bpp, raw = inflateSync(Buffer.concat(idat)), px = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), o = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[o + x - bpp] : 0, up = y ? px[o - stride + x] : 0, c = y && x >= bpp ? px[o - stride + x - bpp] : 0;
      let v = src[x];
      if (f === 1) v += a; else if (f === 2) v += up; else if (f === 3) v += (a + up) >> 1;
      else if (f === 4) { const p = a + up - c, pa = Math.abs(p - a), pb = Math.abs(p - up), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? up : c; }
      px[o + x] = v & 255;
    }
  }
  if (bpp === 4) return {width, height, rgba: px};
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) { rgba[i * 4] = px[i * 3]; rgba[i * 4 + 1] = px[i * 3 + 1]; rgba[i * 4 + 2] = px[i * 3 + 2]; rgba[i * 4 + 3] = 255; }
  return {width, height, rgba};
}
/** Recorte [x,y,w,h] de uma imagem RGBA. */
export function crop(img, [x, y, w, h]) {
  const out = Buffer.alloc(w * h * 4);
  for (let j = 0; j < h; j++) img.rgba.copy(out, j * w * 4, ((y + j) * img.width + x) * 4, ((y + j) * img.width + x + w) * 4);
  return {width: w, height: h, rgba: out};
}
