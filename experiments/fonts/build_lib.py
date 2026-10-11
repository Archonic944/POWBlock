# Shared builder: units-per-em 1024 so that advances that are multiples of 64 units
# are whole pixels at 16 px with no fixed-point rounding anywhere.
import random
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.feaLib.builder import addOpenTypeFeaturesFromString
RULE = {('A','A','A'):'A', ('A','A','B'):'B', ('A','B','A'):'B', ('A','B','B'):'B',
        ('B','A','A'):'B', ('B','A','B'):'A', ('B','B','A'):'A', ('B','B','B'):'A'}
def box(w):
    pen = TTGlyphPen(None); pen.moveTo((50, 0)); pen.lineTo((50, 700)); pen.lineTo((max(w, 100) - 50, 700)); pen.lineTo((max(w, 100) - 50, 0)); pen.closePath(); return pen.glyph()
def make(glyph_adv_px, cmap, fea, path):
    """glyph_adv_px: dict name -> advance in px at 16px (whole numbers). cmap: codepoint -> name."""
    fb = FontBuilder(1024, isTTF=True)
    names = ['.notdef'] + [n for n in glyph_adv_px if n != '.notdef']
    fb.setupGlyphOrder(names); fb.setupCharacterMap(cmap)
    fb.setupGlyf({n: box(glyph_adv_px.get(n, 8) * 64) for n in names})
    fb.setupHorizontalMetrics({n: (glyph_adv_px.get(n, 8) * 64, 50) for n in names})
    fb.setupHorizontalHeader(ascent=800, descent=-224); fb.setupNameTable({'familyName': 'X', 'styleName': 'Regular'})
    fb.setupOS2(sTypoAscender=800, sTypoDescender=-224, usWinAscent=800, usWinDescent=224); fb.setupPost()
    addOpenTypeFeaturesFromString(fb.font, fea); fb.save(path)
def ca_rules():
    return ''.join(f"    sub {l} {c}' {r} by {n};\n" for (l, c, r), n in RULE.items() if n != c)
def ca_fea(L, extra_features='', extra_lookups=''):
    fea = extra_features + ''.join(f'lookup STEP{i} {{\n{ca_rules()}}} STEP{i};\n' for i in range(L)) + extra_lookups
    return fea
def reference(s, L):
    s = list(s)
    for _ in range(L):
        for i in range(1, len(s) - 1):
            s[i] = RULE[(s[i - 1], s[i], s[i + 1])]
    return s
