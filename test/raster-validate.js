// Checks the raster puzzle against Chromium: pixel exactness of the chain at 64x64,
// every paragraph height at full size, and the raster time per candidate.
// Usage: node test/raster-validate.js [nonces]
import { chromium } from 'playwright';
// CHROME_CHANNEL=chrome tests the installed Google Chrome, CHROME_PATH a given binary;
// otherwise Playwright's bundled Chromium is used.
const launchOptions = () => process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : process.env.CHROME_CHANNEL ? { channel: process.env.CHROME_CHANNEL } : {};
import { deriveParams, candidateSvg, renderPage } from '../src/raster/puzzle.js';
import { sourcePixels, runChain, alphaOf, evaluateCandidate, shapeAlpha } from '../src/raster/model.js';

const count = Number(process.argv[2] ?? 3);
const browser = await chromium.launch(launchOptions());
const page = await browser.newPage();
let allOk = true;
for (let i = 0; i < count; i++) {
  const p = deriveParams('validate', `r${i}`);
  // 1. Pixel exactness at 128x128 through a canvas (alpha = mean of the last blend output).
  const T = 128, small = { ...p, size: T };
  const cand = p.cands[0];
  const got = await page.evaluate(async ({ src, T }) => { const img = new Image(); img.src = src; await img.decode(); await new Promise(r => setTimeout(r, 200)); const cv = document.createElement('canvas'); cv.width = cv.height = T; const ctx = cv.getContext('2d', { willReadFrequently: true }); ctx.drawImage(img, 0, 0); return [...ctx.getImageData(0, 0, T, T).data]; },
    { src: 'data:image/svg+xml;base64,' + Buffer.from(candidateSvg(small, cand)).toString('base64'), T });
  const out = runChain(sourcePixels(cand, T, p.frame), T, p.matrices, p.select);
  let exact = 0; for (let k = 0; k < T * T; k++) if (got[k * 4 + 3] === shapeAlpha(out, T, k, p.frame)) exact++;
  // 2. Paragraph heights for every candidate on the real page, versus the model.
  await page.setContent(renderPage(p));
  await page.waitForTimeout(1500);
  const blink = await page.evaluate(() => [...document.querySelectorAll('r-k')].map(k => [...k.querySelectorAll('r-p')].map(q => q.getBoundingClientRect().height)));
  const ms = await page.evaluate(() => { const f = document.querySelector('r-f'); const t0 = performance.now(); f.style.width = f.style.height = '513px'; void document.body.offsetHeight; return performance.now() - t0; });
  let heightsOk = 0;
  const details = [];
  p.cands.forEach((c, n) => { const m = evaluateCandidate(p, c).heights; const same = m.join() === blink[n].join(); if (same) heightsOk++; details.push(`${n + 1}:${m.join('/')}${same ? '' : '!=' + blink[n].join('/')}`); });
  const ok = exact === T * T && heightsOk === p.candidates;
  allOk &&= ok;
  console.log(`nonce r${i}: pixels ${exact}/${T * T}, heights ${heightsOk}/${p.candidates} ${ok ? 'OK' : 'FAIL'}; planted ${p.planted.join(',')}; one raster ${ms.toFixed(0)} ms; ${details.join(' ')}`);
}
await browser.close();
process.exitCode = allOk ? 0 : 1;
