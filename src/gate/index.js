// THE GATE. Decides which puzzle each visitor gets and what solving it buys. It knows
// nothing about how a puzzle works: newChallenge(nonce, answer) comes from src/pow/
// and returns an object with a `nonce` and a `solved` flag.
//
// The rules:
// - Windows. A visitor (an IP address) keeps one puzzle for windowMs from its first
//   challenge request. Reloading does not change it.
// - Assignment. The puzzle is HMAC(secret, IP, window start, reroll number), so it is
//   repeatable and cannot be chosen. With a pool, that picks an unsolved pool entry;
//   without one, the hash is the nonce of a fresh puzzle, solved on the spot.
// - Rerolls. A failed attempt moves to the next reroll number, at most maxRerolls
//   times per window. If someone else solves the visitor's pool entry first, the
//   visitor moves on to another one without using a reroll.
// - Retiring. A pool entry is retired when it is solved, never when it is served.
//   One solve therefore buys exactly one pass, and an answer only counts for the
//   puzzle currently assigned to that visitor.
// - Passes. A pass is a signed cookie, valid for passTtlMs and only from the IP
//   address that earned it.
// - Blocks. A false claim (a decoy reported as computed) blocks the IP address.
// - Holds. The challenge page refreshes after its load event, which waits for a hold
//   image (whenFinished). The page signals once the browser has finished every tile,
//   right or wrong (finished), which releases the hold. A browser that never finishes
//   could not pass anyway, so a hold ends only with its puzzle: when the window and
//   its grace period are over. Holds are in memory: an open request keeps the host up.
//
// State goes through three stores, in memory by default: visitors, blocks, and the
// pool's retired entries. A host can keep them durably (src/gate/durable.js does).
// The gate writes a visitor back with visitors.set() after every change.
import crypto from 'node:crypto';

// Pass cookies need no stored state, so they are checked without the rest of the gate.
export function createPasses(secret, passTtlMs = 3_600_000, now = Date.now) {
  const sign = data => crypto.createHmac('sha256', secret).update(data).digest('base64url');
  return {
    ttlMs: passTtlMs,
    issue(ip) { const exp = now() + passTtlMs; return `${exp}.${sign(`pass:${exp}:${ip}`)}`; },
    check(ip, value = '') {
      const [exp, mac] = value.split('.');
      if (!exp || !mac || Number(exp) < now()) return false;
      const want = Buffer.from(sign(`pass:${exp}:${ip}`)), got = Buffer.from(mac);
      return got.length === want.length && crypto.timingSafeEqual(got, want);
    },
  };
}

// The default visitor store, in memory.
function memoryVisitors() {
  const visitors = new Map(); // IP -> { start, rerolls, index, challenge }
  return {
    get: ip => visitors.get(ip),
    set: (ip, v) => { visitors.set(ip, v); },
    delete: ip => { visitors.delete(ip); },
    expire: before => { for (const [ip, v] of visitors) if (v.start < before) visitors.delete(ip); },
  };
}
// The default block store, in memory.
function memoryBlocks() {
  const blocked = new Map(); // IP -> block expiry
  return {
    get: ip => blocked.get(ip) ?? 0,
    set: (ip, until) => { blocked.set(ip, until); },
    sweep: t => { for (const [ip, until] of blocked) if (t >= until) blocked.delete(ip); },
  };
}

