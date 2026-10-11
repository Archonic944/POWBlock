// At what resolution does Blink rasterize a shape-outside SVG? A 1px vertical stripe
// pattern with threshold 0.6 survives only when the raster is at >= 1 image px per device px.
import { chromium } from 'playwright';
const svg = (w) => 'data:image/svg+xml;base64,' + Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><defs><pattern id="p" width="2" height="1" patternUnits="userSpaceOnUse"><rect width="1" height="1" fill="#000"/></pattern></defs><rect x="0" y="0" width="${w}" height="512" fill="url(#p)"/></svg>`).toString('base64');
const html = (zoom) => `<!doctype html><style>
k{display:block;position:relative;width:700px;zoom:${zoom}}q{display:flow-root;width:700px;line-height:1px;font-size:1px}
f{float:left;width:512px;height:512px;shape-outside:url('${svg(300)}');shape-image-threshold:0.6}
i{display:inline-block;width:3px;height:1px;background:#000}</style><k><q><f></f>${'<i></i><br>'.repeat(4)}</q></k>`;
const browser = await chromium.launch();
for (const dpr of [1, 2, 1.5]) for (const zoom of [1, 1 / dpr]) {
  const ctx = await browser.newContext({ deviceScaleFactor: dpr, viewport: { width: 1200, height: 900 } });
  const page = await ctx.newPage();
  await page.setContent(html(zoom), { waitUntil: 'load' });
  const x = await page.evaluate(() => { const k = document.querySelector('k').getBoundingClientRect().left; return [...document.querySelectorAll('i')].map(i => i.getBoundingClientRect().left - k); });
  console.log(`dpr ${dpr} zoom ${zoom.toFixed(3)}: line starts ${x.join(' ')} (300 = stripes seen at full res, 0 = blurred away)`);
  await ctx.close();
}
await browser.close();
