// The page runs without JavaScript; browser-side scripts only inspect test results.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { deriveParams, candidateSvg, readoutFilter, renderPage, beacons, hits, evaluateCandidate, poolEntry, restoreParams } from '../src/raster/puzzle.js';
import { evaluateCandidate as evaluateJs, finalImage, compute, runStage, stageSizes, fieldPixels, OUTPUT_ORDERS, READOUT_PARTS, outputValues, readoutAlpha } from '../src/raster/model.js';
import { nativeBinary, nativeColors } from '../src/raster/native.js';
import { stageImage } from '../src/raster/stage-image.js';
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
const readSvg = (page, svg, size) => page.evaluate(async ({ src, size }) => {
  const image = new Image(); image.src = src; await image.decode();
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true }); ctx.drawImage(image, 0, 0);
  return [...ctx.getImageData(0, 0, size, size).data];
}, { src: imageUrl(svg), size });
function readoutSvg(p, colors) {
  // Keep synthetic low bytes inside this filter: WebKit converts a filter's
  // SourceGraphic through linearRGB, while production outputs stay in 128..255.
  const fixture = colors.map((rgb, y) => `<feFlood x="0" y="${y}" width="1" height="1" flood-color="rgb(${rgb.join(',')})" result="c${y}"/>`).join('') + `<feMerge result="fixture">${colors.map((_, y) => `<feMergeNode in="c${y}"/>`).join('')}</feMerge>`;
  const filter = readoutFilter(p).replace('in="SourceGraphic"', 'in="fixture"').replace(/(<filter[^>]*>)/, `$1${fixture}`);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${p.size}" height="${p.size}"><defs>${filter}</defs><rect width="${p.size}" height="${p.size}" filter="url(#readout)"/></svg>`;
}

// No browser is needed for these structural and native-model checks.
test('stage dimensions reject fractional or oversized inputs', () => {
  assert.deepEqual(stageSizes(4160, 64), [4096, 1024, 256, 64, 16, 4]);
  for (const [size, frame] of [[128.5, 64.5], [128, 0], [16448, 64], [127, 64]]) assert.throws(() => stageSizes(size, frame));
});

test('native evaluator agrees with the JavaScript model at every supported test size', () => {
  assert.ok(nativeBinary(), 'a C compiler is needed for the native evaluator');
  for (const size of [128, 320, 1088]) {
    const config = { size, candidates: 4 };
    const p = deriveParams(SECRET, `n${size}`, config), q = deriveParams(SECRET, `n${size}`, { ...config, useJs: true });
    assert.deepEqual(p.planted, q.planted);
    const colors = nativeColors(p, p.cands);
    p.cands.forEach((cand, n) => {
      const { image } = compute(p, cand);
      assert.deepEqual(colors[n], Array.from({ length: 4 }, (_, j) => [...image.subarray(j * p.size * 4, j * p.size * 4 + 3)]));
    });
    p.cands.forEach((c, k) => assert.deepEqual(evaluateCandidate(p, c).heights, evaluateJs(q, q.cands[k]).heights));
  }
});

test('each answer includes every source pixel exactly once through the shrinking stages', () => {
  const p = deriveParams(SECRET, 'coverage', { size: 128, candidates: 4 }), S = p.size;
  assert.equal(OUTPUT_ORDERS.length, READOUT_PARTS);
  assert.equal(new Set(OUTPUT_ORDERS.map(order => order.join())).size, READOUT_PARTS);
  for (const order of OUTPUT_ORDERS) assert.deepEqual([...order].sort((a, b) => a - b), Array.from({ length: 16 }, (_, i) => i));
  const sizes = stageSizes(S, p.frame), first = sizes[0];
  assert.deepEqual(sizes, [64, 16, 4]);
  for (const cand of p.cands) {
    let dependencies = Array.from({ length: first * first }, (_, i) => new Set([i]));
    sizes.forEach((I, stage) => {
      const field = fieldPixels(cand.fields[stage], S), visits = new Uint8Array(I * I), sourceAt = [];
      for (let y = 0; y < I; y++) for (let x = 0; x < I; x++) {
        const i = (y * S + x) * 4, dx = 2 * field[i] - 255, dy = 2 * field[i + 1] - 255;
        assert.ok(dx > 0 && dx < p.frame && dy > 0 && dy < p.frame);
        const source = ((y + dy) % I) * I + (x + dx) % I;
        visits[source]++; sourceAt.push(source);
      }
      assert.ok(visits.every(n => n === 1), `stage ${stage} must read every input once`);
      const n = I / 4, final = I === 4, orders = final ? OUTPUT_ORDERS : [OUTPUT_ORDERS[0]], next = [];
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) for (const order of orders) {
        const joined = new Set();
        for (const k of order) {
          const child = (y + (k >> 2) * n) * I + x + (k % 4) * n;
          for (const source of dependencies[sourceAt[child]]) {
            assert.ok(!joined.has(source), `stage ${stage} repeats an original pixel`); joined.add(source);
          }
        }
        next.push(joined);
      }
      dependencies = next;
    });
    assert.equal(dependencies.length, READOUT_PARTS);
    for (const inputs of dependencies) assert.equal(inputs.size, first * first);
  }
});

