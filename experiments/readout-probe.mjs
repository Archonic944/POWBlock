// Reads back each readout container's height and the computed --w on any engine and
// compares with the model, to locate where an engine's readout arithmetic differs.
// Usage: node experiments/readout-probe.mjs <engine>
import { launch } from './engines.mjs';
import { deriveParams, renderPage, evaluateCandidate } from '../src/raster/puzzle.js';
const browser = await launch(process.argv[2]);
const page = await browser.newPage();
const p = deriveParams('validate', 'r0');
await page.setContent(renderPage(p));
await page.waitForTimeout(2500);
// FORCE=1 nudges every reader's width after load, so the engine must lay it out again.
if (process.env.FORCE) { await page.evaluate(() => document.querySelectorAll('r-c').forEach(c => { c.style.width = '5px'; })); await page.waitForTimeout(500); }
const anim = await page.evaluate(() => { const c = document.querySelector('r-c'); return [getComputedStyle(c).animationName, getComputedStyle(c).width, document.getAnimations().length]; });
console.log('animation', anim);
const got = await page.evaluate(() => [...document.querySelectorAll('r-k')].map(k => [...k.querySelectorAll('r-c')].map(c => {
  const t = c.querySelector('r-t'), x = c.querySelector('r-x');
  return { h: c.getBoundingClientRect().height, w: getComputedStyle(t).getPropertyValue('--w'), o: t.style.getPropertyValue('--o'), bg: getComputedStyle(x).backgroundImage !== 'none' };
})));
let shown = 0;
p.cands.forEach((c, n) => {
  const hs = evaluateCandidate(p, c).heights;
  got[n].forEach((g, j) => {
    const want = ((hs[j] * p.expand + p.offsets[n + 1][j]) % p.period + p.period) % p.period;
    const bad = parseFloat(g.w) !== want || g.bg !== (want === 0);
    if (bad && shown++ < 12) console.log(`cand ${n + 1} para ${j}: height ${g.h} (model ${hs[j]}) offset ${g.o} --w ${g.w} want ${want}px beacon ${g.bg}`);
  });
});
console.log('mismatches shown', shown);
await browser.close();
