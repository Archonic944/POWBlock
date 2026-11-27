// Solves pool puzzles ahead of time, one worker per core, and appends their answers to
// a pool file (src/gate/pool.js): puzzle i has the nonce poolNonce(secret, i), and
// its answer is the i-th fixed-size record. Pages are not stored; the server builds
// them from the nonce in a few milliseconds. Rerunning with a larger count extends the
// file. The file is as sensitive as the secret: it holds every answer.
// Usage: POW_SECRET=<hex> node tools/generate-pool.mjs <count> <pool file> [workers]
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

if (isMainThread) {
  const [count, file, workers = os.availableParallelism()] = process.argv.slice(2);
  if (!process.env.POW_SECRET || !count || !file) throw new Error('usage: POW_SECRET=<hex> node tools/generate-pool.mjs <count> <pool file> [workers]');
  // Build the native evaluator once before the workers start, so they do not race to.
  const { nativeBinary } = await import('../src/pow/native.js');
  const { DEFAULTS, ANSWER_BYTES_PER_PLANTED } = await import('../src/pow/puzzle.js');
  if (!nativeBinary()) throw new Error('the native evaluator is needed; install a C compiler');
  const size = DEFAULTS.plantedCount * ANSWER_BYTES_PER_PLANTED, total = Number(count);
  const have = fs.existsSync(file) ? fs.statSync(file).size : 0;
  if (have % size) throw new Error(`${file} ends in a partial record; truncate it to a multiple of ${size} bytes`);
  const first = have / size;
  console.log(`${first} of ${total} answers already exist; solving ${Math.max(0, total - first)}`);
  if (have === 0) fs.writeFileSync(file, '', { mode: 0o600 });
  // Answers arrive out of order; each is appended once all before it are written.
  const ready = new Map();
  let written = first, next = first;
  const t0 = performance.now();
  const flush = () => {
    const chunk = [];
    while (ready.has(written)) { chunk.push(ready.get(written)); ready.delete(written++); }
    if (chunk.length) fs.appendFileSync(file, Buffer.concat(chunk));
  };
  const report = () => {
    const s = (performance.now() - t0) / 1000, rate = (written - first) / s;
    console.log(`${written}/${total} in ${(s / 60).toFixed(1)} min, about ${((total - written) / rate / 60).toFixed(1)} min left`);
  };
  await Promise.all(Array.from({ length: Math.min(Number(workers), Math.max(0, total - first)) }, () => new Promise((resolve, reject) => {
    const w = new Worker(fileURLToPath(import.meta.url), { workerData: { secret: process.env.POW_SECRET } });
    const feed = () => w.postMessage(next < total ? next++ : null);
    w.on('message', ({ index, answer }) => {
      ready.set(index, Buffer.from(answer));
      const before = written;
      flush();
      if (Math.floor(written / 1000) > Math.floor(before / 1000) || written === total) report();
      feed();
    });
    w.on('error', reject); w.on('exit', resolve);
    feed();
  })));
} else {
  const { createPow } = await import('../src/pow/index.js');
  const { poolNonce } = await import('../src/gate/pool.js');
  const secret = Buffer.from(workerData.secret, 'hex'), pow = createPow({ secret });
  parentPort.on('message', index => {
    if (index === null) return process.exit(0);
    parentPort.postMessage({ index, answer: pow.solve(poolNonce(secret, index)) });
  });
}
