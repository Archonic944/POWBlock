// The page runs without JavaScript; browser-side scripts only inspect test results.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { deriveParams, candidateSvg, renderPage, beacons, hits, evaluateCandidate, poolEntry, restoreParams } from '../src/raster/puzzle.js';
import { evaluateCandidate as evaluateJs, finalImage, finalColors, compute, stageSizes, READOUT_PARTS } from '../src/raster/model.js';
import { nativeBinary, nativeColors } from '../src/raster/native.js';
import { STAGE_BOX } from '../src/raster/results.js';
import { createPowServer, puzzles } from '../src/server.js';

const SECRET = 'raster-test';
const launchOptions = () => process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : process.env.CHROME_CHANNEL ? { channel: process.env.CHROME_CHANNEL } : {};
let browser;
async function getBrowser() {
  if (!browser) { browser = await chromium.launch(launchOptions()); console.log(`browser ${browser.version()} on ${process.platform}-${process.arch}`); }
  return browser;
}
after(async () => { await browser?.close(); });

const imageUrl = svg => 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
const readSvg = (page, svg, W, H = W) => page.evaluate(async ({ src, W, H }) => {
  const image = new Image(); image.src = src; await image.decode();
  const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true }); ctx.drawImage(image, 0, 0);
  return [...ctx.getImageData(0, 0, W, H).data];
}, { src: imageUrl(svg), W, H });

async function startServer(opts = {}) {
  const events = [];
  const server = createPowServer({ puzzle: puzzles.raster, secret: SECRET, log: (...a) => events.push(a), ...opts });
  await new Promise(r => server.listen(0, r));
  return { server, events, base: `http://localhost:${server.address().port}` };
}
async function fetchChallenge(base, { config = {} } = {}) {
  const res = await fetch(base + '/', { redirect: 'manual' });
  const cookie = res.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  const html = await res.text();
  const nonce = cookie.match(/pow_c=([^;]+)/)[1];
  return { nonce, cookie, html, params: deriveParams(SECRET, nonce, config) };
}
const beacon = (base, nonce, n, j, cookie) => fetch(`${base}/pow/${nonce}/${n}-${j}.gif`, { headers: { cookie } }).then(r => r.arrayBuffer());
const cont = (base, nonce, cookie) => fetch(`${base}/continue?c=${nonce}`, { headers: { cookie }, redirect: 'manual' });
const passed = res => /pow_pass=\d+\./.test(res.headers.get('set-cookie') ?? '');

test('native and fast evaluators agree with the JavaScript model', () => {
  assert.ok(nativeBinary(), 'a C compiler is needed for the native evaluator');
  for (const size of [128, 1088]) {
    const config = { size, candidates: 4 };
    const p = deriveParams(SECRET, `n${size}`, config), q = deriveParams(SECRET, `n${size}`, { ...config, useJs: true });
    assert.deepEqual(p.planted, q.planted);
    const colors = nativeColors(p, p.cands);
    p.cands.forEach((cand, n) => {
      const { image } = compute(p, cand), reference = Array.from({ length: 4 }, (_, j) => [...image.subarray(j * p.size * 4, j * p.size * 4 + 3)]);
      assert.deepEqual(colors[n], reference);
      assert.deepEqual(finalColors(p, cand), reference, 'fast evaluator');
      assert.deepEqual(evaluateCandidate(p, cand).heights, evaluateJs(q, q.cands[n]).heights);
    });
  }
});

