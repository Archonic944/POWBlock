// Can a bot tell planted candidates from decoys without evaluating them?
// Planted offsets are o = -f(n) mod P; decoy offsets are uniform. If f mod P is not
// uniform, a planted offset is more likely to land where -f mod P is dense, and a bot
// can rank candidates by that likelihood and evaluate the likely ones first.
import { deriveParams } from '../src/params.js';
import { evaluate } from '../src/model.js';

const mod = (x, m) => ((x % m) + m) % m;
const P = deriveParams('d', 'x').period;
const BINS = 64, binOf = o => Math.floor(o * BINS / P);

// 1. Offline: learn the distribution of -f mod P from training challenges.
const density = new Array(BINS).fill(0);
let xmin = Infinity, xmax = -Infinity, samples = 0;
for (let i = 0; i < 60; i++) {
  const p = deriveParams('train', `t${i}`);
  for (let n = 1; n <= p.candidates; n++) {
    const x = evaluate(p, n, 0).x;
    xmin = Math.min(xmin, x); xmax = Math.max(xmax, x);
    density[binOf(mod(-x, P))]++; samples++;
  }
}
const prob = density.map(c => c / samples);
const chi2 = density.reduce((a, c) => a + (c - samples / BINS) ** 2 / (samples / BINS), 0);
console.log(`raw readout x spans ${xmin}..${xmax}, which is ${((xmax - xmin) / P).toFixed(2)} periods of P = ${P}`);
console.log(`planted-offset density over ${BINS} bins: min ${(Math.min(...prob) * BINS).toFixed(2)}x, max ${(Math.max(...prob) * BINS).toFixed(2)}x uniform, chi-square ${chi2.toFixed(0)} (uniform ~${BINS - 1})`);

// 2. Attack fresh challenges: evaluate candidates in order of likelihood ratio, stop at the last planted one.
let honest = 0, attack = 0, trials = 0;
for (let i = 0; i < 200; i++) {
  const p = deriveParams('attack', `a${i}`);
  const planted = new Set(p.planted);
  const order = Array.from({ length: p.candidates }, (_, k) => k + 1)
    .sort((a, b) => prob[binOf(p.offsets[b])] - prob[binOf(p.offsets[a])]);
  let found = 0, cost = 0;
  for (const n of order) { cost++; if (planted.has(n) && ++found === planted.size) break; }
  attack += cost; trials++;
  honest += p.candidates * p.plantedCount / (p.plantedCount + 1);  // expected cost scanning in random order
}
console.log(`evaluations to find all planted: random order ${(honest / trials).toFixed(0)}, likelihood-ranked order ${(attack / trials).toFixed(0)} (bot saves ${(100 * (1 - attack / honest)).toFixed(0)}%)`);
