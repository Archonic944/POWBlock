// Writes the native evaluator's input (src/raster/eval.c) for COUNT candidates, taken from
// consecutive puzzles, for the bot experiments. SECRET picks the deployment.
// Usage: node experiments/bot-input.mjs [count] | ./bot-path
import { deriveParams } from '../src/raster/puzzle.js';
import { nativeInput } from '../src/raster/native.js';
const count = Number(process.argv[2] ?? 60), secret = process.env.SECRET ?? 'bot-s1';
const cands = []; let p = null;
for (let i = 0; cands.length < count; i++) { const q = deriveParams(secret, `b${i}`); p ??= q; cands.push(...q.cands); }
process.stdout.write(nativeInput(p, cands.slice(0, count)));
