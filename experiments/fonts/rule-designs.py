# Which rule design costs HarfBuzz the most per cell update relative to what a bot's
# table lookup costs? Builds several fonts and times standalone HarfBuzz.
import os, random, time, uharfbuzz as hb
from build_lib import make
OUT = os.path.join(os.path.dirname(__file__), 'out'); os.makedirs(OUT, exist_ok=True)
G, L = 2000, 64
def rule_font(cells, path, classes=False):
    random.seed(21)
    rule = {}
    for l in cells:
        for r in cells:
            perm = cells[:]; random.shuffle(perm)
            for c, n in zip(cells, perm): rule[(l, c, r)] = n
    if classes:
        # group contexts by (c, n): the set of (l, r) pairs; emit one rule per (c, n, l) with a class of r's
        lines = []
        for c in cells:
            for n in cells:
                if n == c: continue
                for l in cells:
                    rs = [r for r in cells if rule[(l, c, r)] == n]
                    if rs: lines.append(f"    sub {l} {c}' [{' '.join(rs)}] by {n};")
        body = '\n'.join(lines) + '\n'
    else:
        body = ''.join(f"    sub {l} {c}' {r} by {n};\n" for (l, c, r), n in rule.items() if n != c)
    fea = ''.join(f'lookup S{i} {{\n{body}}} S{i};\n' for i in range(L))
    fea += 'feature calt {\n' + ''.join(f'    lookup S{i};\n' for i in range(L)) + '} calt;\n'
    adv = {'.notdef': 8, **{c: 8 for c in cells}}
    cmap = {65 + i: c for i, c in enumerate(cells)}
    make(adv, cmap, fea, path)
    return rule
for name, cells, classes in [('2-state', ['A', 'B'], False), ('4-state', ['A', 'B', 'C', 'D'], False), ('4-state-classes', ['A', 'B', 'C', 'D'], True), ('8-state', list('ABCDEFGH'), False), ('8-state-classes', list('ABCDEFGH'), True)]:
    path = f'{OUT}/rd-{name}.ttf'
    t0 = time.perf_counter(); rule_font(cells, path, classes); build_s = time.perf_counter() - t0
    random.seed(3); text = ''.join(random.choice(cells) for _ in range(G))
    blob = hb.Blob.from_file_path(path); face = hb.Face(blob); font = hb.Font(face); font.scale = (1024, 1024)
    runs = []
    for i in range(5):
        buf = hb.Buffer(); buf.add_str(text); buf.guess_segment_properties()
        t1 = time.perf_counter(); hb.shape(font, buf, {}); runs.append(time.perf_counter() - t1)
    ms = sorted(runs)[2] * 1000
    print(f'{name:<16} font {os.path.getsize(path)//1024:>4} KB  {ms:6.1f} ms per shaping  {1e6*ms/(G*L):6.0f} ns per cell-pass')
