// Server cost to derive a puzzle at the defaults, and Chromium's time to render it.
import { chromium } from 'playwright';
import { deriveParams, renderPage } from '../src/raster/puzzle.js';
deriveParams('cost', 'warm');  // seeds the decoy pool and builds the native evaluator
const ts = [];
for (let i = 0; i < 5; i++) { const t0 = performance.now(); deriveParams('cost', `n${i}`); ts.push(performance.now() - t0); }
ts.sort((a, b) => a - b);
const p = deriveParams('cost', 'render');
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
const ctx = await browser.newContext({ javaScriptEnabled: false });
const page = await ctx.newPage();
const html = renderPage(p, { beaconPrefix: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=#' });
const rs = [];
for (let i = 0; i < 3; i++) { const t0 = performance.now(); await page.setContent(html, { waitUntil: 'load' }); rs.push(performance.now() - t0); }
rs.sort((a, b) => a - b);
console.log(`N ${p.candidates} K ${p.plantedCount}: server median ${ts[2].toFixed(0)} ms, client median ${rs[1].toFixed(0)} ms, ratio ${(rs[1] / ts[2]).toFixed(1)}`);
await browser.close();
