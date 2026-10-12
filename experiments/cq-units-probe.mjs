// Do container query units see a container's size in this engine? Three size
// containers 30px tall: in flow, absolutely positioned with a fixed height, and
// absolutely positioned with anchor-size(). A child computes round(100cqh, 1px) into a
// registered length; 30px means the engine resolved the unit against the laid-out size.
// Usage: node experiments/cq-units-probe.mjs <engine>
import { launch } from './engines.mjs';
const html = `<!doctype html><style>
@property --v{syntax:"<length>";inherits:false;initial-value:-1px}
.k{position:relative;width:300px;height:100px;margin:4px}
.c{container-type:size;width:4px}
.t{--v:round(100cqh, 1px)}
.a{anchor-name:--a;width:10px;height:30px}
</style>
<div class="k"><div class="c" style="height:30px"><div class="t" id="flow"></div></div></div>
<div class="k"><div class="c" style="position:absolute;top:0;height:30px"><div class="t" id="abs"></div></div></div>
<div class="k"><div class="a"></div><div class="c" style="position:absolute;top:0;height:anchor-size(--a height)"><div class="t" id="anchored"></div></div></div>
<div class="k"><div class="a" style="anchor-name:--b"></div><div class="c" style="position:absolute;top:0;height:anchor-size(--b height);width:anchor-size(--b width)"><div class="t" id="anchoredboth" style="--v:round(100cqw, 1px)"></div></div></div>`;
const browser = await launch(process.argv[2]); const page = await browser.newPage();
await page.setContent(html); await page.waitForTimeout(500);
const r = await page.evaluate(() => ['flow', 'abs', 'anchored', 'anchoredboth'].map(id => `${id}: ${getComputedStyle(document.getElementById(id)).getPropertyValue('--v')} (container ${document.getElementById(id).parentElement.getBoundingClientRect().height}px tall)`));
console.log(browser.version, '\n ' + r.join('\n '));
await browser.close();
