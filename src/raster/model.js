// Exact model of the raster chain Chromium evaluates for a shape-outside SVG image.
//
// The SVG draws two periodic rect patterns composited with plus-lighter: red and
// green come from the field pattern, blue from the color pattern. A frame of width
// `frame` around the image overrides the field with (128, 128), a unit offset, so no
// pixel's ancestry ever leaves the image and the value distribution does not depend
// on the raster size. The filter then runs rounds of
//   feDisplacementMap  (scale 510, nearest sampling): the pixel is fetched from
//                      (x + 2R - 255, y + 2G - 255) of the previous result, where R, G
//                      are the source's red and green; outside the image is transparent
//   feBlend difference with the source: v = |moved - source| per channel, alpha 255
//   feColorMatrix      3x3 block with entries in thirds, bias n/255, alpha (0 0 0 0 1):
//                      v = clamp(round-half-up(sum e_ij k_j + bias)); thirds never tie
// and the last matrix sets alpha to the mean of its three inputs. Every value is an
// 8-bit integer at every step, and the only float operations in Skia produce values
// that are never within rounding distance of a tie, so this integer model is exact.
//
// Readout: Blink's raster shape includes a pixel when alpha * 255 > threshold * 255,
// and ignores the image's last column. A one pixel tall line of width L beside a left
// float of size S in a paragraph of width W lands on the first row y whose free width
// W - (rightmost included x + 1) is at least L; rows at or below S are free.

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
    if (x < frame || y < frame || x >= size - frame || y >= size - frame) { a[i] = 128; a[i + 1] = 128; }
    a[i + 2] = b[i + 2];
  }
  return a;
}

// Returns the final image with alpha = round-half-up of the mean of the last blend output.
export function runChain(src, S, matrices) {
  let cur = new Uint8Array(src);
  matrices.forEach((m, round) => {
    const last = round === matrices.length - 1;
    const out = new Uint8Array(S * S * 4);
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const i = (y * S + x) * 4;
      const sx = x + 2 * src[i] - 255, sy = y + 2 * src[i + 1] - 255;
      if (sx >= 0 && sx < S && sy >= 0 && sy < S) { const j = (sy * S + sx) * 4; out[i] = cur[j]; out[i + 1] = cur[j + 1]; out[i + 2] = cur[j + 2]; }
    }
    // Entries times 3 are integers; T = 3 * (sum of entry * value) + 3 * bias is exact, and
    // the result is round-half-up(T / 3) clamped to 0..255.
    const e = m.map(v => Math.round(v * 3));
    const b0 = 3 * Math.round(m[4] * 255), b1 = 3 * Math.round(m[9] * 255), b2 = 3 * Math.round(m[14] * 255);
    const fin = T => T <= 0 ? 0 : T >= 765 ? 255 : Math.floor((2 * T + 3) / 6);
    for (let i = 0; i < S * S * 4; i += 4) {
      const r0 = Math.abs(out[i] - src[i]), g0 = Math.abs(out[i + 1] - src[i + 1]), bb = Math.abs(out[i + 2] - src[i + 2]);
      out[i] = fin(e[0] * r0 + e[1] * g0 + e[2] * bb + b0);
      out[i + 1] = fin(e[5] * r0 + e[6] * g0 + e[7] * bb + b1);
      out[i + 2] = fin(e[10] * r0 + e[11] * g0 + e[12] * bb + b2);
      out[i + 3] = last ? Math.floor((r0 + g0 + bb) / 3 + 0.5) : 255;
    }
    cur = out;
  });
  return cur;
}

export const alphaOf = (out, i) => out[i + 3];

// Rightmost included pixel per row, or -1. The last column is ignored, as Blink does.
export function rightmost(out, S, thresholdByte) {
  const maxx = new Int32Array(S).fill(-1);
  for (let y = 0; y < S; y++) for (let x = 0; x < S - 1; x++) if (out[(y * S + x) * 4 + 3] > thresholdByte) maxx[y] = x;
  return maxx;
}

export const freeWidth = (maxx, S, W, y) => y >= S ? W : W - (maxx[y] >= 0 ? maxx[y] + 1 : 0);

// Heights of consecutive paragraphs beside the float: paragraph j starts where j-1
// ended and holds `lines` one pixel lines whose widths cycle through its list.
export function paragraphHeights(maxx, S, W, paragraphs, lines) {
  let y = 0;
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

export function evaluateCandidate(p, cand) {
  const out = runChain(sourcePixels(cand, p.size, p.frame), p.size, p.matrices);
  return { heights: paragraphHeights(rightmost(out, p.size, cand.thresholdByte), p.size, p.paragraphWidth, p.paragraphs, p.linesPerParagraph) };
}
