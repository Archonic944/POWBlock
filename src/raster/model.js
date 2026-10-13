// Exact model of the raster chain browsers evaluate for a shape-outside SVG image.
//
// Each candidate has a field pattern and four stripe patterns (puzzle.js,
// candidateSpec). The field gives the displacement: its red and green are 128..159, so
// every offset is 1..63 and never negative, as engines round a negative offset
// differently (WebKit computes int(k + 0.5), truncating toward zero). The SVG draws the
// first stripe pattern; the filter builds the field and the other three from floods.
// The source is the first stripe pattern minus the other three: one-pixel columns with
// coprime periods 23 and 21 and rows with periods 25 and 19, so no row or column of the
// torus repeats and every channel depends on all four. Without them the source was flat
// rectangles, many paths saw the same source values, and since a pixel's value is a
// function of the source values along its path, a bot that deduplicated paths evaluated
// only about a quarter of the nodes.
// The chain runs on the interior, I x I pixels with I = S - F, as a torus: before each
// round the previous result's interior is tiled over the image, so the frame of width F
// along the right and bottom edges holds wrapped copies and a read at p + o lands on
// (p + o) mod I. The field makes p -> p + o(p) a bijection of the torus (puzzle.js,
// candidateSpec), so every pixel of every round is read by exactly one pixel of the
// next and lies on the path of exactly one interior pixel of V. Each round is
//   feTile             the interior over the image: the wrap
//   feDisplacementMap  (scale 510, nearest sampling): the pixel is fetched from
//                      (x + 2R - 255, y + 2G - 255) of the tiled result, where R, G
//                      are the field's red and green
//   feBlend difference with the source: v = |moved - source| per channel, alpha 255
//   feColorMatrix      3x3 block with entries in halves, bias (n + 1/4)/255, alpha
//                      (0 0 0 0 1): v = clamp(round-half-up(sum e_ij k_j + n + 1/4));
//                      a sum of halves plus a quarter is never within 1/4 of a tie
//   feComponentTransfer (table) folds each value w to max(w, 255 - w)
// with the blend, matrix and fold restricted to the interior; the displacement covers
// the whole image because WebKit reads its input only inside its own region. V holds
// 128..255 in every channel of every interior pixel.
//
// The digest. Each final pixel depends on V at one pixel only, and V at a pixel depends
// on one pixel per round along its displacement path, so without more a bot can compute
// just the pixels the readout looks at (the right end of the rows it reaches) and skip
// the rest. Further filter groups, nested around the chain group, fold all of V into one
// digest pixel, and the shape is selected from |V - digest|, so every interior pixel of
// V decides every pixel of the shape, and with the torus every pixel the chain computes
// decides V. Each fold level is its own filter: an outer filter's SourceGraphic is the
// inner group's rendered result, which every engine computes once however often the
// filter reads it. Inside one filter Skia caches a result only for an identical
// requested rectangle, so a result read at several offsets would be recomputed for each. A level reads its SourceGraphic at several offsets
// (feOffset), combines the copies with difference blends, |a - b| per channel, folds the
// result into 128..255 and writes it into a region of the frame with feMerge, so the
// interior, which the shape uses, passes through unchanged (reductionLevels). Difference
// blends and fold tables are exact on opaque pixels of any value; copies are exact.
//
// After the last level the digest G sits at the bottom-right pixel. It is tiled over
// the image and blended with it, and a last matrix and a selection follow: a pixel is
// in the shape (alpha 255, else 0) when the folded red value of the matrix applied to
// |V - G| is in a fixed set and its folded green value in another (see puzzle.js,
// sharedSelection). Every value is an 8-bit integer at every step; Skia's float
// arithmetic and Firefox's 1/128 fixed point land on the same integer because no result
// is near a rounding boundary, so this integer model is exact for every engine. The
// displacement map is rebuilt from feFlood primitives in the SVG (see puzzle.js); it
// equals the field pattern, so the model reads the offsets from the field.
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

// The displacement field's cell (puzzle.js, candidateSpec): the interior must be a whole
// number of cells for the field to wrap on the torus.
export const FIELD_CELL = 32;

// The displacement field: red and green give the offsets 2v - 255.
export const fieldPixels = (cand, size) => patternPixels(cand.fieldPat, size);

