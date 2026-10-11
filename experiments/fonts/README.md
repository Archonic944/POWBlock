# Font experiments

Python scripts that build the rule-iterating test fonts and time standalone
HarfBuzz on them. The JavaScript experiments one level up read the fonts and
expected widths these scripts write into `out/`.

```
python3 -m venv .venv && .venv/bin/pip install uharfbuzz fonttools
.venv/bin/python passes.py      # 256, 1024 and 2000-pass fonts, HarfBuzz timing, expected widths
.venv/bin/python fold.py        # 4-state permutation rule plus 64-state fold, entropy check
node ../lookup-limit.js         # Blink on the pass fonts
node ../fold.js                 # Blink on the fold font, feature value driven by a container width
```
