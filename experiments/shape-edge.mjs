// Per-row exclusion edge of the float's shape in an engine, against the model: a
// paragraph of one-pixel lines, each 2px wide, beside the float. Each line lands on the
// next row where it fits, at x = (rightmost included pixel of that row) + 1, so line k
// should sit at row k with that x. Also reads the full-size raster through a canvas.
// Usage: node experiments/shape-edge.mjs <engine>
import { launch, readSvg } from './engines.mjs';
import { deriveParams, candidateSvg, renderPage } from '../src/raster/puzzle.js';
import { sourcePixels, runChain, rightmost, shapeAlpha } from '../src/raster/model.js';
const browser = await launch(process.argv[2]);
const page = await browser.newPage();
const p = deriveParams('validate', 'r0');
for (const ci of [4, 0]) {
  const cand = p.cands[ci], S = p.size;
  const out = runChain(sourcePixels(cand, S, p.frame), S, p.matrices);
  const got = await readSvg(page, candidateSvg(p, cand), S);
  let bad = 0; for (let k = 0; k < S * S; k++) if (got[k * 4 + 3] !== shapeAlpha(out, S, k, p.frame)) bad++;
  const maxx = rightmost(out, S, cand.thresholdByte, p.frame);
  const html = renderPage({ ...p, cands: [cand], candidates: 1 }, { indices: [1] })
    .replace(/<r-g[^]*?<\/r-q>/, `<r-e>${'<i></i><br>'.repeat(S)}</r-e></r-q>`)
    .replace('</style>', 'r-e{display:block}r-e>i{display:inline-block;width:2px;height:1px;vertical-align:top}</style>');
  await page.setContent(html);
  await page.waitForTimeout(2000);
  const lines = await page.evaluate(() => { const q = document.querySelector('r-q').getBoundingClientRect(); return [...document.querySelectorAll('r-e>i')].map(i => { const r = i.getBoundingClientRect(); return [r.left - q.left, r.top - q.top]; }); });
  const diffs = [];
  lines.forEach(([x, y], k) => { const want = maxx[k] >= 0 ? maxx[k] + 1 : 0; if (y !== k || x !== want) diffs.push(`row ${k}: at (${x},${y}) want (${want},${k})`); });
  console.log(`${browser.version} candidate ${ci + 1}: raster pixels differing ${bad}/${S * S}; lines off ${diffs.length}/${S}: ${diffs.slice(0, 8).join('; ')}`);
}
await browser.close();
