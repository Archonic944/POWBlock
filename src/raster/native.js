// Runs the native evaluator (eval.c) when a C compiler is available; otherwise the
// JavaScript model is used. The binary is built once into the OS temp directory.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { OUTPUT_ORDERS } from './model.js';

let binary = null;
export function nativeBinary() {
  if (binary !== null) return binary || null;
  const src = fileURLToPath(new URL('./eval.c', import.meta.url));
  const exe = process.platform === 'win32' ? '.exe' : '';
  const out = path.join(os.tmpdir(), `csspow-raster-eval-${fs.statSync(src).mtimeMs | 0}${exe}`);
  if (!fs.existsSync(out)) {
    // -march=native is rejected by some compilers (Apple clang on arm64), so retry without it.
    build: for (const cc of ['clang', 'gcc', 'cc']) for (const flags of [['-O3', '-march=native'], ['-O3']]) {
      const r = spawnSync(cc, [...flags, '-o', out, src], { stdio: 'ignore' });
      if (r.status === 0 && fs.existsSync(out)) break build;
    }
  }
  binary = fs.existsSync(out) ? out : '';
  return binary || null;
}

// The evaluator's input for a batch of candidates (see eval.c): the shared parameters,
// then one job per candidate.
export function nativeInput(p, cands) {
  const ints = [p.size, p.frame, p.period], m = p.matrix;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) ints.push(Math.round(m[i * 5 + j] * 2));
  for (let i = 0; i < 3; i++) ints.push(Math.floor(m[i * 5 + 4] * 255));
  ints.push(OUTPUT_ORDERS.length, ...OUTPUT_ORDERS.flat());
  const pattern = q => { ints.push(q.w, q.h, q.dx, q.dy, ...q.bg, q.rects.length); for (const r of q.rects) ints.push(r.x, r.y, r.w, r.h, ...r.c); };
  for (const cand of cands) {
    ints.push(cand.fields.length); cand.fields.forEach(pattern);
    ints.push(cand.stripes.length); cand.stripes.forEach(pattern);
  }
  return ints.join(' ') + '\n';
}

// One process evaluates a whole batch of candidates. Returns each candidate's four readout
// heights, or null without a compiler.
function nativeResults(p, cands, colors = false) {
  const bin = nativeBinary(); if (!bin) return null;
  if (!cands.length) return [];
  const lines = execFileSync(bin, colors ? ['--colors'] : [], { input: nativeInput(p, cands), encoding: 'utf8', maxBuffer: 1 << 24 }).trim().split('\n');
  if (lines.length !== cands.length) throw new Error('native evaluator returned ' + lines.length + ' results for ' + cands.length + ' candidates');
  return lines.map(line => line.trim().split(' ').map(Number));
}
export const nativeBatch = (p, cands) => nativeResults(p, cands);
export const nativeColors = (p, cands) => nativeResults(p, cands, true)?.map(values => Array.from({ length: 4 }, (_, j) => values.slice(j * 3, j * 3 + 3))) ?? null;
