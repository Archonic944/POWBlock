// HTTP glue between the two systems:
//   src/pow/        the proof of work: puzzles, their pages and images, judging beacons
//   src/gate/  who gets which puzzle, rerolls, pooling, passes and blocks
// Nothing here decides anything; each route asks one system or the other.
import http from 'node:http';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { createPow } from './pow/index.js';
import { ANSWER_BYTES_PER_PLANTED, DEFAULTS, LOAD_PATTERN } from './pow/puzzle.js';
import { createGate } from './gate/index.js';
import { openPool } from './gate/pool.js';

// Every URL the challenge page requests itself carries its load token (see
// challengePageOptions): the shared image, the beacons, and the hold's two images.
const IMAGE_ROUTE = new RegExp(`^/challenge/([\\w-]+)/${LOAD_PATTERN}\\.svg$`);
const SIGNAL_ROUTE = new RegExp(`^/pow/([\\w-]+)/(${LOAD_PATTERN})/(wait|done)\\.gif$`);
const BEACON_ROUTE = new RegExp(`^/pow/([\\w-]+)/${LOAD_PATTERN}/(\\d+)-(\\d+)\\.gif$`);
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

function parseCookies(header = '') {
  return Object.fromEntries(header.split(';').map(s => s.trim().split('=')).filter(a => a[0]));
}