test('every intermediate stage and final slit pixel matches Chromium', async () => {
  const page = await (await getBrowser()).newPage();
  const p = deriveParams(SECRET, 'pixels', { size: 128, candidates: 1 }), S = p.size, cand = p.cands[0];
  for (let stages = 0; stages <= stageSizes(S, p.frame).length; stages++) {
    const got = await readSvg(page, candidateSvg(p, cand, { stages }), S), { image } = compute(p, cand, S, { stages });
    for (let k = 0; k < S * S; k++) {
      assert.equal(got[k * 4 + 3], image[k * 4 + 3], `alpha at pixel ${k}, stage ${stages}`);
      if (image[k * 4 + 3]) for (let c = 0; c < 3; c++) assert.equal(got[k * 4 + c], image[k * 4 + c], `channel ${c}, pixel ${k}, stage ${stages}`);
    }
  }
  const got = await readSvg(page, candidateSvg(p, cand), S), { alpha } = finalImage(p, cand);
  for (let k = 0; k < S * S; k++) assert.equal(got[k * 4 + 3], alpha[k], `slit pixel ${k}`);
  await page.close();
});

// WebKit renders nothing for a filter with more than 200 primitives, and Firefox
// nothing for one on a <g> with more than 256.
test('results-page stage SVGs are exact and within the engines\' primitive limits', async () => {
  const page = await (await getBrowser()).newPage();
  const p = deriveParams(SECRET, 'stage-svg', { candidates: 1 }), sizes = stageSizes(p.size, p.frame);
  for (let stage = 0; stage <= sizes.length; stage++) {
    const w = sizes[stage] ?? 1, h = sizes[stage] ?? READOUT_PARTS, f = STAGE_BOX / Math.max(w, h), W = w * f, H = h * f;
    const svg = candidateSvg(p, p.cands[0], { stages: stage, box: STAGE_BOX }), { image } = compute(p, p.cands[0], p.size, { stages: stage });
    for (const [, id, body] of svg.matchAll(/<filter id="([^"]+)"[^>]*>(.*?)<\/filter>/g)) {
      const count = (body.match(/<fe(?!MergeNode|Func)[A-Z]\w*/g) ?? []).length;
      assert.ok(count <= 200, `stage ${stage} filter ${id} has ${count} primitives`);
    }
    const expected = [];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const at = (Math.floor(y / f) * p.size + Math.floor(x / f)) * 4;
      expected.push(...image.subarray(at, at + 3), 255);
    }
    assert.deepEqual(await readSvg(page, svg, W, H), expected, `stage ${stage}: ${w}x${h} resized to ${W}x${H}`);
  }
  await page.close();
});

for (const dpr of [1, 1.25]) test(`noscript client passes the challenge at device pixel ratio ${dpr}`, async () => {
  const config = { candidates: 12, plantedCount: 2 };
  // Nonces are base64url in production; the beacon route rejects a dot.
  const fixture = deriveParams(SECRET, `noscript-${String(dpr).replace('.', '-')}`, config);
  const { server, events, base } = await startServer({ config, pool: [poolEntry(fixture)] });
  try {
    const ctx = await (await getBrowser()).newContext({ javaScriptEnabled: false, deviceScaleFactor: dpr });
    const page = await ctx.newPage();
    const t0 = Date.now();
    await page.goto(base + '/');
    let title = '';
    while (Date.now() - t0 < 60_000) { title = await page.title().catch(() => ''); if (title === 'Welcome') break; await page.waitForTimeout(100); }
    assert.equal(title, 'Welcome');
    assert.equal(events.filter(e => e[0] === 'issued').length, 1, 'passed on the first challenge');
    assert.equal(await page.locator('.candidate.decoy').count(), 10);
    const card = page.locator('details.candidate').first(), n = fixture.planted[0];
    await card.locator('summary').click();
    assert.equal(await card.locator('.magic').textContent(),
      `Magic numbers (from SVG rendering): ${evaluateCandidate(fixture, fixture.cands[n - 1]).heights.map(h => h - 1).join(', ')}`, 'results show the solved candidate');
    assert.equal(await card.locator('.targets').textContent(), (await card.locator('.magic').textContent()).replace('Magic numbers (from SVG rendering)', 'Targets'));
    console.log(`passed in ${Date.now() - t0} ms`);
    await ctx.close();
  } finally {
    server.close();
  }
});

