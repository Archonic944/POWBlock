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
//
// All state is in the maps below; a Durable Object would hold the same.
import crypto from 'node:crypto';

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
  now = Date.now,
}) {
  const visitors = new Map(); // IP -> { start, rerolls, index, challenge }
  const blocked = new Map(); // IP -> block expiry
  const hmac = data => crypto.createHmac('sha256', secret).update(data).digest();
  const sign = data => hmac(data).toString('base64url');

  function assign(ip, start, reroll) {
    if (pool) for (let probe = 0; probe < 32; probe++) {
      const index = hmac(`assign:${ip}:${start}:${reroll}:${probe}`).readUInt32BE(0) % pool.size;
      if (!pool.isSolved(index)) return { index, nonce: pool.nonce(index), answer: pool.answer(index) };
    }
    // No pool, or a nearly exhausted one: a fresh puzzle, solved now.
    return { index: null, nonce: hmac(`live:${ip}:${start}:${reroll}`).toString('base64url').slice(0, 12), answer: null };
  }

  const gate = {
    // The visitor's current puzzle, starting a window if none is open.
    challengeFor(ip) {
      let v = visitors.get(ip);
      if (!v || now() - v.start >= windowMs) { v = { start: now(), rerolls: 0, index: null, challenge: null }; visitors.set(ip, v); }
      if (!v.challenge || (v.index !== null && pool.isSolved(v.index))) {
        const { index, nonce, answer } = assign(ip, v.start, v.rerolls);
        v.index = index; v.challenge = newChallenge(nonce, answer);
      }
      return v.challenge;
    },
    // The visitor's puzzle if it has this nonce; reports for anything else are ignored.
    current(ip, nonce) {
      const c = visitors.get(ip)?.challenge;
      return c && c.nonce === nonce ? c : null;
    },
    // After a failed attempt. Returns false once the window's rerolls are used up; the
    // visitor then keeps the same puzzle until the window ends.
    reroll(ip) {
      const v = visitors.get(ip);
      if (!v || v.rerolls >= maxRerolls) return false;
      v.rerolls++; v.challenge = null;
      return true;
    },
    // Retires the solved puzzle and returns a pass cookie value, or null if the puzzle
    // was not solved or someone else solved the same pool entry first.
    redeem(ip, challenge) {
      const v = visitors.get(ip);
      if (!v || v.challenge !== challenge || !challenge.solved) return null;
      // Someone else was first: the visitor moves to another puzzle, without a reroll.
      if (v.index !== null && pool.isSolved(v.index)) { v.challenge = null; return null; }
      if (v.index !== null) pool.markSolved(v.index);
      visitors.delete(ip);
      const exp = now() + passTtlMs;
      return `${exp}.${sign(`pass:${exp}:${ip}`)}`;
    },
    hasPass(ip, value = '') {
      const [exp, mac] = value.split('.');
      if (!exp || !mac || Number(exp) < now()) return false;
      const want = Buffer.from(sign(`pass:${exp}:${ip}`)), got = Buffer.from(mac);
      return got.length === want.length && crypto.timingSafeEqual(got, want);
    },
    block(ip) { blocked.set(ip, now() + blockTtlMs); visitors.delete(ip); },
    blockedUntil: ip => blocked.get(ip) ?? 0,
    passTtlMs,
    windowMs,
  };

  const sweeper = setInterval(() => {
    const t = now();
    for (const [ip, v] of visitors) if (t - v.start >= windowMs + graceMs) visitors.delete(ip);
    for (const [ip, until] of blocked) if (t >= until) blocked.delete(ip);
  }, 10_000).unref();
  gate.close = () => clearInterval(sweeper);
  return gate;
}
