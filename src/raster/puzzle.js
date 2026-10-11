// Raster puzzle: each candidate is a shape-outside SVG image whose filter chain Skia
// must rasterize once. Short paragraphs stacked beside the float turn the shape into
// heights; each height is read back by a container sized with anchor-size() and fires
// its own beacon. A candidate counts as claimed when all of its beacons arrive.
import crypto from 'node:crypto';
import { evaluateCandidate as evaluateJs, runChain, sourcePixels, alphaOf } from './model.js';
import { nativeCalibrate, nativeHeights } from './native.js';

// The native evaluator is about ten times faster than the JavaScript model and is
// checked against it in the tests; either gives the same answer.
export function evaluateCandidate(p, cand) {
  const heights = p.useJs ? null : nativeHeights(p, cand);
  return heights ? { heights } : evaluateJs(p, cand);
}

export const DEFAULTS = {
  candidates: 24,
  plantedCount: 4,
  size: 512,              // S: float size in px; work is S^2 * rounds
  rounds: 8,
  frame: 34,              // field frame width; offsets inside are -31..33
  fieldLow: 112,
  fieldSpan: 32,
  tailMass: 0.003,        // per-candidate threshold: about 0.3% of interior pixels pass
  calibrationSize: 192,   // threshold read off a small run of the same chain, interior only
  // Paragraphs stacked beside the float, one width cycle each. W = S + 100, so a line of
  // width L fits on a row whose rightmost pixel is at x <= W - L - 1.
  paragraphs: [[600, 450], [590, 500, 350], [605, 400], [560, 610, 300, 520]],
  linesPerParagraph: 24,
  referenceCount: 32,     // reference candidates whose heights decoy offsets are drawn from
  expand: 13,             // A: multiplier on each height
  // P: modulus per paragraph beacon. It must not divide the float size, or the unloaded
  // height of a paragraph (size + lines) would match its most common loaded height.
  period: 17,
};

function stream(secret, nonce, label) {
  let counter = 0, buf = Buffer.alloc(0);
  return function next(max) {
    if (buf.length < 4) buf = Buffer.concat([buf, crypto.createHmac('sha256', secret).update(`${label}:${nonce}:${counter++}`).digest()]);
    const v = buf.readUInt32BE(0); buf = buf.subarray(4); return v % max;
  };
}

// Shared by every candidate: rows sum to 1 with entries in halves, so values stay
// spread instead of saturating. Every engine must round the matrix output the same
// way, so the exact result is kept a quarter away from any rounding boundary: a sum
// of halves plus a bias of n + 1/4 (in 255ths) never ties, and the entries and the
// bias are exact in Firefox's 1/128 fixed point as well as in Skia's floats.
const ROWS = [[1, 1 / 2, -1 / 2], [1 / 2, 1, -1 / 2], [-1 / 2, 1 / 2, 1], [1, -1 / 2, 1 / 2], [1 / 2, -1 / 2, 1], [-1 / 2, 1, 1 / 2]];
export const BIAS_FRACTION = 0.25;
export function sharedMatrices(secret, rounds) {
  const next = stream(secret, '', 'matrices');
  return Array.from({ length: rounds }, () => {
    const m = [];
    for (let i = 0; i < 3; i++) m.push(...ROWS[next(ROWS.length)], 0, (next(61) - 30 + BIAS_FRACTION) / 255);
    m.push(0, 0, 0, 0, 1);
    return m;
  });
}

export function candidateSpec(p, next) {
  const rect = (w, h, color) => ({ x: next(w), y: next(h), w: 2 + next(6), h: 2 + next(5), c: color() });
  const colorPat = { w: 41, h: 29, dx: next(41), dy: next(29), bg: [0, 0, next(256)], rects: Array.from({ length: 14 }, () => rect(41, 29, () => [0, 0, next(256)])) };
  const fv = () => p.fieldLow + next(p.fieldSpan);
  const fieldPat = { w: 37, h: 31, dx: next(37), dy: next(31), bg: [fv(), fv(), 0], rects: Array.from({ length: 16 }, () => rect(37, 31, () => [fv(), fv(), 0])) };
  return { colorPat, fieldPat };
}

