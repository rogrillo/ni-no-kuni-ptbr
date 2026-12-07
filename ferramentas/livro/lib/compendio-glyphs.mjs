// Fase 3S.2A — tipografia do Compêndio a partir da própria arte oficial.
// O livro usa duas famílias (títulos "manuscritos" e texto corrido serifado) em vários tamanhos e três
// tintas (vermelha, preta, verde). Não há fonte equivalente instalada; as edições es/fr/it/de usam a
// MESMA fonte, no mesmo tamanho, com acentos. Então a fonte é reconstruída como atlas de glifos:
//  1. alfa de tinta = projeção (papel − observado) sobre (papel − tinta), com o papel recuperado das
//     outras edições (compendio-paper) — sem limiar, preserva o antisserrilhado e a textura de prelo;
//  2. linhas por perfil de linhas; segmentos por colunas vazias; caracteres alinhados à transcrição
//     inglesa por programação dinâmica de larguras (as ligaduras Th/ff/fi viram glifos próprios);
//  3. linha de base, altura-x, versaletes e espaçamento (R[a]+L[b] por mínimos quadrados) medidos;
//  4. acentos: marcas isoladas acima da altura-x nas edições es/fr/it/de, agrupadas por forma;
//  5. composição: glifos colados no alfa, base alinhada, justificação opcional, tinta da própria região.
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;

/** Alfa de tinta num retângulo. ink = [r,g,b] da tinta (estimada se ausente). */
export function inkAlpha(orig, paper, [x0, y0, w, h], ink = null, floor = 0.14) {
  // floor: piso de ruído (diferenças de textura/compressão entre o papel recuperado e o original)
  const W = orig.width, a = new Float32Array(w * h);
  if (!ink) ink = estimateInk(orig, paper, [x0, y0, w, h]);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = ((y0 + y) * W + x0 + x) * 4;
    let num = 0, den = 0;
    for (let c = 0; c < 3; c++) { const pc = paper.rgba[i + c], d = pc - ink[c]; num += (pc - orig.rgba[i + c]) * d; den += d * d; }
    a[y * w + x] = den > 0 ? clamp((num / den - floor) / (1 - floor), 0, 1) : 0;
  }
  return {alpha: a, w, h, ink};
}
/** Cor da tinta: média dos 3% de pixels mais distantes do papel. */
export function estimateInk(orig, paper, [x0, y0, w, h]) {
  const W = orig.width, d = [];
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) {
    const i = (y * W + x) * 4;
    d.push([Math.abs(paper.rgba[i] - orig.rgba[i]) + Math.abs(paper.rgba[i + 1] - orig.rgba[i + 1]) + Math.abs(paper.rgba[i + 2] - orig.rgba[i + 2]), i]);
  }
  d.sort((p, q) => q[0] - p[0]);
  const n = Math.max(4, Math.floor(d.length * 0.03)), s = [0, 0, 0];
  for (let k = 0; k < n; k++) for (let c = 0; c < 3; c++) s[c] += orig.rgba[d[k][1] + c];
  return s.map(v => Math.round(v / n));
}

/** Faixas de linha pelo perfil de linhas do alfa. */
export function lineBands({alpha, w, h}, opts = {}) {
  const prof = new Float32Array(h);
  for (let y = 0; y < h; y++) { let s = 0; for (let x = 0; x < w; x++) s += alpha[y * w + x]; prof[y] = s; }
  const thr = opts.thr ?? Math.max(0.6, Math.max(...prof) * 0.02), bands = [];
  let y = 0;
  while (y < h) {
    if (prof[y] <= thr) { y++; continue; }
    let e = y;
    while (e < h && prof[e] > thr) e++;
    bands.push([y, e]);
    y = e;
  }
  // une faixas separadas por vãos pequenos (pingo do i, acentos, pontos)
  const merged = [];
  for (const b of bands) {
    const last = merged[merged.length - 1];
    if (last && b[0] - last[1] <= (opts.mergeGap ?? 2)) last[1] = b[1]; else merged.push([...b]);
  }
  // descarta ruído muito baixo
  return merged.filter(([a, b]) => b - a >= (opts.minH ?? 4));
}

/** Divide faixas altas (linhas coladas) até chegar a `want`: corta a mais alta no mínimo do perfil do terço central. */
export function splitBands({alpha, w}, bands, want) {
  const out = bands.map(b => [...b]);
  const row = y => { let s = 0; for (let x = 0; x < w; x++) s += alpha[y * w + x]; return s; };
  while (out.length < want) {
    let k = 0; out.forEach((b, i) => { if (b[1] - b[0] > out[k][1] - out[k][0]) k = i; });
    const [a, b] = out[k], h = b - a;
    if (h < 12) break;
    const parts = Math.max(2, Math.round(h / Math.max(8, Math.min(...out.filter((_, i) => i !== k).map(q => q[1] - q[0]).concat([h / 2]))))), step = h / parts;
    let cut = Math.round(a + step), best = Infinity;
    for (let y = Math.round(a + step * 0.6); y <= Math.round(a + step * 1.4) && y < b - 3; y++) { const v = row(y); if (v < best) { best = v; cut = y; } }
    out.splice(k, 1, [a, cut], [cut, b]);
  }
  return out;
}

/** Segmentos (colunas com tinta) dentro de uma faixa. */
export function segments({alpha, w}, [y0, y1], opts = {}) {
  // perfil de colunas só com tinta firme: letras que "se beijam" costumam se tocar por antisserrilhado
  const thr = opts.colThr ?? 0.5, pix = opts.segThr ?? 0.45, cols = new Float32Array(w);
  for (let x = 0; x < w; x++) { let s = 0; for (let y = y0; y < y1; y++) { const v = alpha[y * w + x]; if (v > pix) s += v; } cols[x] = s; }
  const segs = [];
  let x = 0;
  while (x < w) {
    if (cols[x] <= thr) { x++; continue; }
    let e = x;
    while (e < w && cols[e] > thr) e++;
    // extensão vertical: linhas do segmento com tinta somada ≥ rowMin (pontos soltos de ruído não contam)
    let top = y1, bot = y0, mass = 0;
    for (let yy = y0; yy < y1; yy++) { let rs = 0; for (let xx = x; xx < e; xx++) { const v = alpha[yy * w + xx]; if (v > 0.25) rs += v; mass += v; } if (rs >= (opts.rowMin ?? 0.45)) { top = Math.min(top, yy); bot = Math.max(bot, yy + 1); } }
    if (mass >= (opts.minMass ?? 1.2) && bot > top) segs.push({x0: x, x1: e, y0: top, y1: bot, mass, cols: Array.from(cols.subarray(x, e))});
    x = e;
  }
  return segs;
}

// Larguras relativas de referência (unidades de 1000, perfil de antiga serifada) só para orientar a
// programação dinâmica; a escala por linha é ajustada aos próprios segmentos.
const REF_W = Object.assign(Object.create(null), {
  a: 444, b: 500, c: 444, d: 500, e: 444, f: 333, g: 500, h: 500, i: 278, j: 278, k: 500, l: 278, m: 778, n: 500, o: 500, p: 500, q: 500, r: 333,
  s: 389, t: 278, u: 500, v: 500, w: 722, x: 500, y: 500, z: 444, A: 722, B: 667, C: 667, D: 722, E: 611, F: 556, G: 722, H: 722, I: 333, J: 389, K: 722,
  L: 611, M: 889, N: 722, O: 722, P: 556, Q: 722, R: 667, S: 556, T: 611, U: 722, V: 722, W: 944, X: 722, Y: 722, Z: 611, '.': 200, ',': 200, "'": 200,
  '’': 200, '‘': 200, '"': 380, '“': 380, '”': 380, '-': 300, '—': 900, ':': 220, ';': 220, '!': 260, '?': 420, '(': 300, ')': 300, '0': 500, '1': 420,
  '2': 500, '3': 500, '4': 500, '5': 500, '6': 500, '7': 500, '8': 500, '9': 500, '&': 700,
});
const refW = ch => REF_W[ch] ?? 500;
export const LIGATURES = ['ffi', 'ffl', 'Th', 'ff', 'fi', 'fl'];

