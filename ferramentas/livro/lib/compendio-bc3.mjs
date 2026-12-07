// Fase 3S.2C — codificação BC3 definitiva do Compêndio em todos os níveis de zoom (somente leitura do livro).
//
// Entrada por imagem: remendos em resolução nativa (nível 1) por plano — {plane, rect:[x,y,w,h], original, translated} —,
// em que `original` é exatamente a leitura do livro naquele retângulo (conferida pixel a pixel) e `translated` é a composição
// final (texto PT, miniaturas). Saída: a lista de blocos BC3 4×4 alterados (8 bytes RGB por bloco; os 8 bytes de alfa, os
// cabeçalhos DDS/GVMP, o índice, os offsets e os comprimentos nunca mudam).
//
// Níveis reduzidos (s = 2, 4, …): o texel cuja pegada s×s no nível 1, ampliada em 1 texel de margem, toca um pixel alterado
// recebe a média (caixa) da composição final na pegada; os demais ficam com a leitura original. Não se soma diferença sobre o
// nível original: o filtro de redução do jogo não é uma caixa exata (RMSE ~6 contra a média 2×2), e somar deixaria a sombra
// do inglês. A margem cobre o espalhamento do filtro original em volta das letras apagadas.
//
// Endereço físico comum (a === b): uma única sequência de bytes. Um plano de imagem com planos distintos que não recebeu
// remendo vale como identidade (conteúdo preservado, p.ex. página bloqueada); se o outro plano exigir mudança num bloco
// comum, é conflito e a codificação para (nunca vale a última gravação).
// Blocos de borda (dimensões ímpares ou não múltiplas de 4): os texels de preenchimento entram no ajuste com o valor
// decodificado original; só os visíveis recebem o alvo, e o resultado é conferido decodificado.
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { replaceRGB } from './bc3-rgb.mjs';
import { block, DDS_BYTES, sha256 } from './compendio-book.mjs';

// v2: o offset de cada entrada aponta para os 8 bytes de RGB (início do bloco + 8), que são os bytes guardados como antigo/novo.
export const BC3_ENCODER_VERSION = 2;
const check = (ok, msg) => { if (!ok) throw Error(msg); };
const T = 256;

function readMember(fd, img) {
  const src = Buffer.alloc(img.size);
  let n = 0;
  while (n < src.length) { const k = fs.readSync(fd, src, n, src.length - n, img.at + n); check(k > 0, 'Fim inesperado do membro ' + img.name); n += k; }
  return src;
}
/** Decodifica um DDS 256×256 (no buffer do membro) para RGBA 256×256 (preenchimento incluído). */
function decodeTile(src, off) {
  const rgba = Buffer.alloc(T * T * 4);
  for (let r = 0; r < T; r += 4) for (let c = 0; c < T; c += 4) block(src, off + 128 + 256 * r + 4 * c, rgba, 1024 * r + 4 * c, 1024);
  return rgba;
}