// Per-candidate threshold from a small run of the chain, using interior pixels only.
export function calibrate(p, cand) {
  if (!p.useJs) { const t = nativeCalibrate(p, cand); if (t !== null) return t; }
  const n = p.calibrationSize, f = p.frame;
  const out = runChain(sourcePixels(cand, n, f), n, p.matrices);
  const hist = new Float64Array(256);
  let total = 0;
  for (let y = f; y < n - f; y++) for (let x = f; x < n - f; x++) { hist[alphaOf(out, (y * n + x) * 4)]++; total++; }
  let t = 255, mass = 0;
  while (t > 0 && mass + hist[t] <= p.tailMass * total) { mass += hist[t]; t--; }
  return t;  // included when alpha > t
}

// Decoy offsets must look exactly like planted ones. A planted offset vector is a
// function of one candidate's four heights, which are far from uniform mod P and
// correlated with each other, so decoys draw a whole height vector from a pool of
// evaluated candidates. The pool is seeded once per secret and grows with every
// evaluation the server performs, so decoy vectors do not repeat from a small set.
const pools = new Map();
export function heightPool(secret, p) {
  const key = `${secret}:${p.size}:${p.rounds}:${p.frame}:${p.tailMass}:${p.paragraphs.join('|')}:${p.linesPerParagraph}`;
  if (pools.has(key)) return pools.get(key);
  const next = stream(secret, '', 'reference');
  const pool = [];
  for (let k = 0; k < p.referenceCount; k++) {
    const c = candidateSpec(p, next);
    c.thresholdByte = calibrate(p, c);
    pool.push(evaluateCandidate(p, c).heights);
  }
  pools.set(key, pool);
  return pool;
}
const POOL_CAP = 20000;
export function rememberHeights(pool, heights) {
  if (pool.length < POOL_CAP) pool.push(heights); else pool[Math.floor(Math.random() * POOL_CAP)] = heights;
}

export function deriveParams(secret, nonce, overrides = {}) {
  const p = { ...DEFAULTS, ...overrides, nonce };
  p.paragraphWidth = p.size + 100;
  p.matrices = sharedMatrices(secret, p.rounds);
  p.heightPool = heightPool(secret, p);
  // Before the shape image loads the float is a plain box, no line fits beside it, so
  // the first paragraph is pushed below the float and the others follow.
  p.unloadedHeights = p.paragraphs.map((_, j) => (j === 0 ? p.size : 0) + p.linesPerParagraph);
  const next = stream(secret, nonce, 'raster');
  p.cands = Array.from({ length: p.candidates }, () => candidateSpec(p, next));
  for (const c of p.cands) c.thresholdByte = calibrate(p, c);
  plant(p, stream(secret, nonce, 'plant'));
  return p;
}

const mod = (x, m) => ((x % m) + m) % m;
const residue = (p, h) => mod(-h * p.expand, p.period);

