// Loads /?debug in an engine against a live server and prints the server's log,
// including the debug report. Usage: node experiments/debug-page.mjs <engine> [dpr]
import { launch } from './engines.mjs';
import { createPowServer } from '../src/server.js';
const [name, dpr = '1'] = process.argv.slice(2);
const server = createPowServer({ log: (...a) => console.log(new Date().toISOString(), ...a) });
await new Promise(r => server.listen(0, r));
const browser = await launch(name, { dpr: Number(dpr), javaScriptEnabled: false });
const page = await browser.newPage();
await page.goto(`http://localhost:${server.address().port}/?debug`);
await new Promise(r => setTimeout(r, 12000));
await browser.close(); server.close();
