// Renders each results-page stage SVG (candidateSvg with a box) at its natural size
// and compares every pixel with the integer model, resized by nearest neighbour.
// Usage: node experiments/stage-svg-probe.mjs [chromium|ff|webkit|safari ...]
import { launch } from './engines.mjs';
import { deriveParams, candidateSvg } from '../src/pow/puzzle.js';
import { compute, stageSizes, READOUT_PARTS } from '../src/pow/model.js';
import { STAGE_BOX } from '../src/pow/results.js';

const read = (page, svg, W, H) => page.evaluate(async ({ src, W, H }) => {
  const img = new Image(); img.src = src; await img.decode(); await new Promise(r => setTimeout(r, 200));
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d', { willReadFrequently: true }); ctx.drawImage(img, 0, 0);
  return [...ctx.getImageData(0, 0, W, H).data];
}, { src: 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64'), W, H });

const which = process.argv.slice(2).length ? process.argv.slice(2) : ['chromium'];
for (const name of which) {
  const browser = await launch(name), page = await browser.newPage();
  console.log(`== ${name} ${browser.version}`);
  for (const size of [128, 1088]) {
    const p = deriveParams('probe', `stage-svg-${size}`, { size, candidates: 1 }), cand = p.cands[0], sizes = stageSizes(p.size, p.frame);
    for (let stage = 0; stage <= sizes.length; stage++) {
      const w = sizes[stage] ?? 1, h = sizes[stage] ?? READOUT_PARTS, f = STAGE_BOX / Math.max(w, h), W = w * f, H = h * f;
      const svg = candidateSvg(p, cand, { stages: stage, box: STAGE_BOX }), { image } = compute(p, cand, p.size, { stages: stage });
      const got = await read(page, svg, W, H);
      let bad = 0, blank = 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const k = (y * W + x) * 4, at = (Math.floor(y / f) * p.size + Math.floor(x / f)) * 4;
        if (got[k + 3] === 0) blank++;
        if (got[k] !== image[at] || got[k + 1] !== image[at + 1] || got[k + 2] !== image[at + 2] || got[k + 3] !== 255) bad++;
      }
      const prims = (svg.match(/<fe(Offset|Tile)/g) ?? []).length - (candidateSvg(p, cand, { stages: stage }).match(/<fe(Offset|Tile)/g) ?? []).length;
      console.log(`size ${String(size).padStart(4)} stage ${stage} ${w}x${h} -> ${W}x${H}: ${bad}/${W * H} wrong, ${blank} transparent (${prims} resample offsets/tiles)`);
      if (bad) process.exitCode = 1;
    }
  }
  await page.close(); await browser.close();
}