/** Plano em nível 1: blocos 256×256 decodificados sob demanda e alvos esparsos por bloco. */
class Level1 {
  constructor(img, src, plane) {
    this.img = img; this.src = src; this.plane = plane; this.orig = new Map(); this.target = new Map(); this.changed = new Map();
    this.byKey = new Map(img.levels[1].map(t => [(t.y / T) * 4096 + t.x / T, t])); this.masks = new Map();
  }
  tile(tx, ty) { return this.byKey.get(ty * 4096 + tx); }
  original(tx, ty) {
    const k = ty * 4096 + tx;
    if (!this.orig.has(k)) { const t = this.tile(tx, ty); check(t, `Bloco inexistente ${this.img.name} ${k}`); this.orig.set(k, decodeTile(this.src, t[this.plane] - this.img.at)); }
    return this.orig.get(k);
  }
  /** Pixel do alvo (composição se houver, senão original) em RGBA de 32 bits. */
  get(x, y) {
    const tx = (x / T) | 0, ty = (y / T) | 0, k = ty * 4096 + tx, i = ((y - ty * T) * T + (x - tx * T)) * 4;
    const t = this.target.get(k) ?? this.original(tx, ty);
    return t.readUInt32LE(i);
  }
  /** Máscara do nível s (texels cuja pegada contém pixel alterado), dilatada em 1 texel. */
  mask(s) {
    if (this.masks.has(s)) return this.masks.get(s);
    const Ws = Math.floor(this.img.width / s), Hs = Math.floor(this.img.height / s), m = new Uint8Array(Ws * Hs);
    for (const [k, ch] of this.changed) {
      const tx = k % 4096, ty = (k - tx) / 4096;
      for (let i = 0; i < T * T; i++) if (ch[i]) { const X = ((tx * T + (i % T)) / s) | 0, Y = ((ty * T + ((i / T) | 0)) / s) | 0; if (X < Ws && Y < Hs) m[Y * Ws + X] = 1; }
    }
    const d = new Uint8Array(Ws * Hs);
    for (let Y = 0; Y < Hs; Y++) for (let X = 0; X < Ws; X++) if (m[Y * Ws + X]) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const x = X + dx, y = Y + dy; if (x >= 0 && y >= 0 && x < Ws && y < Hs) d[y * Ws + x] = 1; }
    const r = { Ws, Hs, m: d }; this.masks.set(s, r); return r;
  }
  /** Remendo: original conferido contra a leitura do livro; só pixels que diferem viram alvo. Alfa nunca muda. */
  apply({ rect: [rx, ry, rw, rh], original, translated }) {
    check(original.width === rw && original.height === rh && translated.width === rw && translated.height === rh, 'Remendo com dimensão divergente');
    check(rx >= 0 && ry >= 0 && rx + rw <= this.img.width && ry + rh <= this.img.height, 'Remendo fora da imagem');
    let n = 0;
    for (let y = ry; y < ry + rh; y++) for (let x = rx; x < rx + rw; x++) {
      const tx = (x / T) | 0, ty = (y / T) | 0, k = ty * 4096 + tx, i = ((y - ty * T) * T + (x - tx * T)) * 4, j = ((y - ry) * rw + (x - rx)) * 4;
      const base = this.original(tx, ty);
      check(base.readUInt32LE(i) === original.rgba.readUInt32LE(j), `Remendo com outra base em ${this.img.name}/${this.plane} ${x},${y}`);
      if (translated.rgba.readUInt32LE(j) === original.rgba.readUInt32LE(j)) continue;
      check(translated.rgba[j + 3] === original.rgba[j + 3], `Alfa alterado no remendo ${this.img.name} ${x},${y}`);
      if (!this.target.has(k)) { this.target.set(k, Buffer.from(base)); this.changed.set(k, new Uint8Array(T * T)); }
      const tgt = this.target.get(k), ch = this.changed.get(k);
      if (ch[i >> 2]) check(tgt.readUInt32LE(i) === translated.rgba.readUInt32LE(j), `Remendos sobrepostos divergem em ${this.img.name} ${x},${y}`);
      translated.rgba.copy(tgt, i, j, j + 3); ch[i >> 2] = 1; n++;
    }
    return n;
  }
}

/** Alvo de um bloco DDS do nível s (RGBA 256×256 com preenchimento) ou null se nada muda nele. */
function levelTarget(L, s, tile, origTile) {
  if (s === 1) return L.target.get((tile.y / T) * 4096 + tile.x / T) ?? null;
  if (!L.changed.size) return null;
  const W1 = L.img.width, H1 = L.img.height, { Ws, m } = L.mask(s);
  let out = null;
  for (let y = 0; y < tile.h; y++) for (let x = 0; x < tile.w; x++) {
    const X = tile.x + x, Y = tile.y + y;
    if (!m[Y * Ws + X]) continue;
    out ??= Buffer.from(origTile);
    const acc = [0, 0, 0];
    let n = 0;
    for (let yy = Y * s; yy < Math.min(H1, Y * s + s); yy++) for (let xx = X * s; xx < Math.min(W1, X * s + s); xx++) { const v = L.get(xx, yy); acc[0] += v & 255; acc[1] += (v >>> 8) & 255; acc[2] += (v >>> 16) & 255; n++; }
    const o = (y * T + x) * 4;
    for (let c = 0; c < 3; c++) out[o + c] = Math.round(acc[c] / n);
  }
  return out;
}

/** Codifica um DDS: só os blocos 4×4 cujo alvo visível difere do decodificado; devolve os blocos alterados. */
function encodeTile(src, off, tile, origTile, target) {
  const changes = [], before = Buffer.alloc(64), after = Buffer.alloc(64);
  for (let r = 0; r < T; r += 4) for (let c = 0; c < T; c += 4) {
    if (r >= tile.h || c >= tile.w) continue; // bloco inteiramente de preenchimento: protegido
    let diff = false;
    for (let j = 0; j < 4; j++) {
      const o = ((r + j) * T + c) * 4;
      origTile.copy(before, 16 * j, o, o + 16);
      origTile.copy(after, 16 * j, o, o + 16);
      if (r + j >= tile.h) continue;
      for (let i = 0; i < 4 && c + i < tile.w; i++) {
        const q = o + 4 * i;
        if (target[q] !== origTile[q] || target[q + 1] !== origTile[q + 1] || target[q + 2] !== origTile[q + 2]) { diff = true; target.copy(after, 16 * j + 4 * i, q, q + 3); }
      }
    }
    if (!diff) continue;
    const at = off + 128 + 256 * r + 4 * c, raw = src.subarray(at, at + 16), enc = replaceRGB(raw, before, after);
    check(enc.subarray(0, 8).equals(raw.subarray(0, 8)), 'Alfa BC3 alterado');
    if (!enc.equals(raw)) changes.push({ at, old: Buffer.from(raw.subarray(8, 16)), neu: Buffer.from(enc.subarray(8, 16)), partial: r + 4 > tile.h || c + 4 > tile.w });
  }
  return changes;
}

