// Probes the chain as it was before the torus and the digest (commit 9560cfd), whose
// structure it rebuilds; experiments/stage-probe.mjs covers the current chain.
// Per-stage comparison of each engine's SVG filter raster with the integer model.
// Builds partial chains (source, +displacement, +blend, +matrix, second round...) and
// reads back RGB through a canvas. All stages are opaque, so readback is exact.
import * as pw from 'playwright';
import { deriveParams, candidateSvg } from '../src/raster/puzzle.js';
import { sourcePixels } from '../src/raster/model.js';

const T = 128;
const p = deriveParams('probe', 'x'), cand = p.cands[0];
const src = sourcePixels(cand, T, p.frame);
const fin = t => t <= 0 ? 0 : t >= 765 ? 255 : Math.floor((2 * t + 3) / 6);

// Model stages.
function stages() {
  const out = [['source', src]];
  let cur = src;
  p.matrices.slice(0, 2).forEach((m, r) => {
    const d = new Uint8Array(T * T * 4);
    for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) {
      const i = (y * T + x) * 4, sx = x + 2 * src[i] - 255, sy = y + 2 * src[i + 1] - 255;
      if (sx >= 0 && sx < T && sy >= 0 && sy < T) { const j = (sy * T + sx) * 4; d[i] = cur[j]; d[i + 1] = cur[j + 1]; d[i + 2] = cur[j + 2]; d[i + 3] = 255; }
    }
    out.push([`r${r} displace`, d]);
    const b = new Uint8Array(T * T * 4);
    for (let i = 0; i < T * T * 4; i += 4) { for (let c = 0; c < 3; c++) b[i + c] = Math.abs(d[i + c] - src[i + c]); b[i + 3] = 255; }
    out.push([`r${r} blend`, b]);
    const e = m.map(v => Math.round(v * 3)), bias = [4, 9, 14].map(k => 3 * Math.round(m[k] * 255));
    const c = new Uint8Array(T * T * 4);
    for (let i = 0; i < T * T * 4; i += 4) { for (let k = 0; k < 3; k++) c[i + k] = fin(e[k * 5] * b[i] + e[k * 5 + 1] * b[i + 1] + e[k * 5 + 2] * b[i + 2] + bias[k]); c[i + 3] = 255; }
    out.push([`r${r} matrix`, c]);
    cur = c;
  });
  return out;
}

// SVG for a chain truncated after `n` primitives (0 = source only).
function svgUpTo(n) {
  let chain = `<feOffset in="SourceGraphic" dx="0" dy="0" result="s0"/>`, k = 0;
  const prims = [];
  p.matrices.slice(0, 2).forEach(m => {
    prims.push(i => `<feDisplacementMap in="s${i}" in2="SourceGraphic" scale="510" xChannelSelector="R" yChannelSelector="G" result="s${i + 1}"/>`);
    prims.push(i => `<feBlend in="s${i}" in2="SourceGraphic" mode="difference" result="s${i + 1}"/>`);
    prims.push(i => `<feColorMatrix in="s${i}" type="matrix" values="${m.map(x => +x.toFixed(9)).join(' ')}" result="s${i + 1}"/>`);
  });
  for (let i = 0; i < n; i++) chain += prims[i](i);
  const full = candidateSvg({ ...p, size: T, matrices: p.matrices.slice(0, 1) }, cand);
  return full.replace(/<filter id="x"([^>]*)>.*?<\/filter>/s, `<filter id="x"$1>${chain}</filter>`).replace(/<clipPath.*?<\/clipPath>/s, '').replace('<g clip-path="url(#k)">', '<g>');
}

const which = process.argv.slice(2).length ? process.argv.slice(2) : ['chromium', 'firefox', 'webkit'];
const model = stages();
if (process.env.DUMP) { console.log(svgUpTo(Number(process.env.DUMP)).replace(/<pattern.*?<\/pattern>/gs, "[pat]")); process.exit(0); }
for (const name of which) {
  const browser = await pw[name].launch(); const page = await browser.newPage();
  console.log(`== ${name} ${browser.version()}`);
  for (let n = 0; n < model.length; n++) {
    const got = await page.evaluate(async ({ src, T }) => { const img = new Image(); img.src = src; await img.decode(); await new Promise(r => setTimeout(r, 200)); const cv = document.createElement('canvas'); cv.width = cv.height = T; const ctx = cv.getContext('2d', { willReadFrequently: true }); ctx.drawImage(img, 0, 0); return [...ctx.getImageData(0, 0, T, T).data]; },
      { src: 'data:image/svg+xml;base64,' + Buffer.from(svgUpTo(n)).toString('base64'), T });
    const want = model[n][1];
    let bad = 0, maxd = 0, ex = []; const hist = {};
    for (let i = 0; i < T * T * 4; i++) { if (i % 4 === 3) continue; const d = got[i] - want[i]; if (d) { bad++; maxd = Math.max(maxd, Math.abs(d)); hist[d] = (hist[d] || 0) + 1; if (ex.length < 4) ex.push(`(${(i >> 2) % T},${(i >> 2) / T | 0},c${i % 4}: got ${got[i]} want ${want[i]})`); } }
    const top = Object.entries(hist).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([d, c]) => `${d}:${c}`).join(' ');
    console.log(`${model[n][0].padEnd(12)} channels differing ${bad}/${T * T * 3} max ${maxd} diffs ${top} ${ex.join(' ')}`);
  }
  await browser.close();
}
