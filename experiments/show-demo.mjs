import { chromium } from 'playwright';
import { deriveParams, renderPage, beacons } from '../src/raster/puzzle.js';
const p = deriveParams('demo-secret', 'nonce1');
const browser = await chromium.launch();
const ctx = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1400, height: 1200 } });
const page = await ctx.newPage();
const time = async (show) => {
  const html = renderPage(p, { beaconPrefix: 'http://127.0.0.1:1/pow/x/', show });
  const ts = [];
  for (let i = 0; i < 5; i++) { const t0 = performance.now(); await page.setContent(html, { waitUntil: 'load' }); ts.push(performance.now() - t0); }
  return ts.sort((a, b) => a - b)[2];
};
console.log('hidden ms', (await time(false)).toFixed(0), 'show ms', (await time(true)).toFixed(0));
// Screenshot with green boxes: use data beacons so they load.
await page.setContent(renderPage(p, { beaconPrefix: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=#', show: true }));
await page.screenshot({ path: '/tmp/claude-0/-home-user-powblock/5d0bab05-461f-5de0-be2a-e80ef49b3923/scratchpad/show.png' });
console.log('planted', p.planted, 'expected beacons', p.planted.map(n => beacons(p, n)));
await browser.close();
