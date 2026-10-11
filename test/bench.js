// Forced style + layout time for different challenge sizes, fresh page per run.
// Usage: node test/bench.js [runs]
import { chromium } from 'playwright';
import { deriveParams } from '../src/params.js';
import { readAll } from './lib.js';

const runs = Number(process.argv[2] ?? 3);
const configs = [
  { candidates: 250, depth: 24 }, { candidates: 500, depth: 24 }, { candidates: 1000, depth: 24 },
  { candidates: 500, depth: 12 }, { candidates: 500, depth: 48 }, { candidates: 500, depth: 96 },
];
const browser = await chromium.launch();
console.log('candidates depth  nodes   median_ms  us_per_step');
for (const cfg of configs) {
  const times = [];
  let nodes = 0;
  for (let i = 0; i < runs; i++) {
    const page = await browser.newPage();
    const r = await readAll(page, deriveParams('bench', `n${i}`, cfg));
    times.push(r.layoutMs); nodes = r.nodes;
    await page.close();
  }
  times.sort((a, b) => a - b);
  const med = times[Math.floor(times.length / 2)];
  console.log(String(cfg.candidates).padStart(10), String(cfg.depth).padStart(5), String(nodes).padStart(7),
    med.toFixed(0).padStart(10), (1000 * med / (cfg.candidates * cfg.depth)).toFixed(1).padStart(12));
}
await browser.close();