// The source the chain reads: the first stripe pattern minus the others, per channel,
// 131..255.
export function sourcePixels(cand, size) {
  const [first, ...rest] = cand.stripes, a = patternPixels(first, size);
  for (const pat of rest) { const b = patternPixels(pat, size); for (let i = 0; i < a.length; i++) if (i % 4 !== 3) a[i] -= b[i]; }
  return a;
}

// The fold: values below 128 are reflected to 255 - w. The SVG applies the selection to
// the unfolded value through a table built on the fold (puzzle.js), which is the same as
// selecting on the folded value here.
export const fold = w => w < 128 ? 255 - w : w;

// round-half-up(T / 2 + 1/4) clamped to 0..255, for an integer T.
export const matrixValue = T => T < 0 ? 0 : T >= 510 ? 255 : Math.floor((2 * T + 3) / 4);

// A 3x3 matrix with entries in halves and biases (n + 1/4)/255, as feColorMatrix values,
// in integer form: entries times 2 and the bias terms 2n, so that with
// T = sum(2e * value) + 2n the exact result is T / 2 + 1/4 (see matrixValue).
export function integerMatrix(m) {
  const e = [0, 1, 2].map(i => [0, 1, 2].map(j => Math.round(m[i * 5 + j] * 2)));
  const b = [4, 9, 14].map(k => 2 * Math.floor(m[k] * 255));
  return { e, b };
}

// A selection as lookup tables over folded values: { r, g } with r[v] = 1 when v is in
// the red set.
export function selectionTables(select) {
  const r = new Uint8Array(256), g = new Uint8Array(256);
  for (const v of select.r) r[v] = 1;
  for (const v of select.g) g[v] = 1;
  return { r, g };
}

// The chain filter's result V on the interior torus of side I = S - F: every round reads
// the previous result at (p + o) mod I, with o from the field, blends with the source,
// applies its matrix and folds. RGBA; the frame is transparent (0, 0, 0, 0).
export function runChain(src, field, S, F, matrices) {
  const I = S - F;
  let cur = new Uint8Array(S * S * 4);
  for (let y = 0; y < I; y++) for (let x = 0; x < I; x++) { const i = (y * S + x) * 4; cur.set(src.subarray(i, i + 3), i); cur[i + 3] = 255; }
  for (const m of matrices) {
    const out = new Uint8Array(S * S * 4), { e, b } = integerMatrix(m);
    for (let y = 0; y < I; y++) for (let x = 0; x < I; x++) {
      const i = (y * S + x) * 4;
      const j = (((y + 2 * field[i + 1] - 255) % I) * S + (x + 2 * field[i] - 255) % I) * 4;
      const d0 = Math.abs(cur[j] - src[i]), d1 = Math.abs(cur[j + 1] - src[i + 1]), d2 = Math.abs(cur[j + 2] - src[i + 2]);
      out[i] = fold(matrixValue(e[0][0] * d0 + e[0][1] * d1 + e[0][2] * d2 + b[0]));
      out[i + 1] = fold(matrixValue(e[1][0] * d0 + e[1][1] * d1 + e[1][2] * d2 + b[1]));
      out[i + 2] = fold(matrixValue(e[2][0] * d0 + e[2][1] * d1 + e[2][2] * d2 + b[2]));
      out[i + 3] = 255;
    }
    cur = out;
  }
  return cur;
}

