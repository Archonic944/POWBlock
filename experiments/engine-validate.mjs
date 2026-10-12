// Checks the raster puzzle end to end on any engine: every paragraph height on the
// rendered page against the model, the beacons that would fire, and the noscript
// pass against a live server. Usage:
//   node experiments/engine-validate.mjs <engine> [dpr ...]
// where <engine> is chromium, firefox, webkit (Playwright) or ff:<path to firefox>.
import { launch } from './engines.mjs';
import { deriveParams, renderPage, beacons, evaluateCandidate } from '../src/raster/puzzle.js';
import { createPowServer, puzzles } from '../src/server.js';

const [name, ...dprs] = process.argv.slice(2);
const SECRET = 'validate';
let allOk = true;
for (const dpr of dprs.length ? dprs.map(Number) : [1]) {
  const browser = await launch(name, { dpr });
  const page = await browser.newPage();
  console.log(`== ${name} ${browser.version} at device pixel ratio ${dpr} (page reports ${await page.evaluate(() => devicePixelRatio)})`);
  for (let i = 0; i < 2; i++) {
    const p = deriveParams(SECRET, `r${i}`);
    await page.setContent(renderPage(p));
    await page.waitForTimeout(2500);
    // Heights in puzzle pixels: Firefox zooms the puzzle so one puzzle pixel is one device
    // pixel, and getBoundingClientRect reports zoomed CSS pixels.
    const got = await page.evaluate(() => { const z = parseFloat(getComputedStyle(document.querySelector('.pow')).zoom) || 1; return [...document.querySelectorAll('r-k')].map(k => [...k.querySelectorAll('r-p')].map(q => { const h = q.getBoundingClientRect().height / z; return Math.abs(h - Math.round(h)) < 0.01 ? Math.round(h) : h; })); });
    const fired = await page.evaluate(() => [...document.querySelectorAll('r-k')].map(k => [...k.querySelectorAll('r-x')].map(x => getComputedStyle(x).backgroundImage !== 'none')));
    let heightsOk = 0, beaconsOk = 0; const bad = [];
    p.cands.forEach((c, n) => {
      const m = evaluateCandidate(p, c).heights;
      if (m.join() === got[n].join()) heightsOk++; else bad.push(`${n + 1}:${m.join('/')}!=${got[n].join('/')}`);
      if (beacons(p, n + 1).join() === fired[n].join()) beaconsOk++;
    });
    const ok = heightsOk === p.candidates && beaconsOk === p.candidates;
    allOk &&= ok;
    console.log(`nonce r${i}: heights ${heightsOk}/${p.candidates}, beacons ${beaconsOk}/${p.candidates} ${ok ? 'OK' : 'FAIL'} ${bad.slice(0, 6).join(' ')}`);
  }
  await page.close();
  await browser.close();

  // The noscript flow against a live server.
  const events = [];
  // The noscript flow uses the default puzzle, so its size and timing match production.
  const server = createPowServer({ puzzle: puzzles.raster, secret: SECRET, log: (...a) => events.push([...a, Date.now()]) });
  await new Promise(r => server.listen(0, r));
  const base = `http://localhost:${server.address().port}`;
  const b2 = await launch(name, { dpr, javaScriptEnabled: false });
  const page2 = await b2.newPage();
  const t0 = Date.now();
  await page2.goto(base + '/');
  let title = '';
  while (Date.now() - t0 < 60_000) { title = await page2.title().catch(() => ''); if (title === 'Welcome') break; await new Promise(r => setTimeout(r, 100)); }
  const passed = title === 'Welcome' && events.filter(e => e[0] === 'issued').length === 1;
  allOk &&= passed;
  console.log(`noscript pass: ${passed ? `OK in ${Date.now() - t0} ms` : 'FAIL'} (title "${title}", events ${events.map(e => `${e[0]}@${e.at(-1) - t0}ms`).join(',')})`);
  await page2.close(); await b2.close();
  server.close();
}
process.exitCode = allOk ? 0 : 1;
