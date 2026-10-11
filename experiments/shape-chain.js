// Candidate chain: rounds of one displacement (field = SourceGraphic) followed by
// integer color matrices with clamping. Times the shape raster at 512x512 and dumps the
// filter output at 64x64 through a canvas for model validation.
import { chromium } from 'playwright';
import fs from 'node:fs';
const svgData = s => 'data:image/svg+xml;base64,' + Buffer.from(s).toString('base64');
const K = Number(process.env.K ?? 1);  // color matrices per round
function matrices(seed) {
  let x = seed >>> 0; const r = () => (x = (x * 1664525 + 1013904223) >>> 0, x >>> 0);
  return Array.from({ length: 64 }, () => {
    // integer entries -3..3 for the 3x3 color block, bias n/255, alpha row fixed
    const m = []; for (let i = 0; i < 3; i++) { for (let j = 0; j < 3; j++) m.push(r() % 7 - 3); m.push(0); m.push(((r() % 101) - 50) / 255); }
    m.push(0, 0, 0, 1, 0); return m;
  });
}
function svg(S, rounds, seed, pat) {
  const ms = matrices(seed);
  let chain = `<feOffset in="SourceGraphic" dx="0" dy="0" result="s0"/>`; let n = 0;
  for (let r = 0; r < rounds; r++) {
    chain += `<feDisplacementMap in="s${n}" in2="SourceGraphic" scale="510" xChannelSelector="R" yChannelSelector="G" result="s${n + 1}"/>`; n++;
    for (let k = 0; k < K; k++) { chain += `<feColorMatrix in="s${n}" type="matrix" values="${ms[(r * K + k) % 64].map(v => +v.toFixed(6)).join(' ')}" result="s${n + 1}"/>`; n++; }
  }
  chain += `<feColorMatrix in="s${n}" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  1 0 0 0 0" result="out"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="0 0 ${S} ${S}" shape-rendering="crispEdges"><defs><pattern id="pt" width="${pat.w}" height="${pat.h}" patternUnits="userSpaceOnUse" patternTransform="translate(${pat.dx} ${pat.dy})">${pat.rects}</pattern><filter id="f" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB">${chain}</filter></defs><rect width="${S}" height="${S}" fill="url(#pt)" filter="url(#f)"/></svg>`;
}
const pat = { w: 37, h: 23, dx: 5, dy: 9, rects: Array.from({ length: 12 }, (_, i) => `<rect x="${(i * 7) % 37}" y="${(i * 5) % 23}" width="${3 + i % 5}" height="${2 + i % 4}" fill="rgb(${(i * 97) % 256},${(i * 53) % 256},${(i * 31) % 256})"/>`).join('') };
const browser = await chromium.launch(); const page = await browser.newPage();
console.log(`K=${K} matrices per round`);
console.log('size   rounds  ms       ns/px/round   readout');
for (const S of [512, 1024, 2048]) for (const rounds of [4, 8]) {
  const data = svgData(svg(S, rounds, 1, pat));
  await page.setContent(`<!doctype html><style>#f{float:left;width:${S}px;height:${S}px;shape-outside:url("${data}");shape-image-threshold:0.5}#p{width:${S + 64}px;line-height:1px;font-size:1px}#p>i{display:inline-block;width:2px;height:1px}</style><div id=p><div id=f></div>${'<i></i> '.repeat(6000)}</div>`);
  await page.waitForTimeout(600);
  const r = await page.evaluate((S) => { const f = document.getElementById('f'), p = document.getElementById('p'); const t = [], h = [];
    for (let i = 1; i <= 2; i++) { f.style.width = f.style.height = (S + i) + 'px'; const t0 = performance.now(); h.push(p.getBoundingClientRect().height); t.push(performance.now() - t0); }
    return { ms: Math.min(...t), h: h.join('/') }; }, S);
  console.log(`${String(S).padEnd(7)}${String(rounds).padEnd(8)}${r.ms.toFixed(1).padStart(7)}${(1e6 * r.ms / (S * S * rounds)).toFixed(1).padStart(13)}   ${r.h}`);
}
// Pixel dump at 64x64, 2 rounds, for the model: also dump the unfiltered source.
const small = 64;
const dump = await page.evaluate(async ({ filtered, source }) => {
  const read = async (src) => { const img = new Image(); img.src = src; await img.decode(); const c = document.createElement('canvas'); c.width = c.height = 64; const ctx = c.getContext('2d', { willReadFrequently: true }); ctx.drawImage(img, 0, 0); return [...ctx.getImageData(0, 0, 64, 64).data]; };
  return { filtered: await read(filtered), source: await read(source) };
}, { filtered: svgData(svg(small, 2, 1, pat)), source: svgData(svg(small, 0, 1, pat).replace(/<filter[\s\S]*<\/filter>/, '').replace(' filter="url(#f)"', '')) });
fs.writeFileSync(new URL('./fonts/out/chain-dump.json', import.meta.url), JSON.stringify({ size: small, rounds: 2, K, matrices: matrices(1).slice(0, 2 * K), ...dump }));
console.log('dumped 64x64 source and 2-round output for model validation');
await browser.close();