test('the final stage uses every input in all four answers and retains only its outputs', () => {
  const p = deriveParams(SECRET, 'last-stage', { size: 128, candidates: 1 }), S = p.size, field = p.cands[0].fields.at(-1);
  const affected = Array.from({ length: 16 }, () => Array(READOUT_PARTS).fill(false));
  for (let seed = 0; seed < 24; seed++) {
    const input = new Uint8Array(S * S * 4);
    for (let k = 0; k < 16; k++) input.set([128 + (k * 37 + seed * 71) % 128, 128 + (k * 61 + seed * 29) % 128, 128 + (k * 83 + seed * 47) % 128, 255], ((k >> 2) * S + k % 4) * 4);
    const base = runStage(input, field, S, 4, p.matrix);
    assert.equal(base.filter((v, i) => i % 4 === 3 && v === 255).length, READOUT_PARTS);
    for (let k = 0; k < 16; k++) for (const value of [128, 173, 219, 255]) {
      const changed = new Uint8Array(input), index = ((k >> 2) * S + k % 4) * 4; changed[index] = value;
      const output = runStage(changed, field, S, 4, p.matrix);
      for (let j = 0; j < READOUT_PARTS; j++) affected[k][j] ||= output.subarray(j * S * 4, j * S * 4 + 3).some((v, c) => v !== base[j * S * 4 + c]);
    }
  }
  affected.forEach((answers, k) => assert.ok(answers.every(Boolean), `all answers must depend on input ${k}`));
});

test('every intermediate stage and final slit pixel matches Chromium', async () => {
  const page = await (await getBrowser()).newPage();
  for (let i = 0; i < 2; i++) {
    const p = deriveParams(SECRET, `pixels${i}`, { size: 128, candidates: 1 }), S = p.size, cand = p.cands[0];
    for (let stages = 0; stages <= stageSizes(S, p.frame).length; stages++) {
      const svg = candidateSvg(p, cand, { stages });
      const primitiveCounts = await page.evaluate(svg => [...new DOMParser().parseFromString(svg, 'image/svg+xml').querySelectorAll('filter')].map(filter => filter.children.length), svg);
      assert.ok(primitiveCounts.every(n => n <= 200), 'WebKit limits each filter to 200 primitives');
      const got = await readSvg(page, svg, S), { image } = compute(p, cand, S, { stages });
      for (let k = 0; k < S * S; k++) {
        assert.equal(got[k * 4 + 3], image[k * 4 + 3], `alpha at pixel ${k}, stage ${stages}, nonce ${i}`);
        if (image[k * 4 + 3]) for (let c = 0; c < 3; c++) assert.equal(got[k * 4 + c], image[k * 4 + c], `channel ${c}, pixel ${k}, stage ${stages}, nonce ${i}`);
      }
    }
    const got = await readSvg(page, candidateSvg(p, cand), S), { alpha } = finalImage(p, cand);
    for (let k = 0; k < S * S; k++) assert.equal(got[k * 4 + 3], alpha[k], `slit pixel ${k}, nonce ${i}`);
  }
  await page.close();
});

test('readout SVG handles every channel byte and every residue exactly', async () => {
  const page = await (await getBrowser()).newPage();
  const p = deriveParams(SECRET, 'readout', { size: 128, candidates: 1 }), S = p.size, residues = new Set();
  for (let start = 0; start < 256; start += READOUT_PARTS) {
    const colors = Array.from({ length: READOUT_PARTS }, (_, j) => { const v = start + j; return [v, (73 * v + 29) % 256, (151 * v + 107) % 256]; });
    const source = new Uint8Array(S * S * 4); colors.forEach((rgb, j) => source.set([...rgb, 255], j * S * 4));
    const values = outputValues(source, S, p.period); values.forEach(v => residues.add(v));
    const alpha = readoutAlpha(values, S, p.period), got = await readSvg(page, readoutSvg(p, colors), S);
    for (let k = 0; k < S * S; k++) assert.equal(got[k * 4 + 3], alpha[k], `readout pixel ${k}, bytes ${start}..${start + 3}`);
  }
  assert.equal(residues.size, p.period);
  await page.close();
});

