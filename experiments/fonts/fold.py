# Four cell states; under each (left, right) context the rule permutes the cell state,
# so a pass never erases information. cv01 selects one of 64 start configurations.
# After 64 passes a 64-state automaton folds the configuration into the width.
import json, os, random, time, uharfbuzz as hb
from build_lib import make
OUT = os.path.join(os.path.dirname(__file__), 'out'); os.makedirs(OUT, exist_ok=True)
V, C, L, S, G = 64, 64, 64, 64, 2000
CELLS = ['A', 'B', 'C', 'D']
random.seed(21)
RULE = {}
for l in CELLS:
    for r in CELLS:
        perm = CELLS[:]; random.shuffle(perm)
        for c, n in zip(CELLS, perm): RULE[(l, c, r)] = n
inputs = [f'g{i}' for i in range(C)]
alts = {g: [random.choice(CELLS) for _ in range(V)] for g in inputs}
delta = {(j, x): random.randrange(S) for j in range(S) for x in CELLS}
random.seed(13)
idx = [random.randrange(C) for _ in range(G)]
def simulate(v):
    s = ['A'] + [alts[inputs[i]][v - 1] for i in idx]   # position 0 is the start glyph s0, never a valid backtrack
    for _ in range(L):
        for i in range(2, G):
            s[i] = RULE[(s[i - 1], s[i], s[i + 1])]
    w, j = 8, 0
    for i in range(1, G + 1):
        j = delta[(j, s[i])]; w += 8 + j % 16
    return w
exp = {v: simulate(v) for v in range(1, V + 1)}
print(f'simulation: distinct widths {len(set(exp.values()))}/{V}, range {min(exp.values())}..{max(exp.values())}')
adv = {'.notdef': 8, **{c: 8 for c in CELLS}, **{g: 8 for g in inputs}, **{f's{j}': 8 + j % 16 for j in range(S)}}
cmap = {65: 'A', 66: 'B', 67: 'C', 68: 'D', 33: 's0', **{0x4E00 + i: g for i, g in enumerate(inputs)}}
rules = ''.join(f"    sub {l} {c}' {r} by {n};\n" for (l, c, r), n in RULE.items() if n != c)
fea = 'feature cv01 {\n' + ''.join(f'    sub {g} from [{" ".join(alts[g])}];\n' for g in inputs) + '} cv01;\n'
fea += ''.join(f'lookup STEP{i} {{\n{rules}}} STEP{i};\n' for i in range(L))
fea += 'lookup FOLD {\n' + ''.join(f"    sub s{j} {x}' by s{delta[(j, x)]};\n" for j in range(S) for x in CELLS) + '} FOLD;\n'
fea += 'feature calt {\n' + ''.join(f'    lookup STEP{i};\n' for i in range(L)) + '    lookup FOLD;\n} calt;\n'
path = f'{OUT}/fold.ttf'
make(adv, cmap, fea, path); print(f'built fold.ttf ({os.path.getsize(path)//1024} KB)')
text = '!' + ''.join(chr(0x4E00 + i) for i in idx)
blob = hb.Blob.from_file_path(path); face = hb.Face(blob); font = hb.Font(face); font.scale = (1024, 1024)
ok = 0; ms = []
for v in range(1, V + 1):
    buf = hb.Buffer(); buf.add_str(text); buf.guess_segment_properties()
    t1 = time.perf_counter(); hb.shape(font, buf, {'cv01': v}); ms.append(time.perf_counter() - t1)
    if sum(p.x_advance for p in buf.glyph_positions) / 64 == exp[v]: ok += 1
print(f'HarfBuzz: {ok}/{V} exact, {sorted(ms)[V//2]*1000:.1f} ms per shaping')
json.dump({'text': text, 'expected': exp}, open(f'{OUT}/fold-expected.json', 'w'))
