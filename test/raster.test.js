// The page runs without JavaScript; browser-side scripts only inspect test results.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { chromium } from 'playwright';
import { deriveParams, candidateSvg, renderPage, hits, evaluateCandidate, answerBytes, challengePageOptions, ANSWER_BYTES_PER_PLANTED, PLACEHOLDER_LOAD } from '../src/pow/puzzle.js';
import { evaluateCandidate as evaluateJs, finalImage, finalColors, compute, stageSizes, READOUT_PARTS } from '../src/pow/model.js';
import { nativeBinary, nativeColors } from '../src/pow/native.js';
import { STAGE_BOX } from '../src/pow/results.js';
import { createPow } from '../src/pow/index.js';
import { createPool, poolNonce } from '../src/gate/pool.js';
import { createGate } from '../src/gate/index.js';
import { createPowServer } from '../src/server.js';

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

// Requests name their visitor with x-test-ip, so one test can play several visitors.
async function startServer(opts = {}) {
  const events = [];
  const server = createPowServer({ secret: SECRET, log: (...a) => events.push(a), clientIp: req => req.headers['x-test-ip'] ?? req.socket.remoteAddress, ...opts });
  await new Promise(r => server.listen(0, r));
  return { server, events, base: `http://localhost:${server.address().port}` };
}
const as = (ip, headers = {}) => ({ headers: { 'x-test-ip': ip, ...headers }, redirect: 'manual' });
async function fetchChallenge(base, ip, { config = {} } = {}) {
  const html = await (await fetch(base + '/', as(ip))).text();
  const nonce = html.match(/continue\?c=([\w-]+)/)[1];
  return { nonce, html, params: deriveParams(SECRET, nonce, config) };
}
// The server ignores which page load a beacon names (any load token will do).
const beacon = (base, ip, nonce, n, j) => fetch(`${base}/pow/${nonce}/${PLACEHOLDER_LOAD}/${n}-${j}.gif`, as(ip)).then(r => r.arrayBuffer());
const solve = async (base, ip, c) => { for (const n of c.params.planted) for (let j = 0; j < READOUT_PARTS; j++) await beacon(base, ip, c.nonce, n, j); };
const cont = (base, ip, nonce) => fetch(`${base}/continue?c=${nonce}`, as(ip));
const passOf = res => res.headers.getSetCookie().find(c => /^pow_pass=[^;]/.test(c))?.split(';')[0] ?? null;
const titleOf = async res => (await res.text()).match(/<title>([^<]*)/)[1];
const poolOf = (count, config = {}, opts) => createPool(SECRET, Array.from({ length: count }, (_, i) => answerBytes(deriveParams(SECRET, poolNonce(SECRET, i), config))), (config.plantedCount ?? 1) * ANSWER_BYTES_PER_PLANTED, opts);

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


// Real display scaling: Playwright's deviceScaleFactor only emulates a ratio, and Chromium
// then runs shape images' filters at a different resolution than on a scaled display.
for (const dpr of [1, 1.25, 1.5, 1.75, 2]) test(`noscript client passes the challenge at device pixel ratio ${dpr}`, async () => {
  const config = { candidates: 12, plantedCount: 2 };
  const fixture = deriveParams(SECRET, poolNonce(SECRET, 0), config);
  const { server, events, base } = await startServer({ config, pool: poolOf(1, config) });
  const scaled = await chromium.launch({ ...launchOptions(), args: [`--force-device-scale-factor=${dpr}`] });
  try {
    const ctx = await scaled.newContext({ javaScriptEnabled: false, viewport: null });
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
    await scaled.close();
    server.close();
  }
});

test('the challenge page and image are filled templates, sent as brotli', async () => {
  const pow = createPow({ secret: SECRET });
  for (const i of [0, 1, 2]) {
    const nonce = poolNonce(SECRET, i), p = deriveParams(SECRET, nonce), c = pow.challenge(nonce, answerBytes(p));
    const load = 'a1b2c3d4', page = Buffer.from(renderPage(p, challengePageOptions(nonce, { load })));
    assert.ok(zlib.brotliDecompressSync(pow.page(c, { load }).brotli()).equals(page), 'page brotli');
    assert.ok(pow.page(c, { load }).text().equals(page), 'page text');
    assert.ok(zlib.brotliDecompressSync(pow.image(c).brotli()).equals(Buffer.from(pow.image(c).text())), 'image brotli');
    assert.deepEqual(c.params.offsets, p.offsets, 'a saved answer restores the puzzle');
  }
  const { server, base } = await startServer();
  try {
    const res = await fetch(base + '/', as('1.1.1.1', { 'accept-encoding': 'br' }));
    assert.equal(res.headers.get('content-encoding'), 'br');
    assert.match(await res.text(), /<title>Checking your browser<\/title>/);
  } finally { server.close(); }
  const strict = await startServer({ allowGzip: false });
  try {
    const res = await fetch(strict.base + '/', as('2.2.2.2', { 'accept-encoding': 'gzip' }));
    assert.equal(res.status, 406, 'without allowGzip, a client must accept brotli');
    await res.arrayBuffer();
  } finally { strict.server.close(); }
});