/**
 * Alinha segmentos de uma linha à transcrição. Devolve [{chars, segs:[...], x0, x1}] por caractere/grupo,
 * ou null se as palavras não baterem.
 */
export function alignLine(segs, text) {
  if (!segs.length) return null;
  // descarta resíduos (restos de números/ornamentos comuns às edições) muito leves e baixos.
  // Variantes, na ordem: filtro original; só nas pontas sem pontuação na transcrição; sem filtro
  // (aspas e travessões de abertura são leves e baixos, mas fazem parte do texto).
  const mm = [...segs.map(s => s.mass)].sort((a, b) => a - b)[Math.floor(segs.length / 2)], mh = [...segs.map(s => s.y1 - s.y0)].sort((a, b) => a - b)[Math.floor(segs.length / 2)];
  const small = s => s.mass < mm * 0.3 && (s.y1 - s.y0) < mh * 0.6;
  const pure = /^[\p{L}’'\-]+$/u, P = /\p{P}/u, cs = [...text.trim()];
  const variants = [
    segs.filter((s, k) => !(small(s) && ((k === 0 && !P.test(cs[0])) || (k === segs.length - 1 && !P.test(cs[cs.length - 1]))))),
    segs.filter((s, k) => !(small(s) && (k === 0 || !pure.test(text)))),
    segs,
  ];
  const seen = new Set();
  for (const v of variants) {
    const key = v.map(x => x.x0).join(',');
    if (seen.has(key)) continue;
    seen.add(key);
    const r = alignFiltered(v, text);
    if (r) return r;
  }
  return null;
}
function alignFiltered(segs, text) {
  const words = text.trim().split(/\s+/);
  if (!segs.length) return null;
  // vãos entre segmentos; os (nPalavras−1) maiores são espaços
  const gaps = segs.slice(1).map((s, k) => ({k, g: s.x0 - segs[k].x1}));
  const nSp = words.length - 1;
  const sorted = [...gaps].sort((a, b) => b.g - a.g), spaces = new Set(sorted.slice(0, nSp).map(o => o.k));
  if (nSp > 0 && sorted.length > nSp && sorted[nSp - 1].g <= sorted[nSp].g) return null; // ambíguo
  const groups = [[segs[0]]];
  gaps.forEach(({k}) => { if (spaces.has(k)) groups.push([segs[k + 1]]); else groups[groups.length - 1].push(segs[k + 1]); });
  if (groups.length !== words.length) return null;
  // escala: largura total de tinta / soma de larguras de referência
  let inkW = 0, refSum = 0;
  groups.forEach((g, i) => { inkW += g[g.length - 1].x1 - g[0].x0; refSum += [...words[i]].reduce((s, c) => s + refW(c), 0); });
  const scale = inkW / refSum, out = [];
  for (let i = 0; i < words.length; i++) {
    const res = alignWord(groups[i], [...words[i]], scale);
    if (!res) return null;
    out.push(...res.map(r => ({...r, word: i})));
  }
  return out;
}
function alignWord(segs, chars, scale) {
  const m = segs.length, n = chars.length, INF = 1e18;
  // dp[i][j]: melhor custo usando i segmentos e j caracteres
  const dp = Array.from({length: m + 1}, () => new Float64Array(n + 1).fill(INF)), bt = Array.from({length: m + 1}, () => new Array(n + 1));
  dp[0][0] = 0;
  const cost = (sa, sb, ca, cb) => {
    const w = segs[sb - 1].x1 - segs[sa].x0, e = chars.slice(ca, cb).reduce((s, c) => s + refW(c), 0) * scale * 0.88;
    const r = Math.log(Math.max(1, w) / Math.max(1, e));
    let c = r * r;
    if (cb - ca > 1) { const key = chars.slice(ca, cb).join(''); c += LIGATURES.includes(key) ? 0.05 : 0.6 * (cb - ca - 1); }
    if (sb - sa > 1) c += 0.35 * (sb - sa - 1) + (chars[ca] === '"' || chars[ca] === '“' || chars[ca] === '”' ? -0.3 : 0);
    return c;
  };
  for (let i = 0; i <= m; i++) for (let j = 0; j <= n; j++) {
    if (dp[i][j] >= INF) continue;
    for (let di = 1; di <= 3 && i + di <= m; di++) for (let dj = 1; dj <= (di === 1 ? 6 : 3) && j + dj <= n; dj++) {
      if (di > 1 && dj > 1) continue;
      const c = dp[i][j] + cost(i, i + di, j, j + dj);
      if (c < dp[i + di][j + dj]) { dp[i + di][j + dj] = c; bt[i + di][j + dj] = [i, j]; }
    }
  }
  if (dp[m][n] >= INF) return null;
  const res = [];
  let i = m, j = n;
  while (i > 0) { const [pi, pj] = bt[i][j]; res.unshift({chars: chars.slice(pj, j).join(''), segs: segs.slice(pi, i)}); i = pi; j = pj; }
  const out = [];
  for (const r of res.map(r => ({...r, x0: r.segs[0].x0, x1: r.segs[r.segs.length - 1].x1}))) {
    if (r.chars.length === 1 || LIGATURES.includes(r.chars) || r.segs.length !== 1) { out.push(r); continue; }
    out.push(...splitSegment(r, [...r.chars]));
  }
  return out;
}
/** Divide um segmento com letras coladas nos mínimos do perfil de colunas, perto das fronteiras
 *  esperadas pelas larguras de referência. As peças ficam marcadas (split) e valem menos no atlas. */
function splitSegment(r, chars) {
  const seg = r.segs[0], w = seg.x1 - seg.x0, tot = chars.reduce((s, c) => s + refW(c), 0), cuts = [];
  let acc = 0;
  for (let k = 0; k < chars.length - 1; k++) {
    acc += refW(chars[k]);
    const exp = Math.round(w * acc / tot), win = Math.max(2, Math.round(w * refW(chars[k]) / tot * 0.4));
    let best = exp, bv = Infinity;
    for (let x = Math.max((cuts[cuts.length - 1] ?? 0) + 2, exp - win); x <= Math.min(w - 2, exp + win); x++) {
      const v = seg.cols[x] + Math.abs(x - exp) * 0.08;
      if (v < bv) { bv = v; best = x; }
    }
    // janela vazia (segmento estreito demais para as letras): o corte esperado podia cair antes do anterior
    // e gerar peça de largura negativa (3S.2B); só esse caso inválido vira peça vazia (já tolerada)
    const prev = cuts[cuts.length - 1] ?? 0;
    if (best < prev) best = prev;
    cuts.push(best);
  }
  const bounds = [0, ...cuts, w];
  return chars.map((ch, k) => {
    const s = {...seg, x0: seg.x0 + bounds[k], x1: seg.x0 + bounds[k + 1]};
    return {chars: ch, segs: [s], x0: s.x0, x1: s.x1, split: true};
  });
}

const XH = new Set([...'acemnorsuvwxz']), CAPS = /^[A-Z]$/, DESC = new Set([...'gjpqy']);
/** Mede linha de base, altura-x e altura de versal a partir dos caracteres alinhados. */
export function lineMetrics(all) {
  const solid = all.filter(it => !it.split);
  if (solid.length >= 3 && solid !== all) { const m = metricsOf(solid); if (m && m.xh) return m; }
  return metricsOf(all);
}
function metricsOf(items) {
  const med = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
  const box = it => ({top: Math.min(...it.segs.map(s => s.y0)), bot: Math.max(...it.segs.map(s => s.y1))});
  const base = med(items.filter(it => it.chars.length === 1 && (XH.has(it.chars) || (CAPS.test(it.chars) && it.chars !== 'J' && it.chars !== 'Q'))).map(it => box(it).bot));
  if (base == null) return null;
  const xs = items.filter(it => it.chars.length === 1 && XH.has(it.chars));
  const xh = med(xs.map(it => base - box(it).top));
  const cap = med(items.filter(it => it.chars.length === 1 && CAPS.test(it.chars)).map(it => base - box(it).top));
  // q: quantas letras de altura-x inteiras (não divididas) sustentam a medida; xh ≈ versal é suspeito
  const q = xh && cap && xh / cap > 0.85 ? 0 : xs.filter(it => !it.split).length;
  return {base, xh, cap, q};
}

/** Recorta o alfa de um item alinhado (bbox do grupo de segmentos, coluna a coluna). */
export function cutGlyph({alpha, w}, item, [y0, y1]) {
  const x0 = item.x0, x1 = item.x1, gw = x1 - x0, gh = y1 - y0, a = new Float32Array(gw * gh);
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) a[y * gw + x] = alpha[(y0 + y) * w + x0 + x];
  // aparar linhas vazias
  let t = 0, b = gh;
  const rowSum = y => { let s = 0; for (let x = 0; x < gw; x++) s += a[y * gw + x]; return s; };
  while (t < b && rowSum(t) < 0.15) t++;
  while (b > t && rowSum(b - 1) < 0.15) b--;
  return {w: gw, h: b - t, top: y0 + t, alpha: a.slice(t * gw, b * gw)};
}

