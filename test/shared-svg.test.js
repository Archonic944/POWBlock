import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPowServer } from '../src/server.js';

const SECRET = 'shared-svg-test';
const ids = p => Array.from({ length: p.candidates }, (_, i) => i + 1);
const fixtureSvg = p => `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><title>${p.nonce} — shared image</title>` +
  '<style>.candidate{display:none}.candidate:target{display:inline}</style>' +
  ids(p).map(n => `<g class="candidate" id="c${n}"><rect width="64" height="${n}"/></g>`).join('') + '</svg>';

// Exercise the server's optional image contract without raster evaluation or a browser.
function testPuzzle(t) {
  return {
    deriveParams: t.mock.fn((_secret, nonce) => ({ nonce, candidates: 41, planted: [1, 3] })),
    renderPage: t.mock.fn((p, { imageUrl, refresh } = {}) => {
      const meta = refresh ? `<meta http-equiv="refresh" content="${refresh.delay};url=${refresh.url}">` : '';
      const fallback = imageUrl ? null : 'data:image/svg+xml;base64,' + Buffer.from(fixtureSvg(p)).toString('base64');
      return '<!doctype html>' + meta + ids(p).map(n =>
        `<i style="shape-outside:url('${imageUrl ? `${imageUrl}#c${n}` : fallback}')"></i>`).join('');
    }),
    renderImage: t.mock.fn(fixtureSvg),
    parts: () => 4,
    evaluateCandidate: t.mock.fn(() => assert.fail('asset requests must not evaluate candidates')),
    readings: t.mock.fn(() => assert.fail('asset requests must not evaluate readings')),
    hits: t.mock.fn(() => assert.fail('asset requests must not evaluate hits')),
  };
}

async function startServer(puzzle, opts = {}) {
  const events = [];
  const server = createPowServer({ puzzle, secret: SECRET, log: (...a) => events.push(a), ...opts });
  await new Promise(r => server.listen(0, r));
  return { server, events, base: `http://localhost:${server.address().port}` };
}

async function fetchChallenge(base, puzzle, { path = '/', cookie: previousCookie = '' } = {}) {
  const res = await fetch(base + path, { redirect: 'manual', headers: { cookie: previousCookie } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store', 'challenge pages are never cached');
  const cookie = res.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  const html = await res.text();
  const nonce = cookie.match(/pow_c=([^;]+)/)[1];
  const { imageUrl } = puzzle.renderPage.mock.calls.at(-1).arguments[1];
  if (imageUrl !== undefined) {
    const match = imageUrl.match(/^\/challenge\/([\w-]+)\/([\w-]{43})\.svg$/);
    assert.ok(match, 'imageUrl contains a nonce and a SHA-256 capability');
    assert.equal(match[1], nonce);
  }
  return { nonce, cookie, html, imageUrl };
}
const image = (base, imageUrl, cookie, encoding = 'identity') => fetch(base + imageUrl, {
  headers: { ...(cookie ? { cookie } : {}), 'accept-encoding': encoding }, redirect: 'manual',
});
const beacon = (base, nonce, n, j, cookie) => fetch(`${base}/pow/${nonce}/${n}-${j}.gif`, { headers: cookie ? { cookie } : {} }).then(r => r.arrayBuffer());
const cont = (base, nonce, cookie) => fetch(`${base}/continue?c=${nonce}`, { headers: cookie ? { cookie } : {}, redirect: 'manual' });
const passed = res => /pow_pass=\d+\./.test(res.headers.get('set-cookie') ?? '');

async function assertNotFound(base, path, cookie = '') {
  const res = await fetch(base + path, { headers: cookie ? { cookie } : {}, redirect: 'manual' });
  assert.equal(res.status, 404, path);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('set-cookie'), null, 'asset requests must not replace the challenge');
  assert.equal(await res.text(), '');
}

for (const show of [true, false]) test(`normal pages use shared SVG fragments (show=${show}) and credentialless assets render on demand`, async t => {
  const puzzle = testPuzzle(t);
  const { server, events, base } = await startServer(puzzle);
  const assetCookies = [];
  server.on('request', req => { if (req.url.startsWith('/challenge/')) assetCookies.push(req.headers.cookie); });
  try {
    const a = await fetchChallenge(base, puzzle, { path: show ? '/' : '/?show=0' });
    const params = puzzle.deriveParams.mock.calls[0].result;
    assert.deepEqual(puzzle.renderPage.mock.calls[0].arguments[1], {
      refresh: { delay: 0, url: `/continue?c=${a.nonce}` }, show, imageUrl: a.imageUrl,
    });
    assert.ok(a.html.includes(`<meta http-equiv="refresh" content="0;url=/continue?c=${a.nonce}">`));
    assert.equal((a.html.match(/shape-outside:/g) ?? []).length, 41);
    for (const n of ids(params)) assert.ok(a.html.includes(`url('${a.imageUrl}#c${n}')`));
    assert.doesNotMatch(a.html, /data:image\/svg\+xml/);
    assert.equal(puzzle.renderImage.mock.callCount(), 0, 'issuing a page does not render or retain the SVG');

    for (const encoding of ['identity', 'gzip', 'br']) {
      const res = await image(base, a.imageUrl, undefined, encoding);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('content-type'), 'image/svg+xml; charset=utf-8');
      const cache = res.headers.get('cache-control').match(/^private, max-age=(\d+), must-revalidate$/);
      assert.ok(cache, 'only the immutable puzzle bytes may be privately cached');
      assert.ok(Number(cache[1]) > 0 && Number(cache[1]) <= 120, 'freshness is bounded by the challenge lifetime');
      assert.equal(res.headers.get('vary'), 'Accept-Encoding');
      assert.equal(res.headers.get('set-cookie'), null);
      assert.equal(res.headers.get('content-encoding'), encoding === 'identity' ? null : encoding);
      assert.equal(await res.text(), fixtureSvg(params), 'every request returns the same UTF-8 SVG');
    }
    assert.deepEqual(assetCookies, [undefined, undefined, undefined], 'asset requests carry no Cookie header');
    assert.equal(puzzle.renderImage.mock.callCount(), 3, 'the image body is rendered per request, not cached');
    for (const call of puzzle.renderImage.mock.calls) assert.deepEqual(call.arguments, [params]);
    assert.equal(puzzle.deriveParams.mock.callCount(), 1);
    assert.equal(puzzle.renderPage.mock.callCount(), 1);
    for (const name of ['evaluateCandidate', 'readings', 'hits']) assert.equal(puzzle[name].mock.callCount(), 0);
    assert.equal(events.filter(e => e[0] === 'issued').length, 1);
  } finally { server.close(); }
});

test('debug pages receive the shared image URL without changing their existing options', async t => {
  const puzzle = testPuzzle(t);
  const { server, base } = await startServer(puzzle);
  try {
    const a = await fetchChallenge(base, puzzle, { path: '/?debug' });
    assert.deepEqual(puzzle.renderPage.mock.calls[0].arguments[1], {
      continueUrl: `/continue?c=${a.nonce}`, show: true, debugPrefix: `/dbg/${a.nonce}/`, imageUrl: a.imageUrl,
    });
    assert.doesNotMatch(a.html, /http-equiv="refresh"|data:image\/svg\+xml/);
    assert.ok(a.html.includes(`${a.imageUrl}#c41`));
    const res = await image(base, a.imageUrl);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), fixtureSvg(puzzle.deriveParams.mock.calls[0].result));
    assert.equal(puzzle.readings.mock.callCount(), 0);
  } finally { server.close(); }
});

