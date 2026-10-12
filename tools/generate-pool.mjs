// Generates a pool of puzzles in parallel, one worker per core, as JSON lines (one pool
// entry per line, see poolEntry in src/raster/puzzle.js). Serve it with
//   POW_SECRET=<hex> POW_POOL=<file> node src/server.js
// The pool is as sensitive as the secret: whoever holds it knows every answer, and the
// server serves each entry once.
// Usage: POW_SECRET=<hex> node tools/generate-pool.mjs <count> <out file> [workers]
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

if (isMainThread) {
  const [count, out, workers = os.availableParallelism()] = process.argv.slice(2);
  if (!process.env.POW_SECRET || !count || !out) throw new Error('usage: POW_SECRET=<hex> node tools/generate-pool.mjs <count> <out file> [workers]');
  // Build the native evaluator once before the workers start, so they do not race to.
  const { nativeBinary } = await import('../src/raster/native.js');
  nativeBinary();
  const total = Number(count), stream = fs.createWriteStream(out);
  let done = 0, next = 0;
  const t0 = performance.now();
  await Promise.all(Array.from({ length: Math.min(Number(workers), total) }, () => new Promise((resolve, reject) => {
    const w = new Worker(fileURLToPath(import.meta.url), { workerData: { secret: process.env.POW_SECRET } });
    const feed = () => { if (next < total) { next++; w.postMessage(crypto.randomBytes(9).toString('base64url')); } else w.postMessage(null); };
    w.on('message', line => {
      stream.write(line + '\n');
      if (++done % 1000 === 0 || done === total) process.stderr.write(`${done}/${total} in ${((performance.now() - t0) / 1000).toFixed(0)} s\n`);
      feed();
    });
    w.on('error', reject); w.on('exit', resolve);
    feed();
  })));
  await new Promise(r => stream.end(r));
  const s = (performance.now() - t0) / 1000;
  console.log(`${total} puzzles in ${s.toFixed(1)} s (${(1000 * s / total).toFixed(1)} ms each across ${Math.min(Number(workers), total)} workers)`);
} else {
  const { deriveParams, poolEntry } = await import('../src/raster/puzzle.js');
  const secret = Buffer.from(workerData.secret, 'hex');
  parentPort.on('message', nonce => {
    if (nonce === null) return process.exit(0);
    parentPort.postMessage(JSON.stringify(poolEntry(deriveParams(secret, nonce))));
  });
}