export function createPowServer({
  secret = crypto.randomBytes(32),
  config = {},
  // Puzzles solved ahead of time (src/gate/pool.js), made with this secret and
  // config. Without one, every puzzle is solved when it is assigned.
  pool = null,
  windowMs, maxRerolls, passTtlMs = 3_600_000, blockTtlMs = passTtlMs,
  // The visitor's address. Behind a proxy, read its header instead (for Cloudflare,
  // CF-Connecting-IP).
  clientIp = req => req.socket.remoteAddress?.replace(/^::ffff:/i, ''),
  refreshDelaySec = 0,
  fixedNonce = null,
  // The page's hold (see the gate) already waits for every beacon; this is extra.
  continueGraceMs = 0,
  // Challenge pages and images are brotli recipes, nearly free to send. A client that
  // does not accept brotli could make the server compress 7.5 MB per challenge with
  // gzip instead, so that fallback is for local development (browsers only offer
  // brotli over HTTPS). Off in production unless enabled.
  allowGzip = process.env.NODE_ENV !== 'production',
  log = () => {},
} = {}) {
  const pow = createPow({ secret, config });
  const gate = createGate({ secret, pool, windowMs, maxRerolls, passTtlMs, blockTtlMs, newChallenge: (nonce, answer) => fixedNonce ? pow.challenge(fixedNonce) : pow.challenge(nonce, answer) });
  const completed = new Map(); // private receipt -> solved puzzle, for the results page

  const sweeper = setInterval(() => { for (const [receipt, c] of completed) if (Date.now() >= c.expires) completed.delete(receipt); }, 10_000).unref();

  // A Document from src/pow is sent precompressed when the client accepts brotli.
  function send(req, res, status, headers, body) {
    const accept = req.headers['accept-encoding'] ?? '';
    if (body?.brotli) {
      if (/\bbr\b/.test(accept)) { res.writeHead(status, { 'cache-control': 'no-store', 'content-encoding': 'br', ...headers }); return res.end(body.brotli()); }
      if (!allowGzip) {
        res.writeHead(406, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
        return res.end('This check needs a browser that accepts brotli (Accept-Encoding: br), which browsers send over HTTPS.\n');
      }
      body = body.text();
    }
    const big = body && body.length > 1024;
    const encoding = big && /\bbr\b/.test(accept) ? 'br' : big && /\bgzip\b/.test(accept) ? 'gzip' : null;
    const payload = encoding === 'br' ? zlib.brotliCompressSync(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length } })
      : encoding === 'gzip' ? zlib.gzipSync(body) : body;
    res.writeHead(status, { 'cache-control': 'no-store', ...(encoding ? { 'content-encoding': encoding } : {}), ...headers });
    res.end(payload);
  }

  function issueChallenge(req, res, ip, { show = true, debug = false } = {}) {
    const t0 = performance.now(), c = gate.challengeFor(ip);
    let html;
    if (debug) {
      c.debug ??= { bits: new Map(), dpr: null, beacons: [], ua: req.headers['user-agent'] ?? '', timer: null };
      html = pow.debugPage(c, { continueUrl: `/continue?c=${c.nonce}`, debugPrefix: `/dbg/${c.nonce}/` });
    } else html = pow.page(c, { show, refreshDelaySec });
    send(req, res, 200, { 'content-type': 'text/html; charset=utf-8' }, html);
    log('issued', c.nonce, `${(performance.now() - t0).toFixed(1)} ms`, debug ? '(debug page)' : '');
  }

  function handleBeacon(req, res, ip, nonce, n, part) {
    // Always answer with a tiny image; the outcome is only visible through /continue.
    send(req, res, 200, { 'content-type': 'image/gif' }, GIF);
    const c = gate.current(ip, nonce);
    if (c?.debug) { c.debug.beacons.push(`${n}-${part}`); log('beacon', nonce, `${n}-${part}`); scheduleReport(c); }
    const outcome = gate.report(ip, nonce, n, part);
    if (outcome === 'hit') log('claim', nonce, n);
    if (outcome === 'decoy') log('blocked-decoy', nonce, n, ip);
  }

  function handleDebug(req, res, ip, nonce, name) {
    send(req, res, 200, { 'content-type': 'image/gif' }, GIF);
    const c = gate.current(ip, nonce);
    if (!c?.debug) return;
    const bit = name.match(/^(\d+)-(\d+)-(\d+)$/), dpr = name.match(/^dpr-(\d+)$/);
    if (bit) { const key = `${bit[1]}-${bit[2]}`; c.debug.bits.set(key, (c.debug.bits.get(key) ?? 0) | (1 << Number(bit[3]))); }
    if (dpr) c.debug.dpr = Number(dpr[1]);
    scheduleReport(c);
  }
  function scheduleReport(c) {
    clearTimeout(c.debug.timer);
    c.debug.timer = setTimeout(() => log('debug-report', c.nonce, '\n' + debugReport(c)), 3000);
    c.debug.timer.unref();
  }
  function debugReport(c) {
    const p = c.params, d = c.debug, lines = [];
    lines.push(`user agent: ${d.ua}`);
    lines.push(`device pixel ratio: ${d.dpr ? `60/${d.dpr} = ${(60 / d.dpr).toFixed(4)}` : 'no 60/n ratio matched'}`);
    lines.push(`planted: ${p.planted.join(', ')}; beacons received: ${d.beacons.length ? d.beacons.join(' ') : 'none'}`);
    let match = 0, silent = 0;
    for (let n = 1; n <= p.candidates; n++) {
      const model = pow.readings(p, n), got = model.map((_, j) => d.bits.get(`${n}-${j}`) ?? 0);
      const same = model.every((v, j) => v === got[j]);
      if (same) match++;
      if (got.every(v => v === 0)) silent++;
      lines.push(`candidate ${String(n).padStart(2)}${c.planted.has(n) ? ' (planted)' : '          '}: model ${model.join('/')}  browser ${got.join('/')}  ${same ? 'ok' : 'MISMATCH'}`);
    }
    lines.push(`${match} of ${p.candidates} candidates match the model; ${silent} reported nothing (0 means no bits arrived)`);
    lines.push(`challenge state: ${c.failed ? 'blocked by a decoy report' : c.solved ? 'solved' : 'not solved'}`);
    return lines.join('\n');
  }

  // The meta refresh only fires after the page's load event, and the beacon images are
  // part of that load, so by now every beacon has been sent. Wait briefly for any
  // still in transit, then decide.
  async function handleContinue(req, res, ip, nonce) {
    let c = gate.current(ip, nonce);
    if (c && !c.failed) await new Promise(r => setTimeout(r, continueGraceMs));
    if (gate.blockedUntil(ip) > Date.now()) return sendBlocked(req, res, ip);
    c = gate.current(ip, nonce);
    if (c?.debug) { clearTimeout(c.debug.timer); log('debug-report', nonce, '\n' + debugReport(c)); }
    const pass = c && gate.redeem(ip, c);
    if (pass) {
      const receipt = crypto.randomBytes(18).toString('base64url');
      completed.set(receipt, { params: c.params, expires: Date.now() + passTtlMs, html: null });
      log('passed', nonce);
      return send(req, res, 303, { location: '/', 'set-cookie': [
        `pow_pass=${pass}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${passTtlMs / 1000}`,
        `pow_result=${receipt}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${passTtlMs / 1000}`] });
    }
    if (c && !c.solved) log(gate.reroll(ip) ? 'reroll' : 'retry', nonce);
    send(req, res, 303, { location: '/' });
  }

  function sendBlocked(req, res, ip) {
    send(req, res, 403, { 'content-type': 'text/html; charset=utf-8',
      'retry-after': String(Math.max(1, Math.ceil((gate.blockedUntil(ip) - Date.now()) / 1000))),
      'set-cookie': ['pow_pass=; Path=/; Max-Age=0', 'pow_result=; Path=/; Max-Age=0'] },
    Buffer.from('<!doctype html><title>Access blocked</title><h1>Access blocked</h1><p>Access from this IP address is temporarily blocked for not passing the POWBlock rendering challenge.</p>'));
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://local'), cookies = parseCookies(req.headers.cookie), ip = clientIp(req);
    if (gate.blockedUntil(ip) > Date.now()) return sendBlocked(req, res, ip);
    const image = url.pathname.match(IMAGE_ROUTE);
    if (image) {
      // The image holds only what the page already inlines (every candidate's SVG).
      const c = gate.current(ip, image[1]);
      if (!c || c.failed) return send(req, res, 404, {}, null);
      // Firefox keeps separate image entries per fragment; let its HTTP cache reuse the bytes.
      return send(req, res, 200, { 'content-type': 'image/svg+xml; charset=utf-8',
        'cache-control': `private, max-age=${gate.windowMs / 1000}, must-revalidate`, vary: 'Accept-Encoding' }, pow.image(c));
    }
    // The page's hold: wait.gif is answered once done.gif reports every tile finished.
    const signal = url.pathname.match(SIGNAL_ROUTE);
    if (signal) {
      const [, nonce, load, kind] = signal, gif = () => send(req, res, 200, { 'content-type': 'image/gif' }, GIF);
      if (kind === 'done') { log('finished', nonce); gate.finished(ip, nonce, load); return gif(); }
      log('hold', nonce);
      return void gate.whenFinished(ip, nonce, load).then(finished => { log('released', nonce, finished ? '' : '(puzzle over)'); gif(); });
    }
    const beacon = url.pathname.match(BEACON_ROUTE);
    if (beacon) return handleBeacon(req, res, ip, beacon[1], Number(beacon[2]), Number(beacon[3]));
    const dbg = url.pathname.match(/^\/dbg\/([\w-]+)\/([\w-]+)\.gif$/);
    if (dbg) return handleDebug(req, res, ip, dbg[1], dbg[2]);
    if (url.pathname === '/reset') {
      completed.delete(cookies.pow_result);
      return send(req, res, 303, { location: '/', 'set-cookie':
        ['pow_pass', 'pow_result'].map(name => `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`) });
    }
    if (url.pathname === '/continue') return void handleContinue(req, res, ip, url.searchParams.get('c'));
    if (url.pathname === '/favicon.ico') return send(req, res, 404, {}, null);
    const stage = url.pathname.match(/^\/result\/(\d+)\/stage\/(\d+)\.svg$/);
    if (stage) {
      // The browser computes stage images; the server only writes the SVG.
      const result = gate.hasPass(ip, cookies.pow_pass) && completed.get(cookies.pow_result);
      const svg = result && Date.now() < result.expires ? pow.stageImage(result.params, Number(stage[1]), Number(stage[2])) : null;
      return svg ? send(req, res, 200, { 'content-type': 'image/svg+xml; charset=utf-8' }, svg) : send(req, res, 404, {}, null);
    }
    // Background requests (including Chrome DevTools' workspace discovery) must not
    // start a challenge window.
    if (url.pathname !== '/') return send(req, res, 404, {}, null);
    // ?debug turns debug mode on until ?debug=0, so it survives resets and rerolls.
    if (url.searchParams.has('debug')) {
      const on = url.searchParams.get('debug') !== '0';
      return send(req, res, 303, { location: '/', 'set-cookie': `pow_debug=${on ? 1 : ''}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${on ? 86400 : 0}` });
    }
    if (!gate.hasPass(ip, cookies.pow_pass)) return issueChallenge(req, res, ip, cookies.pow_debug === '1' ? { debug: true } : { show: url.searchParams.get('show') !== '0' });
    const result = completed.get(cookies.pow_result);
    if (result && Date.now() < result.expires) {
      result.html ??= pow.results(result.params);
      return send(req, res, 200, { 'content-type': 'text/html; charset=utf-8' }, result.html);
    }
    send(req, res, 200, { 'content-type': 'text/html; charset=utf-8' },
      Buffer.from('<!doctype html><title>Welcome</title><h1>Welcome</h1><p>You passed the CSS proof of work.</p><p><a href="/reset">Reset my session</a></p>'));
  });
  server.on('close', () => { clearInterval(sweeper); gate.close(); });
  return server;
}

