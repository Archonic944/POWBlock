// Challenge server. The client needs no JavaScript: it loads the challenge page,
// its rendering engine fires beacons for each winning candidate, and a meta refresh
// sends it to /continue. The server planted the winners itself (raster/puzzle.js)
// with an exact model of the raster (raster/model.js), so it never runs a browser.
import http from 'node:http';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { puzzle as rasterPuzzle } from './raster/puzzle.js';
import { renderResults } from './raster/results.js';
import { stageImage } from './raster/stage-image.js';

export const puzzles = { raster: rasterPuzzle };
const newNonce = () => crypto.randomBytes(9).toString('base64url');

const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

function parseCookies(header = '') {
  return Object.fromEntries(header.split(';').map(s => s.trim().split('=')).filter(a => a[0]));
}

export function createPowServer({
  secret = crypto.randomBytes(32),
  config = {},
  // Pre-generated puzzles (tools/generate-pool.mjs) made with this secret and config:
  // any iterable of pool entries. Each is served once; when it runs out, puzzles are
  // generated on demand.
  pool = null,
  puzzle = rasterPuzzle,
  challengeTtlMs = 120_000,
  passTtlMs = 3_600_000,
  blockTtlMs = passTtlMs,
  refreshDelaySec = 0,
  continueGraceMs = 500,
  log = () => {},
} = {}) {
  const challenges = new Map();  // nonce -> puzzle and claim state, including consumed challenges
  const completed = new Map(); // private receipt -> completed puzzle, retained for the pass lifetime
  const blocked = new Map(); // client ID or IP address -> block expiry
  const clientIp = req => req.socket.remoteAddress?.replace(/^::ffff:/i, '');

  const sign = data => crypto.createHmac('sha256', secret).update(data).digest('base64url');
  const clientId = cookies => {
    const [id, mac] = (cookies.pow_client ?? '').split('.');
    if (!id || !mac) return null;
    const got = Buffer.from(mac), want = Buffer.from(sign(`client:${id}`));
    return got.length === want.length && crypto.timingSafeEqual(got, want) ? id : null;
  };
  const blockExpiry = (req, cookies) => Math.max(
    blocked.get(`client:${clientId(cookies)}`) ?? 0,
    blocked.get(`ip:${clientIp(req)}`) ?? 0,
  );
  const passCookie = () => {
    const exp = Date.now() + passTtlMs;
    return `pow_pass=${exp}.${sign(`pass:${exp}`)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${passTtlMs / 1000}`;
  };
  const hasPass = cookies => {
    const [exp, mac] = (cookies.pow_pass ?? '').split('.');
    if (!exp || !mac || Number(exp) < Date.now()) return false;
    const want = sign(`pass:${exp}`);
    return mac.length === want.length && crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(want));
  };

  function sweep() {
    const now = Date.now();
    for (const [nonce, c] of challenges) if (now >= c.expires) challenges.delete(nonce);
    for (const [receipt, c] of completed) if (now >= c.expires) completed.delete(receipt);
    for (const [key, expires] of blocked) if (now >= expires) blocked.delete(key);
  }
  const sweeper = setInterval(sweep, 10_000).unref();

  // Compress repeated SVG and page markup. Browsers offer brotli over HTTPS.
  function send(req, res, status, headers, body) {
    const accept = req.headers['accept-encoding'] ?? '', big = body && body.length > 1024;
    const encoding = big && /\bbr\b/.test(accept) ? 'br' : big && /\bgzip\b/.test(accept) ? 'gzip' : null;
    const payload = encoding === 'br' ? zlib.brotliCompressSync(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } })
      : encoding === 'gzip' ? zlib.gzipSync(body) : body;
    res.writeHead(status, { 'cache-control': 'no-store', ...(encoding ? { 'content-encoding': encoding } : {}), ...headers });
    res.end(payload);
  }

  let poolIter = pool ? pool[Symbol.iterator]() : null;

  // /?debug: a page that does not refresh and reports what the browser measured. The
  // server prints a report comparing it with the model (debugReport) a few seconds after
  // the last request for the challenge, and again on /continue.
  function issueChallenge(req, res, { show = true, debug = false } = {}) {
    const client = clientId(parseCookies(req.headers.cookie)) ?? crypto.randomBytes(18).toString('base64url');
    const entry = poolIter ? poolIter.next() : { done: true };
    if (entry.done) poolIter = null;
    const nonce = entry.done ? newNonce() : entry.value.nonce;
    const params = entry.done ? puzzle.deriveParams(secret, nonce, config) : puzzle.restoreParams(secret, entry.value, config);
    challenges.set(nonce, {
      params, planted: new Set(params.planted), expires: Date.now() + challengeTtlMs, hits: new Set(), seen: new Set(),
      parts: new Map(), locked: false, solved: false, consumed: false, client,
      debug: debug ? { bits: new Map(), dpr: null, beacons: [], ua: req.headers['user-agent'] ?? '', timer: null } : null,
    });
    const continueUrl = `/continue?c=${nonce}`;
    const options = debug
      ? { continueUrl, show: true, debugPrefix: `/dbg/${nonce}/` }
      : { refresh: { delay: refreshDelaySec, url: continueUrl }, show };
    // Shape image requests can omit cookies, so authorize only this asset with a bearer URL.
    if (puzzle.renderImage) options.imageUrl = `/challenge/${nonce}/${sign(`image:${nonce}:${client}`)}.svg`;
    const html = puzzle.renderPage(params, options);
    log('issued', nonce, debug ? '(debug page)' : '');
    send(req, res, 200, {
      'content-type': 'text/html; charset=utf-8',
      // Binds the challenge to this browser so a solved nonce cannot be handed to another client.
      'set-cookie': [`pow_c=${nonce}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${challengeTtlMs / 1000}`,
        `pow_client=${client}.${sign(`client:${client}`)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${(passTtlMs + challengeTtlMs + blockTtlMs) / 1000}`],
    }, Buffer.from(html));
  }

  // A puzzle may split a candidate's claim into several beacons (one per readout part);
  // the candidate is claimed once every part has arrived.
  function handleBeacon(req, res, nonce, n, part, cookies) {
    // Always answer with a tiny image; the outcome is only visible through /continue.
    send(req, res, 200, { 'content-type': 'image/gif' }, GIF);
    const c = challenges.get(nonce);
    if (c?.debug) { c.debug.beacons.push(`${n}-${part}`); log('beacon', nonce, `${n}-${part}`, cookies.pow_c === nonce ? '' : '(cookie does not match)'); scheduleReport(nonce, c); }
    if (!c || c.locked || clientId(cookies) !== c.client || c.seen.has(n)) return;
    const total = puzzle.parts ? puzzle.parts(c.params) : 1;
    if (total > 1) {
      if (!(part >= 0 && part < total)) return;
      const got = c.parts.get(n) ?? new Set();
      got.add(part); c.parts.set(n, got);
      if (got.size < total) return;
    }
    c.seen.add(n);
    if (c.planted.has(n)) {
      c.hits.add(n);
      log('claim', nonce, n);
      if (c.hits.size === c.planted.size) c.solved = true;
      return;
    }
    // Every complete decoy report is treated as malicious, including chance matches
    // and reports received after all required candidates matched.
    c.locked = true;
    const expires = Date.now() + blockTtlMs, ip = clientIp(req);
    blocked.set(`client:${c.client}`, expires);
    if (ip) blocked.set(`ip:${ip}`, expires);
    log('blocked-decoy', nonce, n, ip);
  }

  function handleDebug(req, res, nonce, name) {
    send(req, res, 200, { 'content-type': 'image/gif' }, GIF);
    const c = challenges.get(nonce);
    if (!c?.debug) return;
    const bit = name.match(/^(\d+)-(\d+)-(\d+)$/), dpr = name.match(/^dpr-(\d+)$/);
    if (bit) { const key = `${bit[1]}-${bit[2]}`; c.debug.bits.set(key, (c.debug.bits.get(key) ?? 0) | (1 << Number(bit[3]))); }
    if (dpr) c.debug.dpr = Number(dpr[1]);
    scheduleReport(nonce, c);
  }
  function scheduleReport(nonce, c) {
    clearTimeout(c.debug.timer);
    c.debug.timer = setTimeout(() => log('debug-report', nonce, '\n' + debugReport(nonce, c)), 3000);
    c.debug.timer.unref();
  }
  // The browser's readings next to the model's, per candidate.
  function debugReport(nonce, c) {
    const p = c.params, J = puzzle.parts(p), d = c.debug, lines = [];
    lines.push(`user agent: ${d.ua}`);
    lines.push(`device pixel ratio: ${d.dpr ? `60/${d.dpr} = ${(60 / d.dpr).toFixed(4)}` : 'no 60/n ratio matched'}`);
    lines.push(`planted: ${p.planted.join(', ')}; beacons received: ${d.beacons.length ? d.beacons.join(' ') : 'none'}`);
    let match = 0, silent = 0;
    for (let n = 1; n <= p.candidates; n++) {
      const model = puzzle.readings(p, n), got = Array.from({ length: J }, (_, j) => d.bits.get(`${n}-${j}`) ?? 0);
      const same = model.every((v, j) => v === got[j]);
      if (same) match++;
      if (got.every(v => v === 0)) silent++;
      lines.push(`candidate ${String(n).padStart(2)}${c.planted.has(n) ? ' (planted)' : '          '}: model ${model.join('/')}  browser ${got.join('/')}  ${same ? 'ok' : 'MISMATCH'}`);
    }
    lines.push(`${match} of ${p.candidates} candidates match the model; ${silent} reported nothing (0 means no bits arrived)`);
    lines.push(`challenge state: ${c.locked ? 'blocked by a decoy report' : c.solved ? 'solved' : 'not solved'}`);
    return lines.join('\n');
  }

  // The meta refresh only fires after the page's load event, and the beacon images are
  // part of that load, so by now every beacon has been sent. Wait briefly for any
  // still in transit, then decide.
  async function handleContinue(req, res, nonce, cookies) {
    const c = challenges.get(nonce);
    if (c && !c.consumed && !c.locked && cookies.pow_c === nonce && clientId(cookies) === c.client) {
      await new Promise(r => setTimeout(r, continueGraceMs));
    }
    if (blockExpiry(req, cookies) > Date.now()) return sendBlocked(req, res);
    if (c?.debug) { clearTimeout(c.debug.timer); log('debug-report', nonce, '\n' + debugReport(nonce, c)); }
    const solved = Boolean(c?.solved);
    if (solved && !c.locked && !c.consumed && cookies.pow_c === nonce && clientId(cookies) === c.client) {
      c.consumed = true; // Keep the record until expiry to reject late decoy reports.
      c.expires = Date.now() + passTtlMs;
      const receipt = crypto.randomBytes(18).toString('base64url');
      completed.set(receipt, { params: c.params, expires: Date.now() + passTtlMs, html: null });
      log('passed', nonce);
      return send(req, res, 303, { location: '/', 'set-cookie': [passCookie(), `pow_result=${receipt}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${passTtlMs / 1000}`, 'pow_c=; Path=/; Max-Age=0'] });
    }
    if (c && !c.consumed && cookies.pow_c === nonce && clientId(cookies) === c.client) challenges.delete(nonce);
    log('retry', nonce);
    send(req, res, 303, { location: '/' });
  }

  function sendBlocked(req, res) {
    send(req, res, 403, { 'content-type': 'text/html; charset=utf-8',
      'retry-after': String(Math.max(1, Math.ceil((blockExpiry(req, parseCookies(req.headers.cookie)) - Date.now()) / 1000))),
      'set-cookie': ['pow_pass=; Path=/; Max-Age=0', 'pow_result=; Path=/; Max-Age=0'] },
    Buffer.from('<!doctype html><title>Access blocked</title><h1>Access blocked</h1><p>Access from this IP address or browser session is temporarily blocked after a decoy report.</p>'));
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://local');
    const cookies = parseCookies(req.headers.cookie);
    if (blockExpiry(req, cookies) > Date.now()) return sendBlocked(req, res);
    const image = url.pathname.match(/^\/challenge\/([\w-]+)\/([\w-]+)\.svg$/);
    if (image) {
      const nonce = image[1], c = challenges.get(nonce);
      if (!puzzle.renderImage || !c || c.consumed || c.locked || Date.now() >= c.expires) {
        return send(req, res, 404, {}, null);
      }
      const got = Buffer.from(image[2]), want = Buffer.from(sign(`image:${nonce}:${c.client}`));
      if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return send(req, res, 404, {}, null);
      // Firefox keeps separate image entries per fragment; let its HTTP cache reuse the bytes.
      // This caches only the public puzzle image, never a proof or verification response.
      const maxAge = Math.max(0, Math.ceil((c.expires - Date.now()) / 1000));
      return send(req, res, 200, { 'content-type': 'image/svg+xml; charset=utf-8',
        'cache-control': `private, max-age=${maxAge}, must-revalidate`, vary: 'Accept-Encoding' }, Buffer.from(puzzle.renderImage(c.params)));
    }
    const beacon = url.pathname.match(/^\/pow\/([\w-]+)\/(\d+)(?:-(\d+))?\.gif$/);
    if (beacon) return void handleBeacon(req, res, beacon[1], Number(beacon[2]), beacon[3] === undefined ? 0 : Number(beacon[3]), cookies);
    const dbg = url.pathname.match(/^\/dbg\/([\w-]+)\/([\w-]+)\.gif$/);
    if (dbg) return handleDebug(req, res, dbg[1], dbg[2]);
    if (url.pathname === '/reset') {
      completed.delete(cookies.pow_result);
      return send(req, res, 303, { location: '/', 'set-cookie':
        ['pow_pass', 'pow_result', 'pow_c'].map(name => `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`) });
    }
    if (url.pathname === '/continue') return void handleContinue(req, res, url.searchParams.get('c'), cookies);
    if (url.pathname === '/favicon.ico') return send(req, res, 404, {}, null);
    const stage = url.pathname.match(/^\/result\/(\d+)\/stage\/(\d+)\.png$/);
    if (stage) {
      const result = hasPass(cookies) && completed.get(cookies.pow_result);
      const image = result && Date.now() < result.expires ? stageImage(result.params, Number(stage[1]), Number(stage[2])) : null;
      return send(req, res, image ? 200 : 404, { 'content-type': 'image/png' }, image);
    }
    // Background requests (including Chrome DevTools' workspace discovery) must
    // not issue another challenge and replace the active page's pow_c cookie.
    if (url.pathname !== '/') return send(req, res, 404, {}, null);
    if (url.searchParams.has('debug')) return issueChallenge(req, res, { debug: true });
    if (!hasPass(cookies)) return issueChallenge(req, res, { show: url.searchParams.get('show') !== '0' });
    const result = completed.get(cookies.pow_result);
    if (result && Date.now() < result.expires) {
      result.html ??= Buffer.from(renderResults(result.params));
      return send(req, res, 200, { 'content-type': 'text/html; charset=utf-8' }, result.html);
    }
    send(req, res, 200, { 'content-type': 'text/html; charset=utf-8' },
      Buffer.from('<!doctype html><title>Welcome</title><h1>Welcome</h1><p>You passed the CSS proof of work.</p><p><a href="/reset">Reset my session</a></p>'));
  });
  server.on('close', () => clearInterval(sweeper));
  return server;
}

// Run directly: node src/server.js [port]
// POW_SECRET (hex) keeps the secret across restarts; POW_POOL names a pool file from
// tools/generate-pool.mjs made with that secret.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fs = await import('node:fs');
  const port = Number(process.argv[2] ?? process.env.PORT ?? 8080);
  const secret = process.env.POW_SECRET ? Buffer.from(process.env.POW_SECRET, 'hex') : undefined;
  if (process.env.POW_POOL && !secret) throw new Error('POW_POOL needs the POW_SECRET it was generated with');
  const pool = process.env.POW_POOL
    ? fs.readFileSync(process.env.POW_POOL, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
    : null;
  const server = createPowServer({ secret, pool, log: (...a) => console.log(new Date().toISOString(), ...a) });
  server.listen(port, () => console.log(`CSS proof of work server on http://localhost:${port}${pool ? ` with ${pool.length} pooled puzzles` : ''}`));
  const shutdown = () => { server.close(); process.exit(0); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
