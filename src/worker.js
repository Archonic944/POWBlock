// Cloudflare Workers glue, the counterpart of server.js:
//   src/pow/             the proof of work: puzzles, their pages and images
//   src/gate/durable.js  the gate, as one Durable Object: assignment, beacons, redeeming
// Each request stays well under the free plan's 10 ms of CPU: templates are prebuilt
// (tools/build-templates.mjs), answers come from the pool in R2, and only the
// challenge flow calls the Durable Object. Passes are checked here, without it.
//
// Bindings (wrangler.jsonc): POOL (R2 bucket holding the pool file POOL_KEY), GATE
// (the Durable Object), POW_SECRET (secret, hex: the one the pool was made with).
import crypto from 'node:crypto';
import { createPow } from './pow/index.js';
import { loadTemplate } from './pow/template.js';
import { createPasses } from './gate/index.js';
import { ANSWER_BYTES } from './gate/durable.js';
import { LOAD_PATTERN, PLACEHOLDER_LOAD } from './pow/puzzle.js';
import pageShown from '../build/templates/page-shown.bin';
import pageHidden from '../build/templates/page-hidden.bin';
import image from '../build/templates/image.bin';

export { GateObject } from './gate/durable.js';

const prebuilt = { 'page:shown': loadTemplate(pageShown), 'page:hidden': loadTemplate(pageHidden), image: loadTemplate(image) };
const WARM_UP_ROUNDS = 6;
// Every URL the challenge page requests itself carries its load token (see
// challengePageOptions): the shared image, the beacons, and the hold's two images.
const IMAGE_ROUTE = new RegExp(`^/challenge/([\\w-]{12})/${LOAD_PATTERN}\\.svg$`);
const SIGNAL_ROUTE = new RegExp(`^/pow/([\\w-]{12})/(${LOAD_PATTERN})/(wait|done)\\.gif$`);
const BEACON_ROUTE = new RegExp(`^/pow/([\\w-]{12})/${LOAD_PATTERN}/(\\d+)-(\\d+)\\.gif$`);
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const BLOCKED = '<!doctype html><title>Access blocked</title><h1>Access blocked</h1><p>Access from this IP address is temporarily blocked for not passing the POWBlock rendering challenge.</p>';
const WELCOME = '<!doctype html><title>Welcome</title><h1>Welcome</h1><p>You passed the CSS proof of work.</p><p><a href="/reset">Reset my session</a></p>';
const UNAVAILABLE = '<!doctype html><title>Try again later</title><h1>Try again later</h1><p>No challenges are available right now.</p>';

// Run the hot paths a few times while the isolate starts (which has its own time
// limit), so V8 has optimized them before the first visitor's request: unoptimized,
// a challenge page takes over 10 ms of CPU.
{
  const warm = createPow({ secret: 'warm-up', prebuilt });
  for (let i = 0; i < WARM_UP_ROUNDS; i++) {
    const c = warm.challenge(`warm-up-${String(i).padStart(4, '0')}`, new Uint8Array(ANSWER_BYTES));
    // A fixed load token: random values are not allowed while the isolate starts.
    warm.page(c, { load: PLACEHOLDER_LOAD }).brotli(); warm.page(c, { show: false, load: PLACEHOLDER_LOAD }).brotli(); warm.image(c).brotli();
  }
}

let app = null;
function appFor(env) {
  if (app?.env === env.POW_SECRET) return app;
  const secret = Buffer.from(env.POW_SECRET, 'hex'), pow = createPow({ secret, prebuilt }), passes = createPasses(secret);
  const sign = data => crypto.createHmac('sha256', secret).update(data).digest('base64url');
  // The results page is rebuilt from a signed receipt naming the solved pool entry.
  const receipt = (ip, nonce, index) => `${nonce}.${index}.${sign(`result:${ip}:${nonce}:${index}`)}`;
  const readReceipt = (ip, value = '') => {
    const [nonce, index, mac] = value.split('.');
    return mac && mac === sign(`result:${ip}:${nonce}:${index}`) ? { nonce, index: Number(index) } : null;
  };
  return app = { env: env.POW_SECRET, pow, passes, receipt, readReceipt };
}

