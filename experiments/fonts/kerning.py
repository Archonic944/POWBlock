# Work as class-pair kerning. 64 input glyphs; cv01..cv08 each give 8 of them 64 alternates
# drawn from 1024 variant glyphs; the variants fall into 256 kerning classes and a
# 256x256 PairPos format 2 matrix adds a random integer kern to every adjacent pair.
# HarfBuzz resolves a pair with two class lookups and one matrix index.
import json, os, random, time, uharfbuzz as hb
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.feaLib.builder import addOpenTypeFeaturesFromString
OUT = os.path.join(os.path.dirname(__file__), 'out'); os.makedirs(OUT, exist_ok=True)
G, NV, NC = 10000, 1024, 256
rnd = random.Random(9)
inputs = [f'i{k}' for k in range(64)]
variants = [f'v{k}' for k in range(NV)]
_cl = [k % NC for k in range(NV)]; rnd.shuffle(_cl); vclass = {v: _cl[k] for k, v in enumerate(variants)}
kern = [[rnd.randrange(-8, 9) for _ in range(NC)] for _ in range(NC)]
alts = {g: [rnd.choice(variants) for _ in range(64)] for g in inputs}
fb = FontBuilder(1024, isTTF=True)
names = ['.notdef'] + inputs + variants
fb.setupGlyphOrder(names); fb.setupCharacterMap({0x4E00 + k: g for k, g in enumerate(inputs)})
def box(w):
    pen = TTGlyphPen(None); pen.moveTo((50, 0)); pen.lineTo((50, 700)); pen.lineTo((w - 50, 700)); pen.lineTo((w - 50, 0)); pen.closePath(); return pen.glyph()
fb.setupGlyf({n: box(1024) for n in names}); fb.setupHorizontalMetrics({n: (1024, 50) for n in names})
fb.setupHorizontalHeader(ascent=800, descent=-224); fb.setupNameTable({'familyName': 'K', 'styleName': 'Regular'})
fb.setupOS2(sTypoAscender=800, sTypoDescender=-224, usWinAscent=800, usWinDescent=224); fb.setupPost()
fea = ''
for f in range(8):
    fea += f'feature cv{f+1:02d} {{\n' + ''.join(f'    sub {g} from [{" ".join(alts[g])}];\n' for g in inputs[8*f:8*f+8]) + f'}} cv{f+1:02d};\n'
classes = ''.join(f'@k{c} = [{" ".join(v for v in variants if vclass[v] == c)}];\n' for c in range(NC))
fea += classes + 'feature kern {\n' + ''.join(f'    pos @k{a} @k{b} {64 * kern[a][b]};\n' for a in range(NC) for b in range(NC) if kern[a][b]) + '} kern;\n'
t0 = time.perf_counter(); addOpenTypeFeaturesFromString(fb.font, fea); path = f'{OUT}/kern.ttf'; fb.save(path)
print(f'font {os.path.getsize(path)//1024} KB built in {time.perf_counter()-t0:.0f}s')
text = ''.join(chr(0x4E00 + rnd.randrange(64)) for _ in range(G))
blob = hb.Blob.from_file_path(path); face = hb.Face(blob); font = hb.Font(face); font.scale = (1024, 1024)
def shape(feats):
    runs = []
    for i in range(5):
        buf = hb.Buffer(); buf.add_str(text); buf.guess_segment_properties()
        t1 = time.perf_counter(); hb.shape(font, buf, feats); runs.append(time.perf_counter() - t1)
    return sorted(runs)[2] * 1e9 / G, sum(p.x_advance for p in buf.glyph_positions) // 64
vals = {f'cv{f+1:02d}': 1 + rnd.randrange(64) for f in range(8)}
print(f'alternates only : {shape({**vals, "kern": False})[0]:5.0f} ns/glyph')
print(f'kerning only    : {shape({"kern": True})[0]:5.0f} ns/glyph')
ns, width = shape({**vals, 'kern': True})
print(f'alternates+kern : {ns:5.0f} ns/glyph, width {width}')
# Reference and data for the bot benchmark.
gid = {n: i for i, n in enumerate(names)}
seq = [inputs.index(f'i{ord(ch) - 0x4E00}') for ch in text]
feat_of = [k // 8 for k in range(64)]
alt_tab = [[gid[a] for a in alts[g]] for g in inputs]
cls = [0] * len(names)
for v in variants: cls[gid[v]] = vclass[v]
v = [vals[f'cv{f+1:02d}'] for f in range(8)]
row = [alt_tab[k][v[feat_of[k]] - 1] for k in seq]
ref = 16 * G + sum(kern[cls[row[i]]][cls[row[i + 1]]] for i in range(G - 1))
print('reference width', ref, 'matches HarfBuzz:', ref == width)
json.dump({'seq': seq, 'alt': alt_tab, 'cls': cls, 'kern': kern, 'v': v, 'featOf': feat_of, 'expected': ref}, open(f'{OUT}/kern.json', 'w'))
