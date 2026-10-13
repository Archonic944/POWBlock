// Probes the chain as it was before the torus and the digest (commit 9560cfd), whose
// structure it rebuilds; experiments/stage-probe.mjs covers the current chain.
// Engine-agnostic probe: writes a page whose features paint colored boxes and whose
// filter stages render as 128 px images, plus the model's expected stage pixels.
// Any browser can screenshot it; screenshot-check.py compares. No script in the page.
// Usage: node experiments/screenshot-probe.mjs <outdir>
import fs from 'node:fs';
import { deriveParams, candidateSvg } from '../src/raster/puzzle.js';
import { sourcePixels } from '../src/raster/model.js';

const out = process.argv[2];
fs.mkdirSync(out, { recursive: true });
const T = 128;
const p = deriveParams('probe', 'x'), cand = p.cands[0];
const src = sourcePixels(cand, T, p.frame);
const fin = t => t <= 0 ? 0 : t >= 765 ? 255 : Math.floor((2 * t + 3) / 6);
const model = [['source', src]];
let cur = src;
p.matrices.slice(0, 2).forEach((m, r) => {
  const d = new Uint8Array(T * T * 4);
  for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) { const i = (y * T + x) * 4, sx = x + 2 * src[i] - 255, sy = y + 2 * src[i + 1] - 255; if (sx >= 0 && sx < T && sy >= 0 && sy < T) { const j = (sy * T + sx) * 4; d[i] = cur[j]; d[i + 1] = cur[j + 1]; d[i + 2] = cur[j + 2]; } }
  model.push([`r${r} displace`, d]);
  const b = new Uint8Array(T * T * 4);
  for (let i = 0; i < T * T * 4; i += 4) for (let c = 0; c < 3; c++) b[i + c] = Math.abs(d[i + c] - src[i + c]);
  model.push([`r${r} blend`, b]);
  const e = m.map(v => Math.round(v * 3)), bias = [4, 9, 14].map(k => 3 * Math.round(m[k] * 255));
  const c = new Uint8Array(T * T * 4);
  for (let i = 0; i < T * T * 4; i += 4) for (let k = 0; k < 3; k++) c[i + k] = fin(e[k * 5] * b[i] + e[k * 5 + 1] * b[i + 1] + e[k * 5 + 2] * b[i + 2] + bias[k]);
  model.push([`r${r} matrix`, c]);
  cur = c;
});
function svgUpTo(n) {
  let chain = `<feOffset in="SourceGraphic" dx="0" dy="0" result="s0"/>`;
  const prims = [];
  p.matrices.slice(0, 2).forEach(m => {
    prims.push(i => `<feDisplacementMap in="s${i}" in2="SourceGraphic" scale="510" xChannelSelector="R" yChannelSelector="G" result="s${i + 1}"/>`);
    prims.push(i => `<feBlend in="s${i}" in2="SourceGraphic" mode="difference" result="s${i + 1}"/>`);
    prims.push(i => `<feColorMatrix in="s${i}" type="matrix" values="${m.map(x => +x.toFixed(9)).join(' ')}" result="s${i + 1}"/>`);
  });
  for (let i = 0; i < n; i++) chain += prims[i](i);
  // Opaque black underneath so pixels the model leaves transparent read as black.
  return candidateSvg({ ...p, size: T, matrices: p.matrices.slice(0, 1) }, cand)
    .replace(/<filter id="x"([^>]*)>.*?<\/filter>/s, `<filter id="x"$1>${chain}</filter>`)
    .replace(/<clipPath.*?<\/clipPath>/s, '').replace('<g clip-path="url(#k)">', `<rect width="${T}" height="${T}"/><g>`);
}
const imgs = model.map((_, n) => `<img style="position:absolute;left:${n * 140}px;top:60px;width:${T}px;height:${T}px" src="data:image/svg+xml;base64,${Buffer.from(svgUpTo(n)).toString('base64')}">`).join('');
const box = (i, cls) => `<div class="${cls}" style="position:absolute;left:${i * 30}px;top:0"></div>`;
const html = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;background:#fff}
@property --w{syntax:"<length>";inherits:false;initial-value:-1px}
.sq{container-type:size;width:20px;height:20px}.sq>div{--w:0px;width:20px;height:20px}.sq>div>i{display:block;width:20px;height:20px;background:red}
@container style(--w: 0px){.sq>div>i{background:lime}}
.md{container-type:size;width:20px;height:30px}.md>div{--w:mod(round(100cqh, 1px) * 13 + 2px, 17px);width:20px;height:20px}.md>div>i{display:block;width:20px;height:20px;background:red}
@container style(--w: 1px){.md>div>i{background:lime}}
.an{width:20px;height:40px;background:red}.an>b{display:block;anchor-name:--a;width:1px;height:20px}.an>u{position:absolute;left:0;top:0;width:20px;height:anchor-size(--a height);background:lime}
.so{width:60px;height:20px;line-height:20px;font-size:1px;background:red}.so>s{float:left;width:20px;height:20px;shape-outside:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='20' height='20'%3E%3Crect width='3' height='20'/%3E%3C/svg%3E")}.so>i{display:inline-block;width:20px;height:20px;background:lime;vertical-align:top}
</style></head><body>
${box(0, 'sq').replace('></div>', '><div><i></i></div></div>')}
${box(1, 'md').replace('></div>', '><div><i></i></div></div>')}
${box(2, 'an').replace('></div>', ' style="position:absolute;left:60px;top:0"><b></b><u></u></div>').replace('style="position:absolute;left:60px;top:0" style="position:absolute;left:60px;top:0"', 'style="position:absolute;left:60px;top:0"')}
<div class="so" style="position:absolute;left:90px;top:0"><s></s><i></i></div>
${imgs}</body></html>`;
fs.writeFileSync(`${out}/probe.html`, html);
fs.writeFileSync(`${out}/expected.json`, JSON.stringify({ T, stages: model.map(([name, px]) => [name, Array.from(px)]) }));
console.log(`wrote ${out}/probe.html with ${model.length} stages`);
