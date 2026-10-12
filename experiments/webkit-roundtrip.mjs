// Measures what an engine's feDisplacementMap does to each 8-bit value of its `in`
// image: the source has value v in all three channels of column v (16 rows), the map
// is a flood of (128, 128) so every pixel reads its right-and-down neighbour. Prints the
// values that come back changed and the fixed points (values that survive unchanged).
// Usage: node experiments/webkit-roundtrip.mjs <engine>
import { launch, readSvg } from './engines.mjs';
const N = 256;
const cols = Array.from({ length: N + 1 }, (_, x) => `<rect x="${x}" y="0" width="1" height="${N}" fill="rgb(${x % 256},${x % 256},${x % 256})"/>`).join('');
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${N}" height="${N}" shape-rendering="crispEdges"><defs><filter id="d" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB">` +
  `<feFlood flood-color="rgb(128,128,0)" result="map"/><feDisplacementMap in="SourceGraphic" in2="map" scale="510" xChannelSelector="R" yChannelSelector="G"/></filter></defs>` +
  `<g filter="url(#d)">${cols}</g></svg>`;
const browser = await launch(process.argv[2]); const page = await browser.newPage();
const got = await readSvg(page, svg, N);
const rt = Array.from({ length: N - 1 }, (_, x) => got[(8 * N + x) * 4]);  // row 8, column x reads value x + 1
const table = new Array(256).fill(null); rt.forEach((v, x) => { table[x + 1] = v; });
const changed = table.map((v, i) => [i, v]).filter(([i, v]) => v !== null && v !== i);
console.log(browser.version, 'changed', changed.length, changed.map(([i, v]) => `${i}->${v}`).join(' '));
console.log('fixed points', table.map((v, i) => v === i ? i : null).filter(v => v !== null).join(','));
await browser.close();
