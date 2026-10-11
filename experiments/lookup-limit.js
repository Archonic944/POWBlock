import { chromium } from 'playwright';
import fs from 'node:fs';
const DIR = new URL('./fonts/out', import.meta.url).pathname;
const data = JSON.parse(fs.readFileSync(`${DIR}/ca1024-expected.json`, 'utf8'));
const browser = await chromium.launch(); const page = await browser.newPage();
const faces = [256, 1024, 2000].map(L => `@font-face{font-family:ca${L};src:url(data:font/ttf;base64,${fs.readFileSync(`${DIR}/ca1024-${L}.ttf`).toString('base64')})}`).join('');
await page.setContent(`<!doctype html><style>${faces}.t{font-size:16px;white-space:pre;width:max-content;height:1px;overflow:hidden}</style><div style="position:absolute;width:1px;height:1px;overflow:hidden"><div id=h class=t>x</div></div>`);
await page.evaluate(async () => { for (const f of document.fonts) await f.load(); });
for (const L of [256, 1024, 2000]) {
  const r = await page.evaluate(({ s, L }) => {
    const h = document.getElementById('h'); h.style.fontFamily = 'ca' + L;
    const runs = []; let w = 0;
    for (let i = 0; i < 3; i++) { h.textContent = 'y'; void h.offsetWidth; h.textContent = s; const t0 = performance.now(); w = h.getBoundingClientRect().width; runs.push(performance.now() - t0); }
    runs.sort((a, b) => a - b); return { ms: runs[1], w };
  }, { s: data.text, L });
  console.log(`L=${L}: Blink ${r.ms.toFixed(0)} ms (${(1e6 * r.ms / 10000 / L).toFixed(0)} ns/glyph/lookup), width ${r.w}, expected ${data.expected[L]}, exact ${r.w === data.expected[L]}`);
}
await browser.close();
