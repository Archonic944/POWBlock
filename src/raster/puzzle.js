// Raster puzzle: each candidate is a shape-outside SVG image whose filter chain the
// browser must rasterize once. Short paragraphs stacked beside the float turn the shape
// into heights; each running total of those heights is read back by a container sized
// from its wrapper and fires its own beacon. A candidate counts as claimed when all of
// its beacons arrive.
import crypto from 'node:crypto';
import { evaluateCandidate as evaluateJs, readouts, reductionLevels, FIELD_CELL } from './model.js';
export { FIELD_CELL };
import { nativeBatch } from './native.js';

// Paragraph heights for a batch of candidates, in one native process, or with the
// JavaScript model when there is no C compiler or p.useJs is set. The tests check that
// both give the same answers.
export function evaluateBatch(p, cands) {
  return (p.useJs ? null : nativeBatch(p, cands)) ?? cands.map(cand => evaluateJs(p, cand).heights);
}
export const evaluateCandidate = (p, cand) => ({ heights: evaluateBatch(p, [cand])[0] });

export const DEFAULTS = {
  candidates: 41,
  plantedCount: 1,
  size: 512,              // S: float size in px
  rounds: 8,              // work is (S - frame)^2 * rounds
  frame: 64,              // right and bottom frame width. Offsets are 1..63, so the frame holds
                          // the wrapped copies the displacement reads; the digest folds the
                          // interior into it, so size - frame must be a multiple of the frame
                          // and of FIELD_CELL (reductionLevels in model.js)
  selectPerBand: 1,       // shape: per channel, values selected from each band of 16 (see sharedSelection)
  // Paragraphs stacked beside the float, one width cycle each. W = S + 100, so a line of
  // width L fits on a row whose rightmost pixel is at x <= W - L - 1.
  // Every width exceeds W - S = 100, so before the shape loads no line fits beside the
  // float (renderPage). The widths set how often a line fits: the readings must spread
  // widely mod the period and the last one should end above the float's bottom, where
  // every line fits and the spread shrinks (experiments/readout-leak.py).
  paragraphs: [[540, 420], [530, 450, 320], [545, 380], [500, 550, 280, 470]],
  linesPerParagraph: 24,
  period: 17,             // P: modulus per paragraph beacon (see plant)
};

function stream(secret, nonce, label) {
  let counter = 0, buf = Buffer.alloc(0);
  return function next(max) {
    if (buf.length < 4) buf = Buffer.concat([buf, crypto.createHmac('sha256', secret).update(`${label}:${nonce}:${counter++}`).digest()]);
    const v = buf.readUInt32BE(0); buf = buf.subarray(4); return v % max;
  };
}

// Shared by every candidate. Every image a displacement reads holds values 128..255
// only: WebKit (Safari 26) passes feDisplacementMap's input through 8-bit linearRGB
// and back, which changes 73 values below 128 and none from 128 up. The source keeps
// to that range (field 128..159, color 128..255), so a blend of a displaced image with
// the source gives |d - s| in 0..127. Each matrix row has entries in halves that sum
// to 1, so values stay spread, and the bias is 64 + 1/4 (in 255ths), so the output w
// lies in 1..255 without clamping. A fold, w -> max(w, 255 - w), brings it back to
// 128..255 for the next displacement; it keeps distances, so rounds do not contract.
// Every engine must round the matrix output the same way, so the exact result is kept
// a quarter away from any rounding boundary: a sum of halves plus a bias of n + 1/4
// never ties, and the entries and the bias are exact in Firefox's 1/128 fixed point
// as well as in Skia's floats. A matrix's three rows are distinct: two equal rows give
// equal channels, and in the mix matrix equal red and green rows select a pixel only
// when one value is in both selection sets, which with probability (15/16)^8 = 0.6
// none is, so the shape would be empty for every candidate. Drawn independently, as
// before, one secret in about ten had such a matrix and a constant readout.
const ROWS = [[1, 1 / 2, -1 / 2], [1 / 2, 1, -1 / 2], [-1 / 2, 1 / 2, 1], [1, -1 / 2, 1 / 2], [1 / 2, -1 / 2, 1], [-1 / 2, 1, 1 / 2]];
export const BIAS_FRACTION = 0.25;
export const MATRIX_BIAS = 64;
// The fold as a three-knot table: 1 - C below C = 1/2, C above it. Every knot is a
// quarter of a step high, so engines that truncate the table value and engines that
// round it land on the same byte.
const q = BIAS_FRACTION / 255;
export const FOLD_TABLE = [1 + q, 0.5 + q, 1 + q].map(x => +x.toFixed(9)).join(' ');
export function sharedMatrices(secret, rounds, label = 'matrices') {
  const next = stream(secret, '', label);
  return Array.from({ length: rounds }, () => {
    const m = [], rows = ROWS.map((_, i) => i);
    for (let i = 0; i < 3; i++) {
      const j = i + next(rows.length - i); [rows[i], rows[j]] = [rows[j], rows[i]];
      m.push(...ROWS[rows[i]], 0, (MATRIX_BIAS + BIAS_FRACTION) / 255);
    }
    m.push(0, 0, 0, 0, 1);
    return m;
  });
}

