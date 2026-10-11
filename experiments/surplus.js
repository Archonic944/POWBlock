// The width Blink reports exceeds the exact advance sum by a few 1/64 px. Measure how
// the surplus grows with glyph count and font size, using the 64-pass rule font.
import { chromium } from 'playwright';
import fs from 'node:fs';
const DIR = new URL('./fonts/out', import.meta.url).pathname;
const browser = await chromium.launch(); const page = await browser.newPage();
const b64 = fs.readFileSync(`${DIR}/ca1024-256.ttf`).toString('base64');
await page.setContent(`<!doctype html><style>@font-face{font-family:ca;src:url(data:font/ttf;base64,${b64})}
 .t{font-family:ca;white-space:pre;width:max-content;height:1px;overflow:hidden}</style><div style="position:absolute;width:1px;height:1px;overflow:hidden"><div id=h class=t>x</div></div>`);
await page.evaluate(async () => { for (const f of document.fonts) await f.load(); });
// All-A text: no rule ever fires, so the exact width is 8 px per glyph at 16 px.
console.log('size_px  glyphs  width        surplus_LU  surplus_per_1000_glyphs');
for (const size of [16, 32, 10]) for (const G of [100, 1000, 5000, 10000, 20000]) {
  const w = await page.evaluate(({ G, size }) => { const h = document.getElementById('h'); h.style.fontSize = size + 'px'; h.textContent = 'y'; void h.offsetWidth; h.textContent = 'A'.repeat(G); return h.getBoundingClientRect().width; }, { G, size });
  const exact = G * size / 2;
  console.log(String(size).padEnd(9) + String(G).padEnd(8) + String(w).padEnd(13) + ((w - exact) * 64).toFixed(0).padStart(10) + ((w - exact) * 64 * 1000 / G).toFixed(2).padStart(24));
}
await browser.close();