function plant(p, next) {
  const N = p.candidates, J = p.paragraphs.length;
  const order = Array.from({ length: N }, (_, i) => i + 1);
  for (let i = N - 1; i > 0; i--) { const j = next(i + 1); [order[i], order[j]] = [order[j], order[i]]; }
  // No beacon may fire on the unloaded layout. Readers can be laid out before the
  // float's shape image loads, and a beacon fired then would carry an unloaded height
  // that could combine with loaded parts into a false claim. An offset that would fire
  // on the unloaded height of its paragraph is never used, for decoys and plants
  // alike, so both stay identically distributed.
  const forbidden = p.unloadedHeights.map(h => residue(p, h));
  const allowed = v => v.every((o, j) => o !== forbidden[j]);
  p.offsets = Array.from({ length: N + 1 }, () => []);
  for (let n = 1; n <= N; n++) {
    let v; do v = p.heightPool[next(p.heightPool.length)].map(h => residue(p, h)); while (!allowed(v));
    p.offsets[n] = v;
  }
  p.planted = [];
  p.plantEvaluations = 0;
  for (const n of order) {
    if (p.planted.length === p.plantedCount) break;
    p.plantEvaluations++;
    const { heights } = evaluateCandidate(p, p.cands[n - 1]);
    rememberHeights(p.heightPool, heights);
    const o = heights.map(h => residue(p, h));
    if (!allowed(o)) continue;  // a beacon would also fire on the unloaded layout
    p.offsets[n] = o;
    p.planted.push(n);
  }
  if (p.planted.length < p.plantedCount) throw new Error('could not plant enough candidates');
  p.planted.sort((a, b) => a - b);
}

// Which beacons candidate n fires once loaded, as a list of booleans.
export function beacons(p, n) {
  const { heights } = evaluateCandidate(p, p.cands[n - 1]);
  rememberHeights(p.heightPool, heights);
  return heights.map((h, j) => mod(h * p.expand + p.offsets[n][j], p.period) === 0);
}
export const hits = (p, n) => beacons(p, n).every(Boolean);

const b64 = s => Buffer.from(s).toString('base64');
const rectsOf = pat => pat.rects.map(q => `<rect x="${q.x}" y="${q.y}" width="${q.w}" height="${q.h}" fill="rgb(${q.c.join(',')})"/>`).join('');

// The displacement map is built inside the filter from feFlood, feMerge and feTile
// rather than read from SourceGraphic: Firefox marks SourceGraphic tainted whenever
// it paints a frame and turns feDisplacementMap with a tainted map into a pass-through
// (Filter Effects, tainted inputs), while flood, merge and tile outputs are untainted.
// The floods reproduce the field pattern and the frame pixel for pixel.
export function floodMap(p, cand) {
  const S = p.size, F = p.frame, q = cand.fieldPat;
  const rgb = c => `rgb(${c[0]},${c[1]},0)`;
  const flood = (x, y, w, h, c, id) => `<feFlood x="${x}" y="${y}" width="${w}" height="${h}" flood-color="${rgb(c)}" result="${id}"/>`;
  let out = `<feFlood flood-color="rgb(128,128,0)" result="mf"/>` + flood(q.dx, q.dy, q.w, q.h, q.bg, 'm0');
  let n = 0;
  const nodes = ['m0'];
  for (const r of q.rects) {
    // Rects are clipped to the pattern cell, as a pattern tile clips its content.
    const w = Math.min(r.w, q.w - r.x), h = Math.min(r.h, q.h - r.y);
    if (w <= 0 || h <= 0) continue;
    out += flood(q.dx + r.x, q.dy + r.y, w, h, r.c, `m${++n}`); nodes.push(`m${n}`);
  }
  out += `<feMerge x="${q.dx}" y="${q.dy}" width="${q.w}" height="${q.h}" result="mc">${nodes.map(id => `<feMergeNode in="${id}"/>`).join('')}</feMerge>`;
  out += `<feTile in="mc" x="${F}" y="${F}" width="${S - 2 * F}" height="${S - 2 * F}" result="mi"/>`;
  out += `<feMerge result="map"><feMergeNode in="mf"/><feMergeNode in="mi"/></feMerge>`;
  return out;
}

