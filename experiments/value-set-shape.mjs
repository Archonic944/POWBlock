// Could the shape be "pixels whose final red and green values fall in fixed sets"
// instead of "the brightest 0.3%"? For many candidates, runs the model and measures the
// share of interior pixels that a fixed value-set rule selects, next to what the current
// per-candidate cutoff selects.
// Usage: node experiments/value-set-shape.mjs [candidates] [size]
import { deriveParams } from '../src/raster/puzzle.js';
import { runChain, sourcePixels } from '../src/raster/model.js';
const count = Number(process.argv[2] ?? 40), S = Number(process.argv[3] ?? 320);
const p = deriveParams('vs', 'base', { candidates: count, plantedCount: 1 });
// Fixed sets: 8 of the 128 possible values (128..255), spread out.
const setR = new Set([131, 146, 163, 178, 197, 212, 229, 244]);
const setG = new Set([135, 150, 167, 182, 193, 208, 225, 240]);
const shares = [], cutShares = [];
for (const c of p.cands) {
  const out = runChain(sourcePixels(c, S, p.frame), S, p.matrices);
  let n = 0, hit = 0, cut = 0;
  for (let y = 1; y < S - p.frame; y++) for (let x = 0; x < S - p.frame; x++) {
    const i = (y * S + x) * 4; n++;
    if (setR.has(out[i]) && setG.has(out[i + 1])) hit++;
    if (out[i + 3] > c.thresholdByte) cut++;
  }
  shares.push(100 * hit / n); cutShares.push(100 * cut / n);
}
const q = a => { const s = [...a].sort((x, y) => x - y); return `min ${s[0].toFixed(2)}%  median ${s[s.length >> 1].toFixed(2)}%  max ${s[s.length - 1].toFixed(2)}%`; };
console.log(`value-set rule, no measuring:      ${q(shares)}`);
console.log(`brightest-0.3% rule, measured each: ${q(cutShares)}`);
