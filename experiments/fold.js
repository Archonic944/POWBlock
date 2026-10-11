import { chromium } from 'playwright';
import fs from 'node:fs';
const DIR = new URL('./fonts/out', import.meta.url).pathname;
const { text, expected } = JSON.parse(fs.readFileSync(`${DIR}/fold-expected.json`, 'utf8'));
const browser = await chromium.launch(); const page = await browser.newPage();
await page.setContent(`<!doctype html><style>@font-face{font-family:fold;src:url(data:font/ttf;base64,${fs.readFileSync(`${DIR}/fold.ttf`).toString('base64')})}
 .t{font:16px fold;white-space:pre;width:max-content;height:1px;overflow:hidden}</style><div style="position:absolute;width:1px;height:1px;overflow:hidden" id=c></div>`);
await page.evaluate(async () => { for (const f of document.fonts) await f.load(); });
const r = await page.evaluate(({ text, expected }) => {
  const c = document.getElementById('c'); let ok = 0; const ms = []; const widths = new Set(); const bad = [];
  for (let v = 1; v <= 64; v++) {
    // The feature value comes from a container width of v px, as a chain step would do it.
    c.innerHTML = `<div style="container-type:inline-size;width:${v}px;height:1px"><div class=t style="font-feature-settings:'cv01' calc(100cqw / 1px)">${text}</div></div>`;
    const t = c.querySelector('.t'); const t0 = performance.now(); const w = t.getBoundingClientRect().width; ms.push(performance.now() - t0);
    widths.add(w); if (w === expected[v]) ok++; else if (bad.length < 3) bad.push({ v, w, expected: expected[v] });
  }
  ms.sort((a, b) => a - b); return { ok, median: ms[32].toFixed(1), distinct: widths.size, bad };
}, { text, expected });
console.log(`Blink: ${r.ok}/64 values exact, ${r.median} ms per step, distinct widths ${r.distinct}/64`, r.bad.length ? r.bad : '');
await browser.close();
