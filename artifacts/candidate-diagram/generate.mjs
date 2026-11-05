import { writeFile } from 'node:fs/promises';
import { crc32, deflateSync } from 'node:zlib';
import { deriveParams, candidateSvg } from '../../src/raster/puzzle.js';
import { compute, fieldPixels, stageSizes, finalImage } from '../../src/raster/model.js';
import { chromium } from 'playwright';

const dir = new URL('./', import.meta.url);
const p = deriveParams('candidate-diagram', 'diagram-2026-10-16', { candidates: 1 });
const cand = p.cands[0], S = p.size;
function png(data, width, height, stride = S) {
  const rows = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) rows.set(data.subarray(y * stride * 4, (y * stride + width) * 4), y * (width * 4 + 1) + 1);
  function chunk(name, data) {
    const body = Buffer.concat([Buffer.from(name), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(crc32(body), out.length - 4); return out;
  }
  const head = Buffer.alloc(13); head.writeUInt32BE(width); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 6;
  return 'data:image/png;base64,' + Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]).toString('base64');
}
const sizes = stageSizes(S, p.frame), panels = [];
function add(label, data, w, h) { panels.push({label, w, h, image: png(data, w, h)}); }
add('Initial image', compute(p,cand,S,{stages:0}).image, sizes[0], sizes[0]);
for (let i = 0; i < sizes.length; i++) {
  const side = sizes[i], input = compute(p,cand,S,{stages:i}).image;
  const field = fieldPixels(cand.fields[i], side), moved = new Uint8Array(S*S*4);
  for (let y=0;y<side;y++) for(let x=0;x<side;x++) {
    const f=(y*side+x)*4, tx=(x+2*field[f]-255)%side, ty=(y+2*field[f+1]-255)%side;
    moved.set(input.subarray((ty*S+tx)*4,(ty*S+tx)*4+4),(y*S+x)*4);
  }
  add('Displacement', moved, side, side);
  add(i === sizes.length-1 ? 'Four colors' : '4× smaller per side', compute(p,cand,S,{stages:i+1}).image, sizes[i+1] ?? 1, sizes[i+1] ?? 4);
}
const final = finalImage(p,cand), rgba = new Uint8Array(S*S*4);
for(let k=0;k<final.alpha.length;k++) rgba[k*4+3]=final.alpha[k];
add('Final SVG · gaps',rgba,1,4*(p.period+1)-1);
const W=1440,H=1100, xs=[60,420,780,1140], ys=[112,452,792];
const positions = panels.map((_,i)=>({x:xs[Math.floor(i/4)%2 ? 3-i%4 : i%4],y:ys[Math.floor(i/4)]}));
let body = `<rect width="${W}" height="${H}" fill="#faf9f6"/><text x="60" y="48" font-size="25" font-weight="600">Candidate 1</text>`;
for(let i=0;i<panels.length-1;i++) {
  const a=positions[i],b=positions[i+1]; let d;
  if(a.y===b.y) d = b.x>a.x ? `M ${a.x+250} ${a.y+135} H ${b.x-20}` : `M ${a.x-20} ${a.y+135} H ${b.x+250}`;
  else d=`M ${a.x+115} ${a.y+280} V ${b.y-12}`;
  body+=`<path d="${d}" fill="none" stroke="#868580" stroke-width="2" marker-end="url(#arrow)"/>`;
}
panels.forEach((v,i)=>{
  const {x,y}=positions[i], iw=v.w===1 ? (v.h===4?52:18) : 230, ih=230;
  body+=`<text x="${x}" y="${y+5}" font-size="17" font-weight="600">${v.label}</text><rect x="${x}" y="${y+22}" width="230" height="230" fill="url(#check)"/><image href="${v.image}" x="${x+(230-iw)/2}" y="${y+22}" width="${iw}" height="${ih}" preserveAspectRatio="none" style="image-rendering:pixelated"/><text x="${x}" y="${y+276}" font-size="15" fill="#666">${v.w} × ${v.h}</text>`;
});
const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" font-family="Arial, sans-serif"><defs><marker id="arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0 0 L8 4 L0 8" fill="none" stroke="#868580"/></marker><pattern id="check" width="16" height="16" patternUnits="userSpaceOnUse"><rect width="16" height="16" fill="#eeeae3"/><path d="M0 0H8V8H0ZM8 8H16V16H8Z" fill="#fff"/></pattern></defs>${body}</svg>`;
await writeFile(new URL('diagram.svg',dir),svg);
await writeFile(new URL('candidate.svg',dir),candidateSvg(p,cand));
const browser=await chromium.launch({executablePath:'/Applications/Chromium.app/Contents/MacOS/Chromium'});
const page=await browser.newPage({viewport:{width:W,height:H},deviceScaleFactor:2});
await page.setContent(`<body style="margin:0">${svg}</body>`);
await page.locator('svg').screenshot({path:new URL('diagram.png',dir).pathname});
await browser.close();
console.log('Saved diagram.svg, diagram.png, candidate.svg');
