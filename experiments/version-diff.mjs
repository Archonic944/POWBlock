// Where does a given Chrome disagree with the model: raster pixels at full size, or the
// shape layout? Usage: CHROME_PATH=... node experiments/version-diff.mjs
import { chromium } from 'playwright';
import { deriveParams, candidateSvg, renderPage, evaluateCandidate } from '../src/raster/puzzle.js';
import { sourcePixels, runChain, alphaOf, rightmost } from '../src/raster/model.js';
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
console.log('browser', browser.version());
const page = await browser.newPage();
const p = deriveParams('raster-test', 'm0');
for (const ci of [0, 1]) {
  const cand = p.cands[ci], S = p.size;
  const got = await page.evaluate(async ({ src, S }) => { const img = new Image(); img.src = src; await img.decode(); await new Promise(r => setTimeout(r, 300)); const cv = document.createElement('canvas'); cv.width = cv.height = S; const ctx = cv.getContext('2d', { willReadFrequently: true }); ctx.drawImage(img, 0, 0); return [...ctx.getImageData(0, 0, S, S).data].filter((_, i) => i % 4 === 3); },
    { src: 'data:image/svg+xml;base64,' + Buffer.from(candidateSvg(p, cand)).toString('base64'), S });
  const out = runChain(sourcePixels(cand, S, p.frame), S, p.matrices);
  let bad = 0, maxd = 0, first = null;
  for (let k = 0; k < S * S; k++) { const d = Math.abs(got[k] - (k % S === S - 1 ? 0 : alphaOf(out, k * 4))); if (d) { bad++; maxd = Math.max(maxd, d); first ??= [k % S, (k / S) | 0, got[k], alphaOf(out, k * 4)]; } }
  // rows whose rightmost above-threshold pixel differs
  const mine = rightmost(out, S, cand.thresholdByte);
  const theirs = []; for (let y = 0; y < S; y++) { let m = -1; for (let x = 0; x < S; x++) if (got[y * S + x] > cand.thresholdByte) m = x; theirs.push(m); }
  const rows = mine.reduce((a, m, y) => a + (m !== theirs[y]), 0);
  console.log(`cand ${ci + 1}: pixels differing ${bad}/${S * S} max ${maxd} first ${first}; rows with different edge ${rows}`);
}
await page.setContent(renderPage(p)); await page.waitForTimeout(1500);
const blink = await page.evaluate(() => [...document.querySelectorAll('r-k')].map(k => [...k.querySelectorAll('r-p')].map(q => q.getBoundingClientRect().height)));
p.cands.forEach((c, n) => console.log(`cand ${n + 1} heights blink ${blink[n]} model ${evaluateCandidate(p, c).heights}`));
await browser.close();
