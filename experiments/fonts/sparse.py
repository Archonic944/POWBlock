# Sparse 4-state rules: in most contexts the cell keeps its value, in a few it swaps
# with another value (still a bijection per context). Fewer rules means HarfBuzz scans
# fewer subtables per position. Alternating directions as before.
import os, random, time, uharfbuzz as hb
from build_lib import make
OUT = os.path.join(os.path.dirname(__file__), 'out'); os.makedirs(OUT, exist_ok=True)
G, L = 2000, 64
CELLS = ['A', 'B', 'C', 'D']
def sparse_rule(rnd, changing_contexts):
    rule = {}
    ctx = [(l, r) for l in CELLS for r in CELLS]
    active = set(rnd.sample(ctx, changing_contexts))
    for l, r in ctx:
        perm = CELLS[:]
        if (l, r) in active:
            a, b = rnd.sample(range(4), 2); perm[a], perm[b] = perm[b], perm[a]   # one swap
        for c, n in zip(CELLS, perm): rule[(l, c, r)] = n
    return rule
if __name__ == "__main__":
    for changing in (4, 8, 16):
      rnd = random.Random(21)
      FWD, REV = sparse_rule(rnd, changing), sparse_rule(rnd, changing)
      fwd = ''.join(f"    sub {l} {c}' {r} by {n};\n" for (l, c, r), n in FWD.items() if n != c)
      rev = ''.join(f"    rsub {l} {c}' {r} by {n};\n" for (l, c, r), n in REV.items() if n != c)
      fea = ''.join(f'lookup S{i} {{\n{fwd if i % 2 == 0 else rev}}} S{i};\n' for i in range(L))
      fea += 'feature calt {\n' + ''.join(f'    lookup S{i};\n' for i in range(L)) + '} calt;\n'
      path = f'{OUT}/sparse-{changing}.ttf'
      make({'.notdef': 8, **{c: 8 for c in CELLS}}, {65 + i: c for i, c in enumerate(CELLS)}, fea, path)
      rnd2 = random.Random(3); text = ''.join(rnd2.choice(CELLS) for _ in range(G))
      blob = hb.Blob.from_file_path(path); face = hb.Face(blob); font = hb.Font(face); font.scale = (1024, 1024)
      runs = []
      for i in range(5):
          buf = hb.Buffer(); buf.add_str(text); buf.guess_segment_properties()
          t1 = time.perf_counter(); hb.shape(font, buf, {}); runs.append(time.perf_counter() - t1)
      ms = sorted(runs)[2] * 1000
      rules = sum(1 for k, n in FWD.items() if n != k[1])
      print(f'{changing:>2} changing contexts ({rules:>2} rules per pass): font {os.path.getsize(path)//1024:>3} KB, {1e6*ms/(G*L):5.0f} ns per cell-pass')
