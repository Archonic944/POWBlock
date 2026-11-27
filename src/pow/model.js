// Integer model of the shrinking SVG computation. Every stage permutes its input
// through a displacement field, combines sixteen tiles, and writes an image with
// one quarter of the width and height. The same nonlinear combine is used throughout.
// Each input has exactly one consumer until the final four readings, which each use
// all sixteen remaining pixels.

export const FIELD_CELL = 32;
export const READOUT_PARTS = 4;
// Step five visits all sixteen tiles; four row shifts give the readings.
export const OUTPUT_ORDERS = Array.from({ length: READOUT_PARTS }, (_, j) => Array.from({ length: 16 }, (_, k) => (5 * k + 4 * j) % 16));

export function stageSizes(size, frame) {
  if (!Number.isInteger(size) || !Number.isInteger(frame) || frame < 1) throw new Error('size and frame must be integers, with a positive frame');
  const initial = size - frame, stages = [];
  if (initial < 4 || initial > 4096 || !Number.isInteger(Math.log2(initial) / 2)) throw new Error('size - frame must be a power of four from 4 to 4096');
  for (let side = initial; side >= 4; side /= 4) stages.push(side);
  return stages;
}

export function patternPixels(pat, size) {
  const { w, h, dx, dy, rects, bg } = pat, tile = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let col = bg;
    for (const q of rects) if (x >= q.x && x < q.x + q.w && y >= q.y && y < q.y + q.h) col = q.c;
    const i = (y * w + x) * 4;
    tile[i] = col[0]; tile[i + 1] = col[1]; tile[i + 2] = col[2]; tile[i + 3] = 255;
  }
  const out = new Uint8Array(size * size * 4), columns = new Uint32Array(size);
  for (let x = 0; x < size; x++) columns[x] = ((x - dx) % w + w) % w * 4;
  for (let y = 0, i = 0; y < size; y++) {
    const row = ((y - dy) % h + h) % h * w * 4;
    for (let x = 0; x < size; x++, i += 4) {
      const at = row + columns[x];
      out[i] = tile[at]; out[i + 1] = tile[at + 1]; out[i + 2] = tile[at + 2]; out[i + 3] = tile[at + 3];
    }
  }
  return out;
}

export const fieldPixels = (field, size) => patternPixels(field, size);

// Four stripe patterns produce an opaque source in 131..255. Displacement inputs
// remain above 127 so WebKit's conversion through linearRGB preserves every byte.
export function sourcePixels(cand, size) {
  const [first, ...rest] = cand.stripes, a = patternPixels(first, size);
  for (const pat of rest) { const b = patternPixels(pat, size); for (let i = 0; i < a.length; i++) if (i % 4 !== 3) a[i] -= b[i]; }
  return a;
}

export const fold = w => w < 128 ? 255 - w : w;
export const matrixValue = T => T < 0 ? 0 : T >= 510 ? 255 : Math.floor((2 * T + 3) / 4);

// Coefficients times two and integer biases times two. A quarter-step bias keeps the
// result away from any rounding tie in both fixed-point and floating-point engines.
export function integerMatrix(m) {
  const e = [0, 1, 2].map(i => [0, 1, 2].map(j => Math.round(m[i * 5 + j] * 2)));
  const b = [4, 9, 14].map(k => 2 * Math.floor(m[k] * 255));
  return { e, b };
}

// Input and output use the full SVG stride S. At ordinary stages the output occupies
// [0,I/4) squared. The last stage writes four pixels at (0,0..3), using a different
// order of the same sixteen inputs for each reading.
export function runStage(image, fieldPat, S, I, matrix) {
  const out = new Uint8Array(S * S * 4), field = fieldPixels(fieldPat, I);
  const O = I / 4, last = I === 4, { e, b } = integerMatrix(matrix);
  const orders = last ? OUTPUT_ORDERS : [OUTPUT_ORDERS[0]];
  orders.forEach((order, j) => {
    for (let y = 0; y < O; y++) for (let x = 0; x < O; x++) {
      let r, g, blue;
      order.forEach((q, k) => {
        const sx = x + (q % 4) * O, sy = y + Math.floor(q / 4) * O, f = (sy * I + sx) * 4;
        const tx = (sx + 2 * field[f] - 255) % I, ty = (sy + 2 * field[f + 1] - 255) % I, at = (ty * S + tx) * 4;
        if (k === 0) { r = image[at]; g = image[at + 1]; blue = image[at + 2]; }
        else {
          const d0 = Math.abs(r - image[at]), d1 = Math.abs(g - image[at + 1]), d2 = Math.abs(blue - image[at + 2]);
          r = fold(matrixValue(e[0][0] * d0 + e[0][1] * d1 + e[0][2] * d2 + b[0]));
          g = fold(matrixValue(e[1][0] * d0 + e[1][1] * d1 + e[1][2] * d2 + b[1]));
          blue = fold(matrixValue(e[2][0] * d0 + e[2][1] * d1 + e[2][2] * d2 + b[2]));
        }
      });
      const at = ((last ? j : y) * S + x) * 4;
      out[at] = r; out[at + 1] = g; out[at + 2] = blue; out[at + 3] = 255;
    }
  });
  return out;
}

