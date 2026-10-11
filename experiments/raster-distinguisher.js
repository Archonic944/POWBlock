// Can a bot rank candidates by their offsets? Planted offsets are -height*13 mod 17,
// decoy offsets are uniform. Learn the planted-offset distribution offline, then
// evaluate fresh puzzles' candidates in order of likelihood and count the work.
import { deriveParams, evaluateCandidate } from '../src/raster/puzzle.js';
const mod = (x, m) => ((x % m) + m) % m;
const train = [];
for (let i = 0; i < 10; i++) { const p = deriveParams('train', `t${i}`, { plantedCount: 1 }); for (const c of p.cands) train.push(evaluateCandidate(p, c).heights.map(h => mod(-h * p.expand, p.period))); }
const J = train[0].length, P = 17;
const prob = Array.from({ length: J }, (_, j) => { const cnt = new Array(P).fill(1); for (const r of train) cnt[r[j]]++; const s = cnt.reduce((a, b) => a + b); return cnt.map(c => c / s); });
console.log('planted-offset density, max/min over residues per paragraph:', prob.map(pr => (Math.max(...pr) / Math.min(...pr)).toFixed(1)).join(' '));
// Joint model: likelihood of the whole offset vector under the empirical plant distribution
// (with add-one smoothing) against the product of marginals.
const jointCnt = new Map(); for (const r of train) jointCnt.set(r.join(), (jointCnt.get(r.join()) || 0) + 1);
const jointScore = v => Math.log((jointCnt.get(v.join()) || 0) + 1) - v.reduce((s, o, j) => s + Math.log(prob[j][o] * P), 0);
let randomCost = 0, rankedCost = 0, jointCost = 0, puzzles = 0;
for (let i = 0; i < 12; i++) {
  const p = deriveParams('attack', `a${i}`);
  const score = n => p.offsets[n].reduce((s, o, j) => s + Math.log(prob[j][o] * P), 0);  // log likelihood ratio vs uniform
  const order = Array.from({ length: p.candidates }, (_, k) => k + 1).sort((a, b) => score(b) - score(a));
  const costOf = ord => { let found = 0, cost = 0; for (const n of ord) { cost++; if (p.planted.includes(n) && ++found === p.planted.length) break; } return cost; };
  rankedCost += costOf(order);
  jointCost += costOf([...order].sort((a, b) => jointScore(p.offsets[b]) - jointScore(p.offsets[a])));
  randomCost += p.candidates * p.plantedCount / (p.plantedCount + 1); puzzles++;
}
console.log(`evaluations to find all planted (${puzzles} puzzles of ${8}): random order ${(randomCost / puzzles).toFixed(1)}, marginal-likelihood ranked ${(rankedCost / puzzles).toFixed(1)}, joint-likelihood ranked ${(jointCost / puzzles).toFixed(1)}`);
