// One launcher for every engine the probes and tests drive. Playwright's bundled
// chromium, firefox and webkit are launched through Playwright; a stock Firefox
// binary (FIREFOX_PATH, or the name "ff:<path>") is driven over WebDriver BiDi with
// puppeteer-core, because Playwright can only drive its own Firefox build and the
// readout needs features newer than that build. The returned page offers the subset
// of the Playwright API the probes use: setContent, goto, evaluate, title, close.
// "safari" drives the installed Safari through safaridriver over WebDriver; it needs
// `sudo safaridriver --enable` once, cannot set the device pixel ratio and always runs
// script (the puzzle pages have none).
export async function launch(name, { dpr = 1, javaScriptEnabled = true } = {}) {
  if (name === 'safari') return launchSafari();
  if (name.startsWith('ff:') || name === 'ff') {
    const executablePath = name === 'ff' ? process.env.FIREFOX_PATH : name.slice(3);
    const puppeteer = (await import('puppeteer-core')).default;
    const browser = await puppeteer.launch({
      // On macOS, run in a real window: real users get GPU compositing, headless does not.
      browser: 'firefox', executablePath, headless: process.platform !== 'darwin',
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
  const options = name === 'chromium' ? (process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : process.env.CHROME_CHANNEL ? { channel: process.env.CHROME_CHANNEL } : {}) : {};
  const browser = await pw[name].launch(options);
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

// Minimal WebDriver client for safaridriver. Pages are served from a local HTTP server
// so setContent works with large documents.
async function launchSafari() {
  const { spawn } = await import('node:child_process');
  const http = await import('node:http');
  const pages = new Map(); let seq = 0;
  const server = http.createServer((req, res) => {
    const html = pages.get(req.url);
    res.writeHead(html ? 200 : 404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(html ?? '');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const local = `http://127.0.0.1:${server.address().port}`;
  const port = 4444 + Math.floor(Math.random() * 1000);
  const driver = spawn('safaridriver', ['-p', String(port)], { stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  const call = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    const json = await res.json();
    if (json.value && json.value.error) throw new Error(`${json.value.error}: ${json.value.message}`);
    return json.value;
  };
  for (let i = 0; ; i++) {
    try { await call('GET', '/status'); break; } catch (e) { if (i > 100) throw e; await new Promise(r => setTimeout(r, 100)); }
  }
  const session = await call('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'safari' } } });
  const sid = session.sessionId, sp = `/session/${sid}`;
  const evaluate = async (fn, arg) => {
    const script = `const done = arguments[arguments.length - 1];
      Promise.resolve().then(() => (${fn.toString()})(arguments[0])).then(v => done({ ok: v }), e => done({ err: String(e && e.stack || e) }));`;
    const r = await call('POST', `${sp}/execute/async`, { script, args: [arg === undefined ? null : arg] });
    if (r && r.err) throw new Error(r.err);
    return r && r.ok;
  };
  await call('POST', `${sp}/timeouts`, { script: 120000, pageLoad: 120000 });
  const version = `safari/${session.capabilities.browserVersion}`;
  const page = {
    async setContent(html) { const path = `/page/${++seq}`; pages.set(path, html); await call('POST', `${sp}/url`, { url: local + path }); },
    goto: url => call('POST', `${sp}/url`, { url }),
    evaluate,
    title: () => call('GET', `${sp}/title`),
    waitForTimeout: ms => new Promise(r => setTimeout(r, ms)),
    close: async () => {},
  };
  return {
    version,
    newPage: async () => page,
    close: async () => { await call('DELETE', sp).catch(() => {}); driver.kill(); server.close(); },
  };
}