test('a shared image capability works with other cookies but cannot authorize beacons or a pass', async t => {
  const puzzle = testPuzzle(t);
  const { server, events, base } = await startServer(puzzle, { continueGraceMs: 0 });
  try {
    const a = await fetchChallenge(base, puzzle), b = await fetchChallenge(base, puzzle);
    const params = puzzle.deriveParams.mock.calls[0].result;
    const otherCookies = [undefined, b.cookie, b.cookie.replace(`pow_c=${b.nonce}`, `pow_c=${a.nonce}`), 'pow_client=forged'];
    for (const cookie of otherCookies) {
      const res = await image(base, a.imageUrl, cookie);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('set-cookie'), null, 'the asset does not grant authentication');
      assert.equal(await res.text(), fixtureSvg(params));
      for (const n of params.planted) for (let j = 0; j < puzzle.parts(params); j++) await beacon(base, a.nonce, n, j, cookie);
    }
    assert.equal(events.filter(e => e[0] === 'claim').length, 0, 'sharing an image does not authorize reports');
    for (const n of params.planted) for (let j = 0; j < puzzle.parts(params); j++) await beacon(base, a.nonce, n, j, a.cookie);
    for (const cookie of otherCookies) {
      const res = await cont(base, a.nonce, cookie);
      assert.equal(res.status, 303);
      assert.equal(passed(res), false, 'even a solved challenge still requires its verification cookies');
      assert.equal(res.headers.get('set-cookie'), null);
      await res.arrayBuffer();
    }
    const success = await cont(base, a.nonce, a.cookie);
    assert.ok(passed(success), 'only the original verification cookies can consume the challenge');
    await success.arrayBuffer();
    assert.equal(events.filter(e => e[0] === 'issued').length, 2);
  } finally { server.close(); }
});

