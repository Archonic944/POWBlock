# Reads a screenshot of displace-oracle.html: for each scale, the offset the engine used
# as a function of the map value, compared with Chromium's rule 2C - 255 scaled.
import sys, json
import numpy as np
from PIL import Image
from collections import Counter, defaultdict
out, png = sys.argv[1], sys.argv[2]
cfg = json.load(open(f'{out}/oracle.json')); N = cfg['N']
im = np.asarray(Image.open(png).convert('RGB')).astype(int)
raw = im[0:N, 0:N]
ok = all(raw[y, x, 0] == x and raw[y, x, 1] == y for y in range(N) for x in range(N))
print('source exact:', ok)
for i, s in enumerate(cfg['scales']):
    g = im[0:N, (i + 1) * 250:(i + 1) * 250 + N]
    byC = defaultdict(Counter)
    for y in range(40, 200):
        for x in range(0, N):
            C = 96 + (x >> 2) % 64
            r, gg, b = g[y, x]
            if (r, gg, b) == (255, 0, 255): byC[C]['bg'] += 1; continue
            byC[C][(int(r - x), int(gg - y))] += 1
    print(f'scale {s}:')
    line = []
    for C in sorted(byC):
        exact = s * (C / 255 - 0.5)
        top = byC[C].most_common(2)
        line.append(f'C{C} want {exact:+.3f} got {top}')
    print('\n'.join('  ' + l for l in line[::2]))
