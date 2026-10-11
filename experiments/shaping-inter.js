import { chromium } from 'playwright';
// Blink's text layout cost per glyph on a real font, one DOM node. Compare with
// experiments/fonts/inter.py, which shapes the same text with standalone HarfBuzz.
function text(G) {
  let x = 12345; const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'; let s = '';
  for (let i = 0; i < G; i++) { x = (x * 1103515245 + 12345) % 2147483648; s += chars[(x >> 8) % chars.length]; }
  return s;
}
const browser = await chromium.launch();
const page = await browser.newPage();
await page.setContent(`<!doctype html><style>@font-face{font-family:T;src:url(file:///usr/share/fonts/opentype/inter/Inter-Regular.otf)}
  .t{font:16px T;white-space:pre;width:max-content;height:1px;overflow:hidden;font-kerning:auto}</style>
  <div style="position:absolute;width:1px;height:1px;overflow:hidden"><div id=h class=t>x</div></div>`);
await page.evaluate(() => document.fonts.ready);
console.log('Blink, Inter, default features, white-space: pre');
console.log('glyphs    ms      ns/glyph   width_px');
for (const G of [10000, 100000, 300000]) {
  const s = text(G);
  const r = await page.evaluate((s) => {
    const h = document.getElementById('h');
    const runs = []; let w = 0;
    for (let i = 0; i < 5; i++) {
      h.textContent = 'y'; void h.offsetWidth;
      h.textContent = s;
      const t0 = performance.now(); w = h.getBoundingClientRect().width; runs.push(performance.now() - t0);
    }
    runs.sort((a, b) => a - b);
    return { ms: runs[2], w };
  }, s);
  console.log(String(G).padEnd(9) + r.ms.toFixed(1).padStart(6) + (1e6 * r.ms / G).toFixed(0).padStart(10) + r.w.toFixed(2).padStart(12));
}
await browser.close();
