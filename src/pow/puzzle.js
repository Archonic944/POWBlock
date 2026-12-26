import crypto from 'node:crypto';
import { finalColors, stageSizes, FIELD_CELL, READOUT_PARTS, OUTPUT_ORDERS } from './model.js';
import { nativeBatch, nativeColors } from './native.js';
export { FIELD_CELL, READOUT_PARTS };

export const DEFAULTS = {
  candidates: 41,
  plantedCount: 1,
  size: 1088,             // 1024 working pixels plus the wrap margin
  frame: 64,              // positive displacements reach at most 63 pixels beyond an edge
  period: 17,
};

// One operation throughout: |a-b|, this matrix, then max(v,255-v). Integer
// coefficients and quarter-step biases avoid rounding ties in every engine. The
// fold keeps displaced colors in 128..255, where WebKit's linearRGB roundtrip is exact.
export const BIAS_FRACTION = 0.25;
export const MATRIX_BIAS = 64;
export const MATRIX = [
  1, 1, -1, 0, (MATRIX_BIAS + BIAS_FRACTION) / 255,
  1, -1, 1, 0, (MATRIX_BIAS + BIAS_FRACTION) / 255,
  -1, 1, 1, 0, (MATRIX_BIAS + BIAS_FRACTION) / 255,
  0, 0, 0, 0, 1,
];
const q = BIAS_FRACTION / 255;
export const FOLD_TABLE = [1 + q, 0.5 + q, 1 + q].map(x => +x.toFixed(9)).join(' ');
const matrixValues = m => m.map(x => +x.toFixed(9)).join(' ');
// Every value that differs between challenges goes through slot(), which writes it at
// a fixed width (leading zeros are valid in SVG and CSS numbers). All challenges of one
// configuration then have the same layout, byte for byte, apart from these values,
// which is what template.js relies on. While a template is built, slot() also marks
// each value. challengePageValues() and imageValues() list them in the same order.
export const NONCE_LENGTH = 12;
const marking = { on: false };
function slot(value, width) {
  const text = typeof value === 'number' ? String(value).padStart(width, '0') : String(value);
  if (text.length !== width) throw new Error(`${value} does not take exactly ${width} characters`);
  return marking.on ? `\x01${text}\x02` : text;
}
// A page load's own token, in every URL the page requests itself (see challengePageOptions).
export const LOAD_LENGTH = 8, LOAD_PATTERN = '[0-9a-f]{8}', PLACEHOLDER_LOAD = '0'.repeat(LOAD_LENGTH);
const pos = v => slot(v, 2), nonceSlot = v => slot(v, NONCE_LENGTH), loadSlot = v => slot(v, LOAD_LENGTH);
export const containerName = r => `q${String(r).padStart(2, '0')}`;
export function markSlots(render) { marking.on = true; try { return render(); } finally { marking.on = false; } }
const rgb = c => `rgb(${slot(c[0], 3)},${slot(c[1], 3)},${slot(c[2], 3)})`;
const region = (x, y, w, h) => `x="${x}" y="${y}" width="${w}" height="${h}"`;
const foldTransfer = (input, result, crop) => `<feComponentTransfer in="${input}" ${crop} result="${result}">${['R', 'G', 'B'].map(c => `<feFunc${c} type="table" tableValues="${FOLD_TABLE}"/>`).join('')}</feComponentTransfer>`;
const filterElement = (p, id, body) => `<filter id="${id}" filterUnits="userSpaceOnUse" ${region(0, 0, p.size, p.size)} color-interpolation-filters="sRGB">${body}</filter>`;

// Pseudorandom values for one nonce: an AES-256-CTR keystream keyed by
// HMAC(secret, label:nonce), read four bytes at a time. One HMAC per puzzle instead of
// one per eight values keeps deriving a puzzle cheap.
const ZEROS = Buffer.alloc(4096);
function stream(secret, nonce, label) {
  const cipher = crypto.createCipheriv('aes-256-ctr', crypto.createHmac('sha256', secret).update(`${label}:${nonce}`).digest(), Buffer.alloc(16));
  let buf = null, at = ZEROS.length;
  // Each value is the next four bytes, read as a big-endian number, modulo max. The
  // remainder is taken a byte at a time, so every step is a small integer; a full
  // 32-bit number would be a double in V8, and double modulo is slow.
  return max => {
    if (at === ZEROS.length) { buf = cipher.update(ZEROS); at = 0; }
    let r = 0;
    for (let k = 0; k < 4; k++) r = (r * 256 + buf[at++]) % max;
    return r;
  };
}

