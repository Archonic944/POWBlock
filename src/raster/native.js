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

function job(p, cand, size) {
  const ints = [size, p.frame, p.matrices.length];
  for (const m of p.matrices) { for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) ints.push(Math.round(m[i * 5 + j] * 2)); for (let i = 0; i < 3; i++) ints.push(Math.floor(m[i * 5 + 4] * 255)); }
  const cp = cand.colorPat, fp = cand.fieldPat;
  ints.push(cp.w, cp.h, cp.dx, cp.dy, cp.bg[2], cp.rects.length); for (const q of cp.rects) ints.push(q.x, q.y, q.w, q.h, q.c[2]);
  ints.push(fp.w, fp.h, fp.dx, fp.dy, fp.bg[0], fp.bg[1], fp.rects.length); for (const q of fp.rects) ints.push(q.x, q.y, q.w, q.h, q.c[0], q.c[1]);
  return ints;
}
const run = (bin, ints) => execFileSync(bin, { input: ints.join(' ') + '\n', encoding: 'utf8', maxBuffer: 1 << 20 }).trim();

export function nativeCalibrate(p, cand) {
  const bin = nativeBinary(); if (!bin) return null;
  return Number(run(bin, [...job(p, cand, p.calibrationSize), 0, Math.round(p.tailMass * 1e6)]));
}
export function nativeHeights(p, cand) {
  const bin = nativeBinary(); if (!bin) return null;
  const ints = [...job(p, cand, p.size), 1, cand.thresholdByte, p.paragraphWidth, p.linesPerParagraph, p.paragraphs.length];
  for (const ws of p.paragraphs) ints.push(ws.length, ...ws);
  return run(bin, ints).split(' ').map(Number);
}
