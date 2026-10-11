// Exact model of the CSS chain as Chromium evaluates it.
//
// The chain is designed so that every operation Chromium performs has exactly one
// possible result, for every candidate. No chain is filtered or rejected.
//
// 1. Container unit reads. Chromium keeps container sizes as doubles and converts
//    cqw with ordinary double arithmetic, so a read can be off by a tiny amount
//    (well under 1e-9 px here, and under 1e-3 px even if a build used float32).
//    Every read is therefore rounded at a point at least 1/128 px from a tie:
//      - integer widths W: round(p * 100cqw + 1/16 px), p a multiple of 1/4,
//        is at least 1/16 px from a tie
//      - flex outputs c, which are multiples of 1/64 px: round(100cqw + 1/128 px)
//        is at least 1/128 px from a tie
//
// 2. The flex step follows Blink's LineFlexer (third_party/blink/renderer/core/
//    layout/flex/line_flexer.cc, Chromium 141). Its float arithmetic is made exact:
//      - all bases and min widths are whole px, and items only freeze at their min
//        widths, so the remaining free space is always a whole number of px
//      - free space is at most 122 px, shrink factors at most 4, bases at most
//        31,274 px, so free * shrink * basis < 2^24 and both float32 products are
//        exact integers; the weighted shrink sum is an exact integer too
//      - what remains is one double division and one double-to-float conversion,
//        both correctly rounded by IEEE 754, then FromFloatRound (scale by 64, roundf)
//    The model asserts these bounds instead of assuming them.

const f = Math.fround;
const mod = (x, m) => ((x % m) + m) % m;
const roundf = x => (x < 0 ? -Math.round(-x) : Math.round(x));
const EXACT = 2 ** 24;

function assertExact(x, what, strict) {
  if (strict && (!Number.isInteger(x) || Math.abs(x) >= EXACT)) throw new Error(`inexact ${what}: ${x}`);
}

// One flex line in shrink mode. items: [{ base, min, shrink }] in whole px.
// Returns the flexed sizes as raw LayoutUnits (1/64 px) and the number of freezes.
export function flexShrinkRaw(widthPx, items, { strict = true } = {}) {
  const W = widthPx * 64;
  const n = items.length;
  const base = items.map(it => it.base * 64);
  const min = items.map(it => it.min * 64);
  const shrink = items.map(it => f(it.shrink));
  const flexed = new Array(n).fill(0);
  const frozen = new Array(n).fill(false);
  let freezes = 0;

  const sumBase = base.reduce((a, b) => a + b, 0);
  const sumHyp = base.reduce((a, b, i) => a + Math.max(b, min[i]), 0);
  if (sumHyp < W) throw new Error('flex line would grow, the chain assumes shrinking');

  // LineFlexer constructor.
  let remaining = W - sumBase;
  let totalWeighted = 0;  // double
  const weighted = i => {
    const w = f(shrink[i] * f(base[i] / 64));  // float * LayoutUnit -> float
    assertExact(w, 'weighted shrink', strict);
    return w;
  };
  for (let i = 0; i < n; i++) totalWeighted += weighted(i);

  const freeze = list => {
    for (const i of list) {
      freezes++;
      remaining -= flexed[i] - base[i];
      totalWeighted -= weighted(i);
      totalWeighted = Math.max(totalWeighted, 0);
      frozen[i] = true;
    }
  };
  const inflexible = [];
  for (let i = 0; i < n; i++) {
    const hyp = Math.max(base[i], min[i]);
    if (shrink[i] === 0 || base[i] < hyp) { flexed[i] = hyp; inflexible.push(i); }
  }
  freeze(inflexible);

  // LineFlexer::Run: repeat ResolveFlexibleLengths while it reports a violation.
  for (let guard = 0; guard <= n; guard++) {
    let totalViolation = 0;
    let used = 0;
    const minViolations = [];
    for (let i = 0; i < n; i++) {
      if (frozen[i]) continue;
      let child = base[i];
      let extra = 0;
      if (remaining < 0 && totalWeighted > 0 && shrink[i] !== 0) {
        const p1 = f(f(remaining / 64) * shrink[i]);   // LayoutUnit * float
        const p2 = f(p1 * f(base[i] / 64));             // float * LayoutUnit
        assertExact(p1, 'free * shrink', strict);
        assertExact(p2, 'free * shrink * basis', strict);
        extra = p2 / totalWeighted;                      // float / double
      }
      child += roundf(f(f(extra) * 64));                 // FromFloatRound(float)
      const adjusted = Math.max(child, min[i]);
      flexed[i] = adjusted;
      used += adjusted - base[i];
      const violation = adjusted - child;
      if (violation > 0) minViolations.push(i);
      totalViolation += violation;
    }
    if (totalViolation) {
      freeze(minViolations);
    } else {
      remaining -= used;
      return { sizes: flexed, freezes };
    }
  }
  throw new Error('flex loop did not terminate');
}

// round(p * 100cqw + 1/16 px, 1px) for an integer width W, p a multiple of 1/4.
const Q = (p, W) => Math.round(p * W + 1 / 16);
// round(100cqw + 1/128 px, 1px) for a flex output c, a multiple of 1/64 px.
export const readOutput = c => Math.round(c + 1 / 128);

// The bases add up to W plus a small overshoot (ka + kb + kc), so the shrink amounts
// stay small and the float arithmetic stays exact. Each min width sits u px below
// its basis, so an item freezes when its share of the shrink exceeds u. Items are
// listed in document order (output item first), the order Blink sums them in.
export function stepItems(W, s) {
  return [
    { base: Q(0.25, W) + s.kc, min: Q(0.25, W) + s.kc - s.uc, shrink: s.sc },
    { base: Q(0.5, W) + s.ka, min: Q(0.5, W) + s.ka - s.ua, shrink: s.sa },
    { base: Q(0.25, W) + s.kb, min: Q(0.25, W) + s.kb - s.ub, shrink: s.sb },
  ];
}

// Evaluate candidate n with offset o. Returns the readout and optional trace.
export function evaluate(p, n, o, { trace = false } = {}) {
  const { base: B, modulus: M, expand: A, period: P } = p;
  let c = B + mod(n * 7919 + p.seedOffset, M);  // candidate width, an integer
  let win = 0;
  let freezes = 0;
  const widths = [], outs = [];
  for (const s of p.steps) {
    const W = B + mod(readOutput(c) * A + win + s.k, M);
    const r = flexShrinkRaw(W, stepItems(W, s));
    c = r.sizes[0] / 64;
    freezes += r.freezes;
    win = W;
    if (trace) { widths.push(W); outs.push(c); }
  }
  const x = readOutput(c) * A + win;  // readout before the per-candidate offset
  return { x, w: mod(x + o, P), freezes, ...(trace ? { widths, outs } : {}) };
}