// Shuffle equal, even-sized bands, then rotate by an odd amount. Each field has
// at most sixteen rectangles; its row and column maps are both permutations.
function rearrangement(next, n) {
  const count = Math.min(4, n / 2), width = n / count;
  const order = Array.from({ length: count }, (_, i) => i);
  for (let i = order.length - 1; i > 0; i--) { const j = next(i + 1); [order[i], order[j]] = [order[j], order[i]]; }
  const rotation = 1 + 2 * next(n / 2);
  return order.map((source, dest) => [source * width, width, ((dest - source) * width + rotation + n) % n]);
}
function fieldPattern(next, side) {
  const n = Math.min(FIELD_CELL, side), value = d => (d + (next(2) ? n : 0) + 255) / 2;
  const rects = [];
  for (const [y, h, dy] of rearrangement(next, n)) {
    const gy = value(dy);
    for (const [x, w, dx] of rearrangement(next, n)) rects.push({ x, y, w, h, c: [value(dx), gy, 0] });
  }
  return { w: n, h: n, dx: next(n), dy: next(n), bg: rects[0].c, rects };
}

// Four one-pixel stripe patterns. Their combined periods exceed the default working
// image in each direction. Subtraction keeps every source channel in 131..255.
export const SOURCE = [['col', 37, 224], ['col', 31, 0], ['row', 41, 0], ['row', 29, 0]];
function stripePattern(next, [dir, n, lo]) {
  const rects = Array.from({ length: n }, (_, k) => {
    const c = [lo + next(32), lo + next(32), lo + next(32)];
    return dir === 'col' ? { x: k, y: 0, w: 1, h: 1, c } : { x: 0, y: k, w: 1, h: 1, c };
  });
  return dir === 'col' ? { w: n, h: 1, dx: next(n), dy: 0, bg: rects[0].c, rects } : { w: 1, h: n, dx: 0, dy: next(n), bg: rects[0].c, rects };
}
export function candidateSpec(p, next) {
  return { fields: stageSizes(p.size, p.frame).map(side => fieldPattern(next, side)), stripes: SOURCE.map(s => stripePattern(next, s)) };
}
function shared(p) {
  const sides = stageSizes(p.size, p.frame);
  if (!Number.isInteger(p.period) || p.period < 2 || 3 * (p.period - 1) > 255) throw new Error('period must be an integer from 2 to 86');
  if (p.frame < 2 * Math.min(FIELD_CELL, sides[0]) - 1) throw new Error('frame must hold the displacement wrap');
  if (READOUT_PARTS * (p.period + 1) > p.size) throw new Error('size must hold the four readout sections');
  p.matrix = MATRIX;
}
export function evaluateBatch(p, cands) {
  return (p.useJs ? null : nativeBatch(p, cands)) ?? cands.map(cand => finalColors(p, cand).map(rgb => (rgb[0] + rgb[1] + rgb[2]) % p.period + 1));
}
export const evaluateCandidate = (p, cand) => ({ heights: evaluateBatch(p, [cand])[0] });
// The four final colors of each candidate, the values its heights are derived from.
export function evaluateColors(p, cands) {
  return (p.useJs ? null : nativeColors(p, cands)) ?? cands.map(cand => finalColors(p, cand));
}
const plantedColors = (p, colors) => Object.fromEntries(p.planted.map((n, k) => [n, colors[k]]));

// The puzzle for a nonce. Planting evaluates the planted candidates, which is the one
// costly step; an answer saved from an earlier derivation (answerBytes) skips it.
export function deriveParams(secret, nonce, overrides = {}, answer = null) {
  const p = { ...DEFAULTS, ...overrides, nonce };
  shared(p);
  const next = stream(secret, nonce, 'raster');
  p.cands = Array.from({ length: p.candidates }, () => candidateSpec(p, next));
  plant(p, stream(secret, nonce, 'plant'), answer);
  return p;
}
// The planted candidates' final colors, in candidate order: 12 bytes per planted candidate.
export const ANSWER_BYTES_PER_PLANTED = READOUT_PARTS * 3;
export const answerBytes = p => Uint8Array.from(p.planted.flatMap(n => p.colors[n].flat()));
// How a challenge page is served (see challengePageValues).
// load is the page load's token, fresh for every response. Safari reuses images that an
// earlier load of the same puzzle fetched, even no-store ones, and so never requests them
// again: beacons and the finished signal would not reach the server, and a cached shared
// SVG also delays its refresh by seconds. Unique URLs avoid both.
export const challengePageOptions = (nonce, { show = true, refreshDelaySec = 0, load = PLACEHOLDER_LOAD } = {}) =>
  ({ refresh: { delay: refreshDelaySec, url: `/continue?c=${nonceSlot(nonce)}` }, show,
    imageUrl: `/challenge/${nonceSlot(nonce)}/${loadSlot(load)}.svg`, beaconPrefix: `/pow/${nonceSlot(nonce)}/${loadSlot(load)}/` });