test('invalid, cross-nonce, and wrong-domain image tokens are rejected before rendering', async t => {
  const puzzle = testPuzzle(t);
  const { server, events, base } = await startServer(puzzle);
  try {
    const a = await fetchChallenge(base, puzzle), b = await fetchChallenge(base, puzzle, { cookie: a.cookie });
    const token = a.imageUrl.split('/').at(-1).slice(0, -4);
    const wrongToken = (token[0] === 'A' ? 'B' : 'A') + token.slice(1);
    const clientMac = a.cookie.match(/pow_client=[^.]+\.([^;]+)/)[1];
    for (const path of [
      a.imageUrl.replace(token, wrongToken),
      a.imageUrl.replace(token, token.slice(1)),
      a.imageUrl.replace(token, token + 'A'),
      a.imageUrl.replace(token, clientMac),
      a.imageUrl.replace(`/${a.nonce}/`, `/${b.nonce}/`),
      a.imageUrl.replace(`/${a.nonce}/`, `/missing-${a.nonce}/`),
      a.imageUrl.replace(token, ''),
      `/challenge/${a.nonce}.svg`,
      a.imageUrl + '/extra',
    ]) for (const cookie of [undefined, a.cookie]) await assertNotFound(base, path, cookie);
    assert.equal(puzzle.renderImage.mock.callCount(), 0, 'authorization runs before rendering');
    assert.equal(events.filter(e => e[0] === 'issued').length, 2);
    const res = await image(base, a.imageUrl);
    assert.equal(res.status, 200, 'invalid requests do not invalidate the authorized challenge');
    await res.arrayBuffer();
  } finally { server.close(); }
});

test('shared image freshness rounds up the remaining lifetime and rejects at exact expiry', async t => {
  const now = 1_700_000_000_000, challengeTtlMs = 2500;
  // Leave HTTP timers real; only the challenge clock advances.
  t.mock.timers.enable({ apis: ['Date'], now });
  const puzzle = testPuzzle(t);
  const { server, base } = await startServer(puzzle, { challengeTtlMs });
  try {
    const a = await fetchChallenge(base, puzzle);
    const lifetimes = [[2500, 3], [2000, 2], [1001, 2], [1000, 1], [999, 1], [1, 1]];
    for (const [remainingMs, maxAge] of lifetimes) {
      t.mock.timers.setTime(now + challengeTtlMs - remainingMs);
      const res = await image(base, a.imageUrl);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('cache-control'), `private, max-age=${maxAge}, must-revalidate`,
        `${remainingMs}ms remaining must round up to ${maxAge}s`);
      await res.arrayBuffer();
    }
    t.mock.timers.setTime(now + challengeTtlMs);
    for (const cookie of [undefined, a.cookie]) await assertNotFound(base, a.imageUrl, cookie);
    assert.equal(puzzle.renderImage.mock.callCount(), lifetimes.length, 'expiry rejects before rendering');
  } finally { await new Promise(r => server.close(r)); }
});

