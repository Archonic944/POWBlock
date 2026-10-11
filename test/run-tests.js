// Test suite. Uses real headless Chromium for the client. Client pages run with
// JavaScript disabled; only the test harness uses JavaScript.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { deriveParams } from '../src/params.js';
import { evaluate } from '../src/model.js';
import { renderPage } from '../src/render.js';
import { createPowServer } from '../src/server.js';
import { readAll } from './lib.js';

const SECRET = 'test-secret';
let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser.close(); });

test('generation is deterministic and every planted candidate hits in the model', () => {
  const a = deriveParams(SECRET, 'same');
  const b = deriveParams(SECRET, 'same');
  assert.equal(renderPage(a), renderPage(b));
  for (let i = 0; i < 300; i++) {
    const p = deriveParams(SECRET, `gen-${i}`);
    assert.equal(new Set(p.planted).size, p.plantedCount);
    for (const n of p.planted) assert.equal(evaluate(p, n, p.offsets[n]).w, 0);
  }
});

test('model matches Chromium exactly on every step of every chain', async () => {
  let chains = 0;
  for (let i = 0; i < 4; i++) {
    const p = deriveParams(SECRET, `model-${i}`);
    const page = await browser.newPage();
    const r = await readAll(page, p);
    await page.close();
    for (const c of r.cands) {
      const m = evaluate(p, c.n, p.offsets[c.n], { trace: true });
      assert.equal(m.w, c.w, `readout of chain ${c.n} in challenge ${i}`);
      assert.deepEqual(m.widths, c.widths, `step widths of chain ${c.n} in challenge ${i}`);
      assert.deepEqual(m.outs, c.outs, `flex outputs of chain ${c.n} in challenge ${i}`);
      chains++;
    }
  }
  console.log(`${chains} chains, every step exact`);
});

test('planted candidates fire in Chromium across many challenges', async () => {
  const page = await browser.newPage();
  let total = 0;
  for (let i = 0; i < 100; i++) {
    const p = deriveParams(SECRET, `planted-${i}`);
    const r = await readAll(page, p, { indices: p.planted });
    for (const c of r.cands) assert.equal(c.w, 0, `planted ${c.n} of challenge ${i} did not hit`);
    total += r.cands.length;
  }
  await page.close();
  console.log(`${total} planted candidates, all hit`);
});

async function startServer(opts = {}) {
  const events = [];
  const server = createPowServer({ secret: SECRET, log: (...a) => events.push(a), ...opts });
  await new Promise(r => server.listen(0, r));
  return { server, events, base: `http://localhost:${server.address().port}` };
}

async function solveAsNoscriptClient(base, timeoutMs = 60_000) {
  const ctx = await browser.newContext({ javaScriptEnabled: false });
  const page = await ctx.newPage();
  const t0 = Date.now();
  await page.goto(base + '/');
  let title = '';
  while (Date.now() - t0 < timeoutMs) {
    title = await page.title().catch(() => '');
    if (title === 'Welcome') break;
    await page.waitForTimeout(50);
  }
  return { title, ms: Date.now() - t0, ctx, page };
}

test('noscript clients pass on the first challenge every time', async () => {
  const { server, events, base } = await startServer();
  try {
    const times = [];
    for (let i = 0; i < 5; i++) {
      const r = await solveAsNoscriptClient(base);
      assert.equal(r.title, 'Welcome');
      times.push(r.ms);
      // The pass cookie skips the challenge on the next visit.
      await r.page.goto(base + '/');
      assert.equal(await r.page.title(), 'Welcome');
      await r.ctx.close();
    }
    const issued = events.filter(e => e[0] === 'issued').length;
    assert.equal(issued, 5, 'a client needed a second challenge');
    console.log(`passed in ${times.join(', ')} ms, no retries`);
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

// Protocol tests act as a scripted client that already knows the answers.
async function fetchChallenge(base) {
  const res = await fetch(base + '/', { redirect: 'manual' });
  const cookie = res.headers.get('set-cookie').split(';')[0];
  await res.text();
  const nonce = cookie.split('=')[1];
  return { nonce, cookie, params: deriveParams(SECRET, nonce) };
}
const claim = (base, nonce, n, cookie) =>
  fetch(`${base}/pow/${nonce}/${n}.gif`, { headers: cookie ? { cookie } : {} }).then(r => r.arrayBuffer());
const cont = (base, nonce, cookie) => fetch(`${base}/continue?c=${nonce}`, { headers: { cookie }, redirect: 'manual' });
const passed = res => /pow_pass=/.test(res.headers.get('set-cookie') ?? '');

test('claiming every candidate does not pass', async () => {
  const { server, base } = await startServer({ continueGraceMs: 50 });
  try {
    const { nonce, cookie, params } = await fetchChallenge(base);
    for (let n = 1; n <= params.candidates; n++) await claim(base, nonce, n, cookie);
    assert.equal(passed(await cont(base, nonce, cookie)), false);
  } finally {
    server.close();
  }
});

test('one false claim locks the challenge', async () => {
  const { server, base } = await startServer({ continueGraceMs: 50 });
  try {
    const a = await fetchChallenge(base);
    const wrong = Array.from({ length: a.params.candidates }, (_, i) => i + 1)
      .find(n => evaluate(a.params, n, a.params.offsets[n]).w !== 0);
    await claim(base, a.nonce, wrong, a.cookie);
    for (const n of a.params.planted) await claim(base, a.nonce, n, a.cookie);
    assert.equal(passed(await cont(base, a.nonce, a.cookie)), false);
  } finally {
    server.close();
  }
});

test('a true claim for an unplanted candidate is accepted silently', async () => {
  const { server, base } = await startServer({ continueGraceMs: 50 });
  try {
    // Find a challenge with a chance hit, which happens with probability about N/P.
    for (;;) {
      const a = await fetchChallenge(base);
      const p = a.params;
      const chance = Array.from({ length: p.candidates }, (_, i) => i + 1)
        .find(n => !p.planted.includes(n) && evaluate(p, n, p.offsets[n]).w === 0);
      if (!chance) continue;
      await claim(base, a.nonce, chance, a.cookie);
      for (const n of p.planted) await claim(base, a.nonce, n, a.cookie);
      assert.equal(passed(await cont(base, a.nonce, a.cookie)), true);
      break;
    }
  } finally {
    server.close();
  }
});

test('claims need the challenge cookie, and a pass is single use', async () => {
  const { server, base } = await startServer({ continueGraceMs: 50 });
  try {
    const a = await fetchChallenge(base);
    for (const n of a.params.planted) await claim(base, a.nonce, n, null);
    assert.equal(passed(await cont(base, a.nonce, a.cookie)), false, 'cookieless claims must not count');

    const b = await fetchChallenge(base);
    for (const n of b.params.planted.slice(0, -1)) await claim(base, b.nonce, n, b.cookie);
    assert.equal(passed(await cont(base, b.nonce, b.cookie)), false, 'all planted hits are required');

    const c = await fetchChallenge(base);
    for (const n of c.params.planted) await claim(base, c.nonce, n, c.cookie);
    assert.equal(passed(await cont(base, c.nonce, c.cookie)), true, 'all planted hits should pass');
    assert.equal(passed(await cont(base, c.nonce, c.cookie)), false, 'a solved nonce must not pass twice');
  } finally {
    server.close();
  }
});