/**
 * Codifica uma imagem do livro. patches: [{plane, rect, original, translated}] (nível 1). Devolve blocos alterados
 * (offsets absolutos no gvd.dat, RGB antigo e novo) e estatísticas por nível. O membro do livro não é alterado.
 */
export function encodeImage(book, name, patches) {
  const img = book.image(name), src = readMember(book.fd, img), multi = img.kind === 'GVMP0100';
  const planes = {};
  for (const p of patches) { check(p.plane === 'a' || p.plane === 'b', 'Plano inválido'); (planes[p.plane] ??= new Level1(img, src, p.plane)).apply(p); }
  const differ1 = img.levels[1].some(t => t.a !== t.b);
  // plano distinto sem remendo = identidade (preservado)
  for (const side of differ1 ? ['a', 'b'] : []) planes[side] ??= new Level1(img, src, side);
  check(Object.keys(planes).length, 'Imagem sem remendo: ' + name);
  const physical = new Map(), stats = {};
  for (const [sKey, tiles] of Object.entries(img.levels)) {
    const s = +sKey, row = stats[s] = { dds: 0, blocks: 0, partial: 0 };
    for (const tile of tiles) {
      const sides = Object.keys(planes), byAddr = new Map();
      for (const side of sides) (byAddr.get(tile[side]) ?? byAddr.set(tile[side], []).get(tile[side])).push(side);
      if (!multi || !differ1) { const only = sides[0]; byAddr.clear(); byAddr.set(tile[only], sides); }
      for (const [addr, ss] of byAddr) {
        const off = addr - img.at, origTile = decodeTile(src, off);
        let target = null, from = null;
        for (const side of ss) {
          const t = levelTarget(planes[side], s, tile, origTile) ?? origTile;
          if (target === null) { target = t; from = side; continue; }
          check(sameVisible(t, target, tile), `Conflito de endereço físico em ${name} nível ${s} (${tile.x},${tile.y}) entre ${from} e ${side}`);
        }
        if (target === origTile) continue;
        const ch = encodeTile(src, off, tile, origTile, target);
        if (!ch.length) continue;
        check(!physical.has(addr), 'Endereço codificado duas vezes');
        physical.set(addr, ch); row.dds++; row.blocks += ch.length; row.partial += ch.filter(c => c.partial).length;
      }
    }
  }
  const changes = [...physical.values()].flat().map(c => ({ offset: img.at + c.at + 8, old: c.old, neu: c.neu })).sort((x, y) => x.offset - y.offset);
  return { name, at: img.at, size: img.size, memberSha256: sha256(src), changes, stats, planes: Object.keys(planes).sort() };
}
function sameVisible(a, b, tile) {
  for (let y = 0; y < tile.h; y++) if (!a.subarray(y * T * 4, (y * T + tile.w) * 4).equals(b.subarray(y * T * 4, (y * T + tile.w) * 4))) return false;
  return true;
}