export function compute(p, cand, S = p.size, { stages = Infinity } = {}) {
  let image = sourcePixels(cand, S);
  const sizes = stageSizes(S, p.frame), initial = sizes[0];
  for (let y = 0; y < S; y++) image.fill(0, (y * S + (y < initial ? initial : 0)) * 4, (y + 1) * S * 4);
  for (let i = 0; i < Math.min(stages, sizes.length); i++) image = runStage(image, cand.fields[i], S, sizes[i], p.matrix);
  return { image };
}

// The four final colors, computed without building full images. compute() is the
// reference; this gives the same bytes about three times faster. Every stripe varies
// along one axis only, so a source pixel is a column line minus a row line, byte-wise.
// Displacement fields are read from their small tiles.
function tileRGB({ w, h, rects, bg }) {
  const tile = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let col = bg;
    for (const q of rects) if (x >= q.x && x < q.x + q.w && y >= q.y && y < q.y + q.h) col = q.c;
    const i = (y * w + x) * 3; tile[i] = col[0]; tile[i + 1] = col[1]; tile[i + 2] = col[2];
  }
  return tile;
}
export function finalColors(p, cand) {
  const sizes = stageSizes(p.size, p.frame), I0 = sizes[0], { e, b } = integerMatrix(p.matrix);
  const [e00, e01, e02] = e[0], [e10, e11, e12] = e[1], [e20, e21, e22] = e[2], [b0, b1, b2] = b;
  const H = new Uint8Array(I0 * 3), V = new Uint8Array(I0 * 3);
  cand.stripes.forEach((pat, i) => {
    const column = pat.h === 1, n = column ? pat.w : pat.h, d = column ? pat.dx : pat.dy, line = column ? H : V;
    if ((column ? pat.h : pat.w) !== 1) throw new Error('stripes must vary along one axis');
    const tile = tileRGB(pat), sign = i === 0 ? 1 : -1;
    for (let k = 0; k < I0; k++) { const at = ((k - d) % n + n) % n * 3; for (let c = 0; c < 3; c++) line[k * 3 + c] += sign * tile[at + c]; }
  });
  let img = null; // null while reading the source lines
  sizes.forEach((I, st) => {
    const O = I / 4, last = I === 4, pat = cand.fields[st], tile = tileRGB(pat);
    const col = new Int32Array(I), row = new Int32Array(I);
    for (let i = 0; i < I; i++) { col[i] = ((i - pat.dx) % pat.w + pat.w) % pat.w * 3; row[i] = ((i - pat.dy) % pat.h + pat.h) % pat.h * pat.w * 3; }
    const orders = last ? OUTPUT_ORDERS : [OUTPUT_ORDERS[0]], out = new Uint8Array((last ? orders.length : O * O) * 3);
    orders.forEach((order, j) => {
      for (let y = 0; y < O; y++) for (let x = 0; x < O; x++) {
        let r = 0, g = 0, bl = 0;
        for (let k = 0; k < 16; k++) {
          const q = order[k], sx = x + (q & 3) * O, sy = y + (q >> 2) * O, f = row[sy] + col[sx];
          const tx = (sx + 2 * tile[f] - 255) % I, ty = (sy + 2 * tile[f + 1] - 255) % I;
          let c0, c1, c2;
          if (img) { const at = (ty * I + tx) * 3; c0 = img[at]; c1 = img[at + 1]; c2 = img[at + 2]; }
          else { const h = tx * 3, v = ty * 3; c0 = (H[h] + V[v]) & 255; c1 = (H[h + 1] + V[v + 1]) & 255; c2 = (H[h + 2] + V[v + 2]) & 255; }
          if (k === 0) { r = c0; g = c1; bl = c2; continue; }
          const d0 = Math.abs(r - c0), d1 = Math.abs(g - c1), d2 = Math.abs(bl - c2);
          r = fold(matrixValue(e00 * d0 + e01 * d1 + e02 * d2 + b0));
          g = fold(matrixValue(e10 * d0 + e11 * d1 + e12 * d2 + b1));
          bl = fold(matrixValue(e20 * d0 + e21 * d1 + e22 * d2 + b2));
        }
        const at = (last ? j : y * O + x) * 3; out[at] = r; out[at + 1] = g; out[at + 2] = bl;
      }
    });
    img = out;
  });
  return Array.from({ length: READOUT_PARTS }, (_, j) => [img[j * 3], img[j * 3 + 1], img[j * 3 + 2]]);
}

export function outputValues(image, S, period = 17) {
  return Array.from({ length: READOUT_PARTS }, (_, j) => (image[j * S * 4] + image[j * S * 4 + 1] + image[j * S * 4 + 2]) % period);
}

// Each fixed-height strip has one transparent row. A one-pixel line fits in that
// gap, so its containing block measures value+1. Before the SVG loads no gap exists.
export function readoutAlpha(values, S, period = 17) {
  const alpha = new Uint8Array(S * S), stride = period + 1;
  values.forEach((gap, j) => { for (let y = 0; y < period; y++) if (y !== gap) alpha[(j * stride + y) * S] = 255; });
  return alpha;
}

export function finalImage(p, cand, S = p.size) {
  const { image } = compute(p, cand, S), values = outputValues(image, S, p.period);
  return { image, values, alpha: readoutAlpha(values, S, p.period) };
}

export const shapeAlpha = (alpha, S, k) => alpha[k];
export const readouts = heights => heights;
export function evaluateCandidate(p, cand) {
  const { values } = finalImage(p, cand);
  return { heights: values.map(value => value + 1) };
}
