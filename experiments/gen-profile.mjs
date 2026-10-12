// Server generation cost: whole puzzles, and the split between calibration and planting.
// Usage: node experiments/gen-profile.mjs [puzzles]
import { deriveParams } from '../src/raster/puzzle.js';
const count = Number(process.argv[2] ?? 10);
deriveParams('profile', 'warm');  // seeds the decoy pool and builds the native evaluator
const ts = [];
for (let i = 0; i < count; i++) { const t0 = performance.now(); deriveParams('profile', `p${i}`); ts.push(performance.now() - t0); }
ts.sort((a, b) => a - b);
console.log(`${count} puzzles: median ${ts[count >> 1].toFixed(0)} ms, min ${ts[0].toFixed(0)}, max ${ts[count - 1].toFixed(0)}; ${(50000 * ts[count >> 1] / 3.6e6).toFixed(2)} core-hours per 50,000`);