// ── formato do remendo (patch) do gvd.dat ──
// Cabeçalho de 64 bytes: "NNKBC3P1", versão do codificador (u32), nº de blocos (u32), tamanho do arquivo-base (u64), SHA-256 do
// arquivo-base (32 bytes). Depois, por bloco em ordem crescente de offset: offset (u64), RGB antigo (8), RGB novo (8) = 24 bytes.
export const PATCH_MAGIC = 'NNKBC3P1';
export function serializePatch(changes, baseBytes, baseSha256) {
  const out = Buffer.alloc(64 + changes.length * 24);
  out.write(PATCH_MAGIC, 0, 'latin1'); out.writeUInt32LE(BC3_ENCODER_VERSION, 8); out.writeUInt32LE(changes.length, 12);
  out.writeBigUInt64LE(BigInt(baseBytes), 16); Buffer.from(baseSha256, 'hex').copy(out, 24);
  let prev = -1;
  changes.forEach((c, i) => {
    check(c.offset > prev && c.offset + 8 <= baseBytes && c.old.length === 8 && c.neu.length === 8, 'Remendo fora de ordem ou de faixa');
    prev = c.offset; const p = 64 + i * 24; out.writeBigUInt64LE(BigInt(c.offset), p); c.old.copy(out, p + 8); c.neu.copy(out, p + 16);
  });
  return out;
}
export function parsePatch(buf) {
  check(buf.length >= 64 && buf.toString('latin1', 0, 8) === PATCH_MAGIC, 'Remendo BC3 desconhecido');
  const n = buf.readUInt32LE(12), baseBytes = Number(buf.readBigUInt64LE(16)), baseSha256 = buf.toString('hex', 24, 56);
  check(buf.length === 64 + n * 24, 'Tamanho do remendo divergente');
  return { version: buf.readUInt32LE(8), count: n, baseBytes, baseSha256,
    *entries() { for (let i = 0; i < n; i++) { const p = 64 + i * 24; yield { offset: Number(buf.readBigUInt64LE(p)), old: buf.subarray(p + 8, p + 16), neu: buf.subarray(p + 16, p + 24) }; } } };
}

// ── fluxo sobre o arquivo grande (3S.2C): nada carrega o gvd.dat inteiro na memória ──

/** Validação estrita do remendo: ordenado, sem sobreposição, dentro do arquivo, cada bloco realmente muda. */
export function validatePatch(buf) {
  const p = parsePatch(buf); let prev = -8;
  for (const e of p.entries()) { check(e.offset >= prev + 8 && e.offset + 8 <= p.baseBytes, 'Remendo fora de ordem, sobreposto ou fora do arquivo'); check(!e.old.equals(e.neu), 'Entrada de remendo sem mudança'); prev = e.offset; }
  return p;
}
/** SHA-256 do arquivo com as entradas do remendo trocadas (dir 'neu' ou 'old'), lendo em blocos de 8 MB, sem escrever. */
export function streamSha256(file, patch = null, dir = 'neu') {
  const h = createHash('sha256'), fd = fs.openSync(file, 'r'), buf = Buffer.alloc(8 << 20), it = patch ? patch.entries() : null;
  let cur = it ? it.next() : { done: true };
  try {
    let pos = 0, n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, pos)) > 0) {
      while (!cur.done && cur.value.offset < pos + n) {
        const e = cur.value, at = e.offset - pos; check(at >= 0 && at + 8 <= n, 'Entrada de remendo cruza a janela de leitura');
        (dir === 'neu' ? e.neu : e.old).copy(buf, at); cur = it.next();
      }
      h.update(buf.subarray(0, n)); pos += n;
    }
    check(cur.done, 'Entradas do remendo além do fim do arquivo');
  } finally { fs.closeSync(fd); }
  return h.digest('hex');
}
/** Confere em fluxo (leitura sequencial de 8 MB, sem escrever) que cada entrada traz os bytes atuais do arquivo na direção dada
 * ('old' = arquivo-base, 'neu' = saída). Devolve o número de entradas conferidas. */
export function checkPatchAgainst(file, patch, dir = 'old') {
  const fd = fs.openSync(file, 'r'), buf = Buffer.alloc(8 << 20), it = patch.entries();
  let cur = it.next(), n = 0;
  try {
    let pos = 0, k;
    while (!cur.done && (k = fs.readSync(fd, buf, 0, buf.length, pos)) > 0) {
      while (!cur.done && cur.value.offset < pos + k) {
        const e = cur.value, at = e.offset - pos; check(at >= 0 && at + 8 <= k, 'Entrada de remendo cruza a janela de leitura');
        check(buf.subarray(at, at + 8).equals(dir === 'neu' ? e.neu : e.old), `Arquivo difere do remendo em ${e.offset}`); n++; cur = it.next();
      }
      pos += k;
    }
    check(cur.done, 'Entradas do remendo além do fim do arquivo');
  } finally { fs.closeSync(fd); }
  return n;
}
/** Aplica o remendo num arquivo já copiado (estágio), conferindo os bytes de partida: 'neu' instala, 'old' restaura. */
export function applyPatchInPlace(file, patch, dir = 'neu') {
  const fd = fs.openSync(file, 'r+'), cur = Buffer.alloc(8);
  try {
    for (const e of patch.entries()) {
      const [from, to] = dir === 'neu' ? [e.old, e.neu] : [e.neu, e.old];
      check(fs.readSync(fd, cur, 0, 8, e.offset) === 8 && cur.equals(from), `Estágio difere do remendo em ${e.offset}`);
      fs.writeSync(fd, to, 0, 8, e.offset);
    }
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
}
