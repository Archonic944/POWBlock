# Infer an engine's displacement offsets: for each pixel of its first displacement
# stage, find which source offset reproduces its RGB, and tabulate against the map value.
# Usage: python3 infer-displace.py <outdir> <png>
import sys, json
import numpy as np
from PIL import Image
from collections import Counter, defaultdict
out, png = sys.argv[1], sys.argv[2]
im = np.asarray(Image.open(png).convert('RGB')).astype(int)
exp = json.load(open(f'{out}/expected.json')); T = exp['T']
src = np.array(exp['stages'][0][1]).reshape(T, T, 4)[:, :, :3]
got = im[60:60 + T, 140:140 + T, :]
byR = defaultdict(Counter); unexplained = 0
for y in range(T):
    for x in range(T):
        R, G = src[y, x, 0], src[y, x, 1]
        ex, ey = 2 * R - 255, 2 * G - 255
        found = None
        for dy in range(-2, 3):
            for dx in range(-2, 3):
                sx, sy = x + ex + dx, y + ey + dy
                if 0 <= sx < T and 0 <= sy < T and (src[sy, sx] == got[y, x]).all():
                    found = (dx, dy) if found is None or abs(dx) + abs(dy) < abs(found[0]) + abs(found[1]) else found
        if found is None:
            unexplained += 1
            byR[('?', R)][tuple(got[y, x])] += 1
        else:
            byR[R][found] += 1
print('unexplained pixels', unexplained)
for k in sorted((k for k in byR if not isinstance(k, tuple)))[:40]:
    print(k, dict(byR[k].most_common(3)))
print('unexplained by R:', sorted(((k[1], sum(v.values())) for k, v in byR.items() if isinstance(k, tuple)))[:20])
print('their colors:', [(k[1], v.most_common(2)) for k, v in list(byR.items()) if isinstance(k, tuple)][:6])
