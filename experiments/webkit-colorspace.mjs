// Probes the chain as it was before the torus and the digest (commit 9560cfd), whose
// structure it rebuilds; experiments/stage-probe.mjs covers the current chain.
// Which part of the chain makes WebKit round-trip values through 8-bit linearRGB?
// Renders the flood map + first displacement in variants and compares with the model.
// Usage: node experiments/webkit-colorspace.mjs <engine>
import { launch, readSvg } from './engines.mjs';
import { deriveParams, candidateSvg, floodMap } from '../src/raster/puzzle.js';
import { sourcePixels } from '../src/raster/model.js';
const T = 128, p = deriveParams('probe', 'x'), cand = p.cands[0], small = { ...p, size: T };
const src = sourcePixels(cand, T, p.frame);
const want = new Uint8Array(T * T * 4);
for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) {
  const i = (y * T + x) * 4, sx = x + 2 * src[i] - 255, sy = y + 2 * src[i + 1] - 255;
  if (sx >= 0 && sx < T && sy >= 0 && sy < T) { const j = (sy * T + sx) * 4; want[i] = src[j]; want[i + 1] = src[j + 1]; want[i + 2] = src[j + 2]; }
}
const wrap = chain => candidateSvg(small, cand).replace(/<filter id="x"([^>]*)>.*?<\/filter>/s, `<filter id="x"$1>${chain}</filter>`).replace(/<clipPath.*?<\/clipPath>/s, '').replace('<g clip-path="url(#k)">', '<g>');
const disp = inp => `<feDisplacementMap in="${inp}" in2="map" scale="510" xChannelSelector="R" yChannelSelector="G"/>`;
const allSrgb = s => s.replace(/<fe(Flood|Merge|Tile|Offset|DisplacementMap)( |>)/g, '<fe$1 color-interpolation-filters="sRGB"$2');
const variants = {
  'as built (feOffset s0)': wrap(floodMap(small, cand) + `<feOffset in="SourceGraphic" dx="0" dy="0" result="s0"/>` + disp('s0')),
  'sRGB on every primitive': allSrgb(wrap(floodMap(small, cand) + `<feOffset in="SourceGraphic" dx="0" dy="0" result="s0"/>` + disp('s0'))),
  'in = SourceGraphic': wrap(floodMap(small, cand) + disp('SourceGraphic')),
};
const browser = await launch(process.argv[2]); const page = await browser.newPage();
console.log(browser.version);
for (const [name, svg] of Object.entries(variants)) {
  const got = await readSvg(page, svg, T);
  let bad = 0; const pairs = {};
  for (let i = 0; i < T * T * 4; i++) { if (i % 4 === 3) continue; if (got[i] !== want[i]) { bad++; const k = `${want[i]}->${got[i]}`; pairs[k] = (pairs[k] || 0) + 1; } }
  console.log(`${name.padEnd(26)} differing ${bad}/${T * T * 3} ${Object.entries(pairs).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => `${k}:${v}`).join(' ')}`);
}
await browser.close();