test('a claim needs every beacon of a candidate, a pass is tied to its IP, and a false claim blocks', async () => {
  const { server, base } = await startServer({ continueGraceMs: 50 });
  try {
    const a = await fetchChallenge(base, 'a');
    for (const n of a.params.planted) for (let j = 0; j < READOUT_PARTS - 1; j++) await beacon(base, 'a', a.nonce, n, j);
    assert.equal(passOf(await cont(base, 'a', a.nonce)), null, 'partial beacons must not count');

    const b = await fetchChallenge(base, 'b');
    await solve(base, 'c', b);
    assert.equal(passOf(await cont(base, 'c', b.nonce)), null, 'beacons count only for the puzzle assigned to that visitor');
    await solve(base, 'b', b);
    const pass = passOf(await cont(base, 'b', b.nonce));
    assert.ok(pass, 'all beacons of all planted candidates pass');
    assert.equal(await titleOf(await fetch(base + '/', as('b', { cookie: pass }))), 'Welcome');
    assert.equal(await titleOf(await fetch(base + '/', as('elsewhere', { cookie: pass }))), 'Checking your browser', 'a pass works only from its own IP address');

    const d = await fetchChallenge(base, 'd');
    const decoy = Array.from({ length: d.params.candidates }, (_, i) => i + 1).find(n => !d.params.planted.includes(n) && !hits(d.params, n));
    for (let j = 0; j < READOUT_PARTS; j++) await beacon(base, 'd', d.nonce, decoy, j);
    await solve(base, 'd', d);
    const blocked = await cont(base, 'd', d.nonce);
    assert.equal(passOf(blocked), null, 'a complete false claim fails');
    assert.equal(blocked.status, 403, 'and blocks the IP address');
  } finally {
    server.close();
  }
});

test('a visitor keeps one puzzle per window, with limited rerolls', async () => {
  const config = { size: 128, candidates: 4 };
  const { server, base } = await startServer({ config, continueGraceMs: 10, windowMs: 1500, maxRerolls: 2 });
  try {
    const first = await fetchChallenge(base, 'v', { config });
    const again = async ip => (await fetchChallenge(base, ip, { config })).nonce;
    assert.equal(await again('v'), first.nonce, 'reloading keeps the puzzle');
    assert.notEqual(await again('w'), first.nonce, 'another visitor gets another puzzle');
    const seen = [first.nonce];
    for (let k = 0; k < 3; k++) { await cont(base, 'v', seen.at(-1)); seen.push(await again('v')); }
    assert.equal(new Set(seen.slice(0, 3)).size, 3, 'each failed attempt rerolls');
    assert.equal(seen[3], seen[2], 'until the rerolls are used up');
    await new Promise(r => setTimeout(r, 1600));
    assert.ok(!seen.includes(await again('v')), 'a new window brings a new puzzle');
  } finally { server.close(); }
});

test('the page\'s hold lasts until the finished signal, or until its puzzle is over', async () => {
  const gate = createGate({ secret: SECRET, newChallenge: nonce => ({ nonce, solved: false }), windowMs: 300, graceMs: 100, sweepEveryMs: null });
  try {
    const { nonce } = gate.challengeFor('v');
    assert.equal(await gate.whenFinished('v', 'not-the-puzzle'), false, 'no hold for another puzzle');
    const held = gate.whenFinished('v', nonce);
    gate.finished('w', nonce);
    gate.finished('v', nonce);
    assert.equal(await held, true, 'the finished signal releases it');
    gate.finished('v', nonce);
    const reload = gate.whenFinished('v', nonce), t0 = Date.now();
    assert.equal(await reload, false, 'an earlier signal does not release a later hold');
    assert.ok(Date.now() - t0 >= 300, 'which ends with the window and its grace period');
  } finally { gate.close(); }
});

test('a pool entry is retired when solved, not when served', async () => {
  const retired = [];
  const pool = poolOf(1, {}, { onSolved: i => retired.push(i) });
  const { server, base } = await startServer({ continueGraceMs: 10, pool });
  try {
    const a = await fetchChallenge(base, 'a'), b = await fetchChallenge(base, 'b');
    assert.equal(a.nonce, poolNonce(SECRET, 0));
    assert.equal(b.nonce, a.nonce, 'serving does not use up the entry');
    await solve(base, 'a', a); await solve(base, 'b', b);
    assert.ok(passOf(await cont(base, 'a', a.nonce)), 'the first solve passes');
    assert.deepEqual(retired, [0]);
    assert.equal(passOf(await cont(base, 'b', b.nonce)), null, 'the same answer does not pass twice');
    const next = await fetchChallenge(base, 'b');
    assert.notEqual(next.nonce, a.nonce, 'the second visitor moves on to another puzzle');
    await solve(base, 'b', next);
    assert.ok(passOf(await cont(base, 'b', next.nonce)), 'and can pass it');
  } finally { server.close(); }
});

test('the challenge image is served only for the visitor\'s current puzzle, at a URL unique to each page load', async () => {
  const config = { size: 128, candidates: 2 };
  const { server, base } = await startServer({ config });
  try {
    const a = await fetchChallenge(base, 'a', { config });
    const imageOf = html => html.match(/--s:url\('(\/challenge\/[^'#]+)#c1'\)/)[1], url = imageOf(a.html);
    assert.match(url, new RegExp(`^/challenge/${a.nonce}/[0-9a-f]{8}\\.svg$`));
    // Safari reuses images an earlier load fetched, so every load must use new URLs.
    const again = await fetchChallenge(base, 'a', { config });
    assert.equal(again.nonce, a.nonce);
    assert.notEqual(imageOf(again.html), url, 'a reload gets new URLs');
    for (const [ip, path, status] of [['a', url, 200], ['b', url, 404], ['a', `/challenge/not-a-nonce/${PLACEHOLDER_LOAD}.svg`, 404], ['a', `/challenge/${a.nonce}.svg`, 404]]) {
      const res = await fetch(base + path, as(ip));
      assert.equal(res.status, status, `${ip} ${path}`);
      await res.arrayBuffer();
    }
  } finally { server.close(); }
});
