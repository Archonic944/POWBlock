# Builds the proof-of-work font and the JSON tables the server simulates it with.
#
#   python3 -m venv .venv && .venv/bin/pip install fonttools uharfbuzz
#   .venv/bin/python tools/build-font.py
#
# Glyphs: 4 cell states A-D, 64 input glyphs i0-i63 (ASCII letters, digits, '-', '_'),
# 64 fold states s0-s63, a start glyph (mapped to '!'), and a probe glyph (mapped to '#').
# Features: cv01..cv08 each cover 8 input glyphs with 64 alternates among A-D; calt runs
# L passes of a permutation rule and then a fold whose state glyphs have distinct widths.
# Units per em 1024 and advances in multiples of 64 units make every width a whole pixel
# at 16 px with no fixed-point rounding anywhere.
import json, os, random, sys
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.feaLib.builder import addOpenTypeFeaturesFromString

SEED = int(sys.argv[1]) if len(sys.argv) > 1 else 2026
L, S, C, V = 64, 64, 64, 64
CELLS = ['A', 'B', 'C', 'D']
INPUT_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_'
PROBE_ADV, START_ADV = 13, 8
rnd = random.Random(SEED)

rule = {}
for l in CELLS:
    for r in CELLS:
        perm = CELLS[:]; rnd.shuffle(perm)
        for c, n in zip(CELLS, perm): rule[f'{l}{c}{r}'] = n
inputs = [f'i{k}' for k in range(C)]
alts = {g: [rnd.choice(CELLS) for _ in range(V)] for g in inputs}
delta = [[rnd.randrange(S) for _ in CELLS] for _ in range(S)]   # delta[state][cell index]
fold_adv = [8 + 2 * (j % 64) for j in range(S)]

def box(w):
    pen = TTGlyphPen(None); w = max(w, 100)
    pen.moveTo((50, 0)); pen.lineTo((50, 700)); pen.lineTo((w - 50, 700)); pen.lineTo((w - 50, 0)); pen.closePath()
    return pen.glyph()
adv = {'.notdef': 8, 'start': START_ADV, 'probe': PROBE_ADV, **{c: 8 for c in CELLS}, **{g: 8 for g in inputs}, **{f's{j}': fold_adv[j] for j in range(S)}}
names = list(adv)
cmap = {33: 'start', 35: 'probe', **{ord(ch): inputs[k] for k, ch in enumerate(INPUT_CHARS)}}
fb = FontBuilder(1024, isTTF=True)
fb.setupGlyphOrder(names); fb.setupCharacterMap(cmap)
fb.setupGlyf({n: box(adv[n] * 64) for n in names})
fb.setupHorizontalMetrics({n: (adv[n] * 64, 50) for n in names})
fb.setupHorizontalHeader(ascent=800, descent=-224)
fb.setupNameTable({'familyName': 'POW', 'styleName': 'Regular'})
fb.setupOS2(sTypoAscender=800, sTypoDescender=-224, usWinAscent=800, usWinDescent=224)
fb.setupPost()

fea = ''
for f in range(8):
    fea += f'feature cv{f + 1:02d} {{\n' + ''.join(f'    sub {g} from [{" ".join(alts[g])}];\n' for g in inputs[8 * f:8 * f + 8]) + f'}} cv{f + 1:02d};\n'
rules = ''.join(f"    sub {k[0]} {k[1]}' {k[2]} by {n};\n" for k, n in rule.items() if n != k[1])
fea += ''.join(f'lookup STEP{i} {{\n{rules}}} STEP{i};\n' for i in range(L))
fea += 'lookup FOLD {\n' + ''.join(f"    sub s{j} {c}' by s{delta[j][x]};\n" for j in range(S) for x, c in enumerate(CELLS)) + '} FOLD;\n'
# The start glyph is s0, so the fold has a defined state at position 1.
fea += 'feature calt {\n' + ''.join(f'    lookup STEP{i};\n' for i in range(L)) + '    lookup FOLD;\n} calt;\n'
addOpenTypeFeaturesFromString(fb.font, fea)
# s0 doubles as the start glyph: map '!' to s0 instead of a separate glyph.
fb.font['cmap'].tables[0].cmap[33] = 's0'
out = os.path.join(os.path.dirname(__file__), '..', 'assets')
fb.save(os.path.join(out, 'pow.ttf'))
json.dump({
    'seed': SEED, 'passes': L, 'cells': CELLS, 'inputChars': INPUT_CHARS, 'alternates': [alts[g] for g in inputs],
    'rule': rule, 'delta': delta, 'foldAdvance': fold_adv, 'cellAdvance': 8, 'startAdvance': fold_adv[0], 'probeAdvance': PROBE_ADV,
    'features': 8, 'alternatesPerFeature': V,
}, open(os.path.join(out, 'pow.json'), 'w'))
print('wrote assets/pow.ttf', os.path.getsize(os.path.join(out, 'pow.ttf')) // 1024, 'KB and assets/pow.json')
