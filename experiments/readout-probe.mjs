// Exercise every byte in each RGB channel through the production SVG readout.
// Usage: node experiments/readout-probe.mjs [chromium|webkit|ff:<path> ...]
import assert from 'node:assert/strict';
import { launch } from './engines.mjs';
import { deriveParams, readoutFilter } from '../src/raster/puzzle.js';
import { READOUT_PARTS } from '../src/raster/model.js';

const p = deriveParams('readout-probe', 'bytes', { size: 128, candidates: 1 });
const cases = [], residues = new Set();
for (let start = 0; start < 256; start += READOUT_PARTS) {
  const colors = Array.from({ length: READOUT_PARTS }, (_, j) => { const v = start + j; return [v, (73 * v + 29) % 256, (151 * v + 107) % 256]; });
  const values = colors.map(rgb => rgb.reduce((sum, v) => sum + v, 0) % p.period);
  values.forEach(v => residues.add(v));
  // Synthetic low bytes must stay inside the filter; production inputs are >=128.
  const fixture = colors.map((rgb, y) => `<feFlood x="0" y="${y}" width="1" height="1" flood-color="rgb(${rgb.join(',')})" result="c${y}"/>`).join('') + `<feMerge result="fixture">${colors.map((_, y) => `<feMergeNode in="c${y}"/>`).join('')}</feMerge>`;
  const filter = readoutFilter(p).replace('in="SourceGraphic"', 'in="fixture"').replace(/(<filter[^>]*>)/, `$1${fixture}`);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${p.size}" height="${p.size}"><defs>${filter}</defs><rect width="${p.size}" height="${p.size}" filter="url(#readout)"/></svg>`;
  cases.push({ values, src: 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64') });
}
assert.equal(residues.size, p.period);
const engines = process.argv.slice(2).length ? process.argv.slice(2) : ['chromium', 'webkit'];
for (const name of engines) {
  const browser = await launch(name), page = await browser.newPage();
  try {
    const result = await page.evaluate(async ({ cases, size, period }) => {
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = size;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      let differing = 0; const examples = [];
      for (let n = 0; n < cases.length; n++) {
        const image = new Image(); image.src = cases[n].src; await image.decode();
        ctx.clearRect(0, 0, size, size); ctx.drawImage(image, 0, 0);
        const pixels = ctx.getImageData(0, 0, size, size).data;
        for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
          const j = Math.floor(y / (period + 1)), row = y % (period + 1);
          const expected = x === 0 && j < 4 && row < period && row !== cases[n].values[j] ? 255 : 0;
          const actual = pixels[(y * size + x) * 4 + 3];
          if (actual !== expected) { differing++; if (examples.length < 3) examples.push({ firstByte: n * 4, x, y, expected, actual }); }
        }
      }
      return { differing, examples };
    }, { cases, size: p.size, period: p.period });
    console.log(`${name} ${browser.version}: 256 bytes per channel, ${p.period} residues, ${result.differing} differing alpha pixels${result.differing ? ' ' + JSON.stringify(result.examples) : ''}`);
    if (result.differing) process.exitCode = 1;
  } finally { await page.close(); await browser.close(); }
}
