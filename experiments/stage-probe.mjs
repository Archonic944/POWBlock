// Compare each complete shrinking stage, then the four readout strips, with the
// integer model. Every pixel's alpha and each opaque pixel's RGB must agree.
// Usage: node experiments/stage-probe.mjs [chromium|firefox|webkit|ff:<path> ...]
import { launch, readSvg } from './engines.mjs';
import { deriveParams, candidateSvg } from '../src/raster/puzzle.js';
import { compute, finalImage, stageSizes } from '../src/raster/model.js';

const T = 128;
const p = deriveParams('probe', 'x', { size: T, candidates: 1 }), cand = p.cands[0];
const which = process.argv.slice(2).length ? process.argv.slice(2) : ['chromium', 'firefox', 'webkit'];
function compare(name, got, want) {
  let bad = 0, maxd = 0; const examples = [];
  for (let k = 0; k < T * T; k++) for (let c = 0; c < 4; c++) {
    if (c !== 3 && want[k * 4 + 3] !== 255) continue;
    const d = got[k * 4 + c] - want[k * 4 + c]; if (!d) continue;
    bad++; maxd = Math.max(maxd, Math.abs(d));
    if (examples.length < 3) examples.push(`(${k % T},${k / T | 0},c${c}: got ${got[k * 4 + c]} want ${want[k * 4 + c]})`);
  }
  console.log(`${name.padEnd(12)} values differing ${bad}${bad ? ` max ${maxd} ${examples.join(' ')}` : ''}`);
  if (bad) process.exitCode = 1;
}
for (const name of which) {
  const browser = await launch(name), page = await browser.newPage();
  console.log(`== ${name} ${browser.version}`);
  const sizes = stageSizes(T, p.frame);
  for (let stages = 0; stages <= sizes.length; stages++) {
    compare(stages ? `stage ${stages}` : 'source', await readSvg(page, candidateSvg(p, cand, { stages }), T), compute(p, cand, T, { stages }).image);
  }
  const got = await readSvg(page, candidateSvg(p, cand), T), { alpha } = finalImage(p, cand);
  let exact = 0; for (let k = 0; k < T * T; k++) if (got[k * 4 + 3] === alpha[k]) exact++;
  console.log(`slits        alpha exact ${exact}/${T * T}`);
  if (exact !== T * T) process.exitCode = 1;
  await page.close(); await browser.close();
}
