// How many resolution rounds can one flex line force in Blink's LineFlexer?
// Each round freezes every item whose min-width is violated. Rounds continue
// while freezes keep raising the shrink ratio lambda = -free / sum(shrink*basis).
// We search for parameterizations that maximize rounds, in exact arithmetic
// (BigInt rationals are unnecessary: everything here is integer LayoutUnits).

// Naive round-counting simulation in exact arithmetic (no float effects).
function rounds(W, items) {
  const n = items.length;
  let remaining = W - items.reduce((a, it) => a + it.base, 0);
  let S = items.reduce((a, it) => a + it.shrink * it.base, 0);
  const frozen = new Array(n).fill(false);
  let r = 0;
  for (;;) {
    r++;
    const viol = [];
    for (let i = 0; i < n; i++) {
      if (frozen[i]) continue;
      const it = items[i];
      const target = it.base + remaining * it.shrink * it.base / S;
      if (target < it.min) viol.push(i);
    }
    if (!viol.length) return r;
    for (const i of viol) { frozen[i] = true; remaining -= items[i].min - items[i].base; S -= items[i].shrink * items[i].base; }
    if (r > n + 1) throw new Error('loop');
  }
}

console.log('Equal weights, thresholds spread evenly: rounds vs n');
for (const n of [10, 100, 1000, 10000]) {
  const items = Array.from({ length: n }, (_, i) => ({ base: 1000, shrink: 1, min: 1000 - (i + 1) }));
  const W = n * 1000 - Math.round(n * n / 2);  // shrink by about the median u
  console.log(`  n=${n}: ${rounds(W, items)} rounds`);
}

console.log('Geometric weights (item j has as much weight as all lighter items): rounds vs n');
for (const n of [10, 50, 100]) {
  // shrink_j = 2^(n-j); thresholds theta_j = u_j / (shrink_j * base) rise by a constant step.
  const base = 1000;
  const items = [];
  const lambda0 = 1 / 4;  // target ratio after enough freezes
  for (let j = 0; j < n; j++) {
    const shrink = 2 ** (n - 1 - j);
    const theta = lambda0 * (1 + j / n);          // strictly increasing thresholds
    const u = Math.max(1, Math.round(theta * shrink * base));
    items.push({ base, shrink, min: base - u });
  }
  const S = items.reduce((a, it) => a + it.shrink * it.base, 0);
  const W = n * base - Math.round(lambda0 * 1.02 * S);
  console.log(`  n=${n}: ${rounds(W, items)} rounds (max shrink factor 2^${n - 1})`);
}

console.log('Forward construction: thresholds placed so each round freezes one item.');
console.log('Needs the freezing item to carry at least half the remaining weight, so weights');
console.log('must at least double along the cascade. Min widths are integers in [0, base],');
console.log('which bounds how long such a chain can be represented.');
function cascade(n, base = 64000, ratio = 2) {
  const shrink = Array.from({ length: n }, (_, j) => ratio ** (n - 1 - j));
  const w = shrink.map(s => s * base);
  let S = w.reduce((a, b) => a + b, 0);
  // Total shrink: a bit less than the sum of all u so that the last items also freeze.
  const eps = 0.25;                       // margin in units of lambda, constant along the chain
  const u = new Array(n);
  let lambda = 0.9 / shrink[0];           // so that u_0 = theta_0 * w_0 is about 0.7 * base
  let free = -lambda * S;
  const W = n * base + free;
  for (let j = 0; j < n; j++) {
    lambda = -free / S;
    const theta = lambda * (1 - eps);
    u[j] = Math.round(theta * w[j]);
    if (u[j] < 1 || u[j] > base) return { W, items: null, failAt: j };
    free += u[j];
    S -= w[j];
  }
  return { W, items: w.map((wj, j) => ({ base, shrink: shrink[j], min: base - u[j] })) };
}
for (const [n, ratio] of [[8, 2], [16, 2], [20, 2], [24, 2], [30, 2], [30, 1.5], [60, 1.5], [60, 1.2], [100, 1.2]]) {
  const { W, items, failAt } = cascade(n, 30000, ratio);
  if (!items) { console.log(`  n=${n} ratio=${ratio}: not representable (u out of range at item ${failAt})`); continue; }
  console.log(`  n=${n} ratio=${ratio}: ${rounds(W, items)} rounds`);
}
