// What a bot pays per cell update for the rule fonts: a plain table-driven simulator
// in JavaScript with typed arrays. Native code would be faster still.
const G = 2000, L = 64;
function bench(S, name) {
  const table = new Uint8Array(S * S * S);
  for (let i = 0; i < table.length; i++) table[i] = (i * 2654435761 >>> 0) % S;
  let row = new Uint8Array(G);
  for (let i = 0; i < G; i++) row[i] = (i * 7919) % S;
  const reps = 20;
  const t0 = performance.now();
  for (let r = 0; r < reps; r++) {
    for (let p = 0; p < L; p++) {
      for (let i = 1; i < G - 1; i++) row[i] = table[(row[i - 1] * S + row[i]) * S + row[i + 1]];
    }
  }
  const ns = (performance.now() - t0) * 1e6 / (reps * L * G);
  console.log(`${name.padEnd(28)} ${ns.toFixed(1)} ns per cell-pass (JavaScript, sequential, no SIMD)`);
  return row[5];
}
bench(2, '2 states');
bench(4, '4 states');
bench(64, '64 states');
bench(256, '256 states');