// The planted candidates come first from the 'plant' stream, before the offsets.
function plantOrder(p, next) {
  const order = Array.from({ length: p.candidates }, (_, i) => i + 1);
  for (let i = order.length - 1; i > 0; i--) { const j = next(i + 1); [order[i], order[j]] = [order[j], order[i]]; }
  return order.slice(0, p.plantedCount);
}
// Which candidates are planted, without deriving the rest of the puzzle.
export const plantedOf = (secret, nonce, overrides = {}) =>
  plantOrder({ ...DEFAULTS, ...overrides }, stream(secret, nonce, 'plant')).sort((a, b) => a - b);
function plant(p, next, answer) {
  const plantedOrder = plantOrder(p, next);
  p.planted = [...plantedOrder].sort((a, b) => a - b);
  if (answer && answer.length !== p.plantedCount * ANSWER_BYTES_PER_PLANTED) throw new Error('the answer does not match the puzzle parameters');
  const saved = n => { const at = p.planted.indexOf(n) * ANSWER_BYTES_PER_PLANTED; return Array.from({ length: READOUT_PARTS }, (_, j) => [...answer.subarray(at + j * 3, at + j * 3 + 3)]); };
  // Keep the planted colors: the results page shows them without evaluating again.
  const colors = answer ? plantedOrder.map(saved) : evaluateColors(p, plantedOrder.map(n => p.cands[n - 1]));
  p.offsets = [[], ...Array.from({ length: p.candidates }, () => Array.from({ length: READOUT_PARTS }, () => next(p.period)))];
  p.plantEvaluations = answer ? 0 : p.planted.length;
  p.colors = plantedColors(p, p.planted.map(n => colors[plantedOrder.indexOf(n)]));
  plantedOrder.forEach((n, k) => { p.offsets[n] = colors[k].map(rgb => (rgb[0] + rgb[1] + rgb[2]) % p.period + 1).map(h => h % p.period); });
}
export function beacons(p, n) {
  return evaluateCandidate(p, p.cands[n - 1]).heights.map((h, j) => h % p.period === p.offsets[n][j]);
}
export const hits = (p, n) => beacons(p, n).every(Boolean);
export const readings = (p, n) => evaluateCandidate(p, p.cands[n - 1]).heights;

