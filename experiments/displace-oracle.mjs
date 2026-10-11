// Displacement oracle: the source's red and green are the pixel's own x and y, and its
// blue is the map value, constant across 8-pixel column strips (values 96..159). The
// filter displaces the source by itself with both selectors on blue, so an output
// pixel's red and green state exactly where the engine sampled. One image per scale.
// Usage: node experiments/displace-oracle.mjs <outdir>
import fs from 'node:fs';
const out = process.argv[2]; fs.mkdirSync(out, { recursive: true });
const N = 240, scales = [510, 255, 512, 100];
// Source as rects: one 1x1 rect per pixel would be huge, so build it from columns and
// rows composited with plus-lighter: column rects carry red and blue, row rects green.
const cols = Array.from({ length: N }, (_, x) => `<rect x="${x}" y="0" width="1" height="${N}" fill="rgb(${x},0,${96 + (x >> 2) % 64})"/>`).join('');
const rows = Array.from({ length: N }, (_, y) => `<rect x="0" y="${y}" width="${N}" height="1" fill="rgb(0,${y},0)"/>`).join('');
const svg = s => `<svg xmlns="http://www.w3.org/2000/svg" width="${N}" height="${N}" shape-rendering="crispEdges"><defs><filter id="d" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB">` +
  `<feDisplacementMap in="SourceGraphic" in2="SourceGraphic" scale="${s}" xChannelSelector="B" yChannelSelector="B"/></filter></defs>` +
  `<rect width="${N}" height="${N}" fill="#f0f"/><g filter="url(#d)"><g>${cols}</g><g style="mix-blend-mode:plus-lighter">${rows}</g></g></svg>`;
const raw = `<svg xmlns="http://www.w3.org/2000/svg" width="${N}" height="${N}" shape-rendering="crispEdges"><g>${cols}</g><g style="mix-blend-mode:plus-lighter">${rows}</g></svg>`;
const img = (s, i) => `<img style="position:absolute;left:${i * 250}px;top:0;width:${N}px;height:${N}px" src="data:image/svg+xml;base64,${Buffer.from(s).toString('base64')}">`;
fs.writeFileSync(`${out}/oracle.html`, `<!doctype html><body style="margin:0;background:#fff">${img(raw, 0)}${scales.map((s, i) => img(svg(s), i + 1)).join('')}</body>`);
fs.writeFileSync(`${out}/oracle.json`, JSON.stringify({ N, scales }));
console.log('ok');
