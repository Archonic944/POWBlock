// Time for a noscript Chromium to pass a challenge from the server at its defaults.
import { chromium } from 'playwright';
import { createPowServer } from '../src/server.js';
const server = createPowServer({ log: () => {} });
await new Promise(r => server.listen(0, r));
const base = `http://localhost:${server.address().port}`;
await fetch(base + '/').then(r => r.text());  // warm the decoy pool
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
for (let i = 0; i < 3; i++) {
  const ctx = await browser.newContext({ javaScriptEnabled: false });
  const page = await ctx.newPage();
  const t0 = Date.now(); await page.goto(base + '/');
  let title = ''; while (Date.now() - t0 < 30000 && title !== 'Welcome') { await page.waitForTimeout(100); title = await page.title().catch(() => ''); }
  console.log(title === 'Welcome' ? `passed in ${Date.now() - t0} ms` : 'FAILED');
  await ctx.close();
}
await browser.close(); server.close();