// The displacement field: a FIELD_CELL x FIELD_CELL cell, tiled over the interior, whose
// red and green give each pixel's offset o = 2v - 255 (1..63, odd). The chain runs on the
// interior as a torus, so the field must make p -> p + o(p) a bijection of the torus:
// otherwise two pixels read the same one and some pixels are read by none, and a bot that
// works backwards from the pixels it needs skips the unread ones in every round (with
// independent random rects it skipped over half of them). The cell's rows are cut into
// bands of even heights, which are rearranged and then rotated by an odd amount, so every
// row of a band moves by the same odd dy and the rows' map is a permutation; each band's
// columns are cut the same way into pieces, each moving by its own odd dx. Even lengths
// keep every piece's start even, so the odd rotation makes every shift odd, as the scale
// of 510 requires. A shift d mod FIELD_CELL is realized as d or d + FIELD_CELL, either way
// odd and in 1..63, and the interior is a whole number of cells, so the map is a bijection
// of the torus.
function rearrangement(next, n) {
  // Even piece lengths summing to n, in random order, then an odd rotation: returns the
  // pieces as [start, length, shift mod n].
  const pieces = []; let left = n / 2;
  while (left > 0) { const len = left <= 2 ? left : 1 + next(Math.min(left, 6)); pieces.push(2 * len); left -= len; }
  const order = pieces.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) { const j = next(i + 1); [order[i], order[j]] = [order[j], order[i]]; }
  const start = []; pieces.reduce((a, len, i) => (start[i] = a, a + len), 0);
  const rot = 1 + 2 * next(n / 2), out = []; let at = 0;
  for (const i of order) { out.push([start[i], pieces[i], ((at - start[i] + rot) % n + n) % n]); at += pieces[i]; }
  return out;
}
// The source: four patterns of one-pixel columns or rows with a random color each. Two
// column patterns with coprime periods repeat only after 23 * 21 = 483 > 448 pixels, two
// row patterns after 25 * 19 = 475, so on the torus no two columns, and no two rows,
// carry the same stripes. The source is the first pattern, 224..255 per channel, minus
// the other three, 0..31 each, so every channel depends on all four periods and stays in
// 131..255: values must stay at 128 or more, where WebKit's displacement does not alter
// them. The first pattern is the SourceGraphic, drawn alone; the other three are built
// in the filter from floods and subtracted by difference blends (chainFilter). WebKit
// draws the SourceGraphic into a linear-light buffer
// (LegacyRenderSVGResourceFilter::applyResource), so layers composited in it would add
// in linear light; one layer per image keeps every value exact.
export const SOURCE = [['col', 23, 224], ['col', 21, 0], ['row', 25, 0], ['row', 19, 0]];
function stripePattern(next, [dir, n, lo]) {
  const rects = Array.from({ length: n }, (_, k) => {
    const c = [lo + next(32), lo + next(32), lo + next(32)];
    return dir === 'col' ? { x: k, y: 0, w: 1, h: 1, c } : { x: 0, y: k, w: 1, h: 1, c };
  });
  return dir === 'col' ? { w: n, h: 1, dx: next(n), dy: 0, bg: rects[0].c, rects } : { w: 1, h: n, dx: 0, dy: next(n), bg: rects[0].c, rects };
}
export function candidateSpec(p, next) {
  const n = FIELD_CELL, value = d => (d + (next(2) ? n : 0) + 255) / 2;  // offset d or d + n, as 2v - 255
  const rects = [];
  for (const [y, h, dy] of rearrangement(next, n)) {
    const gy = value(dy);
    for (const [x, w, dx] of rearrangement(next, n)) rects.push({ x, y, w, h, c: [value(dx), gy, 0] });
  }
  const fieldPat = { w: n, h: n, dx: next(n), dy: next(n), bg: rects[0].c, rects };
  return { fieldPat, stripes: SOURCE.map(s => stripePattern(next, s)) };
}