test('a claim needs every beacon of a candidate, and a false complete claim locks', async () => {
  const { server, base } = await startServer({ continueGraceMs: 50 });
  try {
    const a = await fetchChallenge(base);
    for (const n of a.params.planted) for (let j = 0; j < READOUT_PARTS - 1; j++) await beacon(base, a.nonce, n, j, a.cookie);
    assert.equal(passed(await cont(base, a.nonce, a.cookie)), false, 'partial beacons must not count');

    const b = await fetchChallenge(base);
    for (const n of b.params.planted) for (let j = 0; j < READOUT_PARTS; j++) await beacon(base, b.nonce, n, j, b.cookie);
    const pass = await cont(base, b.nonce, b.cookie);
    assert.equal(passed(pass), true, 'all beacons of all planted candidates pass');
    // The pass is tied to the IP address that earned it; ::1 and 127.0.0.1 differ.
    const passCookie = pass.headers.getSetCookie().find(c => c.startsWith('pow_pass=')).split(';')[0], port = new URL(base).port;
    const titles = await Promise.all([`http://127.0.0.1:${port}/`, `http://[::1]:${port}/`].map(async u => {
      const res = await fetch(u, { headers: { cookie: passCookie }, redirect: 'manual' }); return (await res.text()).match(/<title>([^<]*)/)[1];
    }));
    assert.equal(titles.filter(t => t === 'Welcome').length, 1, `a pass works only from its own IP address: ${titles}`);

    const c = await fetchChallenge(base);
    const unplanted = Array.from({ length: c.params.candidates }, (_, i) => i + 1).find(n => !c.params.planted.includes(n) && !hits(c.params, n));
    for (let j = 0; j < READOUT_PARTS; j++) await beacon(base, c.nonce, unplanted, j, c.cookie);
    for (const n of c.params.planted) for (let j = 0; j < READOUT_PARTS; j++) await beacon(base, c.nonce, n, j, c.cookie);
    assert.equal(passed(await cont(base, c.nonce, c.cookie)), false, 'a complete false claim locks the challenge');
  } finally {
    server.close();
  }
});

test('the challenge image is served only for a live challenge', async () => {
  const config = { size: 128, candidates: 2 };
  const { server, base } = await startServer({ config });
  try {
    const a = await fetchChallenge(base, { config });
    const url = a.html.match(/--s:url\('(\/challenge\/[^'#]+)#c1'\)/)[1];
    assert.equal(url, `/challenge/${a.nonce}.svg`);
    for (const [path, status] of [[url, 200], ['/challenge/not-a-nonce.svg', 404]]) {
      const res = await fetch(base + path);
      assert.equal(res.status, status, path);
      await res.arrayBuffer();
    }
  } finally { server.close(); }
});

test('a pooled puzzle restores exactly, and the server serves each entry once', async () => {
  const entries = ['pool1', 'pool2'].map(nonce => JSON.parse(JSON.stringify(poolEntry(deriveParams(SECRET, nonce)))));
  const p = deriveParams(SECRET, 'pool1'), q = restoreParams(SECRET, entries[0]);
  assert.equal(renderPage(q), renderPage(p));
  for (let n = 1; n <= p.candidates; n++) assert.deepEqual(beacons(q, n), beacons(p, n));
  assert.deepEqual(q.colors, p.colors, 'pool entries carry the planted colors');
  const { server, base } = await startServer({ continueGraceMs: 50, pool: entries });
  try {
    const a = await fetchChallenge(base), b = await fetchChallenge(base), c = await fetchChallenge(base);
    assert.deepEqual([a.nonce, b.nonce], ['pool1', 'pool2']);
    assert.ok(!['pool1', 'pool2'].includes(c.nonce), 'an empty pool falls back to generating');
    for (const n of b.params.planted) for (let j = 0; j < READOUT_PARTS; j++) await beacon(base, b.nonce, n, j, b.cookie);
    assert.equal(passed(await cont(base, b.nonce, b.cookie)), true, 'a pooled puzzle can be passed');
  } finally {
    server.close();
  }
});
