// Compare the shape's per-row right edge across device scale factors, using the show-mode trace.
import { chromium } from 'playwright';
import { deriveParams, renderPage } from '../src/raster/puzzle.js';
const p = deriveParams('demo-secret', 'nonce-dpr');
const browser = await chromium.launch();
const rows = async (dpr, css) => {
  const ctx = await browser.newContext({ deviceScaleFactor: dpr, viewport: { width: 1200, height: 900 } });
  const page = await ctx.newPage();
  await page.setContent(renderPage(p, { indices: [1], beaconPrefix: 'data:,', show: true }).replace('</style>', css + '</style>'), { waitUntil: 'load' });
  const r = await page.evaluate(() => {
    const k = document.querySelector('r-k'), kx = k.getBoundingClientRect().left;
    const z = parseFloat(getComputedStyle(k).zoom) || 1;
    const out = [...document.querySelectorAll('r-v>i')].map(i => (i.getBoundingClientRect().left - kx) / z);
    const h = [...document.querySelectorAll('r-p')].map(e => e.getBoundingClientRect().height / z);
    return { out, h };
  });
  await ctx.close(); return r;
};
const base = await rows(1, '');
console.log('heights dpr1', base.h);
for (const [dpr, css] of [[2, 'r-k{zoom:0.5 !important}'], [2, 'r-k{zoom:1 !important}'], [1.5, 'r-k{zoom:0.666667 !important}']]) {
  const r = await rows(dpr, css);
  const diff = r.out.map((x, i) => [i, base.out[i], x]).filter(([, a, b]) => Math.abs(a - b) > 0.01);
  console.log(`dpr ${dpr} ${css}: heights ${r.h} rows differing ${diff.length}/${r.out.length}; first`, diff.slice(0, 6).map(d => d.join(':')).join(' '));
}
await browser.close();