// Which pixels form the shape. After the last matrix a pixel is in the shape when its
// folded red value is in set r and its folded green value in set g. Each set takes one
// value from each band of 16 in 128..255, so 8 of 128 values, and a pixel is selected
// with probability about 1/16 x 1/16 = 0.4% whatever the candidate. Over 2,000
// candidates the selected share ran 0.14% to 2.4% between the 1st and 99th percentile,
// steadier than a per-candidate brightness cutoff calibrated on a small run, and with
// no per-candidate work, so a decoy costs the server only its random patterns.
export function sharedSelection(secret, perBand) {
  const next = stream(secret, '', 'selection');
  const set = () => {
    const out = [];
    for (let band = 0; band < 8; band++) {
      const picks = new Set();
      while (picks.size < perBand) picks.add(128 + 16 * band + next(16));
      out.push(...picks);
    }
    return out.sort((a, b) => a - b);
  };
  return { r: set(), g: set() };
}

function shared(p, secret) {
  p.paragraphWidth = p.size + 100;
  p.matrices = sharedMatrices(secret, p.rounds);
  // The matrix applied to |V - digest| before the selection (model.js, mixAlpha).
  p.mixMatrix = sharedMatrices(secret, 1, 'mix')[0];
  reductionLevels(p.size, p.frame);
  p.select = sharedSelection(secret, p.selectPerBand);
}

export function deriveParams(secret, nonce, overrides = {}) {
  const p = { ...DEFAULTS, ...overrides, nonce };
  shared(p, secret);
  const next = stream(secret, nonce, 'raster');
  p.cands = Array.from({ length: p.candidates }, () => candidateSpec(p, next));
  plant(p, stream(secret, nonce, 'plant'));
  return p;
}

// A pool entry: everything deriveParams computes that is not cheap to recompute from the
// secret and the nonce. A few hundred bytes; the page is rebuilt from it on demand.
export function poolEntry(p) {
  return { nonce: p.nonce, planted: p.planted, offsets: p.offsets.slice(1) };
}

// The puzzle a pool entry describes, without evaluating anything: candidate patterns
// come from the secret and the nonce, offsets from the entry. The entry must have been
// made with the same secret and overrides.
export function restoreParams(secret, entry, overrides = {}) {
  const p = { ...DEFAULTS, ...overrides, nonce: entry.nonce };
  shared(p, secret);
  const next = stream(secret, entry.nonce, 'raster');
  p.cands = Array.from({ length: p.candidates }, () => candidateSpec(p, next));
  if (entry.offsets.length !== p.candidates || entry.planted.length !== p.plantedCount) throw new Error('pool entry does not match the puzzle parameters');
  p.offsets = [[], ...entry.offsets];
  p.planted = [...entry.planted];
  p.plantEvaluations = 0;
  return p;
}

const mod = (x, m) => ((x % m) + m) % m;
// Reader j's reading on a layout made after the shape loads lies in readingRange: at least
// the probe line plus 24 lines per paragraph, at most one less than U_j, the reading
// before the shape loads (see renderPage).
const readingRange = (p, j) => [1 + p.linesPerParagraph * (j + 1), p.size + p.linesPerParagraph * (j + 1)];

// Evaluates the planted candidates, all in one batch, then sets the offsets. Decoys
// are never evaluated.
function plant(p, next) {
  const N = p.candidates;
  const order = Array.from({ length: N }, (_, i) => i + 1);
  for (let i = N - 1; i > 0; i--) { const j = next(i + 1); [order[i], order[j]] = [order[j], order[i]]; }
  const plantedOrder = order.slice(0, p.plantedCount);
  const plantedSet = new Set(plantedOrder);
  const heights = evaluateBatch(p, plantedOrder.map(n => p.cands[n - 1]));
  // Decoy offsets are uniform and fresh for every candidate. Plant offsets follow the real
  // readings, which are close to uniform mod the period: with period 17 a bot that learns
  // their joint distribution and ranks the 41 candidates by likelihood needs 20.86
  // evaluations to find the plant, against 21 in random order and 20.85 with period 7.
  // From period 23 up it gains measurably (experiments/readout-leak.py). A decoy matches
  // all four by chance with probability 1/17^4, on 1 page in about 2,100 at 40 decoys. Drawing decoys from a pool of real readings instead
  // leaked far more: real vectors almost never repeat, pooled ones do. Beacons never
  // fire before the shape image loads (the probe line in renderPage), so every offset is
  // usable and planting cannot fail.
  p.offsets = Array.from({ length: N + 1 }, () => []);
  for (let n = 1; n <= N; n++) p.offsets[n] = p.paragraphs.map(() => next(p.period));
  p.planted = [...plantedSet].sort((a, b) => a - b);
  p.plantEvaluations = p.planted.length;
  plantedOrder.forEach((n, k) => { p.offsets[n] = readouts(heights[k]).map(h => mod(h, p.period)); });
}