// POW_SECRET (hex) keeps the secret across restarts. POW_POOL names a pool file from
// tools/generate-pool.mjs made with that secret. POW_ALLOW_GZIP=1 or 0 overrides the
// gzip fallback's default (on unless NODE_ENV=production). POW_REFRESH_DELAY (seconds)
// delays the challenge page's refresh, and POW_FIXED_NONCE serves every visitor that one
// puzzle; both are for experiments.
function configuredServer() {
  const secret = process.env.POW_SECRET ? Buffer.from(process.env.POW_SECRET, 'hex') : undefined;
  if (process.env.POW_POOL && !secret) throw new Error('POW_POOL needs the POW_SECRET it was generated with');
  let pool = null;
  if (process.env.POW_POOL) {
    pool = openPool(secret, process.env.POW_POOL, DEFAULTS.plantedCount * ANSWER_BYTES_PER_PLANTED);
    // A pool made with another secret or configuration would fail every visitor.
    const pow = createPow({ secret });
    for (const index of [0, pool.size - 1]) if (!pow.verifyAnswer(pool.nonce(index), pool.answer(index))) throw new Error(`pool entry ${index} does not match POW_SECRET`);
    console.log(`pool: ${pool.unsolved} of ${pool.size} puzzles unsolved`);
  }
  const allowGzip = process.env.POW_ALLOW_GZIP ? process.env.POW_ALLOW_GZIP === '1' : undefined;
  const refreshDelaySec = Number(process.env.POW_REFRESH_DELAY ?? 0), fixedNonce = process.env.POW_FIXED_NONCE ?? null;
  return createPowServer({ secret, pool, allowGzip, refreshDelaySec, fixedNonce, log: (...a) => console.log(new Date().toISOString(), ...a) });
}

let functionServer;
export default function handler(req, res) {
  functionServer ??= configuredServer();
  functionServer.emit('request', req, res);
}

if (!process.env.VERCEL && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.argv[2] ?? process.env.PORT ?? 8080);
  const server = configuredServer();
  server.listen(port, () => console.log(`CSS proof of work server on http://localhost:${port}`));
  const shutdown = () => { server.close(); process.exit(0); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
