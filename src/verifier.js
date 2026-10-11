// Server-side verifier backed by a warm headless Chromium. It renders only the
// claimed candidate and reads the readout value, so it does 1/N of the client's work.
import { chromium } from 'playwright';
import { renderPage } from './render.js';

export class BrowserVerifier {
  async start() {
    this.browser = await chromium.launch();
    this.page = await this.browser.newPage();
    this.queue = Promise.resolve();
    return this;
  }

  // Returns { ok, w, ms }. Calls are serialized on one page.
  check(params, n) {
    const run = async () => {
      const t0 = performance.now();
      await this.page.setContent(renderPage(params, { indices: [n] }));
      const w = await this.page.evaluate(() =>
        getComputedStyle(document.querySelector('p-t')).getPropertyValue('--w'));
      const value = parseFloat(w);
      return { ok: value === params.target, w: value, ms: performance.now() - t0 };
    };
    const result = this.queue.then(run);
    this.queue = result.catch(() => {});
    return result;
  }

  async stop() {
    await this.browser?.close();
  }
}
