# Same sparse 4-state rule, forward passes only, to see what the reverse passes cost.
import os, random, time, uharfbuzz as hb
from build_lib import make
from sparse import sparse_rule, CELLS, G, L, OUT
for changing in (4, 8):
    rnd = random.Random(21); FWD = sparse_rule(rnd, changing)
    fwd = ''.join(f"    sub {l} {c}' {r} by {n};\n" for (l, c, r), n in FWD.items() if n != c)
    fea = ''.join(f'lookup S{i} {{\n{fwd}}} S{i};\n' for i in range(L)) + 'feature calt {\n' + ''.join(f'    lookup S{i};\n' for i in range(L)) + '} calt;\n'
    path = f'{OUT}/sparse-fwd-{changing}.ttf'
    make({'.notdef': 8, **{c: 8 for c in CELLS}}, {65 + i: c for i, c in enumerate(CELLS)}, fea, path)
    rnd2 = random.Random(3); text = ''.join(rnd2.choice(CELLS) for _ in range(G))
    blob = hb.Blob.from_file_path(path); face = hb.Face(blob); font = hb.Font(face); font.scale = (1024, 1024)
    runs = []
    for i in range(5):
        buf = hb.Buffer(); buf.add_str(text); buf.guess_segment_properties()
        t1 = time.perf_counter(); hb.shape(font, buf, {}); runs.append(time.perf_counter() - t1)
    print(f'forward only, {changing} changing contexts: {1e6*sorted(runs)[2]*1000/(G*L):5.0f} ns per cell-pass')
