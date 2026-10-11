// Minimal case for stale anchor-size in Firefox: a float whose shape-outside image
// loads after the first layout moves a paragraph anchor, and an abspos reader sizes
// itself with anchor-size(). Three reader styles: as in the puzzle, with left:auto
// (Firefox always re-lays out readers that need a hypothetical position), and with a
// percent max-height (re-laid out when the containing block's height changes).
// Usage: node experiments/ff-anchor-repro.mjs <engine>
import { launch } from './engines.mjs';
const shape = `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="5" height="100"/></svg>`)}")`;
const variant = (id, extra) => `<div class="k"><div class="q"><div class="f"></div><div class="p" style="anchor-name:--${id}">${'<i></i><br>'.repeat(10)}</div></div><div class="c" id="${id}" style="height:anchor-size(--${id} height);${extra}"></div></div>`;
const html = `<!doctype html><style>
.k{position:relative;width:200px;margin-bottom:10px}.q{display:flow-root;width:200px;line-height:1px;font-size:1px}
.f{float:left;width:100px;height:100px;shape-outside:${shape}}
.p i{display:inline-block;width:150px;height:1px;vertical-align:top}
.c{position:absolute;top:0;left:0;width:4px}
</style>${variant('plain', '')}${variant('leftauto', 'left:auto')}${variant('maxh', 'max-height:100%')}`;
const browser = await launch(process.argv[2]);
const page = await browser.newPage();
await page.setContent(html);
await page.waitForTimeout(2000);
const r = await page.evaluate(() => ['plain', 'leftauto', 'maxh'].map(id => {
  const c = document.getElementById(id), p = c.parentElement.querySelector('.p');
  return `${id}: reader ${c.getBoundingClientRect().height} paragraph ${p.getBoundingClientRect().height}`;
}));
console.log(browser.version, '\n ' + r.join('\n '));
await browser.close();
