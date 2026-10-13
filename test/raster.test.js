// Raster puzzle tests. Chromium is the client (JavaScript disabled on the page); the
// harness uses JavaScript only to read layout results.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
// CHROME_CHANNEL=chrome tests the installed Google Chrome, CHROME_PATH a given binary;
// otherwise Playwright's bundled Chromium is used.
const launchOptions = () => process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : process.env.CHROME_CHANNEL ? { channel: process.env.CHROME_CHANNEL } : {};
import { deriveParams, candidateSvg, renderPage, beacons, hits, evaluateCandidate, poolEntry, restoreParams } from '../src/raster/puzzle.js';
import { evaluateCandidate as evaluateJs, finalImage, shapeAlpha, reductionLevels, reduce, mixAlpha, rightmost } from '../src/raster/model.js';
import { nativeBinary } from '../src/raster/native.js';
import { createPowServer, puzzles } from '../src/server.js';

const SECRET = 'raster-test';
let browser;
before(async () => { browser = await chromium.launch(launchOptions()); console.log(`browser ${browser.version()} on ${process.platform}-${process.arch}`); });
after(async () => { await browser.close(); });

test('native evaluator agrees with the JavaScript model', () => {
  assert.ok(nativeBinary(), 'a C compiler is needed for the native evaluator');
  for (let i = 0; i < 2; i++) {
    const p = deriveParams(SECRET, `n${i}`), q = deriveParams(SECRET, `n${i}`, { useJs: true });
    assert.deepEqual(p.planted, q.planted);
    p.cands.forEach((c, k) => {
      assert.deepEqual(evaluateCandidate(p, c).heights, evaluateJs(q, q.cands[k]).heights);
    });
  }
});

test('the digest makes every interior pixel count', () => {
  // A bot that skips a pixel's chain must guess its value. Change one value of V at a
  // pixel far from where the readout looks (bottom left, under every paragraph) and the
  // digest, hence the whole shape, changes for nearly every candidate.
  const p = deriveParams(SECRET, 'd0', { useJs: true }), S = p.size, I = S - p.frame, levels = reductionLevels(S, p.frame);
  let changed = 0, rowsChanged = 0;
  for (const cand of p.cands.slice(0, 8)) {
    const { V, digest, alpha } = finalImage(p, cand);
    const W = new Uint8Array(V), i = ((I - 1) * S) * 4;
    W[i] = W[i] < 255 ? W[i] + 1 : W[i] - 1;
    const d2 = reduce(W, S, levels).digest;
    if (d2.join() !== digest.join()) {
      changed++;
      const a = rightmost(alpha, S, p.frame), b = rightmost(mixAlpha(W, S, d2, p.mixMatrix, p.select), S, p.frame);
      for (let y = 1; y < 20; y++) if (a[y] !== b[y]) rowsChanged++;
    }
  }
  assert.ok(changed >= 7, `digest changed for ${changed} of 8 candidates`);
  assert.ok(rowsChanged >= changed * 10, `the top rows' shape changed in ${rowsChanged} rows`);
});

test('model matches Chromium: every pixel at 128 px and every paragraph height at full size', async () => {
  const page = await browser.newPage();
  for (let i = 0; i < 2; i++) {
    const p = deriveParams(SECRET, `m${i}`);
    const T = 128, cand = p.cands[0];
    const got = await page.evaluate(async ({ src, T }) => { const img = new Image(); img.src = src; await img.decode(); await new Promise(r => setTimeout(r, 200)); const cv = document.createElement('canvas'); cv.width = cv.height = T; const ctx = cv.getContext('2d', { willReadFrequently: true }); ctx.drawImage(img, 0, 0); return [...ctx.getImageData(0, 0, T, T).data]; },
      { src: 'data:image/svg+xml;base64,' + Buffer.from(candidateSvg({ ...p, size: T }, cand)).toString('base64'), T });
    const { alpha } = finalImage(p, cand, T);
    for (let k = 0; k < T * T; k++) assert.equal(got[k * 4 + 3], shapeAlpha(alpha, T, k, p.frame), `pixel ${k} of nonce m${i}`);
    await page.setContent(renderPage(p));
    await page.waitForTimeout(1500);
    const blink = await page.evaluate(() => [...document.querySelectorAll('r-k')].map(k => [...k.querySelectorAll('r-p')].map(q => q.getBoundingClientRect().height)));
    p.cands.forEach((c, n) => assert.deepEqual(blink[n], evaluateCandidate(p, c).heights, `heights of candidate ${n + 1} of nonce m${i}`));
    // The beacons Chromium would fire are exactly the planted candidates' (plus chance hits).
    const fired = await page.evaluate(() => [...document.querySelectorAll('r-k')].map(k => [...k.querySelectorAll('r-x')].map(x => getComputedStyle(x).backgroundImage !== 'none')));
    p.cands.forEach((_, n) => assert.deepEqual(fired[n], beacons(p, n + 1), `beacons of candidate ${n + 1} of nonce m${i}`));
    for (const n of p.planted) assert.ok(hits(p, n));
  }
  await page.close();
});

