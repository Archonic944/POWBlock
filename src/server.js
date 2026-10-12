// Challenge server. The client needs no JavaScript: it loads the challenge page,
// its rendering engine fires beacons for each winning candidate, and a meta refresh
// sends it to /continue. The server planted the winners itself (raster/puzzle.js)
// with an exact model of the raster (raster/model.js), so it never runs a browser.
import http from 'node:http';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { puzzle as rasterPuzzle } from './raster/puzzle.js';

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
  refreshDelaySec = 1,
  continueGraceMs = 500,
  log = () => {},
} = {}) {
  const challenges = new Map();  // nonce -> { params, planted, hits, seen, locked, solved, waiters }

  const sign = data => crypto.createHmac('sha256', secret).update(data).digest('base64url');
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
    for (const [nonce, c] of challenges) if (now - c.issued > challengeTtlMs) challenges.delete(nonce);
  }
  const sweeper = setInterval(sweep, 10_000).unref();

  function markSolved(c) {
    if (c.solved) return;
    c.solved = true;
    c.waiters.splice(0).forEach(fn => fn(true));
  }

  // Challenge pages repeat the same digest filters in every candidate's SVG, about 13 KB
  // apart from the next copy: gzip (32 KB window) finds most of it, brotli's larger window
  // all of it (about 31 KB per page against 105 KB with gzip). Browsers offer br over HTTPS.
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
  function issueChallenge(req, res, { show = false, debug = false } = {}) {
    const entry = poolIter ? poolIter.next() : { done: true };
    if (entry.done) poolIter = null;
    const nonce = entry.done ? newNonce() : entry.value.nonce;
    const params = entry.done ? puzzle.deriveParams(secret, nonce, config) : puzzle.restoreParams(secret, entry.value, config);
    challenges.set(nonce, {
      params, planted: new Set(params.planted), issued: Date.now(), hits: new Set(), seen: new Set(),
      parts: new Map(), locked: false, solved: false, waiters: [],
      debug: debug ? { bits: new Map(), dpr: null, beacons: [], ua: req.headers['user-agent'] ?? '', timer: null } : null,
    });
    const continueUrl = `/continue?c=${nonce}`;
    const html = puzzle.renderPage(params, debug
      ? { continueUrl, show: true, debugPrefix: `/dbg/${nonce}/` }
      : { refresh: { delay: refreshDelaySec, url: continueUrl }, show });
    log('issued', nonce, debug ? '(debug page)' : '');
    send(req, res, 200, {
      'content-type': 'text/html; charset=utf-8',
      // Binds the challenge to this browser so a solved nonce cannot be handed to another client.
      'set-cookie': `pow_c=${nonce}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${challengeTtlMs / 1000}`,
    }, Buffer.from(html));
  }

  // A puzzle may split a candidate's claim into several beacons (one per readout part);
  // the candidate is claimed once every part has arrived.
  function handleBeacon(req, res, nonce, n, part, cookies) {
    // Always answer with a tiny image; the outcome is only visible through /continue.
    send(req, res, 200, { 'content-type': 'image/gif' }, GIF);
    const c = challenges.get(nonce);
    if (c?.debug) { c.debug.beacons.push(`${n}-${part}`); log('beacon', nonce, `${n}-${part}`, cookies.pow_c === nonce ? '' : '(cookie does not match)'); scheduleReport(nonce, c); }
    if (!c || c.solved || c.locked || cookies.pow_c !== nonce || c.seen.has(n)) return;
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
      if (c.hits.size === c.planted.size) markSolved(c);
      return;
    }
    // Not planted. The browser fires beacons for every candidate whose readout matches,
    // and an unplanted one can match by chance. Such a claim is true and is ignored. Any
    // false claim means the client is not a browser doing the work, so the challenge is
    // locked; an honest browser never sends one.
    const valid = n >= 1 && n <= c.params.candidates && puzzle.hits(c.params, n);
    if (valid) { log('chance-hit', nonce, n); return; }
    c.locked = true;
    log('false-claim', nonce, n);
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
    const p = c.params, J = p.paragraphs.length, d = c.debug, lines = [];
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
    lines.push(`challenge state: ${c.solved ? 'solved' : c.locked ? 'locked by a false claim' : 'not solved'}`);
    return lines.join('\n');
  }

  // The meta refresh only fires after the page's load event, and the beacon images are
  // part of that load, so by now every beacon has been sent. Wait briefly for any
  // still in transit, then decide.
  async function handleContinue(req, res, nonce, cookies) {
    const c = challenges.get(nonce);
    if (c && !c.solved && !c.locked && cookies.pow_c === nonce) {
      const grace = new Promise(r => setTimeout(r, continueGraceMs));
      await Promise.race([grace, new Promise(r => c.waiters.push(r))]);
    }
    if (c?.debug) { clearTimeout(c.debug.timer); log('debug-report', nonce, '\n' + debugReport(nonce, c)); }
    const solved = Boolean(c?.solved);
    if (solved && !c.locked && cookies.pow_c === nonce) {
      challenges.delete(nonce);  // single use
      log('passed', nonce);
      return send(req, res, 303, { location: '/', 'set-cookie': [passCookie(), 'pow_c=; Path=/; Max-Age=0'] });
    }
    if (c && cookies.pow_c === nonce) challenges.delete(nonce);  // one attempt per challenge
    log('retry', nonce);
    send(req, res, 303, { location: '/' });
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://local');
    const cookies = parseCookies(req.headers.cookie);
    const beacon = url.pathname.match(/^\/pow\/([\w-]+)\/(\d+)(?:-(\d+))?\.gif$/);
    if (beacon) return void handleBeacon(req, res, beacon[1], Number(beacon[2]), beacon[3] === undefined ? 0 : Number(beacon[3]), cookies);
    const dbg = url.pathname.match(/^\/dbg\/([\w-]+)\/([\w-]+)\.gif$/);
    if (dbg) return handleDebug(req, res, dbg[1], dbg[2]);
    if (url.pathname === '/continue') return void handleContinue(req, res, url.searchParams.get('c'), cookies);
    if (url.pathname === '/favicon.ico') return send(req, res, 404, {}, null);
    if (url.searchParams.has('debug')) return issueChallenge(req, res, { debug: true });
    if (!hasPass(cookies)) return issueChallenge(req, res, { show: url.searchParams.has('show') });
    send(req, res, 200, { 'content-type': 'text/html; charset=utf-8' },
      Buffer.from('<!doctype html><title>Welcome</title><h1>Welcome</h1><p>You passed the CSS proof of work.</p>'));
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
