// Repeats the noscript flow and reports any false claim: a beacon set the model says the
// browser should not have sent. Usage: node experiments/false-claim-hunt.mjs <engine> [dpr] [runs]
import { launch } from './engines.mjs';
import { createPowServer, puzzles } from '../src/server.js';
const [name, dpr = '1', runs = '20'] = process.argv.slice(2);
let current = [];
const server = createPowServer({ log: (...a) => current.push(a) });
await new Promise(r => server.listen(0, r));
const url = `http://localhost:${server.address().port}/`;
let bad = 0;
for (let i = 0; i < Number(runs); i++) {
  current = [];
  // A fresh browser per run: a passed run leaves a pass cookie behind.
  const browser = await launch(name, { dpr: Number(dpr), javaScriptEnabled: false });
  if (i === 0) console.log(browser.version, 'dpr', dpr);
  const page = await browser.newPage();
  await page.goto(url);
  const t = Date.now();
  while (!current.some(e => e[0] === 'passed' || e[0] === 'retry') && Date.now() - t < 20000) await new Promise(r => setTimeout(r, 100));
  await browser.close();
  const kinds = current.map(e => e[0] === 'issued' ? 'issued' : `${e[0]}${e[2] !== undefined ? ':' + e[2] : ''}`);
  if (current.some(e => e[0] === 'false-claim')) bad++;
  console.log(`run ${i}: ${kinds.join(' ')}`);
}
console.log(`${bad} of ${runs} runs had a false claim`);
server.close();
