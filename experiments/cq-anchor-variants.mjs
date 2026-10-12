// Ways to turn an anchor's height into a style-query value, per engine. Each reader
// should report 30 (the anchor is 30px tall) through a registered length computed from
// container units, or "yes" through a size container query.
// Usage: node experiments/cq-anchor-variants.mjs <engine>
import { launch } from './engines.mjs';
const html = `<!doctype html><style>
@property --v{syntax:"<length>";inherits:false;initial-value:-1px}
.k{position:relative;width:300px;height:100px;margin:4px}
.p{width:10px;height:30px}
.c{container-type:size;width:4px;position:absolute}
.t{--v:round(100cqh, 1px)}
.q{color:red}
@container (height: 30px){.q{color:lime}}
</style>
<div class="k"><div class="p" style="anchor-name:--a1"></div><div class="c" style="top:0;height:anchor-size(--a1 height)"><div class="t" id="anchorsize"></div></div></div>
<div class="k"><div class="p" style="margin-top:7px;anchor-name:--a2"></div><div class="c" style="top:anchor(--a2 top);bottom:anchor(--a2 bottom)"><div class="t" id="insets"></div></div></div>
<div class="k"><div class="p" style="anchor-name:--a3"></div><div class="c" style="top:0;height:anchor-size(--a3 height)"><div class="q" id="sizequery">x</div></div></div>
<div class="k"><div class="p" style="margin-top:7px;anchor-name:--a4"></div><div class="c" style="top:anchor(--a4 top);bottom:anchor(--a4 bottom)"><div class="q" id="insetquery">x</div></div></div>`;
const browser = await launch(process.argv[2]); const page = await browser.newPage();
await page.setContent(html); await page.waitForTimeout(500);
const r = await page.evaluate(() => [
  ...['anchorsize', 'insets'].map(id => `${id}: --v ${getComputedStyle(document.getElementById(id)).getPropertyValue('--v')}`),
  ...['sizequery', 'insetquery'].map(id => `${id}: ${getComputedStyle(document.getElementById(id)).color === 'rgb(0, 255, 0)' ? 'yes' : 'no'}`),
].map((s, i) => s + ` (container ${[...document.querySelectorAll('.c')][i].getBoundingClientRect().height}px)`));
console.log(browser.version, '\n ' + r.join('\n '));
await browser.close();
