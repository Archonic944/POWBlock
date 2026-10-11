# Alternating forward and reverse (right-to-left) passes of a 4-state permutation rule.
# Reverse chaining single substitution (GSUB type 8) processes the row right to left
# and its lookahead sees already-substituted glyphs, so information flows both ways
# across passes and a bot cannot pipeline passes along a wavefront.
import os, random, time, uharfbuzz as hb
from build_lib import make
OUT = os.path.join(os.path.dirname(__file__), 'out'); os.makedirs(OUT, exist_ok=True)
G, L = 2000, 64
CELLS = ['A', 'B', 'C', 'D']
rnd = random.Random(21)
def perm_rule():
    rule = {}
    for l in CELLS:
        for r in CELLS:
            perm = CELLS[:]; rnd.shuffle(perm)
            for c, n in zip(CELLS, perm): rule[(l, c, r)] = n
    return rule
FWD, REV = perm_rule(), perm_rule()
fwd = ''.join(f"    sub {l} {c}' {r} by {n};\n" for (l, c, r), n in FWD.items() if n != c)
rev = ''.join(f"    rsub {l} {c}' {r} by {n};\n" for (l, c, r), n in REV.items() if n != c)
fea = ''.join(f'lookup S{i} {{\n{fwd if i % 2 == 0 else rev}}} S{i};\n' for i in range(L))
fea += 'feature calt {\n' + ''.join(f'    lookup S{i};\n' for i in range(L)) + '} calt;\n'
path = f'{OUT}/alt-4.ttf'
make({'.notdef': 8, **{c: 8 for c in CELLS}}, {65 + i: c for i, c in enumerate(CELLS)}, fea, path)
def simulate(s):
    s = list(s)
    for p in range(L):
        if p % 2 == 0:
            for i in range(1, len(s) - 1): s[i] = FWD[(s[i - 1], s[i], s[i + 1])]
        else:
            for i in range(len(s) - 2, 0, -1): s[i] = REV[(s[i - 1], s[i], s[i + 1])]
    return ''.join(s)
rnd2 = random.Random(3); text = ''.join(rnd2.choice(CELLS) for _ in range(G))
blob = hb.Blob.from_file_path(path); face = hb.Face(blob); font = hb.Font(face); font.scale = (1024, 1024)
runs = []
for i in range(5):
    buf = hb.Buffer(); buf.add_str(text); buf.guess_segment_properties()
    t1 = time.perf_counter(); hb.shape(font, buf, {}); runs.append(time.perf_counter() - t1)
out = ''.join(CELLS[g.codepoint - 1] for g in buf.glyph_infos)
ms = sorted(runs)[2] * 1000
print(f'alternating 4-state: font {os.path.getsize(path)//1024} KB, {1e6*ms/(G*L):.0f} ns per cell-pass, matches simulation: {out == simulate(text)}')
