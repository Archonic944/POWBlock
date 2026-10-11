// Measures chain quality and cost for a few challenges: distinct step widths per
// depth (merging), number of beacon hits, and forced layout time.
import { chromium } from 'playwright';
import { deriveParams } from '../src/params.js';
import { readAll } from './lib.js';

const browser = await chromium.launch();
for (const nonce of ['alpha', 'bravo', 'charlie', 'delta']) {
  const page = await browser.newPage();
  const p = deriveParams('test-secret', nonce);
  const r = await readAll(page, p);
  const N = r.cands.length;
  const distinctAtDepth = d => new Set(r.cands.map(c => c.widths[d])).size;
  const hits = r.cands.filter(c => c.w === p.target).map(c => c.n);
  const residues = new Set(r.cands.map(c => c.w)).size;
  console.log({ nonce, layoutMs: Math.round(r.layoutMs), nodes: r.nodes,
    distinctFirst: distinctAtDepth(0), distinctLast: distinctAtDepth(p.depth - 1), of: N,
    residuesSeen: residues, period: p.period, hits });
  await page.close();
}
await browser.close();
