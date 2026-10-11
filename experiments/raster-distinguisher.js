// Can a bot rank candidates by their offsets? Planted offsets are -height*13 mod 17,
// decoy offsets are uniform. Learn the planted-offset distribution offline, then
// evaluate fresh puzzles' candidates in order of likelihood and count the work.
import { deriveParams, evaluateCandidate } from '../src/raster/puzzle.js';
const mod = (x, m) => ((x % m) + m) % m;
const train = [];
for (let i = 0; i < 6; i++) { const p = deriveParams('train', `t${i}`, { plantedCount: 1 }); for (const c of p.cands) train.push(evaluateCandidate(p, c).heights.map(h => mod(-h * p.expand, p.period))); }
const J = train[0].length, P = 17;
const prob = Array.from({ length: J }, (_, j) => { const cnt = new Array(P).fill(1); for (const r of train) cnt[r[j]]++; const s = cnt.reduce((a, b) => a + b); return cnt.map(c => c / s); });
console.log('planted-offset density, max/min over residues per paragraph:', prob.map(pr => (Math.max(...pr) / Math.min(...pr)).toFixed(1)).join(' '));
let randomCost = 0, rankedCost = 0, puzzles = 0;
for (let i = 0; i < 8; i++) {
  const p = deriveParams('attack', `a${i}`);
  const score = n => p.offsets[n].reduce((s, o, j) => s + Math.log(prob[j][o] * P), 0);  // log likelihood ratio vs uniform
  const order = Array.from({ length: p.candidates }, (_, k) => k + 1).sort((a, b) => score(b) - score(a));
  let found = 0, cost = 0;
  for (const n of order) { cost++; if (p.planted.includes(n) && ++found === p.planted.length) break; }
  rankedCost += cost; randomCost += p.candidates * p.plantedCount / (p.plantedCount + 1); puzzles++;
}
console.log(`evaluations to find all planted (${puzzles} puzzles): random order ${(randomCost / puzzles).toFixed(1)}, likelihood-ranked ${(rankedCost / puzzles).toFixed(1)} of ${8}`);
