// Displacement oracle with red/green selectors, as the puzzle uses. Red is the map
// value in 4 px strips, green is 128 (offset +1 in y), blue is the pixel's own x, so
// the output's blue minus x is the engine's x offset. Usage: node ... <outdir>
import fs from 'node:fs';
const out = process.argv[2]; fs.mkdirSync(out, { recursive: true });
const N = 240;
const cols = Array.from({ length: N }, (_, x) => `<rect x="${x}" y="0" width="1" height="${N}" fill="rgb(${96 + (x >> 2) % 64},128,${x})"/>`).join('');
const svg = (s, extra = '') => `<svg xmlns="http://www.w3.org/2000/svg" width="${N}" height="${N}" viewBox="0 0 ${N} ${N}" shape-rendering="crispEdges"><defs><filter id="d" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB"><feDisplacementMap in="SourceGraphic" in2="SourceGraphic" scale="${s}" xChannelSelector="R" yChannelSelector="G"/>${extra}</filter></defs><rect width="${N}" height="${N}" fill="#f0f"/><g filter="url(#d)">${cols}</g></svg>`;
const scales = [510, 1020, 255];
fs.writeFileSync(`${out}/rg.html`, `<!doctype html><body style="margin:0;background:#fff">${scales.map((s, i) => `<img style="position:absolute;left:${i * 250}px;top:0" src="data:image/svg+xml;base64,${Buffer.from(svg(s)).toString('base64')}">`).join('')}</body>`);
fs.writeFileSync(`${out}/rg.json`, JSON.stringify({ N, scales }));