test('stage PNGs preserve the computation pixels', async () => {
  const p = deriveParams(SECRET, 'stage-png', { size: 128, candidates: 1 });
  const page = await (await getBrowser()).newPage(), sizes = stageSizes(p.size, p.frame);
  for (let stage = 0; stage <= sizes.length; stage++) {
    const width = sizes[stage] ?? 1, height = sizes[stage] ?? 4;
    const png = stageImage(p, 1, stage), { image } = compute(p, p.cands[0], p.size, { stages: stage });
    const got = await page.evaluate(async ({ src, width, height }) => {
      const img = new Image(); img.src = src; await img.decode();
      const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext('2d'); ctx.drawImage(img, 0, 0);
      return [...ctx.getImageData(0, 0, width, height).data];
    }, { src: 'data:image/png;base64,' + png.toString('base64'), width, height });
    const expected = [];
    for (let y = 0; y < height; y++) expected.push(...image.subarray(y * p.size * 4, (y * p.size + width) * 4));
    assert.deepEqual(got, expected, `stage ${stage}`);
  }
  await page.close();
});

test('one fixed line measures every possible slit position and fires the matching beacon', async () => {
  const page = await (await getBrowser()).newPage();
  const p = deriveParams(SECRET, 'slits', { size: 128, candidates: 17 });
  const expected = p.cands.map((_, n) => Array.from({ length: READOUT_PARTS }, (_, j) => (n + j) % p.period + 1));
  expected.forEach((heights, n) => { p.offsets[n + 1] = heights.map(h => h % p.period); });
  await page.setContent(renderPage(p));
  const sources = expected.map(heights => imageUrl(readoutSvg(p, heights.map(h => [h - 1, 0, 0]))));
  await page.evaluate(srcs => document.querySelectorAll('r-k').forEach((k, n) => k.style.setProperty('--s', `url("${srcs[n]}")`)), sources);
  await page.waitForTimeout(300);
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('r-k')].map(k => [...k.querySelectorAll('r-p')].map(q => q.getBoundingClientRect().height))), expected);
  assert.ok(await page.evaluate(() => [...document.querySelectorAll('r-x')].every(x => getComputedStyle(x).backgroundImage !== 'none')));
  await page.close();
});

test('full-size page readings and beacons agree with the model', async () => {
  const page = await (await getBrowser()).newPage();
  for (let i = 0; i < 2; i++) {
    const p = deriveParams(SECRET, `m${i}`);
    await page.setContent(renderPage(p));
    await page.waitForTimeout(1500);
    const got = await page.evaluate(() => [...document.querySelectorAll('r-k')].map(k => [...k.querySelectorAll('r-p')].map(q => q.getBoundingClientRect().height)));
    const fired = await page.evaluate(() => [...document.querySelectorAll('r-k')].map(k => [...k.querySelectorAll('r-x')].map(x => getComputedStyle(x).backgroundImage !== 'none')));
    p.cands.forEach((c, n) => { assert.deepEqual(got[n], evaluateCandidate(p, c).heights); assert.deepEqual(fired[n], beacons(p, n + 1)); });
    for (const n of p.planted) assert.ok(hits(p, n));
  }
  await page.close();
});

