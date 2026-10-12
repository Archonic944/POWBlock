// Which CSS features the readout relies on does this engine support? Each probe sets a
// registered length on a child of a size container and checks the computed result, or
// checks whether a container query matched.
// Usage: node experiments/feature-probe.mjs <engine>
import { launch } from './engines.mjs';
const probes = {
  'style query, registered length': ['--v:7px', '@container style(--v: 7px){.x{width:5px}}'],
  'style query on unregistered property': ['--q:abc', '@container style(--q: abc){.x{width:5px}}'],
  'cqh in a registered length': ['--v:calc(100cqh)', '@container style(--v: 30px){.x{width:5px}}'],
  'round()': ['--v:round(29.6px, 1px)', '@container style(--v: 30px){.x{width:5px}}'],
  'mod()': ['--v:mod(37px, 7px)', '@container style(--v: 2px){.x{width:5px}}'],
  'clamp() with cqh': ['--v:clamp(0px, 40px - 100cqh, 1px)', '@container style(--v: 1px){.x{width:5px}}'],
  'readout formula': ['--v:round(mod(round(100cqh, 1px) * 13 + 3px + 3.5px, 7px) - 3.5px, 1px)', '@container style(--v: 1px){.x{width:5px}}'],
  'two style queries with and': ['--v:7px;--w:2px', '@container style(--v: 7px) and style(--w: 2px){.x{width:5px}}'],
  'size query (height: 30px)': ['', '@container (height: 30px){.x{width:5px}}'],
};
const html = `<!doctype html><style>
@property --v{syntax:"<length>";inherits:false;initial-value:-99px}
@property --w{syntax:"<length>";inherits:false;initial-value:-99px}
.c{container-type:size;width:10px;height:30px}.x{width:1px;height:1px}
${Object.entries(probes).map(([, [, rule]], i) => rule.replaceAll('.x', `.x${i}`)).join('\n')}
</style>${Object.entries(probes).map(([, [decl]], i) => `<div class="c"><div class="t" style="${decl}"><div class="x x${i}" id="p${i}"></div></div></div>`).join('')}`;
const browser = await launch(process.argv[2]); const page = await browser.newPage();
await page.setContent(html); await page.waitForTimeout(300);
const res = await page.evaluate(n => Array.from({ length: n }, (_, i) => { const x = document.getElementById('p' + i); return [x.getBoundingClientRect().width, getComputedStyle(x.parentElement).getPropertyValue('--v')]; }), Object.keys(probes).length);
console.log(browser.version);
Object.keys(probes).forEach((k, i) => console.log(`  ${res[i][0] === 5 ? 'yes' : 'NO '}  ${k}  (--v computes to ${res[i][1] || 'nothing'})`));
await browser.close();