// Which beacons candidate n fires once loaded, as a list of booleans.
export function beacons(p, n) {
  const { heights } = evaluateCandidate(p, p.cands[n - 1]);
  return readouts(heights).map((h, j) => mod(h, p.period) === p.offsets[n][j]);
}
export const hits = (p, n) => beacons(p, n).every(Boolean);

// The SVG as a data URL, percent-encoded rather than base64: the digest filters are the
// same text in every candidate, and gzip finds the repeat only within its 32 KB window,
// which a base64 SVG of about 37 KB exceeds. The SVG uses only double quotes, so the URL
// sits in a single-quoted CSS string inside a double-quoted style attribute; '"' is
// encoded for the attribute, '#' so it does not start a fragment, '%' for itself.
export const svgDataUrl = svg => 'data:image/svg+xml,' + svg.replace(/%/g, '%25').replace(/#/g, '%23').replace(/"/g, '%22');
const rectsOf = pat => pat.rects.map(q => `<rect x="${q.x}" y="${q.y}" width="${q.w}" height="${q.h}" fill="rgb(${q.c.join(',')})"/>`).join('');

// The displacement map is built inside the filter from feFlood, feMerge and feTile
// rather than read from SourceGraphic: Firefox marks SourceGraphic tainted whenever
// it paints a frame and turns feDisplacementMap with a tainted map into a pass-through
// (Filter Effects, tainted inputs), while flood, merge and tile outputs are untainted.
// The floods reproduce the field pattern over the interior pixel for pixel.
export function floodMap(p, cand) {
  const S = p.size, F = p.frame, q = cand.fieldPat;
  const rgb = c => `rgb(${c[0]},${c[1]},0)`;
  const flood = (x, y, w, h, c, id) => `<feFlood x="${x}" y="${y}" width="${w}" height="${h}" flood-color="${rgb(c)}" result="${id}"/>`;
  let out = flood(q.dx, q.dy, q.w, q.h, q.bg, 'm0');
  let n = 0;
  const nodes = ['m0'];
  for (const r of q.rects) {
    // Rects are clipped to the pattern cell, as a pattern tile clips its content.
    const w = Math.min(r.w, q.w - r.x), h = Math.min(r.h, q.h - r.y);
    if (w <= 0 || h <= 0) continue;
    out += flood(q.dx + r.x, q.dy + r.y, w, h, r.c, `m${++n}`); nodes.push(`m${n}`);
  }
  out += `<feMerge x="${q.dx}" y="${q.dy}" width="${q.w}" height="${q.h}" result="mc">${nodes.map(id => `<feMergeNode in="${id}"/>`).join('')}</feMerge>`;
  out += `<feTile in="mc" x="0" y="0" width="${S - F}" height="${S - F}" result="map"/>`;
  return out;
}

// A 256-entry discrete table over the unfolded matrix output w: 1 when fold(w) is in the
// set. Entry k covers the input byte k in every engine (k = floor(byte * 256 / 255)).
const selectTable = set => Array.from({ length: 256 }, (_, w) => set.includes(w < 128 ? 255 - w : w) ? 1 : 0).join(' ');
const matrixValues = m => m.map(x => +x.toFixed(9)).join(' ');
const foldTransfer = (input, result, crop = '') => `<feComponentTransfer in="${input}" ${crop} result="${result}">${['R', 'G', 'B'].map(c => `<feFunc${c} type="table" tableValues="${FOLD_TABLE}"/>`).join('')}</feComponentTransfer>`;
const filterElement = (id, body) => `<filter id="${id}" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB">${body}</filter>`;

// A stripe pattern over the interior, built from floods as the map is: one flood per
// stripe, as long as the interior, merged over one period and tiled, so that the tile's
// origin sits where the pattern's does.
function floodStripes(q, id, I) {
  const col = q.h === 1, nodes = [];
  let out = '';
  q.rects.forEach((r, k) => {
    const [x, y, w, h] = col ? [q.dx + r.x, 0, r.w, I] : [0, q.dy + r.y, I, r.h];
    out += `<feFlood x="${x}" y="${y}" width="${w}" height="${h}" flood-color="rgb(${r.c.join(',')})" result="${id}f${k}"/>`; nodes.push(`${id}f${k}`);
  });
  const [x, y, w, h] = col ? [q.dx, 0, q.w, I] : [0, q.dy, I, q.h];
  out += `<feMerge x="${x}" y="${y}" width="${w}" height="${h}" result="${id}c">${nodes.map(n => `<feMergeNode in="${n}"/>`).join('')}</feMerge>`;
  return out + `<feTile in="${id}c" x="0" y="0" width="${I}" height="${I}" result="${id}"/>`;
}

// The chain filter: the flood-built map, the source (SourceGraphic minus the flood-built
// stripes, model.js, sourcePixels), then rounds of wrap (the interior tiled over the
// image), displacement, difference blend with the source, matrix and fold, the blend,
// matrix and fold cropped to the interior. Its result is V (model.js, runChain). Each
// subtraction is a difference blend whose first input is the larger in every channel.
export function chainFilter(p, cand) {
  const S = p.size, I = S - p.frame, crop = `x="0" y="0" width="${I}" height="${I}"`;
  let chain = floodMap(p, cand), prev = 'SourceGraphic', n = 0;
  cand.stripes.slice(1).forEach((q, k, rest) => {
    const out = k === rest.length - 1 ? 's0' : `u${k}`;
    chain += floodStripes(q, `t${k}`, I) + `<feBlend in="${prev}" in2="t${k}" mode="difference" ${crop} result="${out}"/>`;
    prev = out;
  });
  for (const m of p.matrices) {
    chain += `<feTile in="s${n}" x="0" y="0" width="${S}" height="${S}" result="s${n + 1}"/>`; n++;
    // Not cropped: WebKit fetches a displacement's input only inside the displacement's
    // own region and reads anything outside it as transparent
    // (FEDisplacementMapSoftwareApplier::apply), and reads reach up to I + 62, into the
    // wrapped copies in the frame. The blend after it crops to the interior again.
    chain += `<feDisplacementMap in="s${n}" in2="map" scale="510" xChannelSelector="R" yChannelSelector="G" result="s${n + 1}"/>`; n++;
    chain += `<feBlend in="s${n}" in2="s0" mode="difference" ${crop} result="s${n + 1}"/>`; n++;
    chain += `<feColorMatrix in="s${n}" type="matrix" values="${matrixValues(m)}" ${crop} result="s${n + 1}"/>`; n++;
    chain += foldTransfer(`s${n}`, `s${n + 1}`, crop); n++;
  }
  return filterElement('x', chain);
}

// The digest filters, one per fold level of model.js (reductionLevels), from the
// innermost. Each reads its SourceGraphic at the level's shifts through feOffset
// primitives cropped to the region, combines them with difference blends, folds, and
// lays the result over its SourceGraphic. They depend only on the configuration, so
// every candidate's SVG carries the same text, first, where gzip finds it repeated.
//
// The last level also mixes the digest into the shape. The digest pixel is broadcast in
// three tiling steps of 8 x 8 copies each (1 to 8 x 8, to 64 x 64, to the image):
// Firefox's feTile copies one tile at a time (FilterNodeTileSoftware::Render), so a 1 x 1
// tile over 512 x 512 pixels would cost 262,144 copies. The blend with SourceGraphic
// gives |V - G| in the interior; then the mix matrix, and a discrete table per channel
// maps each unfolded value w to 1 when fold(w) is in the selection, else 0, and a matrix
// sets alpha = R + G - 1, clamped, which is 1 exactly when both are selected. Table and
// matrix outputs are 0 or 1, so they are exact in every engine whether or not it fuses
// them.
export function digestFilters(p) {
  const S = p.size, levels = reductionLevels(S, p.frame);
  return levels.map(({ region: [x, y, w, h], shifts }, l) => {
    const crop = `x="${x}" y="${y}" width="${w}" height="${h}"`;
    let body = '', acc = null;
    shifts.forEach(([dx, dy], k) => {
      body += `<feOffset in="SourceGraphic" dx="${dx}" dy="${dy}" ${crop} result="o${k}"/>`;
      if (acc) { body += `<feBlend in="${acc}" in2="o${k}" mode="difference" result="a${k}"/>`; acc = `a${k}`; } else acc = `o${k}`;
    });
    body += foldTransfer(acc, 'f');
    if (l < levels.length - 1) body += `<feMerge><feMergeNode in="SourceGraphic"/><feMergeNode in="f"/></feMerge>`;
    else body += `<feOffset in="f" x="${S - 1}" y="${S - 1}" width="1" height="1" result="g"/>` +
      `<feTile in="g" x="${S - 8}" y="${S - 8}" width="8" height="8" result="g8"/>` +
      `<feTile in="g8" x="${S - 64}" y="${S - 64}" width="64" height="64" result="g64"/>` +
      `<feTile in="g64" x="0" y="0" width="${S}" height="${S}" result="t"/>` +
      `<feBlend in="SourceGraphic" in2="t" mode="difference" result="d"/>` +
      `<feColorMatrix in="d" type="matrix" values="${matrixValues(p.mixMatrix)}" result="m"/>` +
      `<feComponentTransfer in="m" result="s"><feFuncR type="discrete" tableValues="${selectTable(p.select.r)}"/><feFuncG type="discrete" tableValues="${selectTable(p.select.g)}"/></feComponentTransfer>` +
      `<feColorMatrix in="s" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 1 0 0 -1"/>`;
    return filterElement(`l${l}`, body);
  });
}

// The candidate's source, drawn through the chain filter and then through every digest
// level; `levels` limits how many levels wrap it (probes read intermediate stages).
export function candidateSvg(p, cand, { levels = Infinity, clip = true } = {}) {
  const S = p.size, F = p.frame;
  const digest = digestFilters(p).slice(0, levels);
  const pat = (id, q) => `<pattern id="${id}" width="${q.w}" height="${q.h}" patternUnits="userSpaceOnUse" patternTransform="translate(${q.dx} ${q.dy})"><rect width="${q.w}" height="${q.h}" fill="rgb(${q.bg.join(',')})"/>${rectsOf(q)}</pattern>`;
  let body = `<g filter="url(#x)"><rect width="${S}" height="${S}" fill="url(#s)"/></g>`;
  digest.forEach((_, l) => { body = `<g filter="url(#l${l})">${body}</g>`; });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="0 0 ${S} ${S}" shape-rendering="crispEdges"><defs>` +
    // The clip, applied after the filters so it does not change their input, keeps only
    // the interior, columns 0..S-F-1 and rows 1..S-F-1, in every engine. The frame holds
    // the chain's wrapped copies and the digest levels' work but is not part of the
    // shape. Row 0
    // stays free for the probe line (renderPage). The frame also covers the last column,
    // which Blink up to at least 141 ignores when it builds the shape and later versions
    // do not.
    `<clipPath id="k"><rect y="1" width="${S - F}" height="${S - F - 1}"/></clipPath>` + digest.join('') +
    pat('s', cand.stripes[0]) + chainFilter(p, cand) + `</defs>` +
    (clip ? `<g clip-path="url(#k)">${body}</g>` : body) + `</svg>`;
}

// One candidate: a flow-root block holds the float, the probe line and the readout
// paragraphs. Paragraph j closes a position:relative wrapper that also holds the probe
// and paragraphs 0..j-1 (wrappers nest), so wrapper j is as tall as the probe and
// paragraphs 0..j together. An absolutely positioned reader with top:0 and bottom:0
// takes that height, a child reads it with cqh, and a style query fires the beacon.
// No anchor positioning: WebKit (Safari 26) does not evaluate container queries
// against the laid-out size of an anchor-positioned container.
export function renderCandidate(p, n, beaconPrefix, show = false, debugPrefix = null) {
  const svg = svgDataUrl(candidateSvg(p, p.cands[n - 1]));
  // Debug pages: each reader also reports its reading in binary, one request per set bit.
  const bits = j => debugPrefix ? Array.from({ length: DEBUG_BITS }, (_, k) => `<r-y class="k${k}" style="--y:url(${debugPrefix}${n}-${j}-${k}.gif)"></r-y>`).join('') : '';
  const reader = j => `<r-c class="j${j}" style="container-name:q${p.offsets[n][j]}-${j}${debugPrefix ? ` d${j}` : ''}"><r-x style="--b:url(${beaconPrefix}${n}-${j}.gif)"></r-x>${bits(j)}</r-c>`;
  let body = '<r-g><i></i><br></r-g>';
  p.paragraphs.forEach((ws, j) => {
    let lines = ''; for (let k = 0; k < p.linesPerParagraph; k++) lines += `<i class="w${ws[k % ws.length]}"></i><br>`;
    body = `<r-w>${body}<r-p>${lines}</r-p>${reader(j)}</r-w>`;
  });
  // In show mode a further paragraph of dots traces the shape's right edge below the
  // readout paragraphs. It is laid out against the same float, so it costs no raster,
  // and it comes after the readout paragraphs so it cannot move them.
  const trace = show ? `<r-v>${'<i></i><br>'.repeat(p.size)}</r-v>` : '';
  const label = show ? `<r-l>${n}</r-l>` : '';
  return `<r-k style="--s:url('${svg}')">${label}<r-q><r-f></r-f>${body}${trace}</r-q></r-k>`;
}

// Firefox device pixel ratios 60/n for n = 10..150 (ratio 6 down to 0.4), except 1.
// Consecutive ratios are at least 0.002 apart, so a window of 1e-4 matches exactly one.
function firefoxZoomRules() {
  let css = '';
  for (let n = 10; n <= 150; n++) {
    if (n === 60) continue;
    const d = 60 / n;
    css += `@media (min-resolution:${(d - 1e-4).toFixed(5)}dppx) and (max-resolution:${(d + 1e-4).toFixed(5)}dppx){.pow{zoom:calc(${n}/60)}}`;
  }
  return css;
}

// Debug pages (see debugCss) report every reading as DEBUG_BITS bits; readings stay
// below S + 1 + 4 * 24 + 1 = 610 at the default size.
const DEBUG_BITS = 10;

// Debug pages: bit k of reader j's reading requests <debugPrefix><n>-<j>-<k>.gif, through
// a size query over the readings (below the gate) that have bit k set, in runs. A last
// element requests dpr-<n>.gif for the n in 60/n that matches the device pixel ratio.
function debugCss(p, debugPrefix) {
  const css = [`r-y{display:block;width:1px;height:1px}`, `r-z{display:block;width:1px;height:1px}`];
  p.paragraphs.forEach((_, j) => {
    const [lo, hi] = readingRange(p, j);
    for (let k = 0; k < DEBUG_BITS; k++) {
      const runs = [];
      for (let h = lo; h <= hi; h++) if (h >> k & 1) { if (runs.length && runs.at(-1)[1] === h - 1) runs.at(-1)[1] = h; else runs.push([h, h]); }
      if (runs.length) css.push(`@container d${j} ${runs.map(([a, b]) => `(${a - 0.5}px<height<${b + 0.5}px)`).join(' or ')}{r-y.k${k}{background-image:var(--y)}}`);
    }
  });
  for (let n = 10; n <= 150; n++) {
    const d = 60 / n;
    css.push(`@media (min-resolution:${(d - 1e-4).toFixed(5)}dppx) and (max-resolution:${(d + 1e-4).toFixed(5)}dppx){r-z{background-image:url(${debugPrefix}dpr-${n}.gif)}}`);
  }
  return css;
}

// The beacon rules: a reader whose container name is q<r>-<j> fires when its height is
// one of the readings for paragraph j that leave remainder r mod the period, all below
// the gate U_j. Each reading is matched by a range of +-0.5px, which also absorbs the
// float error of Firefox's zoom (size queries see the page's own pixels under zoom).
// The rules depend only on the configuration, so they are built once per body.
const beaconCssCache = new Map();
function beaconCss(p, body) {
  const key = JSON.stringify([p.size, p.period, p.linesPerParagraph, p.paragraphs.length, body]);
  if (beaconCssCache.has(key)) return beaconCssCache.get(key);
  const css = [];
  p.paragraphs.forEach((_, j) => {
    const [lo, hi] = readingRange(p, j);
    for (let r = 0; r < p.period; r++) {
      const terms = [];
      for (let h = lo; h <= hi; h++) if (h % p.period === r) terms.push(`(${h - 0.5}px<height<${h + 0.5}px)`);
      css.push(`@container q${r}-${j} ${terms.join(' or ')}{${body}}`);
    }
  });
  beaconCssCache.set(key, css);
  return css;
}

export function renderPage(p, { indices = null, beaconPrefix = `/pow/${p.nonce}/`, refresh = null, continueUrl = null, title = 'Checking your browser', show = false, debugPrefix = null } = {}) {
  const ids = indices ?? Array.from({ length: p.candidates }, (_, i) => i + 1);
  const meta = refresh ? `<meta http-equiv="refresh" content="${refresh.delay};url=${refresh.url}">` : '';
  const W = p.paragraphWidth, S = p.size;
  const css = [
    `.pow{position:absolute;left:0;top:0;width:1px;height:1px;overflow:hidden}`,
    `r-k,r-q,r-w,r-g,r-p,r-f,r-c,r-x{display:block}`,
    `r-k{position:relative;width:${W}px}`,
    `r-q{display:flow-root;width:${W}px;line-height:1px;font-size:1px}`,
    `r-f{float:left;width:${S}px;height:${S}px;shape-outside:var(--s);shape-image-threshold:0.5}`,
    // vertical-align:top keeps every line box exactly 1px: baseline alignment would let
    // font metrics, which Blink rounds differently per device scale factor, grow the line.
    `r-p>i{display:inline-block;height:1px;vertical-align:top}`,
    ...[...new Set(p.paragraphs.flat())].map(L => `r-p>i.w${L}{width:${L}px}`),
    `r-w{position:relative}`,
    // top:0 and bottom:0 size the reader from its wrapper, so every engine lays it out
    // again whenever the wrapper's height changes (Firefox: AbsoluteContainingBlock::
    // FrameDependsOnContainer).
    `r-c{position:absolute;top:0;bottom:0;left:0;width:1px;container-type:size}`,
    // The probe: one line of width S first. Row 0 of the shape is always transparent, so
    // once the shape has loaded the line fits at row 0. Before it loads the float is a
    // plain S x S box that leaves only W - S beside it, so the probe goes to row S and
    // every later line fits on the next row: reader j reads exactly U_j = S + 1 + 24(j+1).
    // Once loaded, every line sits at least one row higher than that, so reader j reads
    // at most U_j - 1. The beacon rules list readings below U_j only, so no beacon fires
    // on a layout made before the shape loaded.
    `r-g>i{display:inline-block;width:${S}px;height:1px;vertical-align:top}`,
    `r-x{width:1px;height:1px}`,
    // The readout uses size container queries only (Chrome 105, Firefox 110, Safari 16).
    ...beaconCss(p, `r-x{background-image:var(--b)}`),
    // Firefox rasterizes the shape at device pixels (nsFloatManager CreateImageShape), so
    // at a device pixel ratio d other than 1 the filter would run on a different grid.
    // Its ratio is always 60/n for an integer n (app units per device pixel), so one rule
    // per n zooms the puzzle by n/60 and makes one puzzle pixel one device pixel. Blink and
    // WebKit rasterize the shape at CSS pixels and need nothing.
    `@supports (-moz-appearance:none){${firefoxZoomRules()}}`,
    `body{font:16px/1.5 system-ui,sans-serif;margin:3rem auto;max-width:32rem;padding:0 1rem}`,
    ...(debugPrefix ? debugCss(p, debugPrefix) : []),
    ...(show ? [
      `.pow{position:static;width:auto;height:auto;overflow:visible;display:flex;flex-wrap:wrap;gap:12px}`,
      `body{max-width:none}`,
      `r-k{border:1px solid #888;background:#fff}`,
      `r-l{position:absolute;right:4px;top:2px;font:12px monospace;color:#888}`,
      `r-f{background:#eef}`,
      `r-p>i{background:#06c}`,
      `r-v{display:block}r-v>i{display:inline-block;width:3px;height:1px;vertical-align:top;background:#000}`,
      `r-x{width:12px;height:12px;border:1px solid #c00;background-color:#fff}`,
      ...beaconCss(p, `r-x{background-color:#0a0}`),
      ...p.paragraphs.map((_, j) => `r-c.j${j}{left:${2 + 16 * j}px}`),
    ] : []),
  ].join('\n');
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${meta}` +
    `<title>${title}</title><style>\n${css}\n</style></head><body><h1>${title}</h1>` +
    `<p>This page does a short amount of rendering work in your browser. It needs no JavaScript and continues automatically.</p>` +
    `<p><a href="${continueUrl ?? (refresh ? refresh.url : '#')}">Continue</a></p>` +
    (debugPrefix ? `<p>Debug mode: this page does not refresh. The server prints a report a few seconds after the last request; then click Continue.</p><r-z></r-z>` : '') +
    (show ? `<p>Each tile is one candidate. Blue bars are the four readout paragraphs wrapping around the float, black dots trace the rest of the shape's edge, and a box turns green when that paragraph's beacon fires.</p>` : '') +
    `<div class="pow" aria-hidden="true">${ids.map(n => renderCandidate(p, n, beaconPrefix, show, debugPrefix)).join('')}</div></body></html>`;
}

// The model's readings for candidate n, as its readers measure them (for debug reports).
export const readings = (p, n) => readouts(evaluateCandidate(p, p.cands[n - 1]).heights);

export const puzzle = { deriveParams, restoreParams, renderPage, hits, beacons, readings, parts: p => p.paragraphs.length };
