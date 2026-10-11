// End-to-end time for a noscript client to pass, with the default settings.
// Usage: node test/bench-e2e.js [runs]
import { chromium } from 'playwright';
import { createPowServer } from '../src/server.js';

const runs = Number(process.argv[2] ?? 5);
let issued = 0;
const server = createPowServer({ refreshDelaySec: 1, log: kind => { if (kind === 'issued') issued++; } });
await new Promise(r => server.listen(0, r));
const base = `http://localhost:${server.address().port}`;
const browser = await chromium.launch();
const times = [];
for (let i = 0; i < runs; i++) {
  const ctx = await browser.newContext({ javaScriptEnabled: false });
  const page = await ctx.newPage();
  const t0 = Date.now();
  await page.goto(base + '/');
  while ((await page.title().catch(() => '')) !== 'Welcome') await page.waitForTimeout(50);
  times.push(Date.now() - t0);
  await ctx.close();
}
times.sort((a, b) => a - b);
console.log(`runs ${runs}, challenges issued ${issued} (extra ones are retries)`);
console.log(`time to pass ms: median ${times[Math.floor(runs / 2)]}, min ${times[0]}, max ${times.at(-1)}`);
console.log('  includes the 1 s meta refresh delay');
await browser.close(); server.close();
