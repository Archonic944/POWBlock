// Challenge parameters. Everything the page needs is derived from (secret, nonce),
// so the server can rebuild any challenge for verification without storing it.
import crypto from 'node:crypto';

export const DEFAULTS = {
  candidates: 600,   // N: sibling candidate chains the client must evaluate
  depth: 24,         // D: nested flex steps per candidate
  base: 128,         // B: minimum step width in px
  modulus: 1048576,  // M: step widths live in [B, B + M); large so chains rarely collide
  expand: 13,        // A: multiplier applied to the rounded previous output
  expectedHits: 13,  // N / P: average number of candidates that hit the target
  required: 8,       // K: verified hits needed to pass
};
// With 13 expected hits and 8 required, about 5% of challenges fall short and are
// reissued. A client that stops at its 8th hit still does about 8/13 of the work.

// Deterministic byte stream from HMAC(secret, nonce || counter).
function stream(secret, nonce) {
  let counter = 0;
  let buf = Buffer.alloc(0);
  return function nextInt(maxExclusive) {
    if (buf.length < 4) {
      const h = crypto.createHmac('sha256', secret);
      h.update(`${nonce}:${counter++}`);
      buf = Buffer.concat([buf, h.digest()]);
    }
    const v = buf.readUInt32BE(0);
    buf = buf.subarray(4);
    return v % maxExclusive;
  };
}

export function deriveParams(secret, nonce, overrides = {}) {
  const cfg = { ...DEFAULTS, ...overrides };
  // P: the final value is taken mod P and one residue is the target.
  cfg.period = Math.max(2, Math.round(cfg.candidates / cfg.expectedHits));
  const next = stream(secret, nonce);
  const seedOffset = next(cfg.modulus);
  const target = next(cfg.period);
  const steps = [];
  for (let d = 0; d < cfg.depth; d++) {
    steps.push({
      k: next(cfg.modulus),  // offset in the step width formula
      ka: next(400),         // flex-basis offsets
      kb: next(400),
      kc: next(400),
      ma: next(300),         // min-width offsets, these decide which items freeze
      mb: next(300),
      mc: next(200),
    });
  }
  return { ...cfg, nonce, seedOffset, target, steps };
}

export function newNonce() {
  return crypto.randomBytes(9).toString('base64url');
}
