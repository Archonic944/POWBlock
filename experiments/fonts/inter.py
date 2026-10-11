# Standalone HarfBuzz on Inter, same text generator as ../shaping-inter.js.
import time, uharfbuzz as hb
def text(G):
    x = 12345; chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'; out = []
    for _ in range(G):
        x = (x * 1103515245 + 12345) % 2147483648; out.append(chars[(x >> 8) % len(chars)])
    return ''.join(out)
blob = hb.Blob.from_file_path('/usr/share/fonts/opentype/inter/Inter-Regular.otf')
face = hb.Face(blob); font = hb.Font(face); font.scale = (16 * 64, 16 * 64)
print('standalone HarfBuzz, Inter, default features')
print('glyphs    ms      ns/glyph')
for G in (10000, 100000, 300000):
    s = text(G); runs = []
    for i in range(5):
        buf = hb.Buffer(); buf.add_str(s); buf.guess_segment_properties()
        t0 = time.perf_counter(); hb.shape(font, buf, {}); runs.append(time.perf_counter() - t0)
    ms = sorted(runs)[2] * 1000
    print(f"{G:<9}{ms:6.1f}{1e6*ms/G:10.0f}")
