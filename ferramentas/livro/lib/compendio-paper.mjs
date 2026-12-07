// Fase 3S.2A — recuperação do fundo (papel, arte) sob o texto, com as edições oficiais como doadoras.
// Generaliza a receita do Codex (LR0002, tinta vermelha) para qualquer abertura e cor de tinta.
//
// Fatos usados (medidos na 3S.2A):
// - en/es/fr/it/de têm a mesma geometria e, fora do texto, os MESMOS blocos BC3 (≈85–90% dos pixels
//   idênticos). Um bloco 4×4 que difere entre o inglês e uma edição europeia é conteúdo de idioma.
// - ja/ns/ru estão registrados no mesmo lugar, mas recomprimidos (só ≈45% dos pixels quase iguais):
//   servem apenas como doadores de reserva, com tolerância.
//
// Estratégia, por bloco 4×4 de idioma:
//  1. cópia exata do bloco de uma edição europeia em que ele está limpo (sem tinta) — é o pixel original;
//  2. senão, por pixel, o maior grupo de valores concordantes entre todas as edições (consenso), desde
//     que não seja tinta;
//  3. senão, o candidato mais claro no canal G (toda tinta do livro — preta, vermelha, verde — baixa o G);
//  4. o que ainda parecer tinta é interpolado a partir do papel limpo vizinho (como no Codex).
export const EURO_DONORS = ['es', 'fr', 'it', 'de'];
export const EXTRA_DONORS = ['ja', 'ns', 'ru'];
/** "ns" é uma variante espanhola (mesmo texto que es, recomprimida); ja e ru têm texto de outro alfabeto. */
export const WITNESS = ['ja', 'ru'];

const lum = (b, i) => (b[i] * 299 + b[i + 1] * 587 + b[i + 2] * 114) / 1000;
const diff3 = (a, i, b, j) => Math.abs(a[i] - b[j]) + Math.abs(a[i + 1] - b[j + 1]) + Math.abs(a[i + 2] - b[j + 2]);

/** Máscara de blocos 4×4 de idioma: o inglês difere de pelo menos uma edição europeia. */
export function languageBlocks(en, euros, rect = null) {
  const {width: W, height: H} = en, bw = Math.ceil(W / 4), bh = Math.ceil(H / 4), mask = new Uint8Array(bw * bh);
  const [x0, y0, x1, y1] = rect ? [rect[0], rect[1], rect[0] + rect[2], rect[1] + rect[3]] : [0, 0, W, H];
  for (let by = Math.floor(y0 / 4); by < Math.ceil(y1 / 4); by++) for (let bx = Math.floor(x0 / 4); bx < Math.ceil(x1 / 4); bx++) {
    let differs = false;
    for (let j = 0; j < 4 && !differs; j++) for (let k = 0; k < 4 && !differs; k++) {
      const x = bx * 4 + k, y = by * 4 + j;
      if (x >= W || y >= H) continue;
      const i = (y * W + x) * 4;
      for (const e of euros) if (diff3(en.rgba, i, e.rgba, i) > 0) { differs = true; break; }
    }
    mask[by * bw + bx] = differs ? 1 : 0;
  }
  return {mask, bw, bh};
}

/** Dilata a máscara de blocos (halo de antisserrilhado e compressão que vaza para o bloco vizinho). */
export function dilateBlocks({mask, bw, bh}, r = 1) {
  const out = new Uint8Array(mask.length);
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) if (mask[y * bw + x])
    for (let j = -r; j <= r; j++) for (let k = -r; k <= r; k++) {
      const yy = y + j, xx = x + k;
      if (yy >= 0 && yy < bh && xx >= 0 && xx < bw) out[yy * bw + xx] = 1;
    }
  return {mask: out, bw, bh};
}

/**
 * Recupera o fundo dentro dos blocos da máscara.
 * @param target imagem com o texto a remover (normalmente a inglesa)
 * @param donors [{lang, img, exact}] — exact=true para as europeias (mesmos blocos BC3)
 * @returns {img, stats, inkMap} inkMap marca os pixels interpolados
 */
