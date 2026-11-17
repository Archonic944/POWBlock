// Validate the production shared-image path against every candidate's model output.
import assert from 'node:assert/strict';
import { launch } from './engines.mjs';
import { puzzle, deriveParams, poolEntry, evaluateBatch } from '../src/raster/puzzle.js';
import { createPowServer } from '../src/server.js';

const [engine = 'safari', ...ratios] = process.argv.slice(2);
for (const dpr of ratios.length ? ratios.map(Number) : [1]) {
  const browser = await launch(engine, { dpr });
  try {
    for (let trial = 0; trial < 2; trial++) {
      const p = deriveParams('shared-validate', `shared${trial}`), received = new Set();
      let imageRequests = 0, imageFinished = false, imageResponse, usesShared;
      const server = createPowServer({ secret: 'shared-validate', pool: [poolEntry(p)], puzzle: { ...puzzle,
        renderPage: (params, options) => {
          const html = puzzle.renderPage(params, { ...options, refresh: null });
          return process.env.SHARED_ONLY ? html.replace('</style>', 'r-f{shape-outside:var(--s)}</style>') : html;
        },
      } });
      const handler = server.listeners('request')[0];
      server.removeListener('request', handler);
      server.on('request', (req, res) => {
        if (req.url.startsWith('/challenge/')) {
          imageRequests++;

          res.on('finish', () => { imageFinished = true; imageResponse = { status: res.statusCode, cookie: !!req.headers.cookie, challengeCookie: req.headers.cookie?.includes(`pow_c=${p.nonce}`) }; });
          // Slow delivery verifies that unloaded images do not generate false positives.
          setTimeout(() => handler(req, res), 250);
          return;
        }
        const beacon = req.url.match(/^\/pow\/[^/]+\/(\d+-\d+)\.gif$/);
        if (beacon) { if (usesShared) assert.ok(imageFinished, 'beacon before the shared SVG response'); received.add(beacon[1]); }
        handler(req, res);
      });
      await new Promise(r => server.listen(0, '127.0.0.1', r));
      let page;
      try {
        page = await browser.newPage();
        usesShared = !!process.env.SHARED_ONLY || !(await page.evaluate(() => CSS.supports('-moz-appearance', 'none')));
        await page.goto(`http://127.0.0.1:${server.address().port}/`);
        await new Promise(r => setTimeout(r, 250));
        const read = () => page.evaluate(() => {
          const zoom = parseFloat(getComputedStyle(document.querySelector('.pow')).zoom) || 1;
          return { dpr: devicePixelRatio, heights: [...document.querySelectorAll('r-k')].map(k => [...k.querySelectorAll('r-p')].map(q => Math.round(q.getBoundingClientRect().height / zoom))),
            beacons: [...document.querySelectorAll('r-k')].map(k => [...k.querySelectorAll('r-x')].map(x => getComputedStyle(x).backgroundImage !== 'none')) };
        });
        if (usesShared) assert.equal(imageResponse?.status, 200, JSON.stringify(imageResponse));
        const expected = evaluateBatch(p, p.cands);
        const matches = expected.map((heights, n) => heights.map((h, j) => h % p.period === p.offsets[n + 1][j]));
        const got = await read();
        assert.deepEqual(got.heights, expected);
        assert.deepEqual(got.beacons, matches);
        const expectedRequests = new Set();
        matches.forEach((parts, n) => parts.forEach((hit, j) => { if (hit) expectedRequests.add(`${n + 1}-${j}`); }));
        const deadline = performance.now() + 5000;
        while (received.size < expectedRequests.size && performance.now() < deadline) await new Promise(r => setTimeout(r, 25));
        assert.deepEqual(received, expectedRequests);
        assert.equal(imageRequests, usesShared ? 1 : 0, 'only the selected representation should load');
        // Recompute in reverse order, after the shared image's current target changed.
        await page.evaluate(() => {
          const list = document.querySelector('.pow');
          [...list.children].reverse().forEach(k => { list.append(k); k.querySelector('r-f').style.shapeImageThreshold = '0.49'; });
        });
        assert.deepEqual((await read()).heights, [...expected].reverse());
        console.log(JSON.stringify({ engine: browser.version, requestedDpr: dpr, actualDpr: got.dpr, trial, candidates: p.candidates, readings: expected.flat().length, imageRequests, representation: usesShared ? 'shared' : 'standalone', reversed: 'passed', unloaded: usesShared ? 'passed' : 'embedded' }));
      } finally {
        await page?.close();
        // Chromium can leave an unused preconnected socket after the page closes.
        await new Promise(r => { server.close(r); server.closeAllConnections(); });
      }
    }
  } finally { await browser.close(); }
}