async function answerAt(env, index) {
  const object = await env.POOL.get(env.POOL_KEY, { range: { offset: index * ANSWER_BYTES, length: ANSWER_BYTES } });
  return new Uint8Array(await object.arrayBuffer());
}
const parseCookies = (header = '') => Object.fromEntries(header.split(';').map(s => s.trim().split('=')).filter(a => a[0]));
const html = (body, status = 200, headers = {}) => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...headers } });
// Already brotli: sent as is, without the runtime compressing it again.
const brotli = (body, type, headers = {}) => new Response(body, { encodeBody: 'manual', headers: { 'content-type': type, 'content-encoding': 'br', 'cache-control': 'no-store', ...headers } });
const redirect = (location, cookies = []) => {
  const headers = new Headers({ location, 'cache-control': 'no-store' });
  for (const c of cookies) headers.append('set-cookie', c);
  return new Response(null, { status: 303, headers });
};
// Secure only over HTTPS: Safari drops Secure cookies on plain-HTTP localhost.
const cookie = (url, name, value, maxAge) => `${name}=${value}; Path=/; HttpOnly;${url.protocol === 'https:' ? ' Secure;' : ''} SameSite=Lax; Max-Age=${maxAge}`;
const blocked = until => html(BLOCKED, 403, { 'retry-after': String(Math.max(1, Math.ceil((until - Date.now()) / 1000))) });

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url), cookies = parseCookies(request.headers.get('cookie') ?? '');
    const ip = request.headers.get('cf-connecting-ip') ?? '127.0.0.1';
    const { pow, passes, receipt, readReceipt } = appFor(env);
    const gate = () => env.GATE.get(env.GATE.idFromName('gate'));

    // The shared challenge SVG depends only on the nonce, and the page already inlines
    // all of it, so it is served without asking the gate.
    const image = url.pathname.match(IMAGE_ROUTE);
    if (image) return brotli(pow.imageOf(image[1]).brotli(), 'image/svg+xml; charset=utf-8', { 'cache-control': 'private, max-age=120', vary: 'Accept-Encoding' });

    const gif = () => new Response(GIF, { headers: { 'content-type': 'image/gif', 'cache-control': 'no-store' } });
    // The page's hold: wait.gif is answered once done.gif reports every tile finished
    // (see the gate), so the load event, and with it the refresh, waits for the render.
    const signal = url.pathname.match(SIGNAL_ROUTE);
    if (signal) {
      const [, nonce, load, kind] = signal;
      await (kind === 'wait' ? gate().whenFinished(ip, nonce, load) : gate().finished(ip, nonce, load));
      return gif();
    }
    const beacon = url.pathname.match(BEACON_ROUTE);
    if (beacon) {
      // Answered only once the gate has it, so the refresh, which follows every beacon's
      // response, finds it recorded. waitUntil keeps the report if the client goes away.
      const reported = gate().report(ip, beacon[1], Number(beacon[2]), Number(beacon[3]));
      ctx.waitUntil(reported);
      await reported;
      return gif();
    }

    if (url.pathname === '/continue') {
      const result = await gate().redeem(ip, url.searchParams.get('c') ?? '');
      if (result.blocked) return blocked(result.blocked);
      if (!result.pass) return redirect('/');
      const age = passes.ttlMs / 1000;
      return redirect('/', [cookie(url, 'pow_pass', result.pass, age), cookie(url, 'pow_result', receipt(ip, url.searchParams.get('c'), result.index), age)]);
    }

    if (url.pathname === '/reset') return redirect('/', ['pow_pass', 'pow_result'].map(name => cookie(url, name, '', 0)));

    const passed = passes.check(ip, cookies.pow_pass);
    const stage = url.pathname.match(/^\/result\/(\d+)\/stage\/(\d+)\.svg$/);
    if (stage) {
      const solved = passed && readReceipt(ip, cookies.pow_result);
      const svg = solved && pow.stageImage(pow.challenge(solved.nonce, await answerAt(env, solved.index)).params, Number(stage[1]), Number(stage[2]));
      return svg ? new Response(svg, { headers: { 'content-type': 'image/svg+xml; charset=utf-8', 'cache-control': 'no-store' } }) : new Response(null, { status: 404 });
    }
    if (url.pathname !== '/') return new Response(null, { status: 404 });

    if (passed) {
      const solved = readReceipt(ip, cookies.pow_result);
      if (!solved) return html(WELCOME);
      return html(pow.results(pow.challenge(solved.nonce, await answerAt(env, solved.index)).params));
    }
    const assigned = await gate().assign(ip);
    if (assigned.blocked) return blocked(assigned.blocked);
    if (assigned.exhausted) return html(UNAVAILABLE, 503, { 'retry-after': '60' });
    const c = pow.challenge(assigned.nonce, await answerAt(env, assigned.index));
    return brotli(pow.page(c, { show: url.searchParams.get('show') !== '0' }).brotli(), 'text/html; charset=utf-8');
  },
};