/** Recorte por componentes conexos de um trecho de letras coladas (ver extractRegion). Devolve um glifo
 *  por letra ({w,h,top,alpha}) ou null se o trecho não se separa (componentes < letras). */
export function splitByComponents(A, [y0, y1], run, thr = 0.4) {
  const px0 = run[0].x0, px1 = run[run.length - 1].x1, w = px1 - px0, h = y1 - y0, sub = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) sub[y * w + x] = A.alpha[(y0 + y) * A.w + px0 + x];
  const comps = components({alpha: sub, w}, [0, h], thr).filter(c => c.px.reduce((t, p) => t + sub[p], 0) >= 1);
  if (comps.length < run.length) return null;
  const owner = new Int16Array(w * h).fill(-1), assign = comps.map(c => {
    let sx = 0, m = 0; for (const p of c.px) { sx += (p % w) * sub[p]; m += sub[p]; }
    const cx = px0 + sx / m, k = run.findIndex(it => cx >= it.x0 && cx < it.x1);
    return k >= 0 ? k : (cx < run[0].x0 ? 0 : run.length - 1);
  });
  for (let k = 0; k < run.length; k++) if (!assign.includes(k)) return null;
  comps.forEach((c, i) => { for (const p of c.px) owner[p] = assign[i]; });
  // halo (antisserrilhado abaixo do limiar): adota o dono vizinho quando há um só
  for (let pass = 0; pass < 2; pass++) {
    const prev = Int16Array.from(owner);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const p = y * w + x; if (prev[p] >= 0 || sub[p] <= 0.02) continue;
      let o = -1, many = false;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue; const q = prev[ny * w + nx]; if (q >= 0) { if (o >= 0 && q !== o) many = true; o = q; } }
      if (o >= 0 && !many) owner[p] = o;
    }
  }
  const out = run.map((it, k) => {
    let bx0 = w, bx1 = 0, by0 = h, by1 = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (owner[y * w + x] === k && sub[y * w + x] > 0.15) { bx0 = Math.min(bx0, x); bx1 = Math.max(bx1, x + 1); by0 = Math.min(by0, y); by1 = Math.max(by1, y + 1); }
    if (bx1 <= bx0) return null;
    const gw = bx1 - bx0, gh = by1 - by0, a = new Float32Array(gw * gh);
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) { const p = (by0 + y) * w + bx0 + x; a[y * gw + x] = owner[p] === k ? sub[p] : 0; }
    return {w: gw, h: gh, top: y0 + by0, alpha: a, x0: px0 + bx0, x1: px0 + bx1};
  });
  return out.every(Boolean) ? out : null;
}

/**
 * Extrai instâncias de glifos de uma região inglesa transcrita.
 * region: {rect, lines:[texto...], ink?}; orig/paper: imagens inteiras.
 * Devolve {instances, lines:[{base,xh,cap,items}], ink, rejected}
 */
export function extractRegion(orig, paper, region, opts = {}) {
  const A = inkAlpha(orig, paper, region.rect, region.ink ?? null);
  let bands = lineBands(A, opts);
  const texts = region.lines;
  if (bands.length > texts.length) { // sobra de fio/ornamento: fica com as faixas de maior massa, na ordem
    const massOf = ([a, b]) => { let s = 0; for (let y = a; y < b; y++) for (let x = 0; x < A.w; x++) s += A.alpha[y * A.w + x]; return s; };
    const keep = new Set([...bands].sort((p, q) => massOf(q) - massOf(p)).slice(0, texts.length));
    bands = bands.filter(b => keep.has(b));
  }
  const result = {ink: A.ink, instances: [], lines: [], rejected: [], bands};
  if (bands.length !== texts.length) { result.rejected.push({reason: `linhas: ${bands.length} faixas × ${texts.length} transcritas`}); return result; }
  bands.forEach((band, li) => {
    // faixa estendida meio vão para cima/baixo para pegar acentos e descendentes inteiros
    const segs = segments(A, band, opts);
    let items = alignLine(segs, texts[li]);
    if (!items && segs.length > 2) items = alignLine(segs.slice(1), texts[li]) ?? alignLine(segs.slice(0, -1), texts[li]); // resíduo numa ponta
    if (!items) { result.rejected.push({line: li, reason: 'alinhamento', segs: segs.length, text: texts[li]}); return; }
    const m = lineMetrics(items);
    if (!m) { result.rejected.push({line: li, reason: 'métrica'}); return; }
    const lineRec = {...m, band, items: [], li};
    // letras coladas: se a tinta firme do trecho tiver um componente por letra, recorta por componente
    // (separa pares com kerning, como "Ve" e "To", que nenhum corte vertical separa)
    const byComp = new Map();
    for (let k = 0; k < items.length;) {
      if (!items[k].split) { k++; continue; }
      let e = k + 1;
      while (e < items.length && items[e].split && items[e].x0 === items[e - 1].x1) e++;
      const run = items.slice(k, e), gl = e - k > 1 ? splitByComponents(A, band, run) : null;
      if (gl) run.forEach((it, j) => byComp.set(it, gl[j]));
      k = e;
    }
    // extensão real de cada glifo: a do recorte por componente quando houver (pode sobrepor o vizinho)
    const gs = items.map(it => byComp.get(it) ?? {...cutGlyph(A, it, band), x0: it.x0, x1: it.x1});
    for (let k = 0; k < items.length; k++) {
      const it = items[k], g = gs[k], next = items[k + 1], gn = gs[k + 1], gc = byComp.has(it);
      const gap = next ? gn.x0 - g.x1 : null;
      const inst = {ch: it.chars, split: !!it.split && !gc, comp: gc, w: g.w, h: g.h, alpha: g.alpha, top: g.top - m.base, xh: m.xh, cap: m.cap, src: region.id, line: li, q: m.q ?? 0,
        gapAfter: next && next.word === it.word ? gap : null, spaceAfter: next && next.word !== it.word ? gap : null, nextCh: next?.chars ?? null};
      result.instances.push(inst);
      lineRec.items.push({ch: it.chars, x0: g.x0, x1: g.x1});
    }
    result.lines.push(lineRec);
  });
  // 3S.2B: linha com altura-x frágil (q = 0; p.ex. "No. 12", em que o "o" colado ao "N" mede a versal)
  // empresta a altura-x de uma linha firme da mesma região com a mesma versal (±10%): sem isso, os
  // algarismos dessa linha entravam no atlas encolhidos (~0,7×)
  const firmLines = result.lines.filter(l => (l.q ?? 0) >= 1 && l.xh && l.cap);
  for (const l of result.lines) {
    if ((l.q ?? 0) >= 1 || !l.cap) continue;
    const f = firmLines.find(fl => Math.abs(fl.cap / l.cap - 1) <= 0.1);
    if (!f) continue;
    for (const inst of result.instances) if (inst.line === l.li) { inst.xh = f.xh; inst.xhFrom = f.li; }
  }
  return result;
}

