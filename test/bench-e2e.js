// End-to-end time for a noscript client to pass, with the default settings.
// Usage: node test/bench-e2e.js [runs]
import { chromium } from 'playwright';
import { createPowServer } from '../src/server.js';
import { BrowserVerifier } from '../src/verifier.js';

const runs = Number(process.argv[2] ?? 5);
const verifier = await new BrowserVerifier().start();
let issued = 0, verifyMs = [];
const server = createPowServer({ verifier, refreshDelaySec: 1, log: (kind, nonce, n, r) => {
  if (kind === 'issued') issued++;
  if (kind === 'claim') verifyMs.push(r.ms);
} });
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
console.log(`server verify ms per claim: median ${verifyMs.sort((a, b) => a - b)[Math.floor(verifyMs.length / 2)].toFixed(1)}`);
await browser.close(); await verifier.stop(); server.close();