export function createGate({
  secret,
  newChallenge,
  pool = null,
  windowMs = 120_000,
  maxRerolls = 3,
  passTtlMs = 3_600_000,
  blockTtlMs = passTtlMs,
  // A window's puzzle stays reportable this long after the window ends, so a solve
  // that finishes just after the boundary still counts.
  graceMs = 30_000,
  // Without a pool, or once it is nearly exhausted, assign fresh puzzles that are solved
  // on the spot. With live false, there is then no puzzle to give (challengeFor
  // returns null): solving takes far longer than a Worker may spend.
  live = true,
  visitors = memoryVisitors(),
  blocks = memoryBlocks(),
  // How often to drop expired visitors and blocks; null leaves it to the host (sweep()).
  sweepEveryMs = 10_000,
  now = Date.now,
}) {
  const hmac = data => crypto.createHmac('sha256', secret).update(data).digest();
  const passes = createPasses(secret, passTtlMs, now);

  function assign(ip, start, reroll) {
    if (pool) for (let probe = 0; probe < 32; probe++) {
      const index = hmac(`assign:${ip}:${start}:${reroll}:${probe}`).readUInt32BE(0) % pool.size;
      if (!pool.isSolved(index)) return { index, nonce: pool.nonce(index), answer: pool.answer?.(index) ?? null };
    }
    // No pool, or a nearly exhausted one: a fresh puzzle, solved now.
    if (!live) return null;
    return { index: null, nonce: hmac(`live:${ip}:${start}:${reroll}`).toString('base64url').slice(0, 12), answer: null };
  }

  const holds = new Map(); // `${ip} ${nonce}` -> Set of release functions

  const gate = {
    // The visitor's current puzzle, starting a window if none is open; null if there is
    // no puzzle to give (see live).
    challengeFor(ip) {
      let v = visitors.get(ip);
      if (!v || now() - v.start >= windowMs) { v = { start: now(), rerolls: 0, index: null, challenge: null }; visitors.set(ip, v); }
      if (!v.challenge || (v.index !== null && pool.isSolved(v.index))) {
        const assigned = assign(ip, v.start, v.rerolls);
        if (!assigned) return null;
        v.index = assigned.index; v.challenge = newChallenge(assigned.nonce, assigned.answer);
        visitors.set(ip, v);
      }
      return v.challenge;
    },
    // The pool index of the visitor's current puzzle, or null for a fresh one.
    indexOf: ip => visitors.get(ip)?.index ?? null,
    // The visitor's puzzle if it has this nonce; reports for anything else are ignored.
    current(ip, nonce) {
      const c = visitors.get(ip)?.challenge;
      return c && c.nonce === nonce ? c : null;
    },
    // One beacon for the visitor's puzzle. A complete decoy blocks the IP address.
    report(ip, nonce, n, part) {
      const c = gate.current(ip, nonce), outcome = c ? c.report(n, part) : 'ignored';
      if (outcome === 'decoy') gate.block(ip);
      else if (outcome !== 'ignored') visitors.set(ip, visitors.get(ip));
      return outcome;
    },
    // After a failed attempt. Returns false once the window's rerolls are used up; the
    // visitor then keeps the same puzzle until the window ends.
    reroll(ip) {
      const v = visitors.get(ip);
      if (!v || v.rerolls >= maxRerolls) return false;
      v.rerolls++; v.challenge = null;
      visitors.set(ip, v);
      return true;
    },
    // Retires the solved puzzle and returns a pass cookie value, or null if the puzzle
    // was not solved or someone else solved the same pool entry first.
    redeem(ip, challenge) {
      const v = visitors.get(ip);
      if (!v || v.challenge !== challenge || !challenge.solved) return null;
      // Someone else was first: the visitor moves to another puzzle, without a reroll.
      if (v.index !== null && pool.isSolved(v.index)) { v.challenge = null; visitors.set(ip, v); return null; }
      if (v.index !== null) pool.markSolved(v.index);
      visitors.delete(ip);
      return passes.issue(ip);
    },
    // Resolves true once the page's finished signal arrives, false when the puzzle can
    // no longer be reported, and at once (false) for anything but the visitor's current
    // puzzle. page names the page load (its load token), so each load has its own hold,
    // and only a signal from that load, sent after the hold began, releases it.
    whenFinished(ip, nonce, page = '') {
      if (!gate.current(ip, nonce)) return Promise.resolve(false);
      const end = visitors.get(ip).start + windowMs + graceMs;
      const key = `${ip} ${nonce} ${page}`, waiting = holds.get(key) ?? new Set();
      holds.set(key, waiting);
      return new Promise(resolve => {
        const release = finished => {
          clearTimeout(timer); waiting.delete(release);
          if (!waiting.size && holds.get(key) === waiting) holds.delete(key);
          resolve(finished);
        };
        const timer = setTimeout(release, Math.max(0, end - now()), false);
        waiting.add(release);
      });
    },
    finished(ip, nonce, page = '') { for (const release of holds.get(`${ip} ${nonce} ${page}`) ?? []) release(true); },
    hasPass: (ip, value) => passes.check(ip, value),
    block(ip) { blocks.set(ip, now() + blockTtlMs); visitors.delete(ip); },
    blockedUntil: ip => blocks.get(ip),
    sweep() {
      const t = now();
      visitors.expire(t - windowMs - graceMs);
      blocks.sweep(t);
    },
    passTtlMs,
    windowMs,
  };

  const sweeper = sweepEveryMs ? setInterval(gate.sweep, sweepEveryMs) : null;
  sweeper?.unref?.();
  gate.close = () => { clearInterval(sweeper); for (const waiting of [...holds.values()]) for (const release of [...waiting]) release(false); };
  return gate;
}
