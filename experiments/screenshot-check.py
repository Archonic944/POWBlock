# Reads a screenshot of screenshot-probe.mjs's page and reports features and per-stage
# pixel agreement with the model. Usage: python3 screenshot-check.py <outdir> <png>
import sys, json
import numpy as np
from PIL import Image
out, png = sys.argv[1], sys.argv[2]
im = np.asarray(Image.open(png).convert('RGB')).astype(int)
exp = json.load(open(f'{out}/expected.json'))
def color(x, y):
    r, g, b = im[y, x]
    return 'lime' if g > 200 and r < 60 else 'red' if r > 200 and g < 60 else f'rgb{(r, g, b)}'
print('style query     ', color(10, 10))
print('mod/round cqh   ', color(40, 10))
print('anchor-size     ', color(70, 10), '(top)', color(70, 30), '(should be red below 20px)')
print('shape-outside   ', 'lime at x=103' if color(103, 10) == 'lime' else color(103, 10), '| x=115', color(115, 10))
T = exp['T']
for n, (name, px) in enumerate(exp['stages']):
    want = np.array(px).reshape(T, T, 4)[:, :, :3]
    got = im[60:60 + T, n * 140:n * 140 + T, :]
    d = got - want
    bad = int((d != 0).sum())
    vals, counts = np.unique(d[d != 0], return_counts=True)
    top = sorted(zip(counts, vals), reverse=True)[:5]
    print(f'{name:12s} channels differing {bad}/{T*T*3}', ' '.join(f'{v}:{c}' for c, v in top))