// The fold levels, from the innermost. Level { region: [x, y, w, h], shifts }: for each
// pixel q of the region, acc = V'(q - shifts[0]), then acc = |acc - V'(q - s)| for each
// further shift s, per channel, where V' is the level's input; the region then holds
// fold(acc) and every other pixel keeps its input value. The interior is I x I pixels,
// I = S - F, a multiple of F and of FIELD_CELL, and the frame is F = 4^m wide:
//   1. the I / F interior columns congruent mod F fold into the right frame strip,
//   2. the strip's I / F row blocks fold into the bottom-right F x F corner,
//   3. the corner folds 4 x 4 at a time down to its last pixel, (S - 1, S - 1).
// Every level reads only pixels the levels before it wrote, or the interior, and writes
// only frame pixels, so every interior pixel reaches the digest along one path of folds.
export function reductionLevels(S, F) {
  const I = S - F, k = I / F;
  if (!Number.isInteger(k) || k < 1 || I % FIELD_CELL || Math.log(F) / Math.log(4) % 1 !== 0) throw new Error(`size - frame must be a positive multiple of the frame and of ${FIELD_CELL}, and the frame a power of 4 (size ${S}, frame ${F})`);
  const levels = [
    { region: [I, 0, F, I], shifts: Array.from({ length: k }, (_, j) => [F * (j + 1), 0]) },
    { region: [I, I, F, F], shifts: Array.from({ length: k }, (_, j) => [0, F * (j + 1)]) },
  ];
  for (let b = F; b > 1; b /= 4) {
    const n = b / 4, shifts = [];
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) shifts.push([i * n, j * n]);
    levels.push({ region: [S - n, S - n, n, n], shifts });
  }
  return levels;
}

// Runs the fold levels over V; returns the last image and the digest, [r, g, b].
export function reduce(V, S, levels) {
  let img = V;
  for (const { region: [rx, ry, rw, rh], shifts } of levels) {
    const next = new Uint8Array(img);
    for (let y = ry; y < ry + rh; y++) for (let x = rx; x < rx + rw; x++) {
      const i = (y * S + x) * 4;
      for (let c = 0; c < 3; c++) {
        let acc = -1;
        for (const [dx, dy] of shifts) { const v = img[((y - dy) * S + x - dx) * 4 + c]; acc = acc < 0 ? v : Math.abs(acc - v); }
        next[i + c] = fold(acc);
      }
      next[i + 3] = 255;
    }
    img = next;
  }
  const g = ((S - 1) * S + S - 1) * 4;
  return { img, digest: [img[g], img[g + 1], img[g + 2]] };
}

// The shape before the clip: alpha 255 where the mix matrix applied to |V - G| selects
// the pixel, else 0. One byte per pixel.
export function mixAlpha(V, S, digest, mixMatrix, select) {
  const sel = selectionTables(select), { e, b } = integerMatrix(mixMatrix);
  const alpha = new Uint8Array(S * S);
  for (let k = 0; k < S * S; k++) {
    const i = k * 4, d0 = Math.abs(V[i] - digest[0]), d1 = Math.abs(V[i + 1] - digest[1]), d2 = Math.abs(V[i + 2] - digest[2]);
    const r = fold(matrixValue(e[0][0] * d0 + e[0][1] * d1 + e[0][2] * d2 + b[0]));
    const g = fold(matrixValue(e[1][0] * d0 + e[1][1] * d1 + e[1][2] * d2 + b[1]));
    alpha[k] = sel.r[r] && sel.g[g] ? 255 : 0;
  }
  return alpha;
}

// Everything the browser computes for candidate `cand` at size S: V, the digest, and the
// shape's alpha before the clip.
export function finalImage(p, cand, S = p.size) {
  const V = runChain(sourcePixels(cand, S), fieldPixels(cand, S), S, p.frame, p.matrices);
  const { digest } = reduce(V, S, reductionLevels(S, p.frame));
  return { V, digest, alpha: mixAlpha(V, S, digest, p.mixMatrix, p.select) };
}

// Alpha of pixel k of the image the SVG draws: the shape's alpha inside the interior,
// columns 0..S-F-1 and rows 1..S-F-1; the SVG clips everything else to transparent.
export const shapeAlpha = (alpha, S, k, F) => k < S || k % S >= S - F || k >= (S - F) * S ? 0 : alpha[k];

// Rightmost included pixel per row, or -1. The SVG clips row 0 and the right and bottom
// frame of width F, so only the interior can hold included pixels.
export function rightmost(alpha, S, F) {
  const maxx = new Int32Array(S).fill(-1);
  for (let y = 1; y < S - F; y++) for (let x = 0; x < S - F; x++) if (alpha[y * S + x]) maxx[y] = x;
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
  const { alpha } = finalImage(p, cand);
  return { heights: paragraphHeights(rightmost(alpha, p.size, p.frame), p.size, p.paragraphWidth, p.paragraphs, p.linesPerParagraph) };
}