export function candidateSvg(p, cand) {
  const S = p.size, F = p.frame;
  // The last matrix also writes alpha = (red + green) / 2 of its input. Skia fuses
  // adjacent color matrices into one float computation, so a separate final matrix
  // would skip the 8-bit quantization the model relies on; reading the blend output
  // directly avoids that.
  let chain = floodMap(p, cand) + `<feOffset in="SourceGraphic" dx="0" dy="0" result="s0"/>`, n = 0;
  p.matrices.forEach((m, r) => {
    chain += `<feDisplacementMap in="s${n}" in2="map" scale="510" xChannelSelector="R" yChannelSelector="G" result="s${n + 1}"/>`; n++;
    chain += `<feBlend in="s${n}" in2="SourceGraphic" mode="difference" result="s${n + 1}"/>`; n++;
    const last = r === p.matrices.length - 1;
    const v = last ? [...m.slice(0, 15), 1 / 2, 1 / 2, 0, 0, BIAS_FRACTION / 255] : m;
    chain += `<feColorMatrix in="s${n}" type="matrix" values="${v.map(x => +x.toFixed(9)).join(' ')}"${last ? '' : ` result="s${n + 1}"`}/>`; n++;
  });
  const pat = (id, q) => `<pattern id="${id}" width="${q.w}" height="${q.h}" patternUnits="userSpaceOnUse" patternTransform="translate(${q.dx} ${q.dy})"><rect width="${q.w}" height="${q.h}" fill="rgb(${q.bg.join(',')})"/>${rectsOf(q)}</pattern>`;
  const frame = `<path fill="rgb(128,128,0)" fill-rule="evenodd" d="M0 0h${S}v${S}H0zM${F} ${F}h${S - 2 * F}v${S - 2 * F}H${F}z"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="0 0 ${S} ${S}" shape-rendering="crispEdges"><defs>` +
    pat('c', cand.colorPat) + pat('f', cand.fieldPat) +
    `<filter id="x" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB">${chain}</filter>` +
    // Blink up to at least 141 ignores the image's last column when it builds the shape,
    // later versions do not. Clipping the column after the filter makes it transparent,
    // so both agree; the clip does not change the filter's input.
    `<clipPath id="k"><rect width="${S - 1}" height="${S}"/></clipPath></defs>` +
    `<g clip-path="url(#k)"><g filter="url(#x)"><rect width="${S}" height="${S}" fill="url(#f)"/>${frame}<rect width="${S}" height="${S}" fill="url(#c)" style="mix-blend-mode:plus-lighter"/></g></g></svg>`;
}

// One candidate: a flow-root block holds the float and the stacked paragraphs. Each
// paragraph is an anchor; a sibling absolutely positioned container takes its height
// from anchor-size(), a child reads that with cqh, and a style query fires the beacon.
export function renderCandidate(p, n, beaconPrefix, show = false) {
  const svg = 'data:image/svg+xml;base64,' + b64(candidateSvg(p, p.cands[n - 1]));
  const th = ((p.cands[n - 1].thresholdByte + 0.5) / 255).toFixed(6);
  const paragraphs = p.paragraphs.map((ws, j) => { let lines = ''; for (let k = 0; k < p.linesPerParagraph; k++) lines += `<i class="w${ws[k % ws.length]}"></i><br>`; return `<r-p style="anchor-name:--a${n}-${j}">${lines}</r-p>`; }).join('');
  // Anchor names are unique per candidate, so which paragraph a reader measures never
  // depends on how an engine scopes a reused name to the containing block.
  const readers = p.paragraphs.map((_, j) => `<r-c style="height:anchor-size(--a${n}-${j} height)"><r-t style="--o:${p.offsets[n][j]}px;--b:url(${beaconPrefix}${n}-${j}.gif)"><r-x></r-x></r-t></r-c>`).join('');
  // In show mode a fifth paragraph of dots traces the shape's right edge below the
  // readout paragraphs. It is laid out against the same float, so it costs no raster,
  // and it comes after the readout paragraphs so it cannot move them.
  const trace = show ? `<r-v>${'<i></i><br>'.repeat(p.size)}</r-v>` : '';
  const label = show ? `<r-l>${n}</r-l>` : '';
  return `<r-k style="--s:url('${svg}');--th:${th}">${label}<r-q><r-f></r-f>${paragraphs}${trace}</r-q>${readers}</r-k>`;
}

