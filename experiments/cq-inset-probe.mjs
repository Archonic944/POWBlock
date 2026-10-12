// Container units in an absolutely positioned container sized by top:0; bottom:0 inside
// a position:relative wrapper whose height comes from its content. Should report the
// wrapper's height (37px) in every engine.
// Usage: node experiments/cq-inset-probe.mjs <engine>
import { launch } from './engines.mjs';
const html = `<!doctype html><style>
@property --v{syntax:"<length>";inherits:false;initial-value:-1px}
.w{position:relative;width:200px}
.c{position:absolute;top:0;bottom:0;left:0;width:1px;container-type:size}
.t{--v:round(100cqh, 1px)}
</style><div class="w"><div style="height:30px"></div><div style="height:7px"></div><div class="c"><div class="t" id="t"></div></div></div>`;
const browser = await launch(process.argv[2]); const page = await browser.newPage();
await page.setContent(html); await page.waitForTimeout(300);
console.log(browser.version, await page.evaluate(() => getComputedStyle(document.getElementById('t')).getPropertyValue('--v')));
await browser.close();
