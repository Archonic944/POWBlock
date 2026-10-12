// Per-stage comparison of each engine's filter raster with the integer model, for the
// chain as puzzle.js builds it: the flood-built map, then two rounds of displacement,
// difference blend and color matrix, and finally the alpha of the full chain.
// Usage: node experiments/stage-probe.mjs [chromium|firefox|webkit|ff:<firefox path> ...]
import { launch, readSvg } from './engines.mjs';
import { deriveParams, candidateSvg, floodMap, FOLD_TABLE } from '../src/raster/puzzle.js';
import { sourcePixels, runChain, alphaOf, matrixValue, shapeAlpha, fold } from '../src/raster/model.js';

const T = 128;
const p = deriveParams('probe', 'x'), cand = p.cands[0];
const src = sourcePixels(cand, T, p.frame);

function stages() {
  const map = new Uint8Array(src); for (let i = 2; i < map.length; i += 4) map[i] = 0;
  const out = [['map', map], ['source', src]];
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
    const e = m.map(v => Math.round(v * 2)), bias = [4, 9, 14].map(k => 2 * Math.floor(m[k] * 255));
    const c = new Uint8Array(T * T * 4);
    for (let i = 0; i < T * T * 4; i += 4) { for (let k = 0; k < 3; k++) c[i + k] = matrixValue(e[k * 5] * b[i] + e[k * 5 + 1] * b[i + 1] + e[k * 5 + 2] * b[i + 2] + bias[k]); c[i + 3] = 255; }
    out.push([`r${r} matrix`, c]);
    const f = c.map((v, i) => i % 4 === 3 ? v : fold(v));
    out.push([`r${r} fold`, f]);
    cur = f;
  });
  return out;
}

// SVG for the chain truncated after `n` primitives (0 = the map itself, 1 = source).
function svgUpTo(n) {
  const small = { ...p, size: T };
  let chain = floodMap(small, cand), k = 0;
  const prims = [i => `<feOffset in="SourceGraphic" dx="0" dy="0" result="s0"/>`];
  p.matrices.slice(0, 2).forEach(m => {
    prims.push(i => `<feDisplacementMap in="s${i}" in2="map" scale="510" xChannelSelector="R" yChannelSelector="G" result="s${i + 1}"/>`);
    prims.push(i => `<feBlend in="s${i}" in2="SourceGraphic" mode="difference" result="s${i + 1}"/>`);
    prims.push(i => `<feColorMatrix in="s${i}" type="matrix" values="${m.map(x => +x.toFixed(9)).join(' ')}" result="s${i + 1}"/>`);
    prims.push(i => `<feComponentTransfer in="s${i}" result="s${i + 1}">${['R', 'G', 'B'].map(c => `<feFunc${c} type="table" tableValues="${FOLD_TABLE}"/>`).join('')}</feComponentTransfer>`);
  });
  for (let i = 0; i < n; i++) chain += prims[i](i - 1);
  if (n === 0) chain += `<feOffset in="map" dx="0" dy="0"/>`;
  return candidateSvg(small, cand)
    .replace(/<filter id="x"([^>]*)>.*?<\/filter>/s, `<filter id="x"$1>${chain}</filter>`)
    .replace(/<clipPath.*?<\/clipPath>/s, '').replace('<g clip-path="url(#k)">', '<g>');
}

const which = process.argv.slice(2).length ? process.argv.slice(2) : ['chromium', 'firefox', 'webkit'];
const model = stages();
for (const name of which) {
  const browser = await launch(name); const page = await browser.newPage();
  console.log(`== ${name} ${browser.version}`);
  for (let n = 0; n < model.length; n++) {
    const got = await readSvg(page, svgUpTo(n), T);
    const want = model[n][1];
    let bad = 0, maxd = 0, ex = []; const hist = {};
    for (let i = 0; i < T * T * 4; i++) { if (i % 4 === 3) continue; const d = got[i] - want[i]; if (d) { bad++; maxd = Math.max(maxd, Math.abs(d)); hist[d] = (hist[d] || 0) + 1; if (ex.length < 3) ex.push(`(${(i >> 2) % T},${(i >> 2) / T | 0},c${i % 4}: got ${got[i]} want ${want[i]})`); } }
    const top = Object.entries(hist).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([d, c]) => `${d}:${c}`).join(' ');
    if (bad) {
      const alpha = {}, pairs = {}, perC = [0, 0, 0];
      for (let i = 0; i < T * T * 4; i += 4) { alpha[got[i + 3]] = (alpha[got[i + 3]] || 0) + 1; for (let c = 0; c < 3; c++) if (got[i + c] !== want[i + c]) { perC[c]++; const k = `${want[i + c]}->${got[i + c]}`; pairs[k] = (pairs[k] || 0) + 1; } }
      console.log('  alpha', alpha, 'per channel', perC, 'value pairs', Object.entries(pairs).sort((a, b) => b[1] - a[1]).slice(0, 16).map(([k, v]) => `${k}:${v}`).join(' '));
    }
    console.log(`${model[n][0].padEnd(12)} channels differing ${bad}/${T * T * 3}${bad ? ` max ${maxd} diffs ${top} ${ex.join(' ')}` : ''}`);
    if (bad) process.exitCode = 1;
  }
  // Alpha of the full chain at 128 px.
  const got = await readSvg(page, candidateSvg({ ...p, size: T }, cand), T);
  const out = runChain(sourcePixels(cand, T, p.frame), T, p.matrices, p.select);
  let exact = 0, near = 0;
  for (let k = 0; k < T * T; k++) { const want = shapeAlpha(out, T, k, p.frame), a = got[k * 4 + 3]; if (a === want) exact++; if (Math.abs(a - want) <= 2) near++; }
  console.log(`full chain   alpha exact ${exact}/${T * T}, within 2: ${near}`);
  if (exact !== T * T) process.exitCode = 1;
  await page.close(); await browser.close();
}