test('no beacon fires on a layout made before the shape image loads', async () => {
  const page = await browser.newPage();
  for (let i = 0; i < 2; i++) {
    const p = deriveParams(SECRET, `u${i}`);
    const html = renderPage(p, { beaconPrefix: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=#' });
    const read = () => page.evaluate(() => ({
      probes: [...document.querySelectorAll('r-g')].map(g => g.getBoundingClientRect().height),
      fired: [...document.querySelectorAll('r-x')].filter(x => getComputedStyle(x).backgroundImage !== 'none').length,
    }));
    // Without its shape the float is the plain box the browser lays out before the image loads.
    await page.setContent(html.replace('</style>', 'r-f{shape-outside:none!important}</style>'));
    const unloaded = await read();
    assert.deepEqual(unloaded.probes, Array(p.candidates).fill(p.size + 1));
    assert.equal(unloaded.fired, 0, `beacons fired before the shape loaded (nonce u${i})`);
    await page.setContent(html);
    await page.waitForTimeout(1500);
    assert.deepEqual((await read()).probes, Array(p.candidates).fill(1));
  }
  await page.close();
});

async function startServer(opts = {}) {
  const events = [];
  const server = createPowServer({ puzzle: puzzles.raster, secret: SECRET, log: (...a) => events.push(a), ...opts });
  await new Promise(r => server.listen(0, r));
  return { server, events, base: `http://localhost:${server.address().port}` };
}

for (const dpr of [1, 2, 1.25]) test(`noscript client passes the raster challenge at device pixel ratio ${dpr}`, async () => {
  const { server, events, base } = await startServer({ config: { candidates: 12, plantedCount: 2 } });
  try {
    const ctx = await browser.newContext({ javaScriptEnabled: false, deviceScaleFactor: dpr });
    const page = await ctx.newPage();
    const t0 = Date.now();
    await page.goto(base + '/');
    let title = '';
    while (Date.now() - t0 < 60_000) { title = await page.title().catch(() => ''); if (title === 'Welcome') break; await page.waitForTimeout(100); }
    assert.equal(title, 'Welcome');
    assert.equal(events.filter(e => e[0] === 'issued').length, 1, 'passed on the first challenge');
    console.log(`passed in ${Date.now() - t0} ms`);
    await ctx.close();
  } finally {
    server.close();
  }
});

// Scripted client for claim semantics.
async function fetchChallenge(base) {
  const res = await fetch(base + '/', { redirect: 'manual' });
  const cookie = res.headers.get('set-cookie').split(';')[0];
  await res.text();
  const nonce = cookie.split('=')[1];
  return { nonce, cookie, params: deriveParams(SECRET, nonce) };
}
const beacon = (base, nonce, n, j, cookie) => fetch(`${base}/pow/${nonce}/${n}-${j}.gif`, { headers: { cookie } }).then(r => r.arrayBuffer());
const cont = (base, nonce, cookie) => fetch(`${base}/continue?c=${nonce}`, { headers: { cookie }, redirect: 'manual' });
const passed = res => /pow_pass=/.test(res.headers.get('set-cookie') ?? '');

test('a claim needs every beacon of a candidate, and a false complete claim locks', async () => {
  const { server, base } = await startServer({ continueGraceMs: 50 });
  try {
    const a = await fetchChallenge(base);
    const J = a.params.paragraphs.length;
    // All but one beacon of every planted candidate: no claim completes.
    for (const n of a.params.planted) for (let j = 0; j < J - 1; j++) await beacon(base, a.nonce, n, j, a.cookie);
    assert.equal(passed(await cont(base, a.nonce, a.cookie)), false, 'partial beacons must not count');

    const b = await fetchChallenge(base);
    for (const n of b.params.planted) for (let j = 0; j < J; j++) await beacon(base, b.nonce, n, j, b.cookie);
    assert.equal(passed(await cont(base, b.nonce, b.cookie)), true, 'all beacons of all planted candidates pass');

    const c = await fetchChallenge(base);
    const unplanted = Array.from({ length: c.params.candidates }, (_, i) => i + 1).find(n => !c.params.planted.includes(n) && !hits(c.params, n));
    for (let j = 0; j < J; j++) await beacon(base, c.nonce, unplanted, j, c.cookie);
    for (const n of c.params.planted) for (let j = 0; j < J; j++) await beacon(base, c.nonce, n, j, c.cookie);
    assert.equal(passed(await cont(base, c.nonce, c.cookie)), false, 'a complete false claim locks the challenge');
  } finally {
    server.close();
  }
});

test('a pooled puzzle restores exactly, and the server serves each entry once', async () => {
  const entries = ['pool1', 'pool2'].map(nonce => JSON.parse(JSON.stringify(poolEntry(deriveParams(SECRET, nonce)))));
  const p = deriveParams(SECRET, 'pool1'), q = restoreParams(SECRET, entries[0]);
  assert.equal(renderPage(q), renderPage(p));
  for (let n = 1; n <= p.candidates; n++) assert.deepEqual(beacons(q, n), beacons(p, n));
  const { server, base } = await startServer({ continueGraceMs: 50, pool: entries });
  try {
    const a = await fetchChallenge(base), b = await fetchChallenge(base), c = await fetchChallenge(base);
    assert.deepEqual([a.nonce, b.nonce], ['pool1', 'pool2']);
    assert.ok(!['pool1', 'pool2'].includes(c.nonce), 'an empty pool falls back to generating');
    for (const n of b.params.planted) for (let j = 0; j < b.params.paragraphs.length; j++) await beacon(base, b.nonce, n, j, b.cookie);
    assert.equal(passed(await cont(base, b.nonce, b.cookie)), true, 'a pooled puzzle can be passed');
  } finally {
    server.close();
  }
});