/**
 * Espaçamento: gap(a,b) = R[a] + L[b] por mínimos quadrados (Gauss-Seidel com regularização),
 * em unidades de altura-x para servir entre tamanhos. Espaço de palavra = mediana(gap − R − L).
 */
export function fitSpacing(instances) {
  const pairs = [], spaces = [];
  for (const it of instances) {
    // vão dentro da palavra maior que ~um espaço (ou sobreposição grande) é desalinhamento: fora
    if (it.gapAfter != null && it.nextCh && it.gapAfter / it.xh < 0.6 && it.gapAfter / it.xh > -1) pairs.push([it.ch, it.nextCh, it.gapAfter / it.xh]);
    if (it.spaceAfter != null && it.nextCh) spaces.push([it.ch, it.nextCh, it.spaceAfter / it.xh]);
  }
  const R = Object.create(null), L = Object.create(null);
  for (const [a, b] of pairs) { R[a] ??= 0.06; L[b] ??= 0.06; }
  for (let it = 0; it < 60; it++) {
    const sr = Object.create(null), sl = Object.create(null);
    for (const [a, b, g] of pairs) { (sr[a] ??= [0, 0]); sr[a][0] += g - L[b]; sr[a][1]++; (sl[b] ??= [0, 0]); sl[b][0] += g - R[a]; sl[b][1]++; }
    // regularização para 0,06 e faixa plausível (−0,6 a 0,35 xh; a cauda do Q avança sobre o u): poucas amostras não criam vãos nem colisões
    // Q (3S.2B): a cauda medida nas doadoras é a evidência; a regularização forte abria "Q uando"
    for (const k in sr) { const w = k === 'Q' ? 0.25 : 2; R[k] = Math.max(k === 'Q' ? -0.85 : -0.6, Math.min(0.35, (sr[k][0] + 0.06 * w) / (sr[k][1] + w))); }
    for (const k in sl) L[k] = Math.max(-0.6, Math.min(0.35, (sl[k][0] + 0.06 * 2) / (sl[k][1] + 2)));
  }
  const sp = spaces.map(([a, b, g]) => g - (R[a] ?? 0.06) - (L[b] ?? 0.06)).sort((x, y) => x - y);
  return {R, L, space: sp.length ? sp[Math.floor(sp.length / 2)] : 0.45, pairs: pairs.length, spaces: sp.length};
}

/** Reamostra um glifo por fator s (área para redução, bilinear para ampliação). */
/** Maior componente conexo secundário (alfa ≥ thr) que encosta numa borda lateral do recorte: pedaço da
 *  letra vizinha colado na instância (3S.2B). Devolve o número de pixels (0 = recorte limpo). */
export function lateralFragment({alpha, w, h}, thr = 0.35) {
  const seen = new Int32Array(w * h).fill(-1), comps = [];
  for (let p = 0; p < w * h; p++) {
    if (seen[p] >= 0 || alpha[p] < thr) continue;
    const st = [p], c = {n: 0, x0: w, x1: -1}; seen[p] = comps.length;
    while (st.length) {
      const q = st.pop(), x = q % w, y = (q / w) | 0; c.n++; if (x < c.x0) c.x0 = x; if (x > c.x1) c.x1 = x;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy, k = ny * w + nx;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h || seen[k] >= 0 || alpha[k] < thr) continue;
        seen[k] = comps.length; st.push(k);
      }
    }
    comps.push(c);
  }
  comps.sort((a, b) => b.n - a.n);
  return Math.max(0, ...comps.slice(1).filter(c => c.x0 <= 0 || c.x1 >= w - 1).map(c => c.n));
}
/** Cópia da instância sem os fragmentos laterais: apaga os componentes secundários (alfa ≥ thr) que encostam
 *  na borda e o halo fraco ligado a eles (alfa ≥ 0,03, fora do componente principal). */
export function cleanLateralFragments(g, thr = 0.35) {
  const {alpha, w, h} = g, lab = new Int32Array(w * h).fill(-1), comps = [];
  const flood = (p, id, lo, stop) => { const st = [p], out = [p]; lab[p] = id;
    while (st.length) { const q = st.pop(), x = q % w, y = (q / w) | 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const nx = x + dx, ny = y + dy, k = ny * w + nx;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h || lab[k] !== -1 || alpha[k] < lo || (stop && stop(k))) continue; lab[k] = id; st.push(k); out.push(k); } }
    return out; };
  for (let p = 0; p < w * h; p++) if (lab[p] === -1 && alpha[p] >= thr) { const px = flood(p, comps.length, thr); comps.push(px); }
  if (comps.length < 2) return g;
  const order = comps.map((px, id) => ({px, id})).sort((a, b) => b.px.length - a.px.length), main = order[0].id;
  const out = Float32Array.from(alpha), drop = order.slice(1).filter(c => c.px.some(q => q % w === 0 || q % w === w - 1));
  if (!drop.length) return g;
  const halo = new Int32Array(w * h).fill(-1); for (let q = 0; q < w * h; q++) if (lab[q] === main) halo[q] = 0;
  for (const c of drop) { const st = [...c.px]; for (const q of c.px) { out[q] = 0; halo[q] = 1; }
    while (st.length) { const q = st.pop(), x = q % w, y = (q / w) | 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const nx = x + dx, ny = y + dy, k = ny * w + nx;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h || halo[k] !== -1 || alpha[k] < 0.03 || alpha[k] >= thr) continue; halo[k] = 1; out[k] = 0; st.push(k); } } }
  return {...g, alpha: out, cleaned: true};
}