test('an expired challenge rejects its valid image capability before the periodic sweep', async t => {
  const puzzle = testPuzzle(t);
  const { server, base } = await startServer(puzzle, { challengeTtlMs: 0 });
  try {
    const a = await fetchChallenge(base, puzzle);
    for (const cookie of [undefined, a.cookie]) await assertNotFound(base, a.imageUrl, cookie);
    assert.equal(puzzle.renderImage.mock.callCount(), 0);
  } finally { server.close(); }
});

test('a consumed challenge rejects image capability replay with or without cookies', async t => {
  const puzzle = testPuzzle(t);
  const { server, base } = await startServer(puzzle, { continueGraceMs: 0 });
  try {
    const a = await fetchChallenge(base, puzzle);
    const params = puzzle.deriveParams.mock.calls[0].result;
    for (const n of params.planted) for (let j = 0; j < puzzle.parts(params); j++) await beacon(base, a.nonce, n, j, a.cookie);
    const res = await image(base, a.imageUrl);
    assert.equal(res.status, 200, 'solved but unconsumed challenges can still load their SVG');
    await res.arrayBuffer();
    const success = await cont(base, a.nonce, a.cookie);
    assert.equal(success.status, 303);
    assert.ok(passed(success));
    await success.arrayBuffer();
    for (const cookie of [undefined, a.cookie]) await assertNotFound(base, a.imageUrl, cookie);
    const replay = await cont(base, a.nonce, a.cookie);
    assert.equal(passed(replay), false);
    await replay.arrayBuffer();
    await assertNotFound(base, a.imageUrl);
    assert.equal(puzzle.renderImage.mock.callCount(), 1);
  } finally { server.close(); }
});

test('a locked challenge cannot serve its SVG even after the block expires', async t => {
  const puzzle = testPuzzle(t);
  const { server, base } = await startServer(puzzle, { blockTtlMs: 0 });
  try {
    const a = await fetchChallenge(base, puzzle);
    for (let j = 0; j < 4; j++) await beacon(base, a.nonce, 2, j, a.cookie);
    for (const cookie of [undefined, a.cookie]) await assertNotFound(base, a.imageUrl, cookie);
    assert.equal(puzzle.renderImage.mock.callCount(), 0);
  } finally { server.close(); }
});

test('the global IP block still denies valid image capabilities without cookies or with another client cookie', async t => {
  const puzzle = testPuzzle(t);
  const { server, base } = await startServer(puzzle);
  try {
    const a = await fetchChallenge(base, puzzle), b = await fetchChallenge(base, puzzle);
    for (let j = 0; j < 4; j++) await beacon(base, a.nonce, 2, j, a.cookie);
    for (const cookie of [undefined, b.cookie]) {
      const res = await image(base, b.imageUrl, cookie);
      assert.equal(res.status, 403, 'the IP block takes precedence even for an unlocked challenge');
      assert.equal(res.headers.get('cache-control'), 'no-store');
      await res.arrayBuffer();
    }
    assert.equal(puzzle.renderImage.mock.callCount(), 0);
  } finally { server.close(); }
});

test('puzzles without renderImage keep their existing normal and debug page behavior', async t => {
  const { renderImage, ...puzzle } = testPuzzle(t);
  const { server, base } = await startServer(puzzle);
  try {
    for (const path of ['/', '/?debug']) {
      const a = await fetchChallenge(base, puzzle, { path });
      const options = puzzle.renderPage.mock.calls.at(-1).arguments[1];
      assert.deepEqual(options, path === '/' ? {
        refresh: { delay: 0, url: `/continue?c=${a.nonce}` }, show: true,
      } : { continueUrl: `/continue?c=${a.nonce}`, show: true, debugPrefix: `/dbg/${a.nonce}/` });
      assert.match(a.html, /data:image\/svg\+xml;base64,/);
      assert.doesNotMatch(a.html, /\/challenge\//);
      assert.equal(a.imageUrl, undefined);
      await assertNotFound(base, `/challenge/${a.nonce}/missing.svg`, a.cookie);
    }
    assert.equal(renderImage.mock.callCount(), 0);
  } finally { server.close(); }
});
