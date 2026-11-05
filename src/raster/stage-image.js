import { crc32, deflateSync } from 'node:zlib';
import { compute, stageSizes } from './model.js';

// Encode the model's actual pixels, so thumbnail scaling cannot change SVG filter
// calculations. PNG rows omit the unused wrap margin and transparent canvas.
export function stageImage(p, candidate, stage) {
  const sides = stageSizes(p.size, p.frame);
  if (!Number.isInteger(candidate) || candidate < 1 || candidate > p.cands.length || !Number.isInteger(stage) || stage < 0 || stage > sides.length) return null;
  const width = sides[stage] ?? 1, height = sides[stage] ?? 4;
  const { image } = compute(p, p.cands[candidate - 1], p.size, { stages: stage });
  const rows = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) rows.set(image.subarray(y * p.size * 4, (y * p.size + width) * 4), y * (width * 4 + 1) + 1);
  const chunk = (name, data) => {
    const body = Buffer.concat([Buffer.from(name), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(crc32(body), out.length - 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
