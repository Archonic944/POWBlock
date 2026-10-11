import sys, json
import numpy as np
from PIL import Image
from collections import Counter, defaultdict
out, png = sys.argv[1], sys.argv[2]
cfg = json.load(open(f'{out}/rg.json')); N = cfg['N']
im = np.asarray(Image.open(png).convert('RGB')).astype(int)
for i, s in enumerate(cfg['scales']):
    g = im[0:N, i * 250:i * 250 + N]
    byC = defaultdict(Counter)
    for y in range(60, 180):
        for x in range(N):
            C = 96 + (x >> 2) % 64
            r, gg, b = (int(v) for v in g[y, x])
            byC[C]['bg' if (r, gg, b) == (255, 0, 255) else b - x] += 1
    rows = []
    for C in sorted(byC):
        want = s * (C / 255 - 0.5)
        rows.append(f'C{C}:{want:+.2f}->{"/".join(str(k) for k, _ in byC[C].most_common(2))}')
    print(f'scale {s}: ' + '  '.join(rows))