// The URL goes in a double-quoted CSS string in the page's <style>, so the SVG's own
// quotes become single quotes and only # (which would start a fragment) and % need
// escaping. The SVG text stays readable and compresses well.
const DATA_URL_ESCAPES = { '%': '%25', '#': '%23', '"': "'" };
export const svgDataUrl = svg => 'data:image/svg+xml,' + svg.replace(/[%#"]/g, c => DATA_URL_ESCAPES[c]);
const rectsOf = pat => pat.rects.map(r => `<rect ${region(r.x, r.y, r.w, r.h)} fill="${rgb(r.c)}"/>`).join('');

// A flood-built pattern stays untainted, which is required for displacement maps in
// Firefox and WebKit. Its cell divides every stage on which it is used.
export function floodMap(pat, side) {
  let body = '', nodes = [];
  pat.rects.forEach((r, k) => {
    body += `<feFlood ${region(pos(pat.dx + r.x), pos(pat.dy + r.y), r.w, r.h)} flood-color="${rgb(r.c)}" result="m${k}"/>`;
    nodes.push(`<feMergeNode in="m${k}"/>`);
  });
  return body + `<feMerge ${region(pos(pat.dx), pos(pat.dy), pat.w, pat.h)} result="cell">${nodes.join('')}</feMerge>` +
    `<feTile in="cell" ${region(0, 0, side, side)} result="map"/>`;
}
function floodStripes(pat, id, side) {
  const col = pat.h === 1;
  let body = '', nodes = [];
  pat.rects.forEach((r, k) => {
    const box = col ? region(pos(pat.dx + r.x), 0, 1, side) : region(0, pos(pat.dy + r.y), side, 1);
    body += `<feFlood ${box} flood-color="${rgb(r.c)}" result="${id}${k}"/>`;
    nodes.push(`<feMergeNode in="${id}${k}"/>`);
  });
  const box = col ? region(pos(pat.dx), 0, pat.w, side) : region(0, pos(pat.dy), side, pat.h);
  return body + `<feMerge ${box} result="${id}cell">${nodes.join('')}</feMerge>` +
    `<feTile in="${id}cell" ${region(0, 0, side, side)} result="${id}"/>`;
}
function sourceFilter(p, cand) {
  const side = p.size - p.frame, crop = region(0, 0, side, side);
  let body = '', prev = 'SourceGraphic';
  cand.stripes.slice(1).forEach((pat, k) => {
    body += floodStripes(pat, `t${k}`, side) + `<feBlend in="${prev}" in2="t${k}" mode="difference" ${crop} result="s${k}"/>`;
    prev = `s${k}`;
  });
  return filterElement(p, 'source', body);
}

export function stageFilter(p, cand, index) {
  const side = stageSizes(p.size, p.frame)[index], next = side / 4, last = side === 4;
  const extent = side + p.frame, wrap = region(0, 0, extent, extent);
  let body = floodMap(cand.fields[index], extent) +
    `<feOffset in="SourceGraphic" ${region(0, 0, side, side)} result="input"/>` +
    `<feTile in="input" ${wrap} result="wrap"/>` +
    // The map and input repeat through the frame. WebKit fetches displaced input
    // only inside this primitive's region, including those wrapped copies.
    `<feDisplacementMap in="wrap" in2="map" scale="510" xChannelSelector="R" yChannelSelector="G" ${wrap} result="moved"/>`;
  // At the last stage a four-pixel column evaluates the same operation at four
  // translated positions. The wrap supplies each one's complete sixteen inputs.
  const crop = region(0, 0, next, last ? READOUT_PARTS : next);
  let acc;
  OUTPUT_ORDERS[0].forEach((k, step) => {
    const id = `s${step}`, dx = -(k % 4) * next, dy = -Math.floor(k / 4) * next;
    body += `<feOffset in="moved" dx="${dx}" dy="${dy}" ${crop} result="${id}"/>`;
    if (step === 0) acc = id;
    else {
      body += `<feBlend in="${acc}" in2="${id}" mode="difference" ${crop} result="b${id}"/>` +
        `<feColorMatrix in="b${id}" values="${matrixValues(p.matrix)}" ${crop} result="m${id}"/>` + foldTransfer(`m${id}`, `f${id}`, crop);
      acc = `f${id}`;
    }
  });
  return filterElement(p, `stage${index}`, body);
}

// RGB -> (R+G+B) mod P -> a gap at that row. Reducing each channel first keeps the
// sum inside one byte. Difference against a row ramp is zero only at the answer;
// a discrete table then makes alpha exactly zero or one, without threshold rounding.
export function readoutFilter(p) {
  const P = p.period, table = Array.from({ length: 256 }, (_, v) => +((v % P + BIAS_FRACTION) / 255).toFixed(9)).join(' ');
  const colors = region(0, 0, 1, READOUT_PARTS);
  let body = `<feComponentTransfer in="SourceGraphic" ${colors} result="residues">${['R', 'G', 'B'].map(c => `<feFunc${c} type="discrete" tableValues="${table}"/>`).join('')}</feComponentTransfer>` +
    `<feColorMatrix in="residues" ${colors} values="1 1 1 0 ${q.toFixed(9)} 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1" result="sum"/>` +
    `<feComponentTransfer in="sum" ${colors} result="values"><feFuncR type="discrete" tableValues="${table}"/></feComponentTransfer>`;
  for (let y = 0; y < P; y++) body += `<feFlood ${region(0, y, 1, 1)} flood-color="rgb(${y},0,0)" result="r${y}"/>`;
  body += `<feMerge ${region(0, 0, 1, P)} result="ramp">${Array.from({ length: P }, (_, y) => `<feMergeNode in="r${y}"/>`).join('')}</feMerge>`;
  for (let j = 0; j < READOUT_PARTS; j++) {
    const y = j * (P + 1), crop = region(0, y, 1, P);
    body += `<feOffset in="values" dy="${y - j}" ${region(0, y, 1, 1)} result="v${j}"/>` +
      `<feTile in="v${j}" ${crop} result="t${j}"/>` +
      `<feOffset in="ramp" dy="${y}" ${crop} result="ramp${j}"/>` +
      `<feBlend in="t${j}" in2="ramp${j}" mode="difference" ${crop} result="d${j}"/>`;
  }
  body += `<feMerge result="differences">${Array.from({ length: READOUT_PARTS }, (_, j) => `<feMergeNode in="d${j}"/>`).join('')}</feMerge>` +
    `<feComponentTransfer in="differences"><feFuncR type="discrete" tableValues="0 ${'1 '.repeat(254)}1"/></feComponentTransfer>` +
    `<feColorMatrix values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0"/>`;
  return filterElement(p, 'readout', body);
}

// Finite `stages` leaves the corresponding intermediate image visible for probes.
// Browsers run SVG filters at the displayed resolution, so a scaled stage image
// computes different pixels. This resizes by a power of two inside the filter
// instead, with exact pixel copies: one feOffset per kept column (or row) to shrink,
// plus an feTile to widen each one when growing. The stage itself is computed 1:1.
// Each axis is its own filter: WebKit renders nothing for a filter with more than
// 200 primitives, and Firefox nothing for one on a <g> with more than 256.
function resampleAxis(input, id, from, to, across, horizontal) {
  const box = (at, length) => horizontal ? region(at, 0, length, across) : region(0, at, across, length);
  const shift = d => horizontal ? `dx="${d}" dy="0"` : `dx="0" dy="${d}"`;
  let body = '', nodes = '';
  if (to >= from) {
    const k = to / from;
    for (let i = 0; i < from; i++) {
      body += `<feOffset in="${input}" ${shift(i * (k - 1))} ${box(i * k, 1)} result="${id}o${i}"/><feTile in="${id}o${i}" ${box(i * k, k)} result="${id}t${i}"/>`;
      nodes += `<feMergeNode in="${id}t${i}"/>`;
    }
  } else {
    const k = from / to;
    for (let i = 0; i < to; i++) {
      body += `<feOffset in="${input}" ${shift(-i * (k - 1))} ${box(i, 1)} result="${id}o${i}"/>`;
      nodes += `<feMergeNode in="${id}o${i}"/>`;
    }
  }
  return body + `<feMerge ${box(0, to)} result="${id}">${nodes}</feMerge>`;
}

export function candidateSvg(p, cand, { stages = Infinity, box = null } = {}) {
  const S = p.size, pat = cand.stripes[0], sizes = stageSizes(S, p.frame), count = Math.min(stages, sizes.length);
  const filters = [sourceFilter(p, cand)];
  let body = `<g filter="url(#source)"><rect width="${S}" height="${S}" fill="url(#s)"/></g>`;
  for (let i = 0; i < count; i++) { filters.push(stageFilter(p, cand, i)); body = `<g filter="url(#stage${i})">${body}</g>`; }
  if (stages === Infinity) { filters.push(readoutFilter(p)); body = `<g filter="url(#readout)">${body}</g>`; }
  let W = S, H = S;
  if (box) {
    // Resize the stage's working pixels (the 1 x 4 column after the last stage) to fit box.
    const w = sizes[count] ?? 1, h = sizes[count] ?? READOUT_PARTS, f = box / Math.max(w, h);
    W = w * f; H = h * f;
    const extent = Math.max(S, W, H), resize = (id, axis) =>
      `<filter id="${id}" filterUnits="userSpaceOnUse" ${region(0, 0, extent, extent)} color-interpolation-filters="sRGB">${axis}</filter>`;
    filters.push(resize('resize-x', resampleAxis('SourceGraphic', 'rx', w, W, h, true)), resize('resize-y', resampleAxis('SourceGraphic', 'ry', h, H, W, false)));
    body = `<g filter="url(#resize-y)"><g filter="url(#resize-x)">${body}</g></g>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" shape-rendering="crispEdges"><defs>` +
    `<pattern id="s" width="${pat.w}" height="${pat.h}" patternUnits="userSpaceOnUse" patternTransform="translate(${pos(pat.dx)} ${pos(pat.dy)})">${rectsOf(pat)}</pattern>` +
    filters.join('') + `</defs>${body}</svg>`;
}

// The values slot() marks, in document order, computed without building the text.
// out is anything with push(value): an array, or a template's value writer.
function candidateValues(cand, out) {
  const stripes = cand.stripes, first = stripes[0];
  out.push(first.dx); out.push(first.dy);
  for (const r of first.rects) { out.push(r.c[0]); out.push(r.c[1]); out.push(r.c[2]); }
  for (let k = 1; k < stripes.length; k++) {
    const pat = stripes[k], col = pat.h === 1;
    for (const r of pat.rects) { out.push(col ? pat.dx + r.x : pat.dy + r.y); out.push(r.c[0]); out.push(r.c[1]); out.push(r.c[2]); }
    out.push(col ? pat.dx : pat.dy);
  }
  for (const pat of cand.fields) {
    for (const r of pat.rects) { out.push(pat.dx + r.x); out.push(pat.dy + r.y); out.push(r.c[0]); out.push(r.c[1]); out.push(r.c[2]); }
    out.push(pat.dx); out.push(pat.dy);
  }
  return out;
}
export function imageValues(p, out = []) {
  for (const cand of p.cands) candidateValues(cand, out);
  return out;
}
// The values of renderPage(p, challengePageOptions(p.nonce, ...)).
export function challengePageValues(p, out = [], load = PLACEHOLDER_LOAD) {
  out.push(p.nonce);
  for (const cand of p.cands) candidateValues(cand, out);
  for (let n = 1; n <= p.candidates; n++) {
    out.push(p.nonce); out.push(load);
    for (let j = 0; j < READOUT_PARTS; j++) { out.push(p.offsets[n][j]); out.push(p.nonce); out.push(load); }
  }
  out.push(p.nonce); out.push(load); out.push(p.nonce); out.push(load); // the finished signal and the hold
  return out;
}

// WebKit shares a cached HTTP SVG across fragments. Switching :target destroys
// the previous candidate's filter buffers while each float retains its raster shape.
export function challengeSvg(p) {
  const candidates = p.cands.map((cand, i) => {
    const id = `c${i + 1}`;
    const body = candidateSvg(p, cand).replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '')
      .replace(/id="([^"]+)"/g, (_, name) => `id="${id}-${name}"`)
      .replace(/url\(#([^)]+)\)/g, (_, name) => `url(#${id}-${name})`);
    return `<g class="candidate" id="${id}">${body}</g>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${p.size}" height="${p.size}" viewBox="0 0 ${p.size} ${p.size}" shape-rendering="crispEdges">` +
    `<style>.candidate{display:none}.candidate:target{display:inline}</style>${candidates}</svg>`;
}

// Each candidate's inline SVG, as a rule for the page's <style> (see svgDataUrl). With a
// shared image it is Firefox's --single: Gecko parses a separate SVG document per
// fragment, so it gets just this candidate. Without one it is the shape itself.
function candidateCss(p, n, imageUrl) {
  return `#k${n}{--${imageUrl ? 'single' : 's'}:url("${svgDataUrl(candidateSvg(p, p.cands[n - 1]))}")}`;
}
export function renderCandidate(p, n, beaconPrefix, show = true, debugPrefix = null, imageUrl = null) {
  const shared = imageUrl ? ` style="--s:url('${imageUrl}#c${n}')"` : '';
  const sections = Array.from({ length: READOUT_PARTS }, (_, j) => {
    const bits = debugPrefix ? Array.from({ length: Math.ceil(Math.log2(p.period + 1)) }, (_, k) => `<r-y class="k${k}" style="--y:url(${debugPrefix}${n}-${j}-${k}.gif)"></r-y>`).join('') : '';
    return `<r-w><r-p><i></i><br><r-c style="container-name:q${slot(p.offsets[n][j], 2)}${debugPrefix ? ` d${j}` : ''}"><r-x style="--b:url(${beaconPrefix}${n}-${j}.gif)"></r-x>${bits}</r-c></r-p></r-w>`;
  }).join('');
  return `<r-k id="k${n}"${shared}>${show ? `<r-l>${n}</r-l>` : ''}<r-q><r-f></r-f>${sections}</r-q></r-k>`;
}

// Firefox and Chromium run a shape image's filters at device pixels, so at a device
// pixel ratio of 1.5 every displacement lands in the wrong place. Zooming by 1/ratio
// makes each computation pixel one device pixel; the half-pixel queries absorb layout
// rounding. WebKit samples at CSS pixels and needs no adjustment. CSS cannot compute the
// ratio, so there is one rule per ratio. Emulated ratios (DevTools, Playwright's
// deviceScaleFactor) do not behave like this in Chromium: test with
// --force-device-scale-factor instead.
const zoomRule = (ratio, zoom) => `@media (min-resolution:${(ratio - 1e-4).toFixed(5)}dppx) and (max-resolution:${(ratio + 1e-4).toFixed(5)}dppx){.pow{zoom:${zoom}}}`;
// Firefox's ratios are 60/n.
function firefoxZoomRules() {
  let css = '';
  for (let n = 10; n <= 150; n++) if (n !== 60) css += zoomRule(60 / n, `calc(${n}/60)`);
  return css;
}
// Chromium's ratio is the display's scale times the browser's zoom level.
const DISPLAY_SCALES = [1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.625, 2.75, 3, 3.5, 4];
const CHROMIUM_ZOOMS = [1 / 4, 1 / 3, 1 / 2, 2 / 3, 3 / 4, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];
function chromiumZoomRules() {
  const ratios = new Map();
  for (const scale of DISPLAY_SCALES) for (const zoom of CHROMIUM_ZOOMS) ratios.set((scale * zoom).toFixed(4), scale * zoom);
  ratios.delete('1.0000');
  return [...ratios.values()].sort((x, y) => x - y).map(ratio => zoomRule(ratio, `calc(1/${+ratio.toFixed(9)})`)).join('');
}
// The size query for container q<r>: its height is r (or period, for r = 0) pixels.
// The results page displays these same conditions.
export function sizeCondition(p, r) {
  const h = r || p.period;
  return `(${h - 0.5}px<height<${h + 0.5}px)`;
}
function beaconCss(p, body) {
  return Array.from({ length: p.period }, (_, r) => `@container ${containerName(r)} ${sizeCondition(p, r)}{${body}}`);
}
function debugCss(p, prefix) {
  const css = ['r-y,r-z{display:block;width:1px;height:1px}'];
  for (let j = 0; j < READOUT_PARTS; j++) for (let k = 0; k < Math.ceil(Math.log2(p.period + 1)); k++) {
    const terms = [];
    for (let h = 1; h <= p.period; h++) if (h >> k & 1) terms.push(`(${h - 0.5}px<height<${h + 0.5}px)`);
    css.push(`@container d${j} ${terms.join(' or ')}{r-y.k${k}{background-image:var(--y)}}`);
  }
  for (let n = 10; n <= 150; n++) {
    const d = 60 / n;
    css.push(`@media (min-resolution:${(d - 1e-4).toFixed(5)}dppx) and (max-resolution:${(d + 1e-4).toFixed(5)}dppx){r-z{background-image:url(${prefix}dpr-${n}.gif)}}`);
  }
  return css;
}
// Explanatory copy shown during the challenge, and kept on the results page so it can
// still be read after the automatic refresh.
const README_URL = 'https://github.com/Archonic944/POWBlock#readme';
export const INTRO_COPY = '<p>This page does a short amount of SVG rendering work in your browser. It needs no JavaScript and continues automatically.</p>';
// The same sentence on the results page, which follows the challenge page.
export const PAST_INTRO_COPY = '<p>The previous page did a short amount of SVG rendering work in your browser.</p>';
export const TILE_COPY = `<p>Each tile is a very complicated SVG. After rendering an SVG, your browser sends requests for ${READOUT_PARTS} background images for it. That image request is how the server knows you have rendered the SVG.</p>` +
  `<p><em>There's a lot more going on behind the scenes: <a href="${README_URL}">github.com/Archonic944/POWBlock</a></em></p>`;
export function renderPage(p, { indices = null, beaconPrefix = `/pow/${nonceSlot(p.nonce)}/`, refresh = null, continueUrl = null, title = 'Checking your browser', show = true, debugPrefix = null, imageUrl = null } = {}) {
  const ids = indices ?? Array.from({ length: p.candidates }, (_, i) => i + 1);
  const meta = refresh ? `<meta http-equiv="refresh" content="${refresh.delay};url=${refresh.url}">` : '';
  const W = p.size + 1, row = p.period + 1, rows = READOUT_PARTS * row;
  // The finished signal. Until a tile's shape is applied its float is a full square, so
  // the last part's line lands below it and the tile is 1 pixel taller than the float.
  // Once applied, every reading is at most period, whatever the result, and the tile is
  // exactly the float's height. (The last row grows because no row follows it to be
  // displaced.) Equal grid rows (1fr) are as tall as the tallest tile, and so is the
  // sensor cell r-d: it has the finished height only when every tile is finished, and
  // then requests done.gif. Like the beacons' rules, the test is a range, which never
  // matches the zero size a container has before its first layout. The server holds
  // wait.gif until then, which keeps the load event, and so the refresh, waiting.
  // Show mode crops each tile to its readout rows with a negative margin.
  const crop = Math.max(0, p.size - rows);
  const finished = Math.max(p.size, rows) - (show ? crop - 2 : 0); // show mode adds a 1px border
  const css = [
    `.pow{position:absolute;left:0;top:0;width:1px;height:1px;overflow:hidden}`,
    `r-g{display:grid;grid-template-columns:${W}px;grid-auto-rows:1fr}`,
    `r-k,r-q,r-w,r-p,r-f,r-c,r-x,r-d,r-e,.pow>img{display:block}`,
    `r-k{position:relative;width:${W}px}`,
    `r-q{display:flow-root;width:${W}px;line-height:1px;font-size:1px}`,
    `r-f{float:left;width:${p.size}px;height:${p.size}px;shape-outside:var(--s);shape-image-threshold:0.5}`,
    `r-w{height:${row}px}`,
    `r-q>r-w:last-child{height:auto;min-height:${row}px}`,
    `r-d{container:done/size}`,
    `r-e{width:1px;height:1px}`,
    `@container done (${finished - 0.5}px<height<${finished + 0.5}px){r-e{background-image:var(--d)}}`,
    `r-p{position:relative}`,
    `r-p>i{display:inline-block;width:${W}px;height:1px;vertical-align:top}`,
    `r-c{position:absolute;inset:0 auto 0 0;width:1px;container-type:size}`,
    `r-x{width:1px;height:1px}`,
    // Before the SVG loads the float is a full square. All four lines land below it,
    // so their heights exceed period; none can match a beacon rule.
    ...beaconCss(p, 'r-x{background-image:var(--b)}'),
    `@supports (-moz-appearance:none){r-f{shape-outside:var(--single,var(--s))}${firefoxZoomRules()}}`,
    // Only Chromium knows this property.
    `@supports (-webkit-app-region:none){${chromiumZoomRules()}}`,
    `body{font:16px/1.5 system-ui,sans-serif;margin:3rem auto;max-width:32rem;padding:0 1rem}`,
    ...(debugPrefix ? debugCss(p, debugPrefix) : []),
    ...(show ? [
      `.pow{position:static;width:auto;height:auto;overflow:visible}`,
      `r-g{grid-template-columns:repeat(auto-fill,222px);gap:12px}`,
      `body{max-width:none}`,
      `r-k{border:1px solid #888;background:#fff;width:220px;overflow:hidden}`,
      `r-q{margin-bottom:${-crop}px}`,
      `r-l{position:absolute;right:4px;top:2px;font:12px monospace;color:#888;z-index:1}`,
      `r-p>i{background:#06c}`,
      `r-x{width:10px;height:10px;border:1px solid #c00;background-color:#fff}`,
      ...beaconCss(p, 'r-x{background-color:#0a0}'),
    ] : []),
    ...ids.map(n => candidateCss(p, n, imageUrl)),
  ].join('\n');
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${meta}` +
    `<title>${title}</title><style>\n${css}\n</style></head><body><h1>${title}</h1>` +
    INTRO_COPY +
    (debugPrefix ? `<p><a href="${continueUrl ?? '#'}">Continue</a></p>` : '') +
    (debugPrefix ? `<p>You are in debug mode. The page will not refresh automatically.</p><r-z></r-z>` : '') +
    (show ? TILE_COPY : '') +
    `<div class="pow" aria-hidden="true"><r-g>${ids.map(n => renderCandidate(p, n, beaconPrefix, show, debugPrefix, imageUrl)).join('')}` +
    `<r-d><r-e style="--d:url(${beaconPrefix}done.gif)"></r-e></r-d></r-g><img src="${beaconPrefix}wait.gif" alt="" width="1" height="1"></div></body></html>`;
}