export function recoverPaper(target, donors, blocks, opts = {}) {
  const {width: W, height: H} = target, {mask, bw} = blocks;
  const cleanTol = opts.cleanTol ?? 22, twinTol = opts.twinTol ?? 48, inkTol = opts.inkTol ?? 48;
  const out = Buffer.from(target.rgba), all = [target, ...donors.map(d => d.img)], exactN = 1 + donors.filter(d => d.exact).length;
  const ref = paperColor(all.slice(0, exactN), W, H), cw = Math.ceil(W / 16);
  // testemunhas de arte: só edições de outro alfabeto (ja, ru). "ns" é espanhol recomprimido.
  const witness = donors.filter(d => !d.exact).map(d => WITNESS.includes(d.lang)), nWitness = witness.filter(Boolean).length;
  // escurecimento máximo entre canais em relação ao papel local: tinta vermelha baixa G/B, verde baixa
  // R/B, preta baixa tudo. O papel tem variação de textura pequena; manchas fortes são raras.
  const ink = (b, i, x, y) => { const c = ((y >> 4) * cw + (x >> 4)) * 3; return Math.max(ref[c] - b[i], ref[c + 1] - b[i + 1], ref[c + 2] - b[i + 2]); };
  const stats = {blocks: 0, exactBlock: 0, perPixel: 0, interpolated: 0};
  const missing = [], filled = new Uint8Array(W * H), artPx = new Uint8Array(W * H);
  // arte escura vizinha (fitas, ilustrações) fora dos blocos de idioma: escurecimento máximo num raio.
  // Sob o texto, um candidato tão escuro quanto a arte ao redor — e confirmado por outra edição — é
  // arte, não tinta; sem isso a fita vira "falta" e a interpolação/retinta a clareia.
  const artNear = nearArt(W, H, (x, y) => mask[(y >> 2) * bw + (x >> 2)] ? -1 : ink(target.rgba, (y * W + x) * 4, x, y), opts.artRadius ?? 10);
  const artInkMax = opts.artInkMax ?? 130;
  for (let by = 0; by < blocks.bh; by++) for (let bx = 0; bx < bw; bx++) {
    if (!mask[by * bw + bx]) continue;
    stats.blocks++;
    const px = [];
    for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) { const x = bx * 4 + k, y = by * 4 + j; if (x < W && y < H) px.push([x, y, (y * W + x) * 4]); }
    // 1. bloco europeu sem texto: comprime igual ao mestre, então são os pixels originais.
    //    Limpo = escurecimento pequeno em todos os pixels; ou "gêmeo" idêntico de outra edição com
    //    escurecimento moderado (textura do papel ou arte clara).
    let chosen = null, bestScore = Infinity;
    for (let d = 0; d < exactN; d++) {
      const b = all[d].rgba, score = Math.max(...px.map(([x, y, i]) => ink(b, i, x, y)));
      const twin = score <= twinTol && all.some((o, e) => e !== d && e < exactN && px.every(([, , i]) => diff3(b, i, o.rgba, i) === 0));
      const eff = twin ? Math.min(score, cleanTol) - 0.5 : score;
      if (eff <= cleanTol && eff < bestScore) { chosen = b; bestScore = eff; }
    }
    if (chosen) { for (const [, , i] of px) chosen.copy(out, i, i, i + 4); stats.exactBlock++; continue; }
    // 2. por pixel: média dos candidatos próximos do menos escurecido. Nos blocos com texto a BC3
    //    quantiza o papel com a paleta da tinta; escolher um só candidato (o mais claro) deixa um
    //    "fantasma" com o desenho da palavra. A média dos candidatos limpos desfaz esse viés.
    for (const [x, y, i] of px) {
      // arte comum (fio, ornamento, ilustração): ≥3 europeias iguais E ≥2 edições de outro alfabeto
      // (ja/ns/ru, recomprimidas) próximas. Texto repetido entre línguas europeias ("Material…") não
      // aparece nas edições de outro alfabeto, então não passa por este teste.
      if (nWitness) {
        let art = null;
        for (let d = 0; d < exactN && !art; d++) {
          const b = all[d].rgba;
          let eu = 0, ex = 0;
          for (let e = 0; e < all.length; e++) { const df = diff3(b, i, all[e].rgba, i); if (e < exactN) { if (df <= 9) eu++; } else if (witness[e - exactN] && df <= (opts.artTol ?? 42)) ex++; }
          if (eu >= 3 && ex >= nWitness && ink(b, i, x, y) > cleanTol) art = b;
        }
        if (art) { art.copy(out, i, i, i + 3); artPx[i / 4] = 1; stats.art = (stats.art ?? 0) + 1; continue; }
      }
      const inks = all.map((o, d) => ink(o.rgba, i, x, y) + (d < exactN ? 0 : 6));
      const min = Math.min(...inks), mt = opts.meanTol ?? 12;
      let asArt = false;
      if (min > inkTol) {
        const tol = Math.min(artNear[i / 4] + 16, artInkMax);
        if (min > tol) { missing.push(i); continue; }
        // confirmação: outra edição européia igual, ou uma testemunha ja/ru próxima do candidato
        const best = inks.indexOf(min), bb = all[best].rgba;
        const wit = all.some((o, e) => e >= exactN && witness[e - exactN] && diff3(o.rgba, i, bb, i) <= (opts.artTol ?? 42));
        if (inks.filter(v => v <= min + mt).length < 2 && !wit) { missing.push(i); continue; }
        asArt = true;
      }
      const sum = [0, 0, 0]; let n = 0;
      inks.forEach((v, d) => { if (v <= min + mt) { const w = d < exactN ? 2 : 1; for (let c = 0; c < 3; c++) sum[c] += w * all[d].rgba[i + c]; n += w; } });
      for (let c = 0; c < 3; c++) out[i + c] = Math.round(sum[c] / n);
      // arte escura exige testemunha de outro alfabeto (texto europeu repetido não aparece em ja/ru)
      if (asArt && nWitness && !all.some((o, e) => e >= exactN && witness[e - exactN] && Math.max(...[0, 1, 2].map(c => Math.abs(o.rgba[i + c] - out[i + c]))) <= (opts.artTol ?? 42))) { missing.push(i); continue; }
      if (asArt) { artPx[i / 4] = 1; stats.artNear = (stats.artNear ?? 0) + 1; continue; } // fora da retinta
      filled[i / 4] = 1; stats.perPixel++;
    }
  }
  const inkMap = new Uint8Array(W * H);
  for (const i of missing) inkMap[i / 4] = 1;
  interpolate(out, W, H, inkMap);
  for (const i of missing) filled[i / 4] = 1;
  if (opts.tint !== false) retint(out, W, H, filled, (p) => ink(out, p * 4, p % W, (p / W) | 0) < 20);
  // pontinhos isolados (1–2 px) dentro dos blocos de idioma: junto do texto novo parecem pontuação
  stats.despeckled = despeckle(out, W, H, (x, y) => !!mask[(y >> 2) * bw + (x >> 2)], (i, x, y) => ink(out, i, x, y));
  // restos pequenos de tinta (pé de serifa, ponta de descendente) em papel limpo: componentes miúdos
  stats.despeckledComp = despeckleComponents(out, W, H, (x, y) => !!mask[(y >> 2) * bw + (x >> 2)], (i, x, y) => ink(out, i, x, y), artPx, opts);
  stats.interpolated = missing.length;
  return {img: {width: W, height: H, rgba: out}, stats, inkMap};
}

