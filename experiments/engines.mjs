// One launcher for every engine the probes and tests drive. Playwright's bundled
// chromium, firefox and webkit are launched through Playwright; a stock Firefox
// binary (FIREFOX_PATH, or the name "ff:<path>") is driven over WebDriver BiDi with
// puppeteer-core, because Playwright can only drive its own Firefox build and the
// readout needs features newer than that build. The returned page offers the subset
// of the Playwright API the probes use: setContent, goto, evaluate, title, close.
export async function launch(name, { dpr = 1, javaScriptEnabled = true } = {}) {
  if (name.startsWith('ff:') || name === 'ff') {
    const executablePath = name === 'ff' ? process.env.FIREFOX_PATH : name.slice(3);
    const puppeteer = (await import('puppeteer-core')).default;
    const browser = await puppeteer.launch({
      browser: 'firefox', executablePath, headless: true,
      extraPrefsFirefox: { 'layout.css.devPixelsPerPx': String(dpr), 'javascript.enabled': javaScriptEnabled },
    });
    const version = await browser.version();
    return {
      version,
      async newPage() {
        const page = await browser.newPage();
        return {
          setContent: html => page.setContent(html),
          goto: url => page.goto(url),
          evaluate: (fn, arg) => page.evaluate(fn, arg),
          title: () => page.title(),
          waitForTimeout: ms => new Promise(r => setTimeout(r, ms)),
          close: () => page.close(),
        };
      },
      close: () => browser.close(),
    };
  }
  const pw = await import('playwright');
  const browser = await pw[name].launch();
  return {
    version: browser.version(),
    async newPage() {
      const ctx = await browser.newContext({ deviceScaleFactor: dpr, javaScriptEnabled });
      return ctx.newPage();
    },
    close: () => browser.close(),
  };
}

// Pixels of an SVG string rendered at T x T through a canvas; RGB is exact only where
// alpha is 255, alpha is always exact.
export const readSvg = (page, svg, T) => page.evaluate(async ({ src, T }) => {
  const img = new Image(); img.src = src; await img.decode(); await new Promise(r => setTimeout(r, 200));
  const cv = document.createElement('canvas'); cv.width = cv.height = T;
  const ctx = cv.getContext('2d', { willReadFrequently: true }); ctx.drawImage(img, 0, 0);
  return [...ctx.getImageData(0, 0, T, T).data];
}, { src: 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64'), T });
