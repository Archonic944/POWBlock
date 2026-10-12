// Exact model of the raster chain browsers evaluate for a shape-outside SVG image.
//
// The SVG draws two periodic rect patterns composited with plus-lighter: red and
// green come from the field pattern, blue from the color pattern. Field values are
// 128..159, so every displacement offset is 1..63 and never negative: engines round a
// negative offset differently (WebKit computes int(k + 0.5), truncating toward zero).
// A frame of width `frame` along the right and bottom edges overrides the field with
// (128, 128), a unit offset, so no interior pixel's ancestry leaves the image and the
// value distribution does not depend on the raster size. The filter then runs rounds of
//   feDisplacementMap  (scale 510, nearest sampling): the pixel is fetched from
//                      (x + 2R - 255, y + 2G - 255) of the previous result, where R, G
//                      are the source's red and green; outside the image is transparent
//   feBlend difference with the source: v = |moved - source| per channel, alpha 255
//   feColorMatrix      3x3 block with entries in halves, bias (n + 1/4)/255, alpha
//                      (0 0 0 0 1): v = clamp(round-half-up(sum e_ij k_j + n + 1/4));
//                      a sum of halves plus a quarter is never within 1/4 of a tie
//   feComponentTransfer (table) folds each value w to max(w, 255 - w), except after the
//                      last matrix
// and after the last matrix a pixel is in the shape (alpha 255, else 0) when its folded
// red value is in a fixed set and its folded green value in another (see puzzle.js,
// sharedSelection). Every value is an 8-bit integer at every step; Skia's float
// arithmetic and Firefox's 1/128 fixed point land on the same integer because no
// result is near a rounding boundary, so this integer model is exact for every engine. The displacement map is rebuilt
// from feFlood primitives in the SVG (see puzzle.js); it equals the source's red and
// green channels, so the model reads them from the source.
//
// Readout: a one pixel tall line of width L beside a left float of size S in a
// paragraph of width W lands on the first row y whose free width W - (rightmost
// included x + 1) is at least L; rows at or below S are free.

export function patternPixels(pat, size) {
  const out = new Uint8Array(size * size * 4);
  const { w, h, dx, dy, rects, bg } = pat;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const px = ((x - dx) % w + w) % w, py = ((y - dy) % h + h) % h;
    let col = bg;
    for (const q of rects) if (px >= q.x && px < q.x + q.w && py >= q.y && py < q.y + q.h) col = q.c;
    const i = (y * size + x) * 4;
    out[i] = col[0]; out[i + 1] = col[1]; out[i + 2] = col[2]; out[i + 3] = 255;
  }
  return out;
}

export function sourcePixels(cand, size, frame) {
  const a = patternPixels(cand.fieldPat, size), b = patternPixels(cand.colorPat, size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = (y * size + x) * 4;
    if (x >= size - frame || y >= size - frame) { a[i] = 128; a[i + 1] = 128; }
    a[i + 2] = b[i + 2];
  }
  return a;
}

// The fold after each matrix: values below 128 are reflected to 255 - w. The SVG applies
// the last round's selection to the unfolded value through a table built on the fold
// (puzzle.js), which is the same as selecting on the folded value here.
export const fold = w => w < 128 ? 255 - w : w;

// round-half-up(T / 2 + 1/4) clamped to 0..255, for an integer T.
export const matrixValue = T => T < 0 ? 0 : T >= 510 ? 255 : Math.floor((2 * T + 3) / 4);

// A selection as lookup tables over folded values: { r, g } with r[v] = 1 when v is in
// the red set.
export function selectionTables(select) {
  const r = new Uint8Array(256), g = new Uint8Array(256);
  for (const v of select.r) r[v] = 1;
  for (const v of select.g) g[v] = 1;
  return { r, g };
}