/** Componentes escuros pequenos (área ≤ speckArea, caixa ≤ speckW×speckH) cercados de papel claro dentro
 *  dos blocos de idioma e sem pixel marcado como arte: viram a média do anel claro ao redor. */
function despeckleComponents(out, W, H, inMask, inkAt, artPx, opts = {}) {
  const thr = opts.speckInk ?? 40, maxArea = opts.speckArea ?? 16, maxW = opts.speckW ?? 8, maxH = opts.speckH ?? 5;
  const seen = new Uint8Array(W * H); let n = 0;
  for (let y = 3; y < H - 3; y++) for (let x = 3; x < W - 3; x++) {
    const p = y * W + x;
    if (seen[p] || !inMask(x, y) || inkAt(p * 4, x, y) < thr) continue;
    const comp = [p]; seen[p] = 1; let x0 = x, x1 = x, y0 = y, y1 = y;
    for (let k = 0; k < comp.length; k++) {
      const q = comp[k], qx = q % W, qy = (q / W) | 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = qx + dx, yy = qy + dy, r = yy * W + xx;
        if (xx < 0 || yy < 0 || xx >= W || yy >= H || seen[r] || inkAt(r * 4, xx, yy) < thr) continue;
        seen[r] = 1; comp.push(r);
        x0 = Math.min(x0, xx); x1 = Math.max(x1, xx); y0 = Math.min(y0, yy); y1 = Math.max(y1, yy);
      }
    }
    if (comp.length > maxArea || x1 - x0 + 1 > maxW || y1 - y0 + 1 > maxH || x0 < 3 || y0 < 3 || x1 >= W - 3 || y1 >= H - 3) continue;
    if (comp.some(q => artPx[q] || !inMask(q % W, (q / W) | 0))) continue;
    const ring = [];
    for (let yy = y0 - 2; yy <= y1 + 2; yy++) for (let xx = x0 - 2; xx <= x1 + 2; xx++)
      if (yy < y0 - 1 || yy > y1 + 1 || xx < x0 - 1 || xx > x1 + 1) ring.push(yy * W + xx);
    if (ring.some(r => inkAt(r * 4, r % W, (r / W) | 0) > 25)) continue;
    const m = [0, 0, 0];
    for (const r of ring) for (let c = 0; c < 3; c++) m[c] += out[r * 4 + c] / ring.length;
    const inComp = new Set(comp);
    for (let yy = y0 - 1; yy <= y1 + 1; yy++) for (let xx = x0 - 1; xx <= x1 + 1; xx++) {
      const r = yy * W + xx; if (artPx[r]) continue;
      if (inComp.has(r)) { for (let c = 0; c < 3; c++) out[r * 4 + c] = Math.round(m[c]); }
      else if (inkAt(r * 4, xx, yy) > 12) for (let c = 0; c < 3; c++) out[r * 4 + c] = Math.round((out[r * 4 + c] + m[c]) / 2); // halo
    }
    n++;
  }
  return n;
}

