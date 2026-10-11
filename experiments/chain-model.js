// Pixel-exact model of the displacement + integer color matrix chain, checked against
// the 64x64 output Chromium produced (experiments/shape-chain.js).
import fs from 'node:fs';
const d = JSON.parse(fs.readFileSync(new URL('./fonts/out/chain-dump.json', import.meta.url), 'utf8'));
const S = d.size, K = d.K;
// tables: optional per-round [R,G,B] arrays of 32 byte values for a discrete component
// transfer after the matrix: bucket = floor(v * 32 / 255) clamped to 31, never a tie.
// field: optional { w, h, px } small RGBA image tiled over the plane; when given, the
// displacement offsets come from the tiled field instead of the source itself.
// blend: when true, after each displacement the moved pixel is combined with the local
// source pixel by feBlend mode="difference": v = |moved - source| per channel, alpha 255.
export function runChain(src, S, rounds, matrices, tables = null, field = null, blend = false) {
  // src: Uint8 RGBA, unpremultiplied, alpha 255 everywhere. Works in integers:
  // displacement: sample at (x + 2R - 255, y + 2G - 255) of the source's R, G; outside -> transparent.
  // matrix: v' = clamp(sum m_ij v_j + round(255 * bias)) per RGB. The matrix's alpha row decides
  // what a transparent sample becomes: with alpha row (0 0 0 1 0) it stays transparent, with
  // (0 0 0 0 1) it becomes opaque with the bias color, since Skia unpremultiplies it to black.
  let cur = new Uint8Array(src); let n = 0;
  for (let r = 0; r < rounds; r++) {
    const out = new Uint8Array(S * S * 4);
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const i = (y * S + x) * 4;
      let fr = src[i], fg = src[i + 1];
      if (field) { const j = ((y % field.h) * field.w + (x % field.w)) * 4; fr = field.px[j]; fg = field.px[j + 1]; }
      const sx = x + 2 * fr - 255, sy = y + 2 * fg - 255;
      if (sx >= 0 && sx < S && sy >= 0 && sy < S) { const j = (sy * S + sx) * 4; out[i] = cur[j]; out[i + 1] = cur[j + 1]; out[i + 2] = cur[j + 2]; out[i + 3] = cur[j + 3]; }
    }
    cur = out;
    if (blend) for (let i = 0; i < S * S * 4; i += 4) { for (let c = 0; c < 3; c++) cur[i + c] = Math.abs(cur[i + c] - src[i + c]); cur[i + 3] = 255; }
    for (let k = 0; k < K; k++) {
      const m = matrices[n++];
      const revive = m[19] === 1;  // alpha row (0 0 0 0 1)
      for (let i = 0; i < S * S * 4; i += 4) {
        if (cur[i + 3] === 0) { if (!revive) continue; cur[i + 3] = 255; }
        const r0 = cur[i], g0 = cur[i + 1], b0 = cur[i + 2];
        for (let c = 0; c < 3; c++) {
          const v = m[c * 5] * r0 + m[c * 5 + 1] * g0 + m[c * 5 + 2] * b0 + Math.round(m[c * 5 + 4] * 255);
          cur[i + c] = v < 0 ? 0 : v > 255 ? 255 : v;
        }
      }
    }
    if (tables) {
      const t = tables[r];
      const n = t[0].length;
      for (let i = 0; i < S * S * 4; i += 4) for (let c = 0; c < 3; c++) cur[i + c] = t[c][Math.min(n - 1, Math.floor(cur[i + c] * n / 255))];
    }
  }
  return cur;
}
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  const src = new Uint8Array(d.source);
  const out = runChain(src, S, d.rounds, d.matrices);
  // Chromium's final stage set alpha = R; the canvas dump's alpha channel is that value.
  let ok = 0, total = 0, shown = 0;
  for (let i = 0; i < S * S; i++) {
    const expect = out[i * 4 + 3] === 0 ? 0 : out[i * 4];
    total++; if (d.filtered[i * 4 + 3] === expect) ok++; else if (shown++ < 5) console.log('mismatch at', i % S, Math.floor(i / S), 'blink', d.filtered[i * 4 + 3], 'model', expect);
  }
  console.log(`${ok}/${total} pixels exact`);
}