// Returns the final image: folded RGB of the last matrix, and alpha 255 for pixels in
// the selection, 0 otherwise.
export function runChain(src, S, matrices, select) {
  const sel = selectionTables(select);
  let cur = new Uint8Array(src);
  matrices.forEach((m, round) => {
    const last = round === matrices.length - 1;
    const out = new Uint8Array(S * S * 4);
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const i = (y * S + x) * 4;
      const sx = x + 2 * src[i] - 255, sy = y + 2 * src[i + 1] - 255;
      if (sx >= 0 && sx < S && sy >= 0 && sy < S) { const j = (sy * S + sx) * 4; out[i] = cur[j]; out[i + 1] = cur[j + 1]; out[i + 2] = cur[j + 2]; }
    }
    // Entries times 2 are integers and the bias is n + 1/4 in 255ths, so with
    // T = 2 * (sum of entry * value) + 2 * n the exact result is T / 2 + 1/4, and
    // round-half-up of that is floor((2 * T + 3) / 4), clamped to 0..255.
    const e = m.map(v => Math.round(v * 2));
    const bias = k => 2 * Math.floor(m[k] * 255);
    const b0 = bias(4), b1 = bias(9), b2 = bias(14);
    for (let i = 0; i < S * S * 4; i += 4) {
      const r0 = Math.abs(out[i] - src[i]), g0 = Math.abs(out[i + 1] - src[i + 1]), bb = Math.abs(out[i + 2] - src[i + 2]);
      out[i] = fold(matrixValue(e[0] * r0 + e[1] * g0 + e[2] * bb + b0));
      out[i + 1] = fold(matrixValue(e[5] * r0 + e[6] * g0 + e[7] * bb + b1));
      out[i + 2] = fold(matrixValue(e[10] * r0 + e[11] * g0 + e[12] * bb + b2));
      out[i + 3] = !last ? 255 : sel.r[out[i]] && sel.g[out[i + 1]] ? 255 : 0;
    }
    cur = out;
  });
  return cur;
}

export const alphaOf = (out, i) => out[i + 3];

// Alpha of pixel k of the image the SVG draws: the chain's alpha inside the interior,
// columns 0..S-F-1 and rows 1..S-F-1; the SVG clips everything else to transparent.
export const shapeAlpha = (out, S, k, F) => k < S || k % S >= S - F || k >= (S - F) * S ? 0 : alphaOf(out, k * 4);

// Rightmost included pixel per row, or -1. The SVG clips row 0 and the right and bottom
// frame of width F, so only the interior can hold included pixels.
export function rightmost(out, S, F) {
  const maxx = new Int32Array(S).fill(-1);
  for (let y = 1; y < S - F; y++) for (let x = 0; x < S - F; x++) if (out[(y * S + x) * 4 + 3]) maxx[y] = x;
  return maxx;
}

export const freeWidth = (maxx, S, W, y) => y >= S ? W : W - (maxx[y] >= 0 ? maxx[y] + 1 : 0);

// Heights of consecutive paragraphs beside the float: the probe line takes row 0, then
// paragraph j starts where j-1 ended and holds `lines` one pixel lines whose widths
// cycle through its list.
export function paragraphHeights(maxx, S, W, paragraphs, lines) {
  let y = 1;
  return paragraphs.map(widths => {
    const y0 = y;
    for (let k = 0; k < lines; k++) {
      const L = widths[k % widths.length];
      while (y < S && freeWidth(maxx, S, W, y) < L) y++;
      y++;
    }
    return y - y0;
  });
}

// What the readers measure: reader j reads the probe line plus paragraphs 0..j.
export const readouts = heights => { let y = 1; return heights.map(h => (y += h)); };

export function evaluateCandidate(p, cand) {
  const out = runChain(sourcePixels(cand, p.size, p.frame), p.size, p.matrices, p.select);
  return { heights: paragraphHeights(rightmost(out, p.size, p.frame), p.size, p.paragraphWidth, p.paragraphs, p.linesPerParagraph) };
}
