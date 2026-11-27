// Checks experiments/gpu-eval.swift against the native model and times it.
// Usage: node experiments/gpu-bot.mjs [challenges] [batches]
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deriveParams } from '../src/pow/puzzle.js';
import { nativeInput, nativeColors } from '../src/pow/native.js';

const challenges = Number(process.argv[2] ?? 3), batches = Number(process.argv[3] ?? 200);
const src = fileURLToPath(new URL('./gpu-eval.swift', import.meta.url)), bin = path.join(os.tmpdir(), 'powblock-gpu-eval');
execFileSync('swiftc', ['-O', '-o', bin, src, '-framework', 'Metal'], { stdio: 'inherit' });
for (let i = 0; i < challenges; i++) {
  const p = deriveParams('gpu-bot', `challenge-${i}`), input = nativeInput(p, p.cands);
  const gpu = execFileSync(bin, ['--bench', String(batches)], { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'] })
    .trim().split('\n').map(line => line.split(' ').map(Number));
  const want = nativeColors(p, p.cands).map(colors => colors.flat());
  const wrong = want.filter((w, n) => w.join() !== gpu[n].join()).length;
  console.log(`challenge ${i}: ${p.candidates - wrong} of ${p.candidates} candidates match the native model`);
}
