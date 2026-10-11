// Challenge parameters. Everything the page needs is derived from (secret, nonce),
// so the server can rebuild any challenge without storing it.
import crypto from 'node:crypto';
import { evaluate } from './model.js';

export const DEFAULTS = {
  candidates: 600,   // N: candidate chains the client must evaluate
  depth: 24,         // D: nested flex steps per chain
  plantedCount: 8,   // K: candidates the server makes hit; all are needed to pass
  base: 1024,        // B: minimum step width in px
  modulus: 61440,    // M: step widths live in [B, B + M), kept below 2^16 px
  expand: 13,        // A: multiplier on the rounded previous output
  period: 65536,     // P: readout is taken mod P and must equal 0
};

// Deterministic stream of integers from HMAC(secret, nonce || counter).
function stream(secret, nonce, label) {
  let counter = 0;
  let buf = Buffer.alloc(0);
  return function nextInt(maxExclusive) {
    if (buf.length < 4) {
      const h = crypto.createHmac('sha256', secret);
      h.update(`${label}:${nonce}:${counter++}`);
      buf = Buffer.concat([buf, h.digest()]);
    }
    const v = buf.readUInt32BE(0);
    buf = buf.subarray(4);
    return v % maxExclusive;  // bias is below 2^-16 for every range used here
  };
}

export function deriveParams(secret, nonce, overrides = {}) {
  const cfg = { ...DEFAULTS, ...overrides };
  const next = stream(secret, nonce, 'params');
  const p = { ...cfg, nonce, seedOffset: next(cfg.modulus), steps: [] };
  for (let d = 0; d < cfg.depth; d++) {
    p.steps.push({
      k: next(cfg.modulus),  // offset in the step width formula
      ka: 10 + next(31), kb: 10 + next(31), kc: 10 + next(31),  // overshoot, 30 to 120 px total
      ua: next(61), ub: next(61), uc: next(61),  // how far each min width sits below its basis
      sa: 1 + next(4), sb: 1 + next(4), sc: 1 + next(4),  // flex-shrink factors, 1 to 4
    });
  }
  plant(p, stream(secret, nonce, 'plant'));
  return p;
}

// Choose the winners: K distinct candidates picked uniformly at random. Each one's
// offset is set so its readout is exactly 0 mod P. Every other candidate gets a
// uniformly random offset, which is what a planted offset looks like to anyone who
// has not computed the chain.
function plant(p, next) {
  const N = p.candidates;
  const order = Array.from({ length: N }, (_, i) => i + 1);
  for (let i = N - 1; i > 0; i--) {
    const j = next(i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  p.planted = order.slice(0, p.plantedCount).sort((a, b) => a - b);
  p.offsets = new Array(N + 1);
  for (let n = 1; n <= N; n++) p.offsets[n] = next(p.period);
  for (const n of p.planted) p.offsets[n] = mod(-evaluate(p, n, 0).x, p.period);
}

const mod = (x, m) => ((x % m) + m) % m;

export function newNonce() {
  return crypto.randomBytes(9).toString('base64url');
}
