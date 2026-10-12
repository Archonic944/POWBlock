// Runs the native evaluator (eval.c) when a C compiler is available; otherwise the
// JavaScript model is used. The binary is built once into the OS temp directory.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

// One process evaluates a whole batch: the shared parameters go first, then one job per
// candidate (see eval.c). Jobs: { cand, mode } with mode 'calibrate', 'both' (calibrate,
// then evaluate at that threshold) or 'heights' (evaluate at cand.thresholdByte).
// Returns { threshold, heights } per job, or null without a compiler.
const MODES = { calibrate: 0, both: 1, heights: 2 };
export function nativeBatch(p, jobs) {
  const bin = nativeBinary(); if (!bin) return null;
  const ints = [p.size, p.frame, p.matrices.length, p.calibrationSize, Math.round(p.tailMass * 1e6), p.paragraphWidth, p.linesPerParagraph, p.paragraphs.length];
  for (const ws of p.paragraphs) ints.push(ws.length, ...ws);
  for (const m of p.matrices) { for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) ints.push(Math.round(m[i * 5 + j] * 2)); for (let i = 0; i < 3; i++) ints.push(Math.floor(m[i * 5 + 4] * 255)); }
  for (const { cand, mode } of jobs) {
    const cp = cand.colorPat, fp = cand.fieldPat;
    ints.push(MODES[mode]);
    ints.push(cp.w, cp.h, cp.dx, cp.dy, cp.bg[2], cp.rects.length); for (const q of cp.rects) ints.push(q.x, q.y, q.w, q.h, q.c[2]);
    ints.push(fp.w, fp.h, fp.dx, fp.dy, fp.bg[0], fp.bg[1], fp.rects.length); for (const q of fp.rects) ints.push(q.x, q.y, q.w, q.h, q.c[0], q.c[1]);
    if (mode === 'heights') ints.push(cand.thresholdByte);
  }
  const lines = execFileSync(bin, { input: ints.join(' ') + '\n', encoding: 'utf8', maxBuffer: 1 << 24 }).trim().split('\n');
  if (lines.length !== jobs.length) throw new Error('native evaluator returned ' + lines.length + ' results for ' + jobs.length + ' jobs');
  return lines.map((line, k) => {
    const v = line.trim().split(' ').map(Number);
    return { threshold: v[0], heights: jobs[k].mode === 'calibrate' ? null : v.slice(1) };
  });
}