export function renderPage(p, { indices = null, beaconPrefix = `/pow/${p.nonce}/`, refresh = null, title = 'Checking your browser', show = false } = {}) {
  const ids = indices ?? Array.from({ length: p.candidates }, (_, i) => i + 1);
  const meta = refresh ? `<meta http-equiv="refresh" content="${refresh.delay};url=${refresh.url}">` : '';
  const W = p.paragraphWidth, S = p.size;
  const css = [
    `@property --w{syntax:"<length>";inherits:false;initial-value:-1px}`,
    `.pow{position:absolute;left:0;top:0;width:1px;height:1px;overflow:hidden}`,
    `r-k,r-q,r-p,r-f,r-c,r-t,r-x{display:block}`,
    `r-k{position:relative;width:${W}px}`,
    `r-q{display:flow-root;width:${W}px;line-height:1px;font-size:1px}`,
    `r-f{float:left;width:${S}px;height:${S}px;shape-outside:var(--s);shape-image-threshold:var(--th)}`,
    // vertical-align:top keeps every line box exactly 1px: baseline alignment would let
    // font metrics, which Blink rounds differently per device scale factor, grow the line.
    `r-p>i{display:inline-block;height:1px;vertical-align:top}`,
    ...[...new Set(p.paragraphs.flat())].map(L => `r-p>i.w${L}{width:${L}px}`),
    // left and right stay auto: Firefox lays out an abspos box again on every reflow of
    // its containing block only when it needs a hypothetical (static) position
    // (AbsoluteContainingBlock::FrameDependsOnContainer). Otherwise it keeps the
    // anchor-size() it resolved before the float's shape image loaded. Only the
    // reader's height is used, so its horizontal position does not matter.
    `r-c{position:absolute;top:0;width:4px;container-type:size}`,
    `r-t{--w:mod(round(100cqh, 1px) * ${p.expand} + var(--o), ${p.period}px)}`,
    `r-x{width:1px;height:1px}`,
    `@container style(--w: 0px){r-x{background-image:var(--b)}}`,
    `body{font:16px/1.5 system-ui,sans-serif;margin:3rem auto;max-width:32rem;padding:0 1rem}`,
    ...(show ? [
      `.pow{position:static;width:auto;height:auto;overflow:visible;display:flex;flex-wrap:wrap;gap:12px}`,
      `body{max-width:none}`,
      `r-k{border:1px solid #888;background:#fff}`,
      `r-l{position:absolute;right:4px;top:2px;font:12px monospace;color:#888}`,
      `r-f{background:#eef}`,
      `r-p>i{background:#06c}`,
      `r-v{display:block}r-v>i{display:inline-block;width:3px;height:1px;vertical-align:top;background:#000}`,
      `r-x{width:12px;height:12px;border:1px solid #c00;background-color:#fff}`,
      ...p.paragraphs.map((_, j) => `r-c:nth-of-type(${j + 1}){margin-left:${2 + 16 * j}px}`),
      `@container style(--w: 0px){r-x{background-color:#0a0}}`,
    ] : []),
  ].join('\n');
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${meta}` +
    `<title>${title}</title><style>\n${css}\n</style></head><body><h1>${title}</h1>` +
    `<p>This page does a short amount of rendering work in your browser. It needs no JavaScript and continues automatically.</p>` +
    `<p><a href="${refresh ? refresh.url : '#'}">Continue</a></p>` +
    (show ? `<p>Each tile is one candidate. Blue bars are the four readout paragraphs wrapping around the float, black dots trace the rest of the shape's edge, and a box turns green when that paragraph's beacon fires.</p>` : '') +
    `<div class="pow" aria-hidden="true">${ids.map(n => renderCandidate(p, n, beaconPrefix, show)).join('')}</div></body></html>`;
}

export const puzzle = { deriveParams, renderPage, hits, beacons, parts: p => p.paragraphs.length };