function despeckle(out, W, H, inMask, inkAt) {
  let n = 0;
  for (let pass = 0; pass < 2; pass++) for (let y = 2; y < H - 2; y++) for (let x = 2; x < W - 2; x++) {
    if (!inMask(x, y)) continue;
    const i = (y * W + x) * 4, v = inkAt(i, x, y);
    if (v < 45) continue;
    // anel 5×5 externo claro e no máximo 2 vizinhos escuros no 3×3
    let darkNear = 0, ringMax = 0;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      if (!dx && !dy) continue;
      const q = ((y + dy) * W + x + dx) * 4, u = inkAt(q, x + dx, y + dy);
      if (Math.abs(dx) === 2 || Math.abs(dy) === 2) ringMax = Math.max(ringMax, u); else if (u > v - 35) darkNear++;
    }
    if (ringMax > 25 || darkNear > 2) continue;
    const sum = [0, 0, 0];
    for (const [dx, dy] of [[-2, 0], [2, 0], [0, -2], [0, 2]]) { const q = ((y + dy) * W + x + dx) * 4; for (let c = 0; c < 3; c++) sum[c] += out[q + c]; }
    for (let c = 0; c < 3; c++) out[i + c] = Math.round(sum[c] / 4);
    n++;
  }
  return n;
}

/** Máximo de f(x,y) (≥0; −1 = sem amostra) numa janela quadrada de raio r (separável). */
function nearArt(W, H, f, r) {
  const a = new Int16Array(W * H), b = new Int16Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) a[y * W + x] = Math.max(-1, Math.round(f(x, y)));
  for (let y = 0; y < H; y++) { const row = y * W; for (let x = 0; x < W; x++) { let m = -1; for (let k = Math.max(0, x - r); k <= Math.min(W - 1, x + r); k++) if (a[row + k] > m) m = a[row + k]; b[row + x] = m; } }
  for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) { let m = -1; for (let k = Math.max(0, y - r); k <= Math.min(H - 1, y + r); k++) if (b[k * W + x] > m) m = b[k * W + x]; a[y * W + x] = m; }
  return a;
}

/** Corrige o tom de baixa frequência dos pixels reconstruídos por pixel: onde todas as edições têm
 *  tinta da mesma cor, a BC3 tinge o papel (rosado sob títulos vermelhos). Mantém o detalhe e troca a
 *  média local pela média do papel confiável vizinho (fora dos blocos de idioma ou de bloco exato). */
