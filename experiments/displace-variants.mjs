// Variants of the displacement oracle to isolate engine behavior. Each image: source
// red = x, green = y, blue = map value in 4 px strips. Usage: node ... <outdir>
import fs from 'node:fs';
const out = process.argv[2]; fs.mkdirSync(out, { recursive: true });
const N = 240;
const cols = Array.from({ length: N }, (_, x) => `<rect x="${x}" y="0" width="1" height="${N}" fill="rgb(${x},0,${96 + (x >> 2) % 64})"/>`).join('');
const rows = Array.from({ length: N }, (_, y) => `<rect x="0" y="${y}" width="${N}" height="1" fill="rgb(0,${y},0)"/>`).join('');
const src = `<g>${cols}</g><g style="mix-blend-mode:plus-lighter">${rows}</g>`;
const variants = {
  base: [`<feDisplacementMap in="SourceGraphic" in2="SourceGraphic" scale="510" xChannelSelector="B" yChannelSelector="B"/>`, 'sRGB'],
  offsetIn: [`<feOffset in="SourceGraphic" dx="0" dy="0" result="s0"/><feDisplacementMap in="s0" in2="SourceGraphic" scale="510" xChannelSelector="B" yChannelSelector="B"/>`, 'sRGB'],
  linear: [`<feDisplacementMap in="SourceGraphic" in2="SourceGraphic" scale="510" xChannelSelector="B" yChannelSelector="B"/>`, 'linearRGB'],
  mapFromMatrix: [`<feColorMatrix in="SourceGraphic" type="identity" result="m"/><feDisplacementMap in="SourceGraphic" in2="m" scale="510" xChannelSelector="B" yChannelSelector="B"/>`, 'sRGB'],
};
const names = Object.keys(variants);
const svg = ([f, cs]) => `<svg xmlns="http://www.w3.org/2000/svg" width="${N}" height="${N}" viewBox="0 0 ${N} ${N}" shape-rendering="crispEdges"><defs><filter id="d" x="0" y="0" width="1" height="1" color-interpolation-filters="${cs}">${f}</filter></defs><rect width="${N}" height="${N}" fill="#f0f"/><g filter="url(#d)">${src}</g></svg>`;
const img = (s, i) => `<img style="position:absolute;left:${i * 250}px;top:0;width:${N}px;height:${N}px" src="data:image/svg+xml;base64,${Buffer.from(s).toString('base64')}">`;
fs.writeFileSync(`${out}/variants.html`, `<!doctype html><body style="margin:0;background:#fff">${names.map((n, i) => img(svg(variants[n]), i)).join('')}</body>`);
fs.writeFileSync(`${out}/variants.json`, JSON.stringify({ N, names }));
