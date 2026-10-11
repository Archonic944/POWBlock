// Test suite. Runs real headless Chromium for both the client and the verifier.
// Client pages run with JavaScript disabled; only the harness uses JavaScript.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { deriveParams } from '../src/params.js';
import { createPowServer } from '../src/server.js';
import { BrowserVerifier } from '../src/verifier.js';
import { readAll } from './lib.js';

let browser, verifier;
before(async () => {
  browser = await chromium.launch();
  verifier = await new BrowserVerifier().start();
});
after(async () => {
  await browser.close();
  await verifier.stop();
});

async function startServer(opts = {}) {
  const events = [];
  const server = createPowServer({ verifier, secret: 'test-secret', log: (...a) => events.push(a), ...opts });
  await new Promise(r => server.listen(0, r));
  return { server, events, base: `http://localhost:${server.address().port}` };
}

// Loads the site in a noscript browser and waits for the welcome page.
async function solveAsNoscriptClient(base, timeoutMs = 60_000) {
  const ctx = await browser.newContext({ javaScriptEnabled: false });
  const page = await ctx.newPage();
  const t0 = Date.now();
  await page.goto(base + '/');
  let title = '';
  while (Date.now() - t0 < timeoutMs) {
    title = await page.title().catch(() => '');
    if (title === 'Welcome') break;
    await page.waitForTimeout(100);
  }
  return { title, ms: Date.now() - t0, ctx, page };
}

test('single-candidate verification matches the full page render', async () => {
  const page = await browser.newPage();
  const p = deriveParams('test-secret', 'verify-match');
  const r = await readAll(page, p);
  await page.close();
  const hits = r.cands.filter(c => c.w === p.target);
  const misses = r.cands.filter(c => c.w !== p.target).slice(0, 20);
  assert.ok(hits.length > 0, 'expected at least one hit');
  for (const c of hits) assert.equal((await verifier.check(p, c.n)).ok, true, `hit ${c.n} should verify`);
  for (const c of misses) {
    const v = await verifier.check(p, c.n);
    assert.equal(v.ok, false, `miss ${c.n} should not verify`);
    assert.equal(v.w, c.w, `candidate ${c.n} readout should match the full render`);
  }
});

test('results are deterministic across page loads', async () => {
  const p = deriveParams('test-secret', 'determinism', { candidates: 200 });
  const a = await readAll(await browser.newPage(), p);
  const b = await readAll(await browser.newPage(), p);
  assert.deepEqual(a.cands.map(c => c.w), b.cands.map(c => c.w));
});

test('hit counts follow the configured expectation', async () => {
  const counts = [];
  for (let i = 0; i < 8; i++) {
    const page = await browser.newPage();
    const p = deriveParams('test-secret', `stats-${i}`);
    const r = await readAll(page, p);
    counts.push(r.cands.filter(c => c.w === p.target).length);
    // Chains should almost never merge into the same state.
    const distinct = new Set(r.cands.map(c => c.widths.at(-1))).size;
    assert.ok(distinct > 0.95 * p.candidates, `only ${distinct} distinct final states`);
    await page.close();
  }
  const mean = counts.reduce((a, b) => a + b, 0) / counts.length;
  console.log('hits per challenge:', counts.join(' '), 'mean', mean.toFixed(1));
  assert.ok(mean > 8 && mean < 18, `mean hits ${mean} far from 13`);
});

test('noscript client passes end to end', async () => {
  const { server, events, base } = await startServer();
  try {
    let passed = null;
    for (let attempt = 0; attempt < 3 && !passed; attempt++) {
      const r = await solveAsNoscriptClient(base);
      if (r.title === 'Welcome') passed = r;
      // Reloading should keep the pass cookie and skip the challenge.
      if (passed) {
        await r.page.goto(base + '/');
        assert.equal(await r.page.title(), 'Welcome');
      }
      await r.ctx.close();
    }
    assert.ok(passed, 'client never reached the welcome page');
    const claims = events.filter(e => e[0] === 'claim');
    console.log(`passed in ${passed.ms} ms with ${claims.length} verified claims, ` +
      `verify ms each ~${Math.round(claims.reduce((a, e) => a + e[3].ms, 0) / claims.length)}`);
  } finally {
    server.close();
  }
});

test('a large challenge still passes with a short meta refresh delay', async () => {
  const { server, base } = await startServer({ config: { candidates: 2400 }, refreshDelaySec: 1 });
  try {
    const r = await solveAsNoscriptClient(base);
    await r.ctx.close();
    console.log(`2400 candidates passed in ${r.ms} ms`);
    assert.equal(r.title, 'Welcome');
  } finally {
    server.close();
  }
});

// Helpers for protocol tests that act as a scripted attacker.
async function fetchChallenge(base) {
  const res = await fetch(base + '/', { redirect: 'manual' });
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const nonce = cookie.split('=')[1];
  await res.text();
  return { nonce, cookie };
}
const claim = (base, nonce, n, cookie) => fetch(`${base}/pow/${nonce}/${n}.gif`, { headers: cookie ? { cookie } : {} }).then(r => r.arrayBuffer());
const cont = (base, nonce, cookie) => fetch(`${base}/continue?c=${nonce}`, { headers: { cookie }, redirect: 'manual' });
const settle = () => new Promise(r => setTimeout(r, 1500));

test('forged claims do not pass, and failures lock the challenge', async () => {
  const { server, base } = await startServer({ continueWaitMs: 200 });
  try {
    const { nonce, cookie } = await fetchChallenge(base);
    const p = deriveParams('test-secret', nonce);
    const page = await browser.newPage();
    const r = await readAll(page, p);
    await page.close();
    const misses = r.cands.filter(c => c.w !== p.target).map(c => c.n);
    const hits = r.cands.filter(c => c.w === p.target).map(c => c.n);
    for (const n of misses.slice(0, 2)) await claim(base, nonce, n, cookie);
    await settle();
    // Even genuine hits are ignored once the challenge is locked.
    for (const n of hits) await claim(base, nonce, n, cookie);
    await settle();
    const res = await cont(base, nonce, cookie);
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('set-cookie'), null, 'locked challenge must not grant a pass');
  } finally {
    server.close();
  }
});

// Fetches challenges until one has enough hits to pass (about 95% do), and solves it
// in the harness so the test can replay the claims however it likes.
async function solvableChallenge(base) {
  for (;;) {
    const ch = await fetchChallenge(base);
    const p = deriveParams('test-secret', ch.nonce);
    const page = await browser.newPage();
    const r = await readAll(page, p);
    await page.close();
    const hits = r.cands.filter(c => c.w === p.target).map(c => c.n);
    if (hits.length >= p.required) return { ...ch, hits };
  }
}

test('claims need the challenge cookie, and a pass is single use', async () => {
  const { server, base } = await startServer({ continueWaitMs: 200 });
  try {
    const a = await solvableChallenge(base);
    for (const n of a.hits) await claim(base, a.nonce, n, null);  // no cookie: ignored
    await settle();
    let res = await cont(base, a.nonce, a.cookie);
    assert.equal(res.headers.get('set-cookie'), null, 'cookieless claims must not count');

    const b = await solvableChallenge(base);
    for (const n of b.hits) await claim(base, b.nonce, n, b.cookie);
    await settle();
    res = await cont(base, b.nonce, b.cookie);
    assert.match(res.headers.get('set-cookie') ?? '', /pow_pass=/, 'valid hits should pass');
    res = await cont(base, b.nonce, b.cookie);
    assert.equal(res.headers.get('set-cookie'), null, 'a solved nonce must not pass twice');
  } finally {
    server.close();
  }
});
