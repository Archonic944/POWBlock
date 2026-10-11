# Builds fonts whose GSUB applies the same 2-state rewriting pass L times, times
# standalone HarfBuzz on 10,000 glyphs, and records the exact expected widths.
import json, os, random, time, uharfbuzz as hb
from build_lib import make, ca_fea, reference
OUT = os.path.join(os.path.dirname(__file__), 'out'); os.makedirs(OUT, exist_ok=True)
random.seed(11)
s = ''.join(random.choice('AB') for _ in range(10000))
out = {'text': s, 'expected': {}, 'hb': {}}
for L in (256, 1024, 2000):
    path = f'{OUT}/ca1024-{L}.ttf'
    fea = ca_fea(L) + 'feature calt {\n' + ''.join(f'    lookup STEP{i};\n' for i in range(L)) + '} calt;\n'
    make({'.notdef': 8, 'A': 8, 'B': 12}, {65: 'A', 66: 'B'}, fea, path)
    r = reference(s, L); exp = 8 * r.count('A') + 12 * r.count('B'); out['expected'][L] = exp
    blob = hb.Blob.from_file_path(path); face = hb.Face(blob); font = hb.Font(face); font.scale = (1024, 1024)
    runs = []
    for i in range(3):
        buf = hb.Buffer(); buf.add_str(s); buf.guess_segment_properties()
        t1 = time.perf_counter(); hb.shape(font, buf, {}); runs.append(time.perf_counter() - t1)
    width = sum(p.x_advance for p in buf.glyph_positions) / 64
    ms = sorted(runs)[1] * 1000
    out['hb'][L] = {'ms': ms, 'width': width}
    print(f'L={L}: font {os.path.getsize(path)//1024} KB, HarfBuzz {ms:.0f} ms ({1e6*ms/10000/L:.0f} ns/glyph/lookup), width {width:.0f}, expected {exp}, exact {width == exp}')
json.dump(out, open(f'{OUT}/ca1024-expected.json', 'w'))
