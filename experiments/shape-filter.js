// Does shape-outside rasterize an SVG image with filters at the float's size, and what
// does each filter stage cost? Chains integer-friendly stages: displacement map,
// 3x3 convolution with an integer kernel, discrete component transfer, morphology.
import { chromium } from 'playwright';
import zlib from 'node:zlib';

function png(w, h, seed) {  // random RGBA noise PNG, deterministic
  let x = seed >>> 0;
  const rows = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { rows[y * (w * 4 + 1)] = 0; for (let i = 0; i < w * 4; i++) { x = (x * 1664525 + 1013904223) >>> 0; rows[y * (w * 4 + 1) + 1 + i] = x >>> 24; } }
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td) >>> 0); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
function svg(size, stages) {
  const noise = 'data:image/png;base64,' + png(size, size, 7).toString('base64');
  let f = `<feImage href="${noise}" result="s0"/>`;
  for (let i = 0; i < stages; i++) {
    const p = `s${i}`, q = `s${i + 1}`;
    switch (i % 4) {
      case 0: f += `<feDisplacementMap in="${p}" in2="s0" scale="510" xChannelSelector="R" yChannelSelector="G" result="${q}"/>`; break;
      case 1: f += `<feConvolveMatrix in="${p}" order="3" kernelMatrix="1 -2 1 -2 5 -2 1 -2 1" divisor="1" bias="0" preserveAlpha="false" result="${q}"/>`; break;
      case 2: f += `<feComponentTransfer in="${p}" result="${q}"><feFuncR type="discrete" tableValues="0.9 0.1 0.6 0.3 0.8 0.2 0.7 0.4"/><feFuncG type="discrete" tableValues="0.2 0.7 0.4 0.9 0.1 0.6 0.3 0.8"/><feFuncB type="discrete" tableValues="0.5 0.1 0.9 0.3 0.7 0.2 0.8 0.4"/><feFuncA type="discrete" tableValues="0.3 0.8 0.1 0.6 0.9 0.4 0.7 0.2"/></feComponentTransfer>`; break;
      case 3: f += `<feMorphology in="${p}" operator="dilate" radius="1" result="${q}"/>`; break;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}"><filter id="f" x="0" y="0" width="1" height="1" filterUnits="objectBoundingBox" color-interpolation-filters="sRGB">${f}</filter><rect width="${size}" height="${size}" filter="url(#f)"/></svg>`;
}
const browser = await chromium.launch(); const page = await browser.newPage();
// Readout: one unbreakable line of width L next to a left float. The line lands on the
// first row where the shape leaves at least L px free, so the paragraph height encodes
// that row. Each measurement uses a new float size so the image is rasterized afresh.
console.log('size  stages  raster_ms   ns/pixel/stage  readout_px  stable');
for (const size of [128, 256, 512]) for (const stages of [0, 4, 8, 16]) {
  const data = 'data:image/svg+xml;base64,' + Buffer.from(svg(size, stages)).toString('base64');
  const results = [];
  for (let run = 0; run < 2; run++) {
    await page.setContent(`<!doctype html><style>
      #f{float:left;width:${size}px;height:${size}px;shape-outside:url("${data}");shape-image-threshold:0.5}
      #p{width:${size + 100}px;font:10px/1px monospace;line-height:1px}
      #p>i{display:inline-block;width:${size * 0.6}px;height:1px}</style>
      <div id=p><div id=f></div><i></i></div>`);
    const r = await page.evaluate(async (size) => {
      const f = document.getElementById('f'), p = document.getElementById('p');
      await new Promise(r => setTimeout(r, 300));
      const t = [], h = [];
      for (let i = 0; i < 3; i++) {
        f.style.height = (size + i) + 'px'; f.style.width = (size + i) + 'px';   // a new size: fresh raster
        const t0 = performance.now(); h.push(p.getBoundingClientRect().height); t.push(performance.now() - t0);
      }
      return { ms: t[0], h: h[0] };
    }, size);
    results.push(r);
  }
  const ms = Math.min(results[0].ms, results[1].ms);
  const nsPerPixelStage = stages ? 1e6 * ms / (size * size * stages) : 0;
  console.log(`${String(size).padEnd(6)}${String(stages).padEnd(8)}${ms.toFixed(1).padStart(9)}${nsPerPixelStage.toFixed(1).padStart(14)}${String(results[0].h).padStart(12)}  ${results[0].h === results[1].h}`);
}
await browser.close();
