// Cost of each SVG filter stage type when Chromium rasterizes a shape-outside image.
// The chain must be rooted in SourceGraphic: a chain rooted in a generated source
// such as feTurbulence is cached across rasters and costs nothing after the first.
import { chromium } from 'playwright';
const svgData = s => 'data:image/svg+xml;base64,' + Buffer.from(s).toString('base64');
const S = 512;
const lut = n => Array.from({ length: n }, (_, i) => ((i * 7 + 3) % n / (n - 1)).toFixed(3)).join(' ');
const stage = {
  colorMatrix: i => `<feColorMatrix in="s${i}" type="matrix" values="0 1 0 0 0  0 0 1 0 0  1 0 0 0 0  0 0 0 1 0" result="s${i + 1}"/>`,
  transferTable: i => `<feComponentTransfer in="s${i}" result="s${i + 1}"><feFuncR type="table" tableValues="${lut(16)}"/><feFuncG type="table" tableValues="${lut(16)}"/><feFuncB type="table" tableValues="${lut(16)}"/></feComponentTransfer>`,
  transferDiscrete: i => `<feComponentTransfer in="s${i}" result="s${i + 1}"><feFuncR type="discrete" tableValues="${lut(16)}"/><feFuncG type="discrete" tableValues="${lut(16)}"/><feFuncB type="discrete" tableValues="${lut(16)}"/></feComponentTransfer>`,
  blendMultiply: i => `<feBlend in="s${i}" in2="SourceGraphic" mode="multiply" result="s${i + 1}"/>`,
  blendDifference: i => `<feBlend in="s${i}" in2="SourceGraphic" mode="difference" result="s${i + 1}"/>`,
  compositeArithmetic: i => `<feComposite in="s${i}" in2="SourceGraphic" operator="arithmetic" k1="1" k2="0.5" k3="-0.5" k4="0.1" result="s${i + 1}"/>`,
  blur1: i => `<feGaussianBlur in="s${i}" stdDeviation="1" result="s${i + 1}"/>`,
  blur4: i => `<feGaussianBlur in="s${i}" stdDeviation="4" result="s${i + 1}"/>`,
  convolve3: i => `<feConvolveMatrix in="s${i}" order="3" kernelMatrix="1 -2 1 -2 5 -2 1 -2 1" divisor="1" preserveAlpha="true" result="s${i + 1}"/>`,
  displacement: i => `<feDisplacementMap in="s${i}" in2="SourceGraphic" scale="510" xChannelSelector="R" yChannelSelector="G" result="s${i + 1}"/>`,
  morphology1: i => `<feMorphology in="s${i}" operator="${i % 2 ? 'erode' : 'dilate'}" radius="1" result="s${i + 1}"/>`,
};
const browser = await chromium.launch(); const page = await browser.newPage();
async function time(chainBody) {
  // The source is a drawn rect filled with a noisy pattern, so the chain depends on SourceGraphic.
  const data = svgData(`<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="0 0 ${S} ${S}"><defs><pattern id="pt" width="7" height="5" patternUnits="userSpaceOnUse"><rect width="3" height="2" fill="#f0a030"/><rect x="3" y="2" width="4" height="3" fill="#3070f0"/><rect x="1" y="3" width="2" height="2" fill="#30f070"/></pattern><filter id="f" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB">${chainBody}</filter></defs><rect width="${S}" height="${S}" fill="url(#pt)" filter="url(#f)"/></svg>`);
  await page.setContent(`<!doctype html><style>#f{float:left;width:${S}px;height:${S}px;shape-outside:url("${data}");shape-image-threshold:0.5}#p{width:${S + 64}px;line-height:1px;font-size:1px}#p>i{display:inline-block;width:2px;height:1px}</style><div id=p><div id=f></div>${'<i></i> '.repeat(3000)}</div>`);
  await page.waitForTimeout(400);
  return page.evaluate((S) => { const f = document.getElementById('f'), p = document.getElementById('p'); const t = [], h = [];
    for (let i = 1; i <= 3; i++) { f.style.width = f.style.height = (S + i) + 'px'; const t0 = performance.now(); h.push(p.getBoundingClientRect().height); t.push(performance.now() - t0); }
    return { ms: Math.min(...t), h: h[0] }; }, S);
}
const tail = N => `<feColorMatrix in="s${N}" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  1 0 0 0 0"/>`;
const base = await time(`<feOffset in="SourceGraphic" dx="0" dy="0" result="s0"/>` + tail(0));
console.log(`baseline (source + final matrix): ${base.ms.toFixed(1)} ms, readout ${base.h}`);
console.log('stage type            N=16 ms   N=32 ms   ns/px/stage   readouts');
for (const [name, f] of Object.entries(stage)) {
  const run = async N => time(`<feOffset in="SourceGraphic" dx="0" dy="0" result="s0"/>` + Array.from({ length: N }, (_, i) => f(i)).join('') + tail(N));
  const a = await run(16), b = await run(32);
  const per = 1e6 * (b.ms - a.ms) / (S * S * 16);
  console.log(`${name.padEnd(22)}${a.ms.toFixed(1).padStart(8)}${b.ms.toFixed(1).padStart(10)}${per.toFixed(2).padStart(13)}   ${a.h} / ${b.h}`);
}
await browser.close();
