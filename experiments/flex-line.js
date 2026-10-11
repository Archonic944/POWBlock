// Blink's cost for one flex line with n items, split into overhead and algorithm,
// against an emulator of the same line. Runs the same line in both.
import { chromium } from 'playwright';
import { flexShrinkRaw } from '../src/model.js';

const browser = await chromium.launch();
const page = await browser.newPage();

function line(n, cascade) {
  // Random bases and mins; with cascade=true, geometric shrink factors to force ~n rounds
  // (capped at 2^100), otherwise shrink 1 and a few rounds.
  const items = [];
  for (let j = 0; j < n; j++) {
    const base = 200 + (j * 7919) % 400;
    const shrink = cascade ? 1.2 ** Math.max(0, 60 - j) : 1;
    items.push({ base, shrink, min: base - 1 - (j * 104729) % 40 });
  }
  const sumBase = items.reduce((a, it) => a + it.base, 0);
  return { W: Math.round(sumBase * 0.9), items };
}

console.log('n       mode      blink_ms  per_item_us  emulator_ms  ratio  exact');
for (const n of [100, 300, 1000, 3000]) {
  for (const cascade of [false, true]) {
    const { W, items } = line(n, cascade);
    const html = `<!doctype html><style>
      .f{display:flex;width:${W}px;height:1px;overflow:hidden} .f>i{display:block;flex:0 var(--s) var(--b);min-width:var(--m);height:1px}
    </style><div class=f>${items.map(it => `<i style="--s:${it.shrink};--b:${it.base}px;--m:${it.min}px"></i>`).join('')}</div>`;
    // Time style+layout of the line, repeated, by toggling the container width.
    await page.setContent(html);
    const r = await page.evaluate(({ reps, W }) => {
      const f = document.querySelector('.f');
      const kids = [...f.children];
      void f.offsetWidth;
      const t0 = performance.now();
      for (let i = 0; i < reps; i++) {
        f.style.width = (W + 1 + i) + 'px';  // a new width each time defeats the layout cache
        void f.offsetWidth;
      }
      const ms = (performance.now() - t0) / reps;
      f.style.width = W + 'px';
      void f.offsetWidth;
      return { ms, sizes: kids.map(k => k.getBoundingClientRect().width) };
    }, { reps: 50, W });
    // Emulator: our Blink-exact flex model, timed over the same number of evaluations.
    let t0 = performance.now();
    let out;
    for (let i = 0; i < 50; i++) out = flexShrinkRaw(W, items, { strict: false });
    const emuMs = (performance.now() - t0) / 50;
    const exact = out.sizes.every((s, i) => s / 64 === r.sizes[i]);
    console.log(String(n).padEnd(8) + (cascade ? 'cascade   ' : 'plain     ') + r.ms.toFixed(2).padStart(8) +
      (1000 * r.ms / n).toFixed(2).padStart(13) + emuMs.toFixed(3).padStart(13) + (r.ms / emuMs).toFixed(0).padStart(7) + '  ' + exact);
  }
}
await browser.close();
