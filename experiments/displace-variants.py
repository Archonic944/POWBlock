import sys, json
import numpy as np
from PIL import Image
from collections import Counter
out, png = sys.argv[1], sys.argv[2]
cfg = json.load(open(f'{out}/variants.json')); N = cfg['N']
im = np.asarray(Image.open(png).convert('RGB')).astype(int)
for i, name in enumerate(cfg['names']):
    g = im[0:N, i * 250:i * 250 + N]
    agree = Counter(); samples = []
    for y in range(60, 180):
        for x in range(0, N):
            C = 96 + (x >> 2) % 64; k = 2 * C - 255
            r, gg, b = (int(v) for v in g[y, x])
            if (r, gg, b) == (255, 0, 255): agree['bg'] += 1; continue
            d = (r - x, gg - y)
            agree['exact' if d == (k, k) else 'zero' if d == (0, 0) else 'other'] += 1
            if d != (k, k) and len(samples) < 6 and x % 9 == 0: samples.append((x, y, C, k, d))
    print(f'{name:14s} {dict(agree)} {samples}')
