// Probes the chain as it was before the torus and the digest (commit 9560cfd), whose
// structure it rebuilds; experiments/stage-probe.mjs covers the current chain.
// Does the chain forget its early rounds? Runs the model's round function twice per
// candidate: once from the real first input and once from a first input whose blue
// channel is permuted (the map and the blend source stay the same), and counts final
// alpha values that differ. A contracting design changes almost none, which would let a
// bot skip early rounds by starting from any guess.
// Usage: node experiments/forgetting.mjs
import { deriveParams } from '../src/raster/puzzle.js';
import { sourcePixels, alphaOf, matrixValue, fold } from '../src/raster/model.js';

const T = 160;
function chain(src, first, S, matrices) {
  let cur = new Uint8Array(first);
  matrices.forEach((m, round) => {
    const last = round === matrices.length - 1;
    const out = new Uint8Array(S * S * 4);
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const i = (y * S + x) * 4, sx = x + 2 * src[i] - 255, sy = y + 2 * src[i + 1] - 255;
      if (sx >= 0 && sx < S && sy >= 0 && sy < S) { const j = (sy * S + sx) * 4; out[i] = cur[j]; out[i + 1] = cur[j + 1]; out[i + 2] = cur[j + 2]; }
    }
    const e = m.map(v => Math.round(v * 2)), b = [4, 9, 14].map(k => 2 * Math.floor(m[k] * 255));
    for (let i = 0; i < S * S * 4; i += 4) {
      const r0 = Math.abs(out[i] - src[i]), g0 = Math.abs(out[i + 1] - src[i + 1]), bb = Math.abs(out[i + 2] - src[i + 2]);
      for (let c = 0; c < 3; c++) out[i + c] = fold(matrixValue(e[c * 5] * r0 + e[c * 5 + 1] * g0 + e[c * 5 + 2] * bb + b[c]));
      out[i + 3] = last ? matrixValue(r0 + g0) : 255;
    }
    cur = out;
  });
  return cur;
}
for (let i = 0; i < 3; i++) {
  const p = deriveParams('forget', `f${i}`, { candidates: 2, plantedCount: 1 }), c = p.cands[0];
  const src = sourcePixels(c, T, p.frame);
  const other = new Uint8Array(src); for (let k = 2; k < other.length; k += 4) other[k] = 128 + ((other[k] + 37) % 128);
  const a = chain(src, src, T, p.matrices), b = chain(src, other, T, p.matrices);
  let diff = 0, total = 0;
  for (let y = 1; y < T - p.frame; y++) for (let x = 0; x < T - p.frame; x++) { total++; if (alphaOf(a, (y * T + x) * 4) !== alphaOf(b, (y * T + x) * 4)) diff++; }
  console.log(`candidate ${i}: final alpha differs at ${(100 * diff / total).toFixed(1)}% of interior pixels`);
}
