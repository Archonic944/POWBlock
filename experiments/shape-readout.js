// End-to-end check: the server's model predicts the row at which a fixed-width line
// lands beside the float, and Blink is asked where it actually put the line.
import { chromium } from 'playwright';
import { runChain } from './chain-model.js';
import zlib from 'node:zlib';
function png(w, h, px) {
  const rows = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { rows[y * (w * 4 + 1)] = 0; rows.set(px.subarray(y * w * 4, (y + 1) * w * 4), y * (w * 4 + 1) + 1); }
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td) >>> 0); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return 'data:image/png;base64,' + Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]).toString('base64');
}
const svgData = s => 'data:image/svg+xml;base64,' + Buffer.from(s).toString('base64');
const S = Number(process.env.S ?? 512), ROUNDS = Number(process.env.ROUNDS ?? 8), K = Number(process.env.K ?? 1);
function lcg(seed) { let x = seed >>> 0; return () => (x = (x * 1664525 + 1013904223) >>> 0); }
function candidate(seed) {
  const r = lcg(seed);
  // Color pattern: only the blue channel carries color; period 41x29.
  const rects = Array.from({ length: 14 }, () => ({ x: r() % 41, y: r() % 29, w: 2 + r() % 6, h: 2 + r() % 5, c: [0, 0, r() % 256] }));
  const bg = [0, 0, r() % 256];
  const matrices = Array.from({ length: ROUNDS * K }, () => { const m = []; for (let i = 0; i < 3; i++) { for (let j = 0; j < 3; j++) m.push(r() % 7 - 3); m.push(0); m.push(((r() % 101) - 50) / 255); } m.push(0, 0, 0, 0, 1); return m; });
  const tables = Array.from({ length: ROUNDS }, () => [0, 1, 2].map(() => Array.from({ length: 64 }, () => r() % 256)));
  // Displacement field: a second vector pattern with period 37x31, coprime to the color
  // pattern's 41x29, so the chain is not periodic within the raster. Its R and G stay in
  // [96, 160) so offsets stay within about 64 px. It is rendered by feImage from an
  // element id, which needs no subresource and rasterizes synchronously.
  // Field pattern: red and green carry the displacement, period 37x31. The two patterns
  // are drawn as two rects composited with plus-lighter, so SourceGraphic holds both and
  // the chain can read the field from SourceGraphic without any feImage.
  const frects = Array.from({ length: 16 }, () => ({ x: r() % 37, y: r() % 31, w: 2 + r() % 7, h: 2 + r() % 6, c: [96 + r() % 64, 96 + r() % 64, 0] }));
  const fieldPat = { w: 37, h: 31, dx: 0, dy: 0, rects: frects, bg: [96 + r() % 64, 96 + r() % 64, 0] };
  return { pat: { w: 41, h: 29, dx: r() % 41, dy: r() % 29, rects, bg }, matrices, tables, fieldPat };
}
function svgOf(c, withFilter = true, size = S) {
  let chain = `<feOffset in="SourceGraphic" dx="0" dy="0" result="s0"/>`; let n = 0;
  for (let i = 0; i < ROUNDS; i++) {
    chain += `<feDisplacementMap in="s${n}" in2="SourceGraphic" scale="510" xChannelSelector="R" yChannelSelector="G" result="s${n + 1}"/>`; n++;
    chain += `<feBlend in="s${n}" in2="SourceGraphic" mode="difference" result="s${n + 1}"/>`; n++;
    for (let k = 0; k < K; k++) { chain += `<feColorMatrix in="s${n}" type="matrix" values="${c.matrices[i * K + k].map(v => +v.toFixed(6)).join(' ')}" result="s${n + 1}"/>`; n++; }
  }
  // final alpha = mean of the channels; the exact value is a multiple of 1/3, never a rounding tie
  chain += `<feColorMatrix in="s${n}" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0.333333333 0.333333333 0.333333333 0 0"/>`;
  const rectsOf = pat => pat.rects.map(q => `<rect x="${q.x}" y="${q.y}" width="${q.w}" height="${q.h}" fill="rgb(${q.c.join(',')})"/>`).join('');
  const fp = c.fieldPat;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><defs>` +
    `<pattern id="pt" width="${c.pat.w}" height="${c.pat.h}" patternUnits="userSpaceOnUse" patternTransform="translate(${c.pat.dx} ${c.pat.dy})"><rect width="${c.pat.w}" height="${c.pat.h}" fill="rgb(${c.pat.bg.join(',')})"/>${rectsOf(c.pat)}</pattern>` +
    `<pattern id="fp" width="${fp.w}" height="${fp.h}" patternUnits="userSpaceOnUse"><rect width="${fp.w}" height="${fp.h}" fill="rgb(${fp.bg.join(',')})"/>${rectsOf(fp)}</pattern>` +
    `${withFilter ? `<filter id="f" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB">${chain}</filter>` : ''}</defs>` +
    `<g${withFilter ? ' filter="url(#f)"' : ''}><rect width="${size}" height="${size}" fill="url(#fp)"/><rect width="${size}" height="${size}" fill="url(#pt)" style="mix-blend-mode:plus-lighter"/></g></svg>`;
}
// Server-side raster of the pattern: later rects paint over earlier ones; a pixel is
// covered when its center lies inside the rect (crispEdges, integer geometry).
function patternPixels(pat, size) {
  const out = new Uint8Array(size * size * 4);
  const { w, h, dx, dy, rects, bg } = pat;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const px = ((x - dx) % w + w) % w, py = ((y - dy) % h + h) % h;
    let col = bg ?? null;
    for (const q of rects) if (px >= q.x && px < q.x + q.w && py >= q.y && py < q.y + q.h) col = q.c;
    const i = (y * size + x) * 4;
    if (col) { out[i] = col[0]; out[i + 1] = col[1]; out[i + 2] = col[2]; out[i + 3] = 255; }
  }
  return out;
}
// The composited source: red and green from the field pattern, blue from the color pattern.
function sourcePixels(c, size = S) {
  const a = patternPixels(c.fieldPat, size), b = patternPixels(c.pat, size);
  for (let i = 0; i < a.length; i += 4) a[i + 2] = b[i + 2];
  return a;
}
const browser = await chromium.launch(); const page = await browser.newPage();
for (const seed of (process.env.SEEDS ?? "1,2,3,4,5,6").split(",").map(Number)) {
  const c = candidate(seed);
  // 1. Does the JavaScript pattern raster match Blink's rendering of the unfiltered SVG?
  const blinkSrc = await page.evaluate(async (src) => { const img = new Image(); img.src = src; await img.decode(); const cv = document.createElement('canvas'); cv.width = cv.height = 512; const ctx = cv.getContext('2d', { willReadFrequently: true }); ctx.drawImage(img, 0, 0); return [...ctx.getImageData(0, 0, 512, 512).data]; }, svgData(svgOf(c, false)));
  const mine = sourcePixels(c);
  let srcDiff = 0; for (let i = 0; i < mine.length; i++) if (mine[i] !== blinkSrc[i]) srcDiff++;
  // 2. Model: final alpha = round-half-up((R + G + B) / 3). Pick a threshold giving about 4% coverage.
  const out = runChain(mine, S, ROUNDS, c.matrices, null, null, true);
  const alpha = new Uint8Array(S * S);
  const hist = new Int32Array(256);
  for (let i = 0; i < S * S; i++) { alpha[i] = Math.floor((out[i * 4] + out[i * 4 + 1] + out[i * 4 + 2]) / 3 + 0.5); hist[alpha[i]]++; }
  // Threshold with coverage closest to 4%.
  let t = 255, acc = 0, best = 255, bestErr = 1;
  for (let v = 255; v >= 0; v--) { const err = Math.abs(acc / (S * S) - 0.04); if (err < bestErr) { bestErr = err; best = v; } acc += hist[v]; }
  t = best;
  // t is now the largest value such that alpha > t covers about 4%; Blink compares against threshold * 255
  const thresholdCss = ((t + 0.5) / 255).toFixed(6);
  const extents = rule => { const mx = new Int32Array(S).fill(-1); let covered = 0;
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) { const a = alpha[y * S + x]; if (rule === '>' ? a > t : a >= t) { mx[y] = x; covered++; } } return { mx, covered }; };
  const gt = extents('>'), ge = extents('>=');
  // 2b. Pixel exactness of the full chain at 64x64 through a canvas (alpha channel = mean).
  const smallExact = await (async () => {
    const SS = 64; const mineS = sourcePixels(c, SS);
    const outS = runChain(mineS, SS, ROUNDS, c.matrices, null, null, true);
    const got = await page.evaluate(async (src) => { const img = new Image(); img.src = src; await img.decode(); await new Promise(r => setTimeout(r, 200)); const cv = document.createElement('canvas'); cv.width = cv.height = 64; const ctx = cv.getContext('2d', { willReadFrequently: true }); ctx.drawImage(img, 0, 0); return [...ctx.getImageData(0, 0, 64, 64).data]; }, svgData(svgOf(c, true, SS)));
    let ok = 0; for (let i = 0; i < SS * SS; i++) if (got[i * 4 + 3] === Math.floor((outS[i * 4] + outS[i * 4 + 1] + outS[i * 4 + 2]) / 3 + 0.5)) ok++;
    return `${ok}/${SS * SS}`;
  })();
  // 3. Readout: four stacked lines of decreasing widths, each on its own row sequence.
  const W = S + 200;
  const Ls = [600, 560, 520, 480];
  const data = svgData(svgOf(c, true));
  const blink = await page.evaluate(async ({ data, S, W, Ls, threshold }) => {
    document.body.innerHTML = `<style>#f{float:left;width:${S}px;height:${S}px;shape-outside:url("${data}");shape-image-threshold:${threshold}}#p{width:${W}px;line-height:1px;font-size:1px}#p>i{display:inline-block;height:1px}</style><div id=p><div id=f></div>${Ls.map(L => `<i style="width:${L}px"></i><br>`).join('')}</div>`;
    await new Promise(r => setTimeout(r, 300));
    const p = document.getElementById('p'); const top = p.getBoundingClientRect().top;
    const f = document.getElementById('f'); f.style.width = f.style.height = (S + 1) + 'px';
    const t0 = performance.now(); const h = p.getBoundingClientRect().height; const ms = performance.now() - t0;
    f.style.width = f.style.height = S + 'px'; void p.offsetHeight;
    return { rows: [...document.querySelectorAll('#p>i')].map(i => i.getBoundingClientRect().top - top), height: p.getBoundingClientRect().height, ms };
  }, { data, S, W, Ls, threshold: thresholdCss });
  const predict = mx => { const rows = []; let y = 0; for (const L of Ls) { while (y < S && W - (mx[y] + 1) < L) y++; rows.push(y); y++; } return rows; };
  const pred = predict(gt.mx);
  console.log(`seed ${seed}: source exact ${srcDiff === 0}; 64x64 chain pixels exact ${smallExact}; threshold ${t}/255, coverage ${(100 * gt.covered / (S * S)).toFixed(1)}%; rows predicted ${pred.join(',')} blink ${blink.rows.join(',')} ${pred.join() === blink.rows.join() ? 'MATCH' : 'MISMATCH'}; height ${blink.height}; raster ${blink.ms.toFixed(0)} ms (${(1e6 * blink.ms / (S * S * ROUNDS)).toFixed(1)} ns/px/round)`);
}
await browser.close();
