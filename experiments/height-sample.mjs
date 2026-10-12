// Collects real paragraph heights for many candidates (one native batch per puzzle's
// worth of candidates) and writes them as JSON, for studying the readout distribution.
// Usage: node experiments/height-sample.mjs <count> <out.json>
import fs from 'node:fs';
import { deriveParams, candidateSpec, evaluateBatch } from '../src/raster/puzzle.js';
import crypto from 'node:crypto';
const [count, out] = process.argv.slice(2);
const p = deriveParams('sample', 'base', { candidates: 1, plantedCount: 1 });
const rows = [];
let seed = 0;
const next = m => crypto.createHash('sha256').update(`h${seed++}`).digest().readUInt32BE(0) % m;
while (rows.length < Number(count)) {
  const cands = Array.from({ length: 50 }, () => candidateSpec(p, next));
  for (const r of evaluateBatch(p, cands.map(cand => ({ cand, mode: 'both' })))) rows.push(r.heights);
}
fs.writeFileSync(out, JSON.stringify(rows));
console.log(`${rows.length} height vectors`);
