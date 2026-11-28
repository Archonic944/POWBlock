// End-to-end check of the Cloudflare Worker (src/worker.js) under `wrangler dev`: a
// small pool in a local R2 bucket, then a JavaScript-free browser that has to pass.
// Also checks that reloading keeps the puzzle, a pass leads to the results page, a
// solve survives the gate object being evicted, and a complete decoy claim blocks.
// Nothing touches your Cloudflare account.
// Usage: node test/worker-smoke.mjs   (CHROME_PATH or CHROME_CHANNEL as in raster.test.js)
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { deriveParams, answerBytes, hits, PLACEHOLDER_LOAD } from '../src/pow/puzzle.js';
import { poolNonce } from '../src/gate/pool.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'powblock-worker-')), port = 8700 + Math.floor(Math.random() * 200);
const secret = crypto.randomBytes(16), hex = secret.toString('hex'), base = `http://localhost:${port}`;
const step = text => console.log(`- ${text}`);

step('writing a 20-puzzle pool to a local R2 bucket');
const poolFile = path.join(dir, 'answers.bin');
fs.writeFileSync(poolFile, Buffer.concat(Array.from({ length: 20 }, (_, i) => Buffer.from(answerBytes(deriveParams(secret, poolNonce(secret, i)))))));
execFileSync('npx', ['wrangler', 'r2', 'object', 'put', 'powblock-pool/answers.bin', '--file', poolFile, '--local', '--persist-to', dir], { stdio: 'ignore' });

step('starting wrangler dev');
const dev = spawn('npx', ['wrangler', 'dev', '--port', String(port), '--persist-to', dir, '--var', `POW_SECRET:${hex}`], { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
let log = '';
dev.stdout.on('data', d => { log += d; }); dev.stderr.on('data', d => { log += d; });
const stop = () => { try { process.kill(-dev.pid); } catch {} };
process.on('exit', stop);
for (let i = 0; !log.includes('Ready on'); i++) { if (i > 120) throw new Error('wrangler dev did not start:\n' + log); await new Promise(r => setTimeout(r, 500)); }

const launchOptions = process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : process.env.CHROME_CHANNEL ? { channel: process.env.CHROME_CHANNEL } : {};
const browser = await chromium.launch(launchOptions);
try {
  step('a noscript browser passes');
  const ctx = await browser.newContext({ javaScriptEnabled: false });
  const page = await ctx.newPage(), t0 = Date.now();
  // The page refreshes as soon as it loads, so its nonce comes from its hold request.
  const held = page.waitForRequest(/\/wait\.gif$/);
  await page.goto(base + '/', { waitUntil: 'commit' });
  const first = (await held).url().match(/\/pow\/([\w-]+)\/[0-9a-f]{8}\/wait\.gif$/)[1];
  let title = '';
  while (Date.now() - t0 < 60_000) { title = await page.title().catch(() => ''); if (title === 'Welcome') break; await page.waitForTimeout(100); }
  assert.equal(title, 'Welcome', 'passed');
  assert.ok(await page.locator('details.candidate').count() > 0, 'the results page shows the puzzle');
  console.log(`  passed in ${Date.now() - t0} ms`);
  if (process.env.SHOW_LOG) console.log(log.split('\n').filter(l => /GET|POST/.test(l)).join('\n'));
  const stage = await page.request.get(`${base}/result/${deriveParams(secret, first).planted[0]}/stage/1.svg`);
  assert.equal(stage.status(), 200, 'stage images load after a pass');
  await ctx.close();

  step('a solve survives the gate object being evicted (wrangler dev evicts it after about 10 s idle)');
  const html = await (await fetch(base + '/')).text(), nonce = html.match(/continue\?c=([\w-]+)/)[1];
  for (const n of deriveParams(secret, nonce).planted) for (let j = 0; j < 4; j++) await (await fetch(`${base}/pow/${nonce}/${PLACEHOLDER_LOAD}/${n}-${j}.gif`)).arrayBuffer();
  await new Promise(r => setTimeout(r, 15_000));
  const passed = await fetch(`${base}/continue?c=${nonce}`, { redirect: 'manual' });
  assert.ok(passed.headers.getSetCookie().some(c => /^pow_pass=[^;]/.test(c)), 'passes after the idle wait');
  await fetch(base + '/reset');

  step('reloading keeps the puzzle; a complete decoy claim blocks');
  const nonceOf = async () => (await (await fetch(base + '/')).text()).match(/continue\?c=([\w-]+)/)[1];
  const a = await nonceOf();
  assert.equal(await nonceOf(), a, 'same puzzle on reload');
  const p = deriveParams(secret, a), decoy = Array.from({ length: p.candidates }, (_, i) => i + 1).find(n => !p.planted.includes(n) && !hits(p, n));
  for (let j = 0; j < 4; j++) await (await fetch(`${base}/pow/${a}/${PLACEHOLDER_LOAD}/${decoy}-${j}.gif`)).arrayBuffer();
  assert.equal((await fetch(base + '/')).status, 403, 'blocked');
  console.log('worker smoke test passed');
} finally {
  await browser.close();
  stop();
  fs.rmSync(dir, { recursive: true, force: true });
}