export function scaleGlyph(g, s) {
  if (Math.abs(s - 1) < 0.02) return g;
  const W = Math.max(1, Math.round(g.w * s)), H = Math.max(1, Math.round(g.h * s)), out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (s < 1) {
      const sx0 = x / s, sx1 = (x + 1) / s, sy0 = y / s, sy1 = (y + 1) / s;
      let acc = 0, wt = 0;
      for (let yy = Math.floor(sy0); yy < Math.ceil(sy1); yy++) for (let xx = Math.floor(sx0); xx < Math.ceil(sx1); xx++) {
        if (xx >= g.w || yy >= g.h) continue;
        const wx = Math.min(sx1, xx + 1) - Math.max(sx0, xx), wy = Math.min(sy1, yy + 1) - Math.max(sy0, yy), ww = wx * wy;
        acc += g.alpha[yy * g.w + xx] * ww; wt += ww;
      }
      out[y * W + x] = wt ? acc / wt : 0;
    } else {
      const fx = (x + 0.5) / s - 0.5, fy = (y + 0.5) / s - 0.5, x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
      const at = (xx, yy) => xx < 0 || yy < 0 || xx >= g.w || yy >= g.h ? 0 : g.alpha[yy * g.w + xx];
      out[y * W + x] = (at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx) * (1 - ty) + (at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx) * ty;
    }
  }
  return {...g, w: W, h: H, alpha: out, top: Math.round(g.top * s), xh: g.xh * s, cap: g.cap != null ? g.cap * s : null, scaled: s};
}

// ───────────────────────── componentes, marcas diacríticas e cedilha ─────────────────────────
/** Componentes conexos (8-vizinhança) do alfa acima de thr dentro de [y0,y1). */
export function components({alpha, w}, [y0, y1], thr = 0.4) {
  const h = y1 - y0, lab = new Int32Array(w * h).fill(-1), comps = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (lab[y * w + x] >= 0 || alpha[(y0 + y) * w + x] <= thr) continue;
    const id = comps.length, st = [[x, y]], c = {x0: x, x1: x + 1, y0: y0 + y, y1: y0 + y + 1, px: []};
    lab[y * w + x] = id;
    while (st.length) {
      const [cx, cy] = st.pop();
      c.px.push(cy * w + cx);
      c.x0 = Math.min(c.x0, cx); c.x1 = Math.max(c.x1, cx + 1); c.y0 = Math.min(c.y0, y0 + cy); c.y1 = Math.max(c.y1, y0 + cy + 1);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = cx + dx, ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h || lab[ny * w + nx] >= 0 || alpha[(y0 + ny) * w + nx] <= thr) continue;
        lab[ny * w + nx] = id; st.push([nx, ny]);
      }
    }
    comps.push(c);
  }
  return comps;
}
function cutBox({alpha, w}, [x0, y0, x1, y1], keep = null) {
  const gw = x1 - x0, gh = y1 - y0, a = new Float32Array(gw * gh);
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) a[y * gw + x] = keep && !keep(x0 + x, y0 + y) ? 0 : alpha[(y0 + y) * w + x0 + x];
  return {w: gw, h: gh, alpha: a};
}
/** Classifica a forma de uma marca: perfil do topo por coluna e inclinação. */
export function markShape(m) {
  const tops = [], cx = [];
  for (let x = 0; x < m.w; x++) { let t = -1; for (let y = 0; y < m.h; y++) if (m.alpha[y * m.w + x] > 0.35) { t = y; break; } tops.push(t); }
  const valid = tops.map((t, x) => [x, t]).filter(([, t]) => t >= 0);
  if (valid.length < 2) return 'dot';
  // inclinação: centroide x da metade de cima versus de baixo
  let ut = 0, un = 0, lt = 0, ln = 0;
  for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) { const v = m.alpha[y * m.w + x]; if (y < m.h / 2) { ut += v * x; un += v; } else { lt += v * x; ln += v; } }
  const slope = (un && ln) ? (ut / un - lt / ln) / Math.max(1, m.w) : 0, aspect = m.w / m.h;
  if (aspect < 1.25 && m.w <= m.h * 1.25 && Math.abs(slope) < 0.12) return 'dot';
  if (aspect < 1.6 && slope > 0.12) return 'acute';
  if (aspect < 1.6 && slope < -0.12) return 'grave';
  const n = valid.length, mid = valid.slice(Math.floor(n / 3), Math.ceil(2 * n / 3)).map(([, t]) => t);
  const ends = [valid[0][1], valid[n - 1][1]], midTop = Math.min(...mid);
  if (midTop < Math.min(...ends) - 0.5) return 'circumflex';
  return 'tilde';
}
const LANG_MARKS = {es: ['acute', 'tilde'], fr: ['acute', 'grave', 'circumflex'], it: ['grave', 'acute'], de: []};
/**
 * Marcas sobre letras de altura-x nas edições doadoras, usando a linha de base/altura-x inglesas da
 * mesma linha (o layout é o mesmo). Devolve [{type, w,h,alpha, dx, gap, xh, lang}] — dx = centro da
 * marca − centro da letra de baixo (em xh), gap = vão entre a marca e a altura-x (em xh).
 */
export function extractMarks(donorImg, paper, region, enLines, lang, ink) {
  const A = inkAlpha(donorImg, paper, region.rect, ink), bands = lineBands(A), out = [];
  for (const line of enLines) {
    const band = bands.find(b => b[0] <= line.base && b[1] >= line.base - line.xh);
    if (!band || !line.xh) continue;
    const comps = components(A, [Math.max(0, band[0] - Math.round(line.xh * 0.9)), band[1]]);
    const xTop = line.base - line.xh;
    for (const c of comps) {
      const mh = c.y1 - c.y0, mw = c.x1 - c.x0;
      if (c.y1 > xTop + 1 || mh > line.xh * 0.8 || mw > line.xh * 1.3 || c.px.length < 3) continue;
      const below = comps.find(o => o !== c && o.y0 >= xTop - 2 && o.y0 <= xTop + 3 && o.y1 >= line.base - 1 && o.y1 <= line.base + 2 &&
        Math.min(o.x1, c.x1) - Math.max(o.x0, c.x0) >= Math.min(mw, o.x1 - o.x0) * 0.4);
      if (!below) continue;
      const set = new Set(c.px.map(p => p)), bandTop = Math.max(0, band[0] - Math.round(line.xh * 0.9));
      const m = cutBox(A, [c.x0, c.y0, c.x1, c.y1], (x, y) => set.has((y - bandTop) * A.w + x) || neighbor(set, x, y - bandTop, A.w));
      const type = markShape(m);
      if (!LANG_MARKS[lang].includes(type)) continue;
      out.push({type, ...m, dx: ((c.x0 + c.x1) / 2 - (below.x0 + below.x1) / 2) / line.xh, gap: (xTop - c.y1) / line.xh, xh: line.xh, lang, src: region.id});
    }
  }
  return out;
}
function neighbor(set, x, y, w) { for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (set.has((y + dy) * w + x + dx)) return true; return false; }

/** Cedilha francesa: segmento com corpo de "c" (comparado à instância inglesa) e tinta abaixo da base. */
export function extractCedillas(donorImg, paper, region, enLines, cInst, ink) {
  if (!cInst) return [];
  const A = inkAlpha(donorImg, paper, region.rect, ink), out = [];
  for (const line of enLines) {
    const band = [Math.max(0, line.base - Math.round((line.cap ?? line.xh * 1.5) * 1.15)), Math.min(A.h, line.base + Math.round(line.xh * 0.75))];
    for (const s of segments(A, band)) {
      if (s.y1 < line.base + 2 || s.y0 < line.base - line.xh - 2) continue;
      const w = s.x1 - s.x0;
      if (Math.abs(w - cInst.w * line.xh / cInst.xh) > Math.max(2, w * 0.3)) continue;
      const g = cutBox(A, [s.x0, band[0], s.x1, band[1]]);
      const top = band[0] - line.base;
      // corpo acima da base deve ser um "c": correlação com a instância inglesa reamostrada
      const c = scaleGlyph(cInst, line.xh / cInst.xh), body = [];
      for (let y = 0; y < c.h; y++) for (let x = 0; x < c.w; x++) {
        const gy = (line.base + c.top + y) - band[0];
        body.push([c.alpha[y * c.w + x], gy >= 0 && gy < g.h && x < g.w ? g.alpha[gy * g.w + x] : 0]);
      }
      const ma = body.reduce((q, [u]) => q + u, 0) / body.length, mb = body.reduce((q, [, v]) => q + v, 0) / body.length;
      let num = 0, da = 0, db = 0;
      for (const [u, v] of body) { num += (u - ma) * (v - mb); da += (u - ma) ** 2; db += (v - mb) ** 2; }
      if (!(num / Math.sqrt(da * db + 1e-9) > 0.72)) continue;
      out.push({ch: 'ç', w: g.w, h: g.h, alpha: g.alpha, top, xh: line.xh, cap: line.cap, src: region.id + ':fr', split: false});
    }
  }
  return out;
}

