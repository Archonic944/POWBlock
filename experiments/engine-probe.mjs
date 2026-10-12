// Which pieces of the raster puzzle does each engine support, and does its filter
// raster match the model? Usage: node experiments/engine-probe.mjs [chromium|firefox|webkit ...]
import * as pw from 'playwright';
import { deriveParams, candidateSvg } from '../src/raster/puzzle.js';
import { sourcePixels, runChain, alphaOf, shapeAlpha } from '../src/raster/model.js';

const probes = {
  'style query on registered length': `<style>@property --w{syntax:"<length>";inherits:false;initial-value:-1px}
    .c{container-type:size;width:10px;height:10px}.t{--w:0px}.x{width:1px;height:1px}@container style(--w: 0px){.x{width:7px}}</style>
    <div class=c><div class=t><div class=x id=r></div></div></div>`,
  'mod/round of cqh': `<style>@property --w{syntax:"<length>";inherits:false;initial-value:-1px}
    .c{container-type:size;width:10px;height:30px}.t{--w:mod(round(100cqh, 1px) * 13 + 2px, 17px)}.x{width:1px;height:1px}@container style(--w: 6px){.x{width:7px}}</style>
    <div class=c><div class=t><div class=x id=r></div></div></div>`,
  'anchor-size height': `<style>.k{position:relative}.p{anchor-name:--a;height:7px;width:5px}.q{position:absolute;top:0;left:0;width:7px;height:anchor-size(--a height)}</style>
    <div class=k><div class=p></div><div class=q id=r></div></div>`,
  'shape-outside svg image': `<style>.f{float:left;width:100px;height:100px;shape-outside:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='100' height='100'%3E%3Crect width='7' height='100'/%3E%3C/svg%3E")}
    i{display:inline-block;width:150px;height:1px;vertical-align:top}.q{width:300px;line-height:1px;font-size:1px}</style>
    <div class=q><div class=f></div><i id=r></i></div>`,
};
const expect = { 'style query on registered length': 7, 'mod/round of cqh': 7, 'anchor-size height': 7, 'shape-outside svg image': 7 };

const which = process.argv.slice(2).length ? process.argv.slice(2) : ['chromium', 'firefox', 'webkit'];
for (const name of which) {
  const browser = await pw[name].launch();
  const page = await browser.newPage();
  console.log(`== ${name} ${browser.version()}`);
  for (const [k, html] of Object.entries(probes)) {
    await page.setContent(`<!doctype html><body style="margin:0">${html}`, { waitUntil: 'load' });
    await page.waitForTimeout(200);
    const v = await page.evaluate(k => { const r = document.getElementById('r'); const b = r.getBoundingClientRect(); return k.startsWith('shape') ? b.left : k.startsWith('anchor') ? b.height : b.width; }, k);
    console.log(`${v === expect[k] ? 'ok  ' : 'FAIL'} ${k}: ${v}`);
  }
  // Pixel exactness of the filter chain at 128 px.
  const p = deriveParams('probe', 'x'), T = 128, cand = p.cands[0];
  const got = await page.evaluate(async ({ src, T }) => { const img = new Image(); img.src = src; await img.decode(); await new Promise(r => setTimeout(r, 300)); const cv = document.createElement('canvas'); cv.width = cv.height = T; const ctx = cv.getContext('2d', { willReadFrequently: true }); ctx.drawImage(img, 0, 0); return [...ctx.getImageData(0, 0, T, T).data]; },
    { src: 'data:image/svg+xml;base64,' + Buffer.from(candidateSvg({ ...p, size: T }, cand)).toString('base64'), T });
  const out = runChain(sourcePixels(cand, T, p.frame), T, p.matrices, p.select);
  let exact = 0, near = 0, nonzero = 0;
  for (let k = 0; k < T * T; k++) { const want = shapeAlpha(out, T, k, p.frame), a = got[k * 4 + 3]; if (a === want) exact++; if (Math.abs(a - want) <= 2) near++; if (a) nonzero++; }
  console.log(`pixels exact ${exact}/${T * T}, within 2: ${near}, nonzero alpha ${nonzero}`);
  await browser.close();
}