function retint(out, W, H, filled, isPaper) {
  const trusted = new Uint8Array(W * H);
  for (let p = 0; p < W * H; p++) trusted[p] = !filled[p] && isPaper(p) ? 1 : 0;
  const integ = m => { // integral de soma de cor e contagem
    const S = new Float64Array((W + 1) * (H + 1) * 4);
    for (let y = 0; y < H; y++) { const r = [0, 0, 0, 0]; for (let x = 0; x < W; x++) {
      const p = y * W + x, q = ((y + 1) * (W + 1) + x + 1) * 4, u = (y * (W + 1) + x + 1) * 4;
      if (m[p]) { for (let c = 0; c < 3; c++) r[c] += out[p * 4 + c]; r[3]++; }
      for (let c = 0; c < 4; c++) S[q + c] = S[u + c] + r[c];
    } }
    return (x0, y0, x1, y1) => { x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(W, x1); y1 = Math.min(H, y1);
      const a = (y0 * (W + 1) + x0) * 4, b = (y0 * (W + 1) + x1) * 4, c = (y1 * (W + 1) + x0) * 4, d = (y1 * (W + 1) + x1) * 4;
      return [0, 1, 2, 3].map(k => S[d + k] - S[b + k] - S[c + k] + S[a + k]); };
  };
  const T = integ(trusted), F = integ(filled), delta = new Float32Array(W * H * 3);
  for (let p = 0; p < W * H; p++) {
    if (!filled[p]) continue;
    const x = p % W, y = (p / W) | 0;
    let t = T(x - 12, y - 12, x + 13, y + 13);
    if (t[3] < 40) t = T(x - 28, y - 28, x + 29, y + 29);
    const f = F(x - 5, y - 5, x + 6, y + 6);
    if (t[3] < 20 || !f[3]) continue;
    // só corrige tom (BC3 rosada/esverdeada), nunca arte: desvio grande do papel confiável = arte
    const d = [0, 1, 2].map(c => t[c] / t[3] - f[c] / f[3]);
    if (Math.max(...d.map(Math.abs)) > 30) continue;
    if (Math.max(...[0, 1, 2].map(c => Math.abs(out[p * 4 + c] - t[c] / t[3]))) > 48) continue;
    for (let c = 0; c < 3; c++) delta[p * 3 + c] = d[c];
  }
  for (let p = 0; p < W * H; p++) if (filled[p]) for (let c = 0; c < 3; c++) out[p * 4 + c] = Math.max(0, Math.min(255, Math.round(out[p * 4 + c] + delta[p * 3 + c])));
}

/** Cor de papel local (RGB por célula 16×16): percentil 60 dos pixels iguais em todas as edições
 *  europeias (fora do texto). Células sem amostra herdam das vizinhas. */
function paperColor(euro, W, H) {
  const cw = Math.ceil(W / 16), ch = Math.ceil(H / 16), ref = new Float32Array(cw * ch * 3), have = new Uint8Array(cw * ch);
  for (let cy = 0; cy < ch; cy++) for (let cx = 0; cx < cw; cx++) {
    const s = [[], [], []];
    for (let y = cy * 16; y < Math.min(H, cy * 16 + 16); y++) for (let x = cx * 16; x < Math.min(W, cx * 16 + 16); x++) {
      const i = (y * W + x) * 4;
      if (euro.every(o => diff3(o.rgba, i, euro[0].rgba, i) === 0)) for (let c = 0; c < 3; c++) s[c].push(euro[0].rgba[i + c]);
    }
    if (s[0].length >= 24) {
      for (let c = 0; c < 3; c++) { s[c].sort((a, b) => a - b); ref[(cy * cw + cx) * 3 + c] = s[c][Math.floor(s[c].length * 0.6)]; }
      have[cy * cw + cx] = 1;
    }
  }
  for (let pass = 0; pass < 64; pass++) {
    let todo = 0;
    const next = Uint8Array.from(have);
    for (let cy = 0; cy < ch; cy++) for (let cx = 0; cx < cw; cx++) {
      const p = cy * cw + cx;
      if (have[p]) continue;
      const sum = [0, 0, 0]; let n = 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const x = cx + dx, y = cy + dy;
        if (x >= 0 && y >= 0 && x < cw && y < ch && have[y * cw + x]) { for (let c = 0; c < 3; c++) sum[c] += ref[(y * cw + x) * 3 + c]; n++; }
      }
      if (n) { for (let c = 0; c < 3; c++) ref[p * 3 + c] = sum[c] / n; next[p] = 1; } else todo++;
    }
    have.set(next);
    if (!todo) break;
  }
  return ref;
}

