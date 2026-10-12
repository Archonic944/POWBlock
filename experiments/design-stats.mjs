// Spread of a design's outputs over many candidates: thresholds, paragraph heights and
// how evenly heights fall into the readout residues. A design whose values collapse
// shows few distinct heights and a lopsided residue histogram.
// Usage: node experiments/design-stats.mjs [candidates]
import { deriveParams, evaluateCandidate } from '../src/raster/puzzle.js';
const N = Number(process.argv[2] ?? 120);
const hs = [], ths = [];
for (let i = 0; hs.length < N; i++) {
  const p = deriveParams('stats', `s${i}`, { candidates: 24, plantedCount: 1 });
  for (const c of p.cands) { if (hs.length >= N) break; ths.push(c.thresholdByte); hs.push(evaluateCandidate(p, c).heights); }
}
const P = 17, A = 13;
const q = a => { const s = [...a].sort((x, y) => x - y); return `min ${s[0]} median ${s[s.length >> 1]} max ${s[s.length - 1]} distinct ${new Set(s).size}`; };
console.log(`thresholds: ${q(ths)}`);
for (let j = 0; j < hs[0].length; j++) {
  const col = hs.map(h => h[j]);
  const res = new Array(P).fill(0); col.forEach(h => res[(h * A) % P]++);
  console.log(`paragraph ${j}: ${q(col)}; residues max/min ${Math.max(...res)}/${Math.min(...res)}`);
}
