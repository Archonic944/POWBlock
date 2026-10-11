// Compares the model against Chromium on every step of every candidate chain.
// Every chain must match exactly; nothing is filtered.
// Usage: node test/validate.js [challenges]
import { chromium } from 'playwright';
import { deriveParams } from '../src/params.js';
import { evaluate } from '../src/model.js';
import { readAll } from './lib.js';

const count = Number(process.argv[2] ?? 10);
const browser = await chromium.launch();
const tally = { challenges: 0, chains: 0, steps: 0, mismatchedSteps: 0, mismatchedReadouts: 0,
  plantedHit: 0, plantedTotal: 0, unplantedHits: 0 };
const examples = [];
for (let i = 0; i < count; i++) {
  const p = deriveParams('validate', `v${i}`);
  const page = await browser.newPage();
  const r = await readAll(page, p);
  await page.close();
  tally.challenges++;
  for (const c of r.cands) {
    const m = evaluate(p, c.n, p.offsets[c.n], { trace: true });
    tally.chains++;
    for (let d = 0; d < p.depth; d++) {
      tally.steps++;
      if (m.widths[d] !== c.widths[d] || m.outs[d] !== c.outs[d]) {
        tally.mismatchedSteps++;
        if (examples.length < 5) examples.push({ challenge: i, n: c.n, d, model: [m.widths[d], m.outs[d]], chromium: [c.widths[d], c.outs[d]] });
      }
    }
    if (m.w !== c.w) tally.mismatchedReadouts++;
    if (p.planted.includes(c.n)) { tally.plantedTotal++; if (c.w === 0) tally.plantedHit++; }
    else if (c.w === 0) tally.unplantedHits++;
  }
}
await browser.close();
console.log(JSON.stringify(tally, null, 2));
if (examples.length) console.log('first mismatches:', examples);
process.exitCode = tally.mismatchedSteps || tally.mismatchedReadouts ? 1 : 0;
