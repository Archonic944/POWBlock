// Why does Firefox drop a filter? Same displacement over different source constructions.
import fs from 'node:fs';
const out = process.argv[2]; fs.mkdirSync(out, { recursive: true });
const mk = (N, body) => `<svg xmlns="http://www.w3.org/2000/svg" width="${N}" height="${N}" shape-rendering="crispEdges"><defs><filter id="d" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB"><feDisplacementMap in="SourceGraphic" in2="SourceGraphic" scale="510" xChannelSelector="B" yChannelSelector="B"/><feColorMatrix type="matrix" values="0 0 0 0 1  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0"/></filter></defs><rect width="${N}" height="${N}" fill="#0f0"/><g filter="url(#d)">${body}</g></svg>`;
const cases = {
  // The trailing matrix paints everything red if the filter runs at all.
  rects240: mk(240, Array.from({ length: 240 }, (_, x) => `<rect x="${x}" y="0" width="1" height="240" fill="rgb(${x},0,128)"/>`).join('')),
  rects60: mk(60, Array.from({ length: 60 }, (_, x) => `<rect x="${x}" y="0" width="1" height="60" fill="rgb(${x},0,128)"/>`).join('')),
  oneRect: mk(60, `<rect width="60" height="60" fill="rgb(10,0,128)"/>`),
  blendGroup: mk(60, `<g><rect width="60" height="60" fill="rgb(10,0,128)"/></g><g style="mix-blend-mode:plus-lighter"><rect width="60" height="30" fill="rgb(0,9,0)"/></g>`),
  blendRect: mk(60, `<rect width="60" height="60" fill="rgb(10,0,128)"/><rect width="60" height="30" fill="rgb(0,9,0)" style="mix-blend-mode:plus-lighter"/>`),
};
const names = Object.keys(cases);
fs.writeFileSync(`${out}/drop.html`, `<!doctype html><body style="margin:0;background:#fff">${names.map((n, i) => `<img style="position:absolute;left:${i * 250}px;top:0" src="data:image/svg+xml;base64,${Buffer.from(cases[n]).toString('base64')}">`).join('')}</body>`);
fs.writeFileSync(`${out}/drop.json`, JSON.stringify(names));