/** Interpolação direcional (receita do Codex): média ponderada do primeiro papel limpo em 8 direções. */
export function interpolate(rgba, W, H, missingMap, maxDist = 32) {
  const idx = [];
  for (let p = 0; p < W * H; p++) if (missingMap[p]) idx.push(p);
  for (const p of idx) {
    const x0 = p % W, y0 = (p / W) | 0, sum = [0, 0, 0];
    let weight = 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
      for (let d = 1; d <= maxDist; d++) {
        const x = x0 + dx * d, y = y0 + dy * d;
        if (x < 0 || y < 0 || x >= W || y >= H) break;
        const q = y * W + x;
        if (missingMap[q]) continue;
        const w = 1 / (d * d);
        for (let c = 0; c < 3; c++) sum[c] += w * rgba[q * 4 + c];
        weight += w; break;
      }
    }
    if (weight) for (let c = 0; c < 3; c++) rgba[p * 4 + c] = Math.round(sum[c] / weight);
  }
}
export {lum};

/** Limpeza pontual declarada (3S.2B): dentro de rect, pixels que destoam da cor mediana do anel de 3 px
 *  em volta (diferença máxima por canal > tol), mais 1 px de halo, são interpolados do papel vizinho.
 *  Serve para restos de tinta das edições doadoras que o despeckle global não alcança. */
export function cleanSpots(img, [rx, ry, rw, rh], tol = 22) {
  const {width: W, height: H, rgba} = img, ring = [];
  for (let y = ry - 3; y < ry + rh + 3; y++) for (let x = rx - 3; x < rx + rw + 3; x++) {
    if (x < 0 || y < 0 || x >= W || y >= H || (x >= rx && x < rx + rw && y >= ry && y < ry + rh)) continue;
    ring.push((y * W + x) * 4);
  }
  const med = [0, 1, 2].map(c => { const v = ring.map(i => rgba[i + c]).sort((a, b) => a - b); return v[v.length >> 1]; });
  const hit = new Uint8Array(W * H); let n = 0;
  for (let y = ry; y < ry + rh; y++) for (let x = rx; x < rx + rw; x++) {
    const i = (y * W + x) * 4;
    if (Math.max(...[0, 1, 2].map(c => Math.abs(rgba[i + c] - med[c]))) > tol) {
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const xx = x + dx, yy = y + dy; if (xx >= rx && yy >= ry && xx < rx + rw && yy < ry + rh) hit[yy * W + xx] = 1; }
      n++;
    }
  }
  if (n) interpolate(rgba, W, H, hit, Math.max(rw, rh) + 4);
  return n;
}

/** Caixas de texto (componentes da máscara de blocos de idioma, unidas com folga dx/dy em blocos). */
export function textBoxes({mask, bw, bh}, dx = 3, dy = 2, minBlocks = 3) {
  const lab = new Int32Array(bw * bh).fill(-1), boxes = [];
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
    if (!mask[y * bw + x] || lab[y * bw + x] >= 0) continue;
    const id = boxes.length, st = [[x, y]], b = {x0: x, y0: y, x1: x, y1: y, n: 0};
    lab[y * bw + x] = id;
    while (st.length) {
      const [cx, cy] = st.pop(); b.n++;
      b.x0 = Math.min(b.x0, cx); b.x1 = Math.max(b.x1, cx); b.y0 = Math.min(b.y0, cy); b.y1 = Math.max(b.y1, cy);
      for (let j = -dy; j <= dy; j++) for (let k = -dx; k <= dx; k++) {
        const nx = cx + k, ny = cy + j;
        if (nx < 0 || ny < 0 || nx >= bw || ny >= bh || !mask[ny * bw + nx] || lab[ny * bw + nx] >= 0) continue;
        lab[ny * bw + nx] = id; st.push([nx, ny]);
      }
    }
    boxes.push(b);
  }
  return boxes.filter(b => b.n >= minBlocks).map(b => ({rect: [b.x0 * 4, b.y0 * 4, (b.x1 - b.x0 + 1) * 4, (b.y1 - b.y0 + 1) * 4], blocks: b.n}))
    .sort((a, b) => (a.rect[0] > 1031) - (b.rect[0] > 1031) || a.rect[1] - b.rect[1] || a.rect[0] - b.rect[0]);
}
