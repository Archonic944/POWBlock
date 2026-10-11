// Test helpers: render a challenge in Chromium and read back every candidate's
// readout and per-step outputs. JavaScript is used by the harness only.
import { renderPage } from '../src/render.js';

export async function readAll(page, params, { indices = null } = {}) {
  const html = renderPage(params, { indices, beaconPrefix: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=#' });
  // Insert the page without laying it out, then time a forced style + layout.
  await page.setContent('<!doctype html><html><head></head><body></body></html>');
  return page.evaluate((html) => {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    document.head.replaceWith(document.adoptNode(doc.head));
    const body = document.adoptNode(doc.body);
    const t0 = performance.now();
    document.body.replaceWith(body);
    void document.body.offsetHeight;
    const tails = [...document.querySelectorAll('p-t')];
    // Reading one value forces container query resolution for the whole tree.
    void getComputedStyle(tails[tails.length - 1]).getPropertyValue('--w');
    const layoutMs = performance.now() - t0;
    const cands = [...document.querySelectorAll('p-k')].map(k => {
      const n = parseInt(k.style.getPropertyValue('--n'));
      const w = parseFloat(getComputedStyle(k.querySelector('p-t')).getPropertyValue('--w'));
      const outs = [...k.querySelectorAll('p-c')].map(c => c.getBoundingClientRect().width);
      const widths = [...k.querySelectorAll('p-s')].map(s => s.getBoundingClientRect().width);
      return { n, w, outs, widths };
    });
    return { layoutMs, nodes: document.getElementsByTagName('*').length, cands };
  }, html);
}