// ───────────────────────────────────────── atlas e composição ─────────────────────────────────────────
const ACCENTS = {á: ['a', 'acute'], é: ['e', 'acute'], í: ['ı', 'acute'], ó: ['o', 'acute'], ú: ['u', 'acute'], à: ['a', 'grave'],
  â: ['a', 'circumflex'], ê: ['e', 'circumflex'], ô: ['o', 'circumflex'], ã: ['a', 'tilde'], õ: ['o', 'tilde'],
  Á: ['A', 'acute'], É: ['E', 'acute'], Í: ['I', 'acute'], Ó: ['O', 'acute'], Ú: ['U', 'acute'], À: ['A', 'grave'], Â: ['A', 'circumflex'],
  Ê: ['E', 'circumflex'], Ô: ['O', 'circumflex'], Ã: ['A', 'tilde'], Õ: ['O', 'tilde'], ç: ['c', 'cedilla'], Ç: ['C', 'cedilla']};
/** Letras reais (das doadoras) das quais se recorta a marca: tipo e letra-base. */
const MARK_SOURCES = {é: 'acute', á: 'acute', í: 'acute', ó: 'acute', ú: 'acute', è: 'grave', à: 'grave', ì: 'grave', ò: 'grave', ù: 'grave',
  ê: 'circumflex', â: 'circumflex', ô: 'circumflex', î: 'circumflex', û: 'circumflex', ñ: 'tilde', ã: 'tilde', õ: 'tilde', ç: 'cedilla',
  É: 'acute', È: 'grave', Ê: 'circumflex', À: 'grave', Ç: 'cedilla'};
/** Recorta a marca de uma letra acentuada real: linhas acima da altura-x (ou da versal) ou, na cedilha,
 *  abaixo da linha de base. dx = centro da marca − centro da letra; gap = vão até o corpo (em xh). */
export function markFromGlyph(g, type) {
  const isCap = /\p{Lu}/u.test(g.ch), xh = g.xh;
  const bodyTop = isCap ? -(g.cap ?? xh * 1.45) : -xh;
  const rowsAbs = y => g.top + y; // relativo à base
  const sel = [];
  for (let y = 0; y < g.h; y++) {
    const ry = rowsAbs(y);
    if (type === 'cedilla' ? ry >= Math.round(xh * 0.08) : ry <= bodyTop - Math.max(1, Math.round(xh * 0.12))) sel.push(y);
  }
  // só as linhas com tinta: as linhas vazias entre a marca e o corpo são o vão, não parte da marca
  const inked = sel.filter(y => { for (let x = 0; x < g.w; x++) if (g.alpha[y * g.w + x] > 0.2) return true; return false; });
  if (inked.length < 2) return null;
  const y0 = inked[0], y1 = inked[inked.length - 1] + 1;
  let x0 = g.w, x1 = 0, m = 0;
  for (let y = y0; y < y1; y++) for (let x = 0; x < g.w; x++) { const v = g.alpha[y * g.w + x]; if (v > 0.2) { x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); } m += v; }
  if (x1 <= x0 || m < 2) return null;
  const w = x1 - x0, h = y1 - y0, a = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) a[y * w + x] = g.alpha[(y0 + y) * g.w + x0 + x];
  // centro da letra = centro das colunas com tinta fora da marca
  let bx0 = g.w, bx1 = 0;
  for (let y = 0; y < g.h; y++) { if (y >= y0 && y < y1) continue; for (let x = 0; x < g.w; x++) if (g.alpha[y * g.w + x] > 0.3) { bx0 = Math.min(bx0, x); bx1 = Math.max(bx1, x + 1); } }
  const dx = ((x0 + x1) / 2 - (bx0 + bx1) / 2) / xh;
  const gap = type === 'cedilla' ? (g.top + y0) / xh : (bodyTop - (g.top + y1)) / xh;
  return {type, w, h, alpha: a, dx, gap, xh, src: g.src + ':' + g.ch, real: true, cap: isCap};
}
const mass = g => { let s = 0; for (const v of g.alpha) s += v; return s; };

