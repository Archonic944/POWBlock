# For pixels whose engine value is not explained near the model's offset, search a wide
# window for source positions with that RGB and report the offset relative to (x, y).
import sys, json
import numpy as np
from PIL import Image
from collections import Counter
out, png, stage = sys.argv[1], sys.argv[2], int(sys.argv[3]) if len(sys.argv) > 3 else 1
im = np.asarray(Image.open(png).convert('RGB')).astype(int)
exp = json.load(open(f'{out}/expected.json')); T = exp['T']
src = np.array(exp['stages'][0][1]).reshape(T, T, 4)[:, :, :3]
got = im[60:60 + T, stage * 140:stage * 140 + T, :]
stats = Counter(); n = 0
for y in range(0, T):
    for x in range(0, T):
        R, G = src[y, x, 0], src[y, x, 1]
        ex, ey = 2 * R - 255, 2 * G - 255
        if 0 <= x + ex < T and 0 <= y + ey < T and (src[y + ey, x + ex] == got[y, x]).all(): continue
        n += 1
        if n > 400: continue
        cands = [(sx - x, sy - y) for sy in range(max(0, y - 40), min(T, y + 41)) for sx in range(max(0, x - 40), min(T, x + 41)) if (src[sy, sx] == got[y, x]).all()]
        best = min(cands, key=lambda d: abs(d[0] - ex) + abs(d[1] - ey)) if cands else None
        stats[(R, G, ex, ey, best, 'inb' if 0 <= x + ex < T and 0 <= y + ey < T else 'OUT')] += 1
print('mismatching pixels', n)
for k, v in stats.most_common(25): print(v, 'R,G', k[0], k[1], 'model off', (k[2], k[3]), 'engine off', k[4], k[5])
