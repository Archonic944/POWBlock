// Where do the ~70 us per chain step go? Compare variants of a 600 x 24 chain:
//   full      : the real challenge CSS (container units, custom properties, calc)
//   literal   : same DOM and flex items, but every width is a literal px (no cqw, no
//               container queries, no custom properties) so no interleaved style recalc
//   flexonly  : literal widths and no container-type at all
import { chromium } from 'playwright';
import { deriveParams } from '../src/params.js';
import { renderPage } from '../src/render.js';
import { evaluate, stepItems } from '../src/model.js';

const browser = await chromium.launch();
const p = deriveParams('cost', 'c');

function literalPage(containers) {
  let body = '';
  for (let n = 1; n <= p.candidates; n++) {
    const m = evaluate(p, n, p.offsets[n], { trace: true });
    let open = '', close = '';
    for (let d = 0; d < p.depth; d++) {
      const W = m.widths[d], s = p.steps[d], it = stepItems(W, s);
      open += `<p-s style="width:${W}px"><p-c style="flex:0 ${it[0].shrink} ${it[0].base}px;min-width:${it[0].min}px">`;
      close += `</p-c><p-a style="flex:0 ${it[1].shrink} ${it[1].base}px;min-width:${it[1].min}px"></p-a>` +
        `<p-b style="flex:0 ${it[2].shrink} ${it[2].base}px;min-width:${it[2].min}px"></p-b></p-s>`;
    }
    body += `<p-k style="width:${m.widths[0]}px">${open}<p-t><p-x></p-x></p-t>${close}</p-k>`;
  }
  const ct = containers ? 'container-type:inline-size;' : '';
  return `<!doctype html><style>p-k,p-s,p-a,p-b,p-c,p-t,p-x{display:block}.pow{position:absolute;width:1px;height:1px;overflow:hidden}` +
    `p-k{${ct}height:1px;overflow:hidden}p-s{display:flex;${ct}}p-c{${ct}}p-x{width:1px;height:1px}</style><div class=pow>${body}</div>`;
}

async function time(html) {
  const page = await browser.newPage();
  await page.setContent('<!doctype html><html><head></head><body></body></html>');
  const ms = await page.evaluate((html) => {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    document.head.replaceWith(document.adoptNode(doc.head));
    const body = document.adoptNode(doc.body);
    const t0 = performance.now();
    document.body.replaceWith(body);
    void document.body.offsetHeight;
    const tails = document.querySelectorAll('p-t');
    void getComputedStyle(tails[tails.length - 1]).getPropertyValue('--w');
    return performance.now() - t0;
  }, html);
  await page.close();
  return ms;
}

const steps = p.candidates * p.depth;
for (const [name, html] of [['full', renderPage(p)], ['literal+containers', literalPage(true)], ['literal, no containers', literalPage(false)]]) {
  const runs = [];
  for (let i = 0; i < 3; i++) runs.push(await time(html));
  runs.sort((a, b) => a - b);
  console.log(`${name.padEnd(24)} ${runs[1].toFixed(0).padStart(6)} ms  ${(1000 * runs[1] / steps).toFixed(1).padStart(6)} us/step`);
}
await browser.close();
