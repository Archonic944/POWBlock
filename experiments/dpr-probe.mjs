// Does the shape-outside raster depend on device scale factor or page zoom?
import { chromium } from 'playwright';
import { deriveParams, renderPage, beacons } from '../src/raster/puzzle.js';
const p = deriveParams('demo-secret', 'nonce-dpr');
const expected = p.planted.map(n => [n, beacons(p, n)]);
const browser = await chromium.launch();
for (const dpr of [1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3]) {
  const ctx = await browser.newContext({ javaScriptEnabled: false, deviceScaleFactor: dpr, viewport: { width: 1200, height: 900 } });
  const page = await ctx.newPage();
  const fired = new Set();
  await page.route('**/pow/**', r => { fired.add(r.request().url().split('/pow/x/')[1]); r.fulfill({ status: 200, contentType: 'image/gif', body: Buffer.from('R0lGODlhAQABAAAAACw=', 'base64') }); });
  await page.setContent(renderPage(p, { beaconPrefix: 'http://beacon.test/pow/x/' }), { waitUntil: 'load' });
  const want = expected.flatMap(([n, b]) => b.map((_, j) => `${n}-${j}.gif`));
  console.log(`dpr ${dpr}: ${want.every(w => fired.has(w)) ? 'OK' : 'FAIL'} fired ${[...fired].sort().join(' ')} | wanted ${want.join(' ')}`);
  await ctx.close();
}
await browser.close();