test('no beacon fires before the shape image loads', async () => {
  const page = await (await getBrowser()).newPage();
  const p = deriveParams(SECRET, 'unloaded', { size: 128, candidates: 4 });
  const html = renderPage(p, { beaconPrefix: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=#' });
  const read = () => page.evaluate(() => ({ heights: [...document.querySelectorAll('r-p')].map(g => g.getBoundingClientRect().height), fired: [...document.querySelectorAll('r-x')].filter(x => getComputedStyle(x).backgroundImage !== 'none').length }));
  await page.setContent(html.replace('</style>', 'r-f{shape-outside:none!important}</style>'));
  const unloaded = await read();
  assert.ok(unloaded.heights.every(h => h > p.period));
  assert.equal(unloaded.fired, 0);
  await page.setContent(html);
  await page.waitForTimeout(300);
  assert.ok((await read()).heights.every(h => h >= 1 && h <= p.period));
  await page.close();
});

async function startServer(opts = {}) {
  const events = [];
  const server = createPowServer({ puzzle: puzzles.raster, secret: SECRET, log: (...a) => events.push(a), ...opts });
  await new Promise(r => server.listen(0, r));
  return { server, events, base: `http://localhost:${server.address().port}` };
}

for (const dpr of [1, 2, 1.25]) test(`noscript client passes the raster challenge at device pixel ratio ${dpr}`, async () => {
  const config = { candidates: 12, plantedCount: 2 };
  const fixture = deriveParams(SECRET, `noscript-${String(dpr).replace('.', '-')}`, config);
  const { server, events, base } = await startServer({ config, pool: [poolEntry(fixture)] });
  try {
    const ctx = await (await getBrowser()).newContext({ javaScriptEnabled: false, deviceScaleFactor: dpr });
    const page = await ctx.newPage();
    const stageRequests = [];
    page.on('request', req => { if (new URL(req.url()).pathname.startsWith('/result/')) stageRequests.push(req.url()); });
    const t0 = Date.now();
    await page.goto(base + '/');
    let title = '';
    while (Date.now() - t0 < 60_000) { title = await page.title().catch(() => ''); if (title === 'Welcome') break; await page.waitForTimeout(100); }
    assert.equal(title, 'Welcome');
    assert.equal(events.filter(e => e[0] === 'issued').length, 1, 'passed on the first challenge');
    assert.equal(await page.locator('details.candidate').count(), 12, 'the success page retains every candidate');
    assert.equal(await page.locator('details.decoy').count(), 10, 'only unplanted candidates are marked as decoys');
    assert.equal(stageRequests.length, 0, 'closed candidates do not request stage images');
    if (dpr === 1) {
      const candidate = page.locator('details.candidate').first();
      await candidate.locator('summary').click();
      assert.equal(await candidate.getAttribute('open'), '', 'candidate details open without JavaScript');
      assert.equal(await candidate.locator('svg.diagram').isVisible(), true);
      const dimensions = await candidate.locator('.stage-image').evaluateAll(async elements => Promise.all(elements.map(async el => {
        const image = new Image(); image.src = getComputedStyle(el).backgroundImage.slice(5, -2); await image.decode();
        return [image.naturalWidth, image.naturalHeight];
      })));
      assert.deepEqual(dimensions, [[1024, 1024], [256, 256], [64, 64], [16, 16], [4, 4], [1, 4]]);
      assert.equal((await fetch(base + '/result/1/stage/0.png')).status, 404, 'stage images require a completed puzzle receipt and pass');
      assert.equal((await ctx.request.get(base + '/result/1/stage/99.png')).status(), 404);
      assert.equal(await candidate.locator('tbody tr').count(), 4);
      const nonce = events.find(e => e[0] === 'issued')[1];
      const completed = deriveParams(SECRET, nonce, { candidates: 12, plantedCount: 2 });
      assert.deepEqual(await candidate.locator('tbody td:first-of-type').allTextContents(), evaluateCandidate(completed, completed.cands[0]).heights.map(h => `${h} px`), 'details use the same candidate that was solved');
      assert.deepEqual(await candidate.locator('tbody td:nth-of-type(2)').allTextContents(), completed.offsets[1].map(h => `${h || completed.period} px`));
      assert.equal(await page.locator('.puzzle-id').count(), 1);
      assert.equal(await page.locator('.puzzle-id code').innerText(), nonce);
      const { image: finalColors } = compute(completed, completed.cands[0]);
      const sums = Array.from({ length: 4 }, (_, j) => {
        const rgb = [...finalColors.subarray(j * completed.size * 4, j * completed.size * 4 + 3)];
        return `${rgb.join(' + ')} = ${rgb.reduce((a, b) => a + b, 0)}`;
      });
      assert.deepEqual(await candidate.locator('.color-sum').allTextContents(), sums);
      await page.reload();
      assert.equal(await page.locator('details.candidate').count(), 12, 'refresh retains the completed puzzle');
      assert.equal(events.filter(e => e[0] === 'issued').length, 1, 'review does not issue another challenge');
    }
    console.log(`passed in ${Date.now() - t0} ms`);
    await ctx.close();
  } finally {
    server.close();
  }
});

// Scripted client for claim semantics.
async function fetchChallenge(base, { config = {}, cookie: previousCookie = '' } = {}) {
  const res = await fetch(base + '/', { redirect: 'manual', headers: { cookie: previousCookie } });
  const cookie = res.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  await res.text();
  const nonce = cookie.match(/pow_c=([^;]+)/)[1];
  return { nonce, cookie, params: deriveParams(SECRET, nonce, config) };
}
const beacon = (base, nonce, n, j, cookie) => fetch(`${base}/pow/${nonce}/${n}-${j}.gif`, { headers: { cookie } }).then(r => r.arrayBuffer());
const cont = (base, nonce, cookie) => fetch(`${base}/continue?c=${nonce}`, { headers: { cookie }, redirect: 'manual' });
const passed = res => /pow_pass=\d+\./.test(res.headers.get('set-cookie') ?? '');

test('DevTools discovery and unknown paths do not replace the active challenge', async () => {
  const { server, events, base } = await startServer();
  try {
    const a = await fetchChallenge(base);
    for (const path of ['/.well-known/appspecific/com.chrome.devtools.json', '/missing', '/missing?debug']) {
      const res = await fetch(base + path, { headers: { cookie: a.cookie } });
      assert.equal(res.status, 404);
      assert.equal(res.headers.get('set-cookie'), null, 'background requests must not replace pow_c');
      await res.arrayBuffer();
    }
    assert.equal(events.filter(e => e[0] === 'issued').length, 1);
    for (const n of a.params.planted) for (let j = 0; j < READOUT_PARTS; j++) await beacon(base, a.nonce, n, j, a.cookie);
    assert.equal(passed(await cont(base, a.nonce, a.cookie)), true, 'the original challenge still passes');
  } finally {
    server.close();
  }
});

test('a claim needs every beacon of a candidate, and a false complete claim locks', async () => {
  const { server, base } = await startServer({ continueGraceMs: 50 });
  try {
    const a = await fetchChallenge(base);
    const J = READOUT_PARTS;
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

for (const order of ['decoy-first', 'required-first', 'during-continue', 'after-pass']) test(`a complete chance match blacklists the client (${order})`, async () => {
  const config = { size: 128, candidates: 2 }, p = deriveParams(SECRET, `chance-${order}`, config);
  const decoy = [1, 2].find(n => !p.planted.includes(n));
  p.offsets[decoy] = evaluateCandidate(p, p.cands[decoy - 1]).heights.map(h => h % p.period);
  assert.ok(hits(p, decoy), 'fixture is a genuine complete chance match');
  const { server, events, base } = await startServer({ config, pool: [poolEntry(p)], continueGraceMs: order === 'during-continue' ? 100 : 10 });
  try {
    const a = await fetchChallenge(base, { config });
    const report = async n => { for (let j = 0; j < READOUT_PARTS; j++) await beacon(base, a.nonce, n, j, a.cookie); };
    let session = a.cookie;
    if (order === 'decoy-first') { await report(decoy); await report(p.planted[0]); }
    else {
      await report(p.planted[0]);
      if (order === 'after-pass') {
        const success = await cont(base, a.nonce, a.cookie);
        assert.ok(passed(success));
        // The browser clears pow_c on a pass; its persistent client ID still binds late reports.
        session = a.cookie.split('; ').filter(v => v.startsWith('pow_client=')).join('; ');
        session += '; ' + success.headers.getSetCookie().map(v => v.split(';')[0]).filter(v => !v.startsWith('pow_c=')).join('; ');
        for (let j = 0; j < READOUT_PARTS; j++) await beacon(base, a.nonce, decoy, j, session);
      } else if (order === 'during-continue') {
        const pending = cont(base, a.nonce, a.cookie);
        await new Promise(r => setTimeout(r, 20));
        await report(decoy);
        assert.equal((await pending).status, 403, 'a decoy during the grace period prevents a pass');
      } else await report(decoy);
    }
    assert.equal((await cont(base, a.nonce, session)).status, 403);
    for (const path of ['/', '/?debug', '/result/1/stage/0.png']) {
      const res = await fetch(base + path, { headers: { cookie: session }, redirect: 'manual' });
      assert.equal(res.status, 403, 'the blocked session cannot retry or use a prior pass');
      await res.arrayBuffer();
    }
    assert.equal(events.filter(e => e[0] === 'blocked-decoy').length, 1);
    assert.equal(events.filter(e => e[0] === 'issued').length, 1);
    const other = await fetch(base + '/', { redirect: 'manual' });
    assert.equal(other.status, 403, 'clearing cookies does not bypass the IP block');
    await other.arrayBuffer();
  } finally { server.close(); }
});

test('partial decoy reports and reports from another client do not blacklist', async () => {
  const config = { size: 128, candidates: 2 };
  const { server, events, base } = await startServer({ config, continueGraceMs: 10 });
  try {
    const a = await fetchChallenge(base, { config }), b = await fetchChallenge(base, { config });
    const decoy = [1, 2].find(n => !a.params.planted.includes(n));
    for (let j = 0; j < READOUT_PARTS; j++) await beacon(base, a.nonce, decoy, j, b.cookie);
    for (let j = 0; j < READOUT_PARTS - 1; j++) await beacon(base, a.nonce, decoy, j, a.cookie);
    for (const n of a.params.planted) for (let j = 0; j < READOUT_PARTS; j++) await beacon(base, a.nonce, n, j, a.cookie);
    assert.ok(passed(await cont(base, a.nonce, a.cookie)));
    assert.equal(events.filter(e => e[0] === 'blocked-decoy').length, 0);
  } finally { server.close(); }
});

test('IP blocks survive changed cookies and spoofed headers, but leave other IPs unblocked', async t => {
  const config = { size: 128, candidates: 2 };
  const { server, events, base } = await startServer({ config, continueGraceMs: 10 });
  try {
    if (server.address().family !== 'IPv6') { t.skip('requires IPv4 and IPv6 loopback'); return; }
    const ipv4 = `http://127.0.0.1:${server.address().port}`, ipv6 = `http://[::1]:${server.address().port}`;
    const a = await fetchChallenge(ipv4, { config });
    const decoy = [1, 2].find(n => !a.params.planted.includes(n));
    for (let j = 0; j < READOUT_PARTS; j++) await beacon(ipv4, a.nonce, decoy, j, a.cookie);
    for (const headers of [{}, { cookie: 'pow_client=new-session' }, { 'x-forwarded-for': '203.0.113.9', 'x-real-ip': '203.0.113.10', forwarded: 'for=203.0.113.11' }]) {
      const res = await fetch(ipv4 + '/', { headers, redirect: 'manual' });
      assert.equal(res.status, 403);
      assert.ok(Number(res.headers.get('retry-after')) > 0);
      await res.arrayBuffer();
    }
    const sameIp = await fetch(`http://[::ffff:127.0.0.1]:${server.address().port}/`);
    assert.equal(sameIp.status, 403); await sameIp.arrayBuffer();
    const differentIp = await fetch(ipv6 + '/', { headers: { 'x-forwarded-for': '127.0.0.1' }, redirect: 'manual' });
    assert.equal(differentIp.status, 200, 'forwarding headers do not select the block key');
    await differentIp.arrayBuffer();
    const retainedSession = await fetch(ipv6 + '/', { headers: { cookie: a.cookie }, redirect: 'manual' });
    assert.equal(retainedSession.status, 403, 'the same browser session remains blocked after changing IP');
    await retainedSession.arrayBuffer();
    assert.equal(events.filter(e => e[0] === 'issued').length, 2);
  } finally { server.close(); }
});

test('a blacklist expires after the configured duration', async () => {
  const config = { size: 128, candidates: 2 };
  const { server, base } = await startServer({ config, blockTtlMs: 500 });
  try {
    const a = await fetchChallenge(base, { config });
    const decoy = [1, 2].find(n => !a.params.planted.includes(n));
    for (let j = 0; j < READOUT_PARTS; j++) await beacon(base, a.nonce, decoy, j, a.cookie);
    const blocked = await fetch(base + '/', { headers: { cookie: a.cookie } });
    assert.equal(blocked.status, 403); await blocked.arrayBuffer();
    await new Promise(r => setTimeout(r, 550));
    const retry = await fetchChallenge(base, { config });
    assert.notEqual(retry.nonce, a.nonce);
  } finally { server.close(); }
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
    for (const n of b.params.planted) for (let j = 0; j < READOUT_PARTS; j++) await beacon(base, b.nonce, n, j, b.cookie);
    assert.equal(passed(await cont(base, b.nonce, b.cookie)), true, 'a pooled puzzle can be passed');
  } finally {
    server.close();
  }
});
