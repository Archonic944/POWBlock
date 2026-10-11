# Can feaLib emit class-based (format 2) chained contexts, and what does HarfBuzz pay
# per cell for a rule with many self states and coarse neighbor classes?
import os, random, time, uharfbuzz as hb
from fontTools.ttLib import TTFont
from build_lib import make
OUT = os.path.join(os.path.dirname(__file__), 'out'); os.makedirs(OUT, exist_ok=True)
G, L = 2000, 16
def build(S, NB, NL, rules_per_state, path, seed=1):
    """S self states, NB backtrack groups, NL lookahead groups; each state has rules_per_state rules."""
    rnd = random.Random(seed)
    cells = [f'c{i}' for i in range(S)]
    bgroup = [i % NB for i in range(S)]; rnd.shuffle(bgroup)
    lgroup = [i % NL for i in range(S)]; rnd.shuffle(lgroup)
    B = [[c for c in cells if bgroup[int(c[1:])] == g] for g in range(NB)]
    Lg = [[c for c in cells if lgroup[int(c[1:])] == g] for g in range(NL)]
    rules = []
    table = {}
    for s in range(S):
        pairs = rnd.sample([(b, l) for b in range(NB) for l in range(NL)], rules_per_state)
        for b, l in pairs:
            n = rnd.randrange(S)
            if n == s: n = (s + 1) % S
            rules.append(f"    sub [{' '.join(B[b])}] c{s}' [{' '.join(Lg[l])}] by c{n};")
            table[(b, s, l)] = n
    body = '\n'.join(rules) + '\n'
    fea = ''.join(f'lookup S{i} {{\n{body}}} S{i};\n' for i in range(L))
    fea += 'feature calt {\n' + ''.join(f'    lookup S{i};\n' for i in range(L)) + '} calt;\n'
    adv = {'.notdef': 8, **{c: 8 for c in cells}}
    cmap = {0x4E00 + i: c for i, c in enumerate(cells)}
    make(adv, cmap, fea, path)
    return cells, bgroup, lgroup, table
for S, NB, NL, rps in [(4, 4, 4, 12), (16, 2, 2, 3), (64, 2, 2, 3), (256, 2, 2, 3), (64, 4, 4, 4)]:
    path = f'{OUT}/f2-{S}-{NB}-{NL}-{rps}.ttf'
    cells, bgroup, lgroup, table = build(S, NB, NL, rps, path)
    tt = TTFont(path)
    fmts = {}
    for lk in tt['GSUB'].table.LookupList.Lookup[:1]:
        for st in lk.SubTable:
            st = st.ExtSubTable if lk.LookupType == 7 else st
            fmts[st.Format] = fmts.get(st.Format, 0) + 1
    rnd = random.Random(3); text = ''.join(chr(0x4E00 + rnd.randrange(S)) for _ in range(G))
    blob = hb.Blob.from_file_path(path); face = hb.Face(blob); font = hb.Font(face); font.scale = (1024, 1024)
    runs = []
    for i in range(5):
        buf = hb.Buffer(); buf.add_str(text); buf.guess_segment_properties()
        t1 = time.perf_counter(); hb.shape(font, buf, {}); runs.append(time.perf_counter() - t1)
    ms = sorted(runs)[2] * 1000
    print(f'S={S:<4} groups {NB}x{NL} rules/state {rps:<3} font {os.path.getsize(path)//1024:>4} KB  subtable formats {fmts}  {1e6*ms/(G*L):6.0f} ns per cell-pass')
