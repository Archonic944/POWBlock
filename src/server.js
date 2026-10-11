// Challenge server. The client needs no JavaScript: it loads the challenge page,
// its layout engine fires a beacon for each winning candidate, and a meta refresh
// sends it to /continue, which waits briefly for a verified beacon.
import http from 'node:http';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { deriveParams, newNonce } from './params.js';
import { renderPage } from './render.js';
import { BrowserVerifier } from './verifier.js';

const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

function parseCookies(header = '') {
  return Object.fromEntries(header.split(';').map(s => s.trim().split('=')).filter(a => a[0]));
}

export function createPowServer({
  secret = crypto.randomBytes(32),
  verifier,
  config = {},
  challengeTtlMs = 120_000,
  passTtlMs = 3_600_000,
  refreshDelaySec = 1,
  continueGraceMs = 300,
  continueWaitMs = 5_000,
  maxFailedClaims = 2,
  log = () => {},
} = {}) {
  const challenges = new Map();  // nonce -> { issued, hits, failed, solved, waiters }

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

  function send(req, res, status, headers, body) {
    const gzip = body && body.length > 1024 && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '');
    const payload = gzip ? zlib.gzipSync(body) : body;
    res.writeHead(status, { 'cache-control': 'no-store', ...(gzip ? { 'content-encoding': 'gzip' } : {}), ...headers });
    res.end(payload);
  }

  function issueChallenge(req, res) {
    const nonce = newNonce();
    challenges.set(nonce, { issued: Date.now(), hits: new Set(), seen: new Set(), pending: new Set(), failed: 0, solved: false, waiters: [] });
    const params = deriveParams(secret, nonce, config);
    const html = renderPage(params, { refresh: { delay: refreshDelaySec, url: `/continue?c=${nonce}` } });
    log('issued', nonce);
    send(req, res, 200, {
      'content-type': 'text/html; charset=utf-8',
      // Binds the challenge to this browser so a solved nonce cannot be handed to another client.
      'set-cookie': `pow_c=${nonce}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${challengeTtlMs / 1000}`,
    }, Buffer.from(html));
  }

  async function handleBeacon(req, res, nonce, n, cookies) {
    // Always answer with a tiny image; the outcome is only visible through /continue.
    send(req, res, 200, { 'content-type': 'image/gif' }, GIF);
    const c = challenges.get(nonce);
    if (!c || c.solved || cookies.pow_c !== nonce) return;
    // An honest browser never sends a wrong claim, so a few failures lock the challenge.
    // That caps the verification work an attacker can make the server do.
    if (c.failed >= maxFailedClaims || c.seen.has(n)) return;
    c.seen.add(n);
    const params = deriveParams(secret, nonce, config);
    if (!(n >= 1 && n <= params.candidates)) { c.failed++; return; }
    const check = verifier.check(params, n);
    c.pending.add(check);
    const result = await check.finally(() => c.pending.delete(check));
    log('claim', nonce, n, result);
    if (!result.ok) { c.failed++; return; }
    c.hits.add(n);
    if (c.hits.size >= params.required) markSolved(c);
  }

  // The meta refresh only fires after the page's load event, and the beacon images are
  // part of that load, so by now every beacon has been sent. Wait briefly for stragglers
  // in transit and for verifications in flight, then decide.
  async function handleContinue(req, res, nonce, cookies) {
    const c = challenges.get(nonce);
    if (c && !c.solved && cookies.pow_c === nonce) {
      const deadline = new Promise(r => setTimeout(r, continueWaitMs));
      const drained = (async () => {
        await new Promise(r => setTimeout(r, continueGraceMs));
        while (c.pending.size && !c.solved) await Promise.allSettled([...c.pending]);
      })();
      await Promise.race([drained, deadline, new Promise(r => c.waiters.push(r))]);
    }
    const solved = Boolean(c?.solved);
    if (solved && cookies.pow_c === nonce) {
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
    const beacon = url.pathname.match(/^\/pow\/([\w-]+)\/(\d+)\.gif$/);
    if (beacon) return void handleBeacon(req, res, beacon[1], Number(beacon[2]), cookies);
    if (url.pathname === '/continue') return void handleContinue(req, res, url.searchParams.get('c'), cookies);
    if (url.pathname === '/favicon.ico') return send(req, res, 404, {}, null);
    if (!hasPass(cookies)) return issueChallenge(req, res);
    send(req, res, 200, { 'content-type': 'text/html; charset=utf-8' },
      Buffer.from('<!doctype html><title>Welcome</title><h1>Welcome</h1><p>You passed the CSS proof of work.</p>'));
  });
  server.on('close', () => clearInterval(sweeper));
  return server;
}

// Run directly: node src/server.js [port]
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.argv[2] ?? process.env.PORT ?? 8080);
  const verifier = await new BrowserVerifier().start();
  const server = createPowServer({ verifier, log: (...a) => console.log(new Date().toISOString(), ...a) });
  server.listen(port, () => console.log(`CSS proof of work server on http://localhost:${port}`));
  const shutdown = async () => { server.close(); await verifier.stop(); process.exit(0); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