/** Atlas de uma família: instâncias por caractere, marcas e espaçamento. */
export function buildAtlas(instances, marks = [], extra = []) {
  const byCh = new Map(), dropped = [];
  for (const g of [...instances, ...extra]) {
    if (!g.xh || g.xh < 4) { dropped.push(g); continue; }
    if (!byCh.has(g.ch)) byCh.set(g.ch, []); byCh.get(g.ch).push(g);
  }
  // consistência por caractere: topo, altura e largura relativos à altura-x perto da mediana
  // topo mediano das maiúsculas sem acento: a maiúscula acentuada precisa subir acima dele
  const capTop = new Map();
  for (const [ch, list] of byCh) if (ch.length === 1 && /\p{Lu}/u.test(ch) && ch === ch.normalize('NFD')) {
    const ts = list.map(g => g.top / g.xh).sort((a, b) => a - b); capTop.set(ch, ts[ts.length >> 1]);
  }
  for (const [ch, list] of byCh) {
    const exp = expectTop(ch);
    const baseCap = ch.length === 1 && /\p{Lu}/u.test(ch) && ch.normalize('NFD').length > 1 ? capTop.get(ch.normalize('NFD')[0]) : undefined;
    const keep = list.filter(g => {
      if (baseCap != null && g.top / g.xh > baseCap - 0.2) return false; // maiúscula sem o acento
      const t = g.top / g.xh, hh = g.h / g.xh;
      if (exp != null && Math.abs(t - exp) > 0.28) return false;
      if (ch.length === 1 && 'gjpqy'.includes(ch) && t + hh < 0.3) return false; // descendente cortado
      if (ch.length === 1 && 'bdfhkl'.includes(ch) && t > -1.15) return false;  // ascendente cortado
      if (ch.length === 1 && 'àáâãäèéêëìíîòóôõöùúûüñ'.includes(ch) && t > -1.15) return false; // acento perdido
      return true;
    });
    // medidas de linha frágeis (q = 0) cedem a instâncias de linhas firmes
    if (keep.some(g => (g.q ?? 0) >= 1)) for (let i = keep.length - 1; i >= 0; i--) if ((keep[i].q ?? 0) < 1) keep.splice(i, 1);
    const solid = keep.filter(g => !g.split);
    const ref = solid.length >= 2 ? solid : keep;
    if (ref.length >= 2) {
      // medoide (instância real mais próxima das demais); com empate, a de linha com medida mais firme (q)
      const f = g => [g.top / g.xh, g.h / g.xh, g.w / g.xh];
      const dist = (a, b) => { const fa = f(a), fb = f(b); return Math.abs(fa[0] - fb[0]) / 0.18 + Math.abs(fa[1] - fb[1]) / 0.2 + Math.abs(fa[2] - fb[2]) / Math.max(0.2, fb[2] * 0.25); };
      const score = g => ref.reduce((s, o) => s + Math.min(3, dist(g, o)), 0) - Math.min(g.q ?? 0, 20) * 0.01;
      const md = ref.reduce((b, g) => score(g) < score(b) ? g : b);
      const [mt, mh, mw] = f(md);
      const ok = keep.filter(g => Math.abs(g.top / g.xh - mt) <= 0.18 && Math.abs(g.h / g.xh - mh) <= 0.2 && Math.abs(g.w / g.xh - mw) <= Math.max(0.15, mw * 0.18));
      dropped.push(...list.filter(g => !ok.includes(g)));
      if (ok.length) byCh.set(ch, ok); else byCh.delete(ch);
    } else { dropped.push(...list.filter(g => !keep.includes(g))); if (keep.length) byCh.set(ch, keep); else byCh.delete(ch); }
  }
  // "ı" sem pingo a partir de "i": remove componentes acima da altura-x
  if (byCh.has('i') && !byCh.has('ı')) byCh.set('ı', byCh.get('i').map(dotless).filter(Boolean));
  // marcas: as recortadas de letras acentuadas reais têm prioridade; as posicionais (extractMarks)
  // só entram para tipos sem nenhuma real e nunca como "ponto" (pingo do i)
  const markBy = new Map();
  for (const [ch, list] of byCh) {
    const t = MARK_SOURCES[ch]; if (!t) continue;
    const solid = list.filter(g => !g.split);
    for (const g of solid.length ? solid : list) { const m = markFromGlyph(g, t); if (m) { if (!markBy.has(t)) markBy.set(t, []); markBy.get(t).push(m); } }
  }
  for (const m of marks) { if (markBy.get(m.type)?.some(x => x.real) || m.type === 'dot') continue; if (!markBy.has(m.type)) markBy.set(m.type, []); markBy.get(m.type).push(m); }
  return {byCh, markBy, spacing: fitSpacing(instances.filter(g => !dropped.includes(g))), dropped: dropped.length};
}
/** Topo esperado (em altura-x, negativo = acima da base) por classe de letra; null = sem expectativa. */
function expectTop(ch) {
  if (ch.length !== 1) return null;
  if ('acemnorsuvwxzı'.includes(ch)) return -1;
  if ('gpqy'.includes(ch)) return -1;
  return null;
}
function dotless(g) {
  const out = Float32Array.from(g.alpha), xTop = -g.top - g.xh; // linhas acima da altura-x, em coordenadas do glifo
  const cut = Math.round(xTop - 1);
  if (cut <= 0) return null;
  for (let y = 0; y < Math.min(g.h, cut); y++) for (let x = 0; x < g.w; x++) out[y * g.w + x] = 0;
  let t = 0;
  while (t < g.h && [...out.subarray(t * g.w, (t + 1) * g.w)].every(v => v < 0.05)) t++;
  return {...g, ch: 'ı', h: g.h - t, top: g.top + t, alpha: out.slice(t * g.w)};
}
/** Escolhe uma instância: inteira > cortada, escala mais próxima, massa perto da mediana; alterna entre as melhores. */
export function pickGlyph(atlas, ch, xh, k = 0, prefer = null) {
  const list = atlas.byCh.get(ch);
  if (!list?.length) return null;
  // peça dividida (letras coladas) perde para glifo inteiro; ampliar mais de 10% borra
  const score = g => (g.split ? 0.7 : 0) + Math.abs(Math.log(xh / g.xh)) * 4 + (typeof prefer === 'string' && g.src === prefer ? -0.2 : 0) + (xh > g.xh * 1.1 ? 0.4 : 0)
    + (prefer?.upright && g.rot ? 0.6 : 0) + (prefer?.rot && g.rot === false ? 0.2 : 0);
  const ranked = [...list].sort((a, b) => score(a) - score(b));
  const top = ranked.filter(g => score(g) <= score(ranked[0]) + 0.15);
  const ms = top.map(mass).sort((a, b) => a - b), med = ms[Math.floor(ms.length / 2)];
  const good = top.filter(g => Math.abs(mass(g) - med) <= med * 0.25);
  const pool = good.length ? good : top;
  return scaleGlyph(pool[k % Math.min(pool.length, 3)], xh / pool[k % Math.min(pool.length, 3)].xh);
}
function pickMark(atlas, type, xh, cap = false) {
  let list = atlas.markBy.get(type);
  if (!list?.length) return null;
  // reais primeiro; entre elas, as da mesma caixa (acento de versal é mais baixo e achatado)
  const real = list.filter(m => m.real);
  if (real.length) { const same = real.filter(m => !!m.cap === cap); list = same.length ? same : real; }
  const ranked = [...list].sort((a, b) => Math.abs(Math.log(xh / a.xh)) - Math.abs(Math.log(xh / b.xh)));
  const near = ranked.filter(m => Math.abs(Math.log(xh / m.xh)) <= Math.abs(Math.log(xh / ranked[0].xh)) + 0.08);
  const ms = near.map(mass).sort((a, b) => a - b), med = ms[Math.floor(ms.length / 2)];
  const m = near.find(x => Math.abs(mass(x) - med) <= med * 0.2) ?? near[0];
  const dx = median(list.map(o => o.dx)), gap = median(list.map(o => o.gap));
  return {...scaleGlyph(m, xh / m.xh), dx, gap, real: !!m.real};
}
const median = a => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

/** Glifo de um caractere (inclui acentuados compostos com marca oficial). */
export function glyphFor(atlas, ch, xh, k = 0, prefer = null) {
  const acc = ACCENTS[ch];
  // acentuada pré-composta só quando está tão perto da escala quanto a letra-base: um "á" de doador
  // ampliado ou colado sai borrado e destoa; letra-base nativa + acento oficial fica mais coerente
  const fit = c => { const l = atlas.byCh.get(c); return l?.length ? Math.min(...l.map(g => (g.split ? 0.7 : 0) + Math.abs(Math.log(xh / g.xh)) * 4 + (xh > g.xh * 1.1 ? 0.4 : 0))) : Infinity; };
  const worse = acc && atlas.byCh.has(ch) && atlas.byCh.has(acc[0]) && atlas.markBy.get(acc[1])?.some(m => m.real) && fit(ch) > fit(acc[0]) + 0.5;
  const direct = worse ? null : pickGlyph(atlas, ch, xh, k, prefer);
  if (direct) return direct;
  if (!acc) return prefer?.synth?.includes(ch) ? synthCap(atlas, ch, xh, k, prefer) : null;
  const base = pickGlyph(atlas, acc[0], xh, k, prefer) ?? (acc[0] === 'ı' ? null : null);
  // topo do corpo em pixel inteiro: com altura-x fracionária (11,5) a caixa composta saía fracionária e os
  // pixels caíam fora do lugar (3S.2B); com altura-x inteira o resultado é o mesmo
  const isCap = /[A-ZÀ-Ý]/.test(acc[0]), bodyTop = isCap ? base.top : -Math.round(xh);
  const mark = pickMark(atlas, acc[1], xh, isCap);
  if (!base || !mark) return null;
  let mTop;
  if (acc[1] === 'cedilla') mTop = Math.round(mark.gap * xh); // abaixo da linha de base
  else { const gap = Math.max(1, Math.round(mark.gap * xh * (isCap && !mark.real ? 0.8 : 1))); mTop = bodyTop - gap - mark.h; }
  const mLeft = Math.round(base.w / 2 + mark.dx * xh - mark.w / 2);
  const left = Math.min(0, mLeft), right = Math.max(base.w, mLeft + mark.w), top = Math.min(base.top, mTop), bottom = Math.max(base.top + base.h, mTop + mark.h);
  const W = right - left, H = bottom - top, a = new Float32Array(W * H);
  const blit = (g, ox, oy) => { for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) { const p = (oy + y) * W + ox + x; a[p] = 1 - (1 - a[p]) * (1 - g.alpha[y * g.w + x]); } };
  blit(base, -left, base.top - top); blit(mark, mLeft - left, mTop - top);
  // a caixa de avanço continua a da letra-base: guarda o deslocamento
  return {ch, w: W, h: H, alpha: a, top, xh, cap: base.cap, advLeft: -left, advW: base.w, composed: true};
}

