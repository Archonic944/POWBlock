// Runs the native evaluator (eval.c) when a C compiler is available; otherwise the
// JavaScript model is used. The binary is built once into the OS temp directory.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { reductionLevels } from './model.js';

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
  const ints = [p.size, p.frame, p.matrices.length, p.paragraphWidth, p.linesPerParagraph, p.paragraphs.length];
  for (const ws of p.paragraphs) ints.push(ws.length, ...ws);
  for (const m of [...p.matrices, p.mixMatrix]) { for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) ints.push(Math.round(m[i * 5 + j] * 2)); for (let i = 0; i < 3; i++) ints.push(Math.floor(m[i * 5 + 4] * 255)); }
  ints.push(p.select.r.length, ...p.select.r, p.select.g.length, ...p.select.g);
  const levels = reductionLevels(p.size, p.frame);
  ints.push(levels.length);
  for (const { region, shifts } of levels) ints.push(...region, shifts.length, ...shifts.flat());
  for (const cand of cands) {
    const cp = cand.colorPat, fp = cand.fieldPat;
    ints.push(cp.w, cp.h, cp.dx, cp.dy, cp.bg[2], cp.rects.length); for (const q of cp.rects) ints.push(q.x, q.y, q.w, q.h, q.c[2]);
    ints.push(fp.w, fp.h, fp.dx, fp.dy, fp.bg[0], fp.bg[1], fp.rects.length); for (const q of fp.rects) ints.push(q.x, q.y, q.w, q.h, q.c[0], q.c[1]);
  }
  return ints.join(' ') + '\n';
}

// One process evaluates a whole batch of candidates. Returns each candidate's paragraph
// heights, or null without a compiler.
export function nativeBatch(p, cands) {
  const bin = nativeBinary(); if (!bin) return null;
  if (!cands.length) return [];
  const lines = execFileSync(bin, { input: nativeInput(p, cands), encoding: 'utf8', maxBuffer: 1 << 24 }).trim().split('\n');
  if (lines.length !== cands.length) throw new Error('native evaluator returned ' + lines.length + ' results for ' + cands.length + ' candidates');
  return lines.map(line => line.trim().split(' ').map(Number));
}
