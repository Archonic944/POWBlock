// Can the whole chain run at layout time? One step: a flex item s whose width came
// from its parent's flex algorithm, containing a flex container r whose width wraps
// 100% of s through round() and mod(), with ::before and ::after as flex items whose
// bases and mins are percentages of r. Compared with a float32 model.
import { chromium } from 'playwright';
import { flexShrinkRaw } from '../src/model.js';
const f = Math.fround;
const browser = await chromium.launch(); const page = await browser.newPage();
const B = 1024, M = 61440, A = 13;
const rnd = m => Math.floor(Math.random() * m);
const cases = Array.from({ length: 400 }, () => ({
  c: 1024 + rnd(61440) + rnd(64) / 64,  // width of s, a multiple of 1/64 like a flex output
  k: rnd(M), ka: 10 + rnd(31), kb: 10 + rnd(31), kc: 10 + rnd(31), ua: rnd(61), ub: rnd(61), uc: rnd(61),
  sa: 1 + rnd(4), sb: 1 + rnd(4), sc: 1 + rnd(4),
}));
const q = pct => `round(${pct}% + 0.0625px, 1px)`;
const css = cases.map((x, i) => `
  .s${i}{width:${x.c}px}
  .r${i}{display:flex;width:calc(${B}px + mod(round(100% + 0.0078125px, 1px) * ${A} + ${x.k}px, ${M}px))}
  .r${i}::before{content:"";flex:0 ${x.sa} calc(${q(50)} + ${x.ka}px);min-width:calc(${q(50)} + ${x.ka - x.ua}px)}
  .r${i}>i{display:block;flex:0 ${x.sc} calc(${q(25)} + ${x.kc}px);min-width:calc(${q(25)} + ${x.kc - x.uc}px)}
  .r${i}::after{content:"";flex:0 ${x.sb} calc(${q(25)} + ${x.kb}px);min-width:calc(${q(25)} + ${x.kb - x.ub}px)}`).join('');
await page.setContent(`<!doctype html><style>${css}.s{height:1px}</style><div style="position:absolute;width:1px;height:1px;overflow:hidden">` +
  cases.map((x, i) => `<div class="s s${i}"><div class="r r${i}"><i></i></div></div>`).join('') + '</div>');
const got = await page.evaluate(() => [...document.querySelectorAll('.r')].map(r => {
  const cs = getComputedStyle(r); return { W: r.getBoundingClientRect().width, c: r.firstElementChild.getBoundingClientRect().width,
    before: parseFloat(getComputedStyle(r, '::before').width), after: parseFloat(getComputedStyle(r, '::after').width) };
}));
// float32 model of the same step
function model(x) {
  const cIn = f(f(1.0 * x.c) + 0.0078125);               // 100% of c, plus guard
  const r = (v) => Math.round(v);                           // exact for these values
  const W = f(B + f(f(f(r(cIn) * A) + x.k) % M));
  const Q = (p, kk) => f(r(f(f(p * W) + 0.0625)) + kk);    // p% of W: percent/100 * max_value
  const items = [
    { base: Q(0.5, x.ka), min: Q(0.5, x.ka - x.ua), shrink: x.sa },
    { base: Q(0.25, x.kc), min: Q(0.25, x.kc - x.uc), shrink: x.sc },
    { base: Q(0.25, x.kb), min: Q(0.25, x.kb - x.ub), shrink: x.sb },
  ];
  const sizes = flexShrinkRaw(W, items, { strict: false }).sizes.map(v => v / 64);
  return { W, before: sizes[0], c: sizes[1], after: sizes[2] };
}
let ok = 0; const bad = [];
cases.forEach((x, i) => { const m = model(x), g = got[i];
  if (m.W === g.W && m.c === g.c && m.before === g.before && m.after === g.after) ok++; else if (bad.length < 4) bad.push({ i, model: m, blink: g }); });
console.log(`${ok}/${cases.length} steps exact`, bad.length ? bad : '');
await browser.close();