/**
 * Maiúscula sintética (3S.2B, só com opt-in por região, `sintetica=X`): a minúscula oficial esticada só na
 * vertical até a altura mediana das versais da família. Serve a letras sem nenhuma instância em nenhuma
 * edição (o "X" da família de texto); a largura e o traço continuam os da minúscula, que nesta tipografia
 * têm a mesma proporção da versal.
 */
function synthCap(atlas, ch, xh, k, prefer) {
  const lo = ch.toLowerCase(); if (lo === ch) return null;
  const caps = []; for (const c of 'BDEFHIKLMNPRTU') for (const g of atlas.byCh.get(c) ?? []) caps.push(-g.top / g.xh);
  if (!caps.length) return null;
  caps.sort((a, b) => a - b);
  const ratio = caps[caps.length >> 1], g = pickGlyph(atlas, lo, xh, k, prefer);
  if (!g) return null;
  const H = Math.max(1, Math.round(g.h * ratio)), s = H / g.h, out = new Float32Array(g.w * H);
  for (let y = 0; y < H; y++) {
    const fy = (y + 0.5) / s - 0.5, y0 = Math.floor(fy), t = fy - y0;
    for (let x = 0; x < g.w; x++) { const at = yy => yy < 0 || yy >= g.h ? 0 : g.alpha[yy * g.w + x]; out[y * g.w + x] = at(y0) * (1 - t) + at(y0 + 1) * t; }
  }
  // a minúscula tem o espaçamento lateral da altura-x; a versal pede um pouco mais de ar dos dois lados
  const pad = Math.max(1, Math.round(xh * 0.12));
  return {...g, ch, h: H, alpha: out, top: Math.round(g.top * s), cap: true, synthetic: true, advLeft: -pad, advW: g.w + 2 * pad};
}

/**
 * Diagrama uma linha: devolve {placements:[{g,x,top}], width}. Espaçamento R/L medido; ligaduras
 * só quando a instância existe no atlas.
 */
export function layoutLine(atlas, text, xh, opts = {}) {
  const {R, L, space} = atlas.spacing, chars = [...text], pl = [], missing = [];
  let x = 0, prev = null, k = 0;
  const lsb = c => (L[c] ?? 0.06) * xh, rsb = c => (R[c] ?? 0.06) * xh, track = (opts.tracking ?? 0) * xh;
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    if (c === ' ') { x += (space + (opts.extraSpace ?? 0)) * xh; prev = ' '; continue; }
    let key = c;
    for (const lig of LIGATURES) if (text.startsWith(lig, i) && atlas.byCh.has(lig)) { key = lig; break; }
    const g = glyphFor(atlas, key, xh, k++, opts.prefer);
    if (!g) { missing.push(key); continue; }
    const first = [...key][0], last = [...key].at(-1);
    const baseCh = ACCENTS[first]?.[0] ?? first;
    if (prev && prev !== ' ') x += rsb(ACCENTS[prev]?.[0] ?? prev) + lsb(baseCh) + track - hookShift(g, xh);
    else if (prev === ' ') x += 0;
    const advLeft = g.advLeft ?? 0, advW = g.advW ?? g.w;
    pl.push({g, x: x - advLeft, top: g.top, ch: key, i});
    x += advW;
    prev = ACCENTS[last]?.[0] ?? last;
    i += key.length - 1;
  }
  return {placements: pl, width: x, missing};
}

/** Gancho à esquerda abaixo da base (j): a caixa começa no gancho e o corpo fica solto da letra anterior.
 *  Devolve quanto o corpo (faixa da altura-x) começa à direita da caixa, além de 0,12 xh. */
function hookShift(g, xh) {
  if (g.composed) return 0;
  let body = g.w, any = g.w;
  for (let y = 0; y < g.h; y++) {
    const ry = g.top + y, zone = ry >= -0.9 * xh && ry <= -0.1 * xh;
    for (let x = 0; x < g.w; x++) if (g.alpha[y * g.w + x] > 0.3) { any = Math.min(any, x); if (zone) body = Math.min(body, x); break; }
  }
  return body < g.w ? Math.max(0, body - any - 0.12 * xh) : 0;
}

/** Pinta linhas diagramadas sobre o papel. lines: [{text, baseline, x, align, width?}] em coordenadas da imagem. */
export function composeRegion(paper, ink, atlas, lines, xh, opts = {}) {
  const W = paper.width, out = Buffer.from(paper.rgba), report = [], allAlpha = new Map(), accentAlpha = new Map();
  for (const ln of lines) {
    let lay = layoutLine(atlas, ln.text, ln.xh ?? xh, opts);
    const words = ln.text.split(' ').length - 1;
    if (ln.align === 'justify' && ln.width && words > 0 && lay.width < ln.width) {
      const extra = (ln.width - lay.width) / words / (ln.xh ?? xh);
      if (extra <= (opts.maxStretch ?? 0.9)) lay = layoutLine(atlas, ln.text, ln.xh ?? xh, {...opts, extraSpace: extra});
    }
    let x0 = ln.x;
    if (ln.align === 'center') x0 = Math.round(ln.x - lay.width / 2);
    else if (ln.align === 'right') x0 = Math.round(ln.x - lay.width);
    const alpha = new Map();
    // realce (3S.2B, opt-in): letras marcadas (ln.accent, índices de caractere) vão para outra camada, na tinta opts.accentInk
    const lineAccent = ln.accent?.size && opts.accentInk ? new Map() : null;
    for (const p of lay.placements) {
      const gx = Math.round(x0 + p.x), gy = ln.baseline + p.top, tgt = lineAccent && ln.accent.has(p.i) ? lineAccent : alpha;
      for (let y = 0; y < p.g.h; y++) for (let x = 0; x < p.g.w; x++) {
        const v = p.g.alpha[y * p.g.w + x];
        if (v <= 0) continue;
        const q = (gy + y) * W + gx + x, old = tgt.get(q) ?? 0;
        tgt.set(q, 1 - (1 - old) * (1 - v));
      }
    }
    // peso (3S.2B, opt-in por região): ganho na cobertura para corpo muito reduzido, cujo traço afina e clareia
    const gain = opts.weight ?? 1;
    for (const [layer, color, acc] of [[alpha, ink, allAlpha], ...(lineAccent ? [[lineAccent, opts.accentInk, accentAlpha]] : [])]) for (let [q, a] of layer) {
      if (gain !== 1) a = Math.min(1, a * gain);
      for (let c = 0; c < 3; c++) out[q * 4 + c] = Math.round(out[q * 4 + c] * (1 - a) + color[c] * a);
      acc.set(q, 1 - (1 - (acc.get(q) ?? 0)) * (1 - a));
    }
    report.push({text: ln.text, width: Math.round(lay.width), limit: ln.limit ?? null, missing: lay.missing, x0});
  }
  return {img: {width: W, height: paper.height, rgba: out}, report, alpha: allAlpha, accentAlpha};
}
