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
