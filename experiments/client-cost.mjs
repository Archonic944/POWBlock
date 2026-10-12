// Time for an engine to load a default puzzle page (24 candidates) until its load event,
// which waits for every beacon request. Median of three loads, each of a fresh puzzle:
// engines cache rasterized SVG images, and a real puzzle never repeats one.
// Usage: node experiments/client-cost.mjs <engine> [candidates]
import { launch } from './engines.mjs';
import { deriveParams, renderPage } from '../src/raster/puzzle.js';
const browser = await launch(process.argv[2]); const page = await browser.newPage();
const ts = []; let p;
for (let i = 0; i < 3; i++) {
  p = deriveParams('cost', `client${i}`, { candidates: Number(process.argv[3] ?? 24), plantedCount: 1 });
  const html = renderPage(p, { beaconPrefix: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=#' });
  const t0 = performance.now(); await page.setContent(html); ts.push(performance.now() - t0);
}
ts.sort((a, b) => a - b);
console.log(`${browser.version}: ${p.candidates} candidates load in ${ts[1].toFixed(0)} ms (${(ts[1] / p.candidates).toFixed(0)} ms per candidate)`);
await browser.close();
