// Per-stage comparison of each engine's filter raster with the integer model, for the
// SVG as puzzle.js builds it, at 128 px (a 64 px interior torus and a 64 px frame): the
// flood-built map, the source (SourceGraphic minus the flood-built stripes), every
// primitive of the first two rounds, the chain's result V, the image after each digest
// level but the last, and the final shape's alpha.
// Values are compared where the model's alpha is 255: elsewhere engines may leave
// anything (the displacement covers the frame, and WebKit does not clear a cropped
// primitive's surroundings in the final image), and no later stage reads it.
// Usage: node experiments/stage-probe.mjs [chromium|firefox|webkit|ff:<firefox path> ...]
import { launch, readSvg } from './engines.mjs';
import { deriveParams, candidateSvg, chainFilter, digestFilters } from '../src/raster/puzzle.js';
import { sourcePixels, fieldPixels, runChain, reduce, reductionLevels, finalImage, shapeAlpha, matrixValue, integerMatrix, fold } from '../src/raster/model.js';

const T = 128;
const p0 = deriveParams('probe', 'x'), p = { ...p0, size: T }, cand = p.cands[0];
const I = T - p.frame, src = sourcePixels(cand, T), field = fieldPixels(cand, T);
const interior = img => { const out = new Uint8Array(T * T * 4); for (let y = 0; y < I; y++) for (let x = 0; x < I; x++) { const i = (y * T + x) * 4; out.set(img.subarray(i, i + 3), i); out[i + 3] = 255; } return out; };

// Model images for the first two rounds, primitive by primitive.
function stages() {
  const map = interior(field);
  const out = [['map', map], ['source', interior(src)]];
  let cur = interior(src);
  p.matrices.slice(0, 2).forEach((m, r) => {
    const tiled = new Uint8Array(T * T * 4);
    for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) { const i = (y * T + x) * 4, j = ((y % I) * T + x % I) * 4; tiled.set(cur.subarray(j, j + 4), i); }
    out.push([`r${r} wrap`, tiled]);
    const d = new Uint8Array(T * T * 4);
    for (let y = 0; y < I; y++) for (let x = 0; x < I; x++) { const i = (y * T + x) * 4, j = ((y + 2 * field[i + 1] - 255) * T + x + 2 * field[i] - 255) * 4; d.set(tiled.subarray(j, j + 3), i); d[i + 3] = 255; }
    out.push([`r${r} displace`, d]);
    const b = new Uint8Array(T * T * 4);
    for (let i = 0; i < T * T * 4; i += 4) if (d[i + 3]) { for (let c = 0; c < 3; c++) b[i + c] = Math.abs(d[i + c] - src[i + c]); b[i + 3] = 255; }
    out.push([`r${r} blend`, b]);
    const { e, b: bias } = integerMatrix(m), c = new Uint8Array(T * T * 4);
    for (let i = 0; i < T * T * 4; i += 4) if (b[i + 3]) { for (let k = 0; k < 3; k++) c[i + k] = matrixValue(e[k][0] * b[i] + e[k][1] * b[i + 1] + e[k][2] * b[i + 2] + bias[k]); c[i + 3] = 255; }
    out.push([`r${r} matrix`, c]);
    const f = c.map((v, i) => i % 4 === 3 ? v : fold(v));
    out.push([`r${r} fold`, f]);
    cur = f;
  });
  return out;
}

// The chain filter showing the map (n = 0), the source (n = 1), or the result of the
// first n - 1 primitives of the rounds.
function chainUpTo(n) {
  const full = chainFilter(p, cand);
  const body = full.replace(/^<filter[^>]*>|<\/filter>$/g, '');
  const roundsAt = body.indexOf('<feTile in="s0"');
  const prims = body.slice(roundsAt).match(/<fe(?:ComponentTransfer.*?<\/feComponentTransfer>|[A-Za-z]+[^>]*\/>)/g);
  const chain = body.slice(0, roundsAt) + (n < 2 ? `<feOffset in="${n ? 's0' : 'map'}" dx="0" dy="0"/>` : prims.slice(0, n - 1).join('').replace(/ result="[^"]*"\/>$/, '/>').replace(/ result="[^"]*">(<feFunc[^]*<\/feComponentTransfer>)$/, '>$1'));
  return candidateSvg(p, cand, { levels: 0, clip: false }).replace(/<filter id="x"([^>]*)>.*?<\/filter>/s, `<filter id="x"$1>${chain}</filter>`);
}

function compare(name, got, want) {
  let bad = 0, maxd = 0; const ex = [];
  for (let i = 0; i < T * T * 4; i++) {
    const c = i % 4; if (want[i - c + 3] !== 255) continue;
    const d = got[i] - want[i]; if (!d) continue;
    bad++; maxd = Math.max(maxd, Math.abs(d)); if (ex.length < 3) ex.push(`(${(i >> 2) % T},${(i >> 2) / T | 0},c${c}: got ${got[i]} want ${want[i]})`);
  }
  console.log(`${name.padEnd(12)} values differing ${bad}${bad ? ` max ${maxd} ${ex.join(' ')}` : ''}`);
  if (bad) process.exitCode = 1;
}

const which = process.argv.slice(2).length ? process.argv.slice(2) : ['chromium', 'firefox', 'webkit'];
const model = stages(), levels = reductionLevels(T, p.frame);
const V = runChain(src, field, T, p.frame, p.matrices);
for (const name of which) {
  const browser = await launch(name); const page = await browser.newPage();
  console.log(`== ${name} ${browser.version}`);
  for (let n = 0; n < model.length; n++) compare(model[n][0], await readSvg(page, chainUpTo(n), T), model[n][1]);
  compare('V', await readSvg(page, candidateSvg(p, cand, { levels: 0, clip: false }), T), V);
  for (let l = 1; l < digestFilters(p).length; l++) compare(`level ${l}`, await readSvg(page, candidateSvg(p, cand, { levels: l, clip: false }), T), reduce(V, T, levels.slice(0, l)).img);
  const got = await readSvg(page, candidateSvg(p, cand), T), { alpha } = finalImage(p, cand, T);
  let exact = 0; for (let k = 0; k < T * T; k++) if (got[k * 4 + 3] === shapeAlpha(alpha, T, k, p.frame)) exact++;
  console.log(`shape        alpha exact ${exact}/${T * T}`);
  if (exact !== T * T) process.exitCode = 1;
  await page.close(); await browser.close();
}
