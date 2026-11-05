// Reproducible output-distribution and native-cost sample for the current computation.
// Usage: node experiments/computation-stats.mjs [count=1000] [--pairs]
// These measurements check a finite sample; they are not a cryptographic bound.
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { candidateSpec, DEFAULTS, MATRIX } from '../src/raster/puzzle.js';
import { fieldPixels, sourcePixels, stageSizes, OUTPUT_ORDERS } from '../src/raster/model.js';
import { nativeBatch, nativeBinary } from '../src/raster/native.js';

const args = process.argv.slice(2), checkPairs = args.includes('--pairs');
const numbers = args.filter(arg => arg !== '--pairs'), count = Number(numbers[0] ?? 1000);
if (numbers.length > 1 || !Number.isSafeInteger(count) || count < 1) throw new Error('usage: node experiments/computation-stats.mjs [positive count] [--pairs]');
if (!nativeBinary()) throw new Error('this experiment requires a C compiler for the native evaluator');

const p = { ...DEFAULTS, matrix: MATRIX }, seed = 'csspow-computation-stats-v1';
let counter = 0, bytes = Buffer.alloc(0);
function next(max) {
  if (bytes.length < 4) bytes = crypto.createHmac('sha256', seed).update(`candidate:${counter++}`).digest();
  const value = bytes.readUInt32BE(0); bytes = bytes.subarray(4);
  return value % max;
}

const counts = new Uint32Array(p.period ** 4), marginal = Array.from({ length: 4 }, () => new Uint32Array(p.period));
let first, evaluationMs = 0;
const started = performance.now();
// Bounded batches keep both the native input and its captured output small.
for (let done = 0; done < count; done += 64) {
  const candidates = Array.from({ length: Math.min(64, count - done) }, () => candidateSpec(p, next));
  first ??= candidates[0];
  const before = performance.now(), results = nativeBatch(p, candidates);
  evaluationMs += performance.now() - before;
  for (const heights of results) {
    let key = 0;
    heights.forEach((height, j) => { const residue = height % p.period; key = key * p.period + residue; marginal[j][residue]++; });
    counts[key]++;
  }
}
const chiSquared = values => { const expected = count / values.length; return values.reduce((sum, n) => sum + (n - expected) ** 2 / expected, 0); };
const report = {
  seed, candidates: count, workingSide: p.size - p.frame, stages: stageSizes(p.size, p.frame),
  evaluationSeconds: evaluationMs / 1000, millisecondsPerCandidate: evaluationMs / count,
  totalSeconds: (performance.now() - started) / 1000,
  marginalChiSquared: marginal.map(chiSquared), marginalDegreesOfFreedom: p.period - 1,
  jointChiSquared: chiSquared(counts), jointDegreesOfFreedom: counts.length - 1,
};

if (checkPairs) {
  const S = p.size, I = S - p.frame, O = I / 4, source = sourcePixels(first, S), field = fieldPixels(first.fields[0], I), pairs = new Set();
  const color = (x, y) => {
    const f = (y * I + x) * 4, tx = (x + 2 * field[f] - 255) % I, ty = (y + 2 * field[f + 1] - 255) % I, k = (ty * S + tx) * 4;
    return source[k] + 256 * source[k + 1] + 65536 * source[k + 2];
  };
  const [a, b] = OUTPUT_ORDERS[0];
  for (let y = 0; y < O; y++) for (let x = 0; x < O; x++) {
    const u = color(x + a % 4 * O, y + Math.floor(a / 4) * O), v = color(x + b % 4 * O, y + Math.floor(b / 4) * O);
    // The combine is symmetric, so swapping its inputs must not count as a new pair.
    pairs.add(Math.min(u, v) * 16777216 + Math.max(u, v));
  }
  report.firstStageInputPairs = { total: O * O, distinct: pairs.size, repeated: O * O - pairs.size };
}
report.totalSeconds = (performance.now() - started) / 1000;
console.log(JSON.stringify(report, null, 2));
