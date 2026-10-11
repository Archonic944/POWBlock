# Is there a path to asymmetry?

The question: can a CSS puzzle be built so that a bot's best evaluator is not much
faster than the browser's layout engine? Server cost is a separate matter and is
already solved by planting winners (ANALYSIS.md). This document is about the
ratio

    rho = (best known evaluator time) / (Blink's time)

Hash proof of work has rho near 1. The current flex chain has rho near 1/1000.
Everything below was measured on Chromium 141 in this container; the scripts are
in `experiments/`.

## Part 1. Flexbox cannot provide it

### What a flex line computes

Blink's LineFlexer (line_flexer.cc) resolves a shrinking line by rounds. In each
round every unfrozen item i gets target size b_i + F w_i / S, where F < 0 is the
free space, w_i = shrink_i * b_i, and S is the sum of w over unfrozen items. Items
whose target is below their min width m_i are frozen at m_i, and the round repeats.

Write lambda = -F / S and theta_i = (b_i - m_i) / w_i. Item i violates its minimum
exactly when theta_i < lambda. So each round freezes the set { i : theta_i < lambda }.

**Claim: lambda strictly increases from round to round.** Freezing the set V gives
lambda' = (lambda S - sum_V theta_i w_i) / (S - sum_V w_i). Every i in V has
theta_i < lambda, so the numerator exceeds lambda (S - sum_V w_i), and lambda' > lambda.

**Consequence.** The frozen set after any round is a prefix of the items sorted by
theta. The whole process is: sort by theta, then scan forward, recomputing lambda at
each freeze. That is O(n log n), and O(n) if the thresholds are pre-sorted. Blink
does O(n * rounds). Rounding does not change this: Blink's rounded target is a
monotone function of the exact target, so the per-item test is still a threshold
test on lambda, shifted by half a layout unit, and the few items within one float
ulp of the threshold are settled in O(1) each. Flex-grow with max widths has the
same structure with the signs flipped.

### How much work a line can force

| Design | Rounds (measured, `experiments/flex-rounds.js`) |
| --- | --- |
| equal weights, thresholds spread evenly, n = 10 / 100 / 1000 / 10000 | 4 / 6 / 8 / 10 |
| geometric weights built so each round freezes one item | at most 13 before min widths become unrepresentable |

One freeze per round needs the freezing item to carry at least half the remaining
weight, so weights must double along the chain, and min widths are integers in
[0, basis], so such a chain has length about log2(basis in layout units). Rounds
are O(log n) in practice and bounded by a few dozen in any design.

### Where Blink's time actually goes

| Measurement | Result |
| --- | --- |
| flat flex line, per item (`flex-line.js`) | 0.4 to 1.0 us |
| same line in the JavaScript emulator, per item | 0.1 to 0.2 us |
| chain step in the real puzzle (`step-cost.js`) | 74 us |
| same chain, literal widths, no container units or custom properties | 27 us |
| same chain, also without `container-type` | 22 us |

Two thirds of a chain step is style resolution: custom properties, `calc()` with
container units, and the interleaved recalc that container queries force. The rest
is layout plumbing for four nested boxes. The flex arithmetic itself is about 50
floating point operations, under 50 ns in native code.

### Verdict on flexbox

Flexbox fails on both counts that asymmetry needs. Blink's algorithm is not
optimal (O(n log n) exists, with rounds capped anyway), and its constant overhead
per item is a thousand times the intrinsic work. The best a flex design can reach
is a flat line of thousands of items, where a JavaScript emulator is 3 to 8 times
faster and a native one perhaps 50 times. Nested-flex relayout blowups are worse,
not better: they are exponential in Blink and linear for a bottom-up emulator.

## Part 2. The criterion

rho approaches 1 only when three things hold at once:

1. the engine's work is intrinsic to the function, not plumbing;
2. the engine's algorithm is the best known one for that function;
3. the work scales with a parameter that does not add DOM elements, since every
   element costs microseconds of overhead.

Layout algorithms are specified procedurally on small inputs, so (2) tends to fail
whenever (3) is pushed. The one component of the layout pipeline that is a tight,
state-of-the-art interpreter of a Turing-complete-ish input format is the text
shaper. Chromium shapes with HarfBuzz, and a font's GSUB table is a program.

## Part 3. Text shaping

### Parity on a real font

| Inter Regular, 16 px, one text node (`shaping-inter.js`, `fonts/inter.py`) | ns per glyph |
| --- | --- |
| Blink layout, 10k / 100k / 300k glyphs | 70 / 69 / 90 |
| standalone HarfBuzz (uharfbuzz build) | 179 / 163 / 136 |

Blink's overhead on top of shaping is negligible, and a general-purpose HarfBuzz
build is not faster than Blink's. The widths differ between the two, because
Blink gets glyph advances from Skia, not from HarfBuzz; that is addressed below.

### A font that iterates a rule

`fonts/passes.py` builds a font with two cell glyphs A and B and L identical
chained-context lookups. Each lookup is one left-to-right pass of a rewriting rule
new(i) = R(new(i-1), old(i), old(i+1)), because HarfBuzz's backtrack sees already
substituted glyphs. L passes over G glyphs is L * G cell updates in HarfBuzz's inner
loop, in one DOM node.

| L passes, 10,000 glyphs | font size | HarfBuzz | Blink | exact width |
| --- | --- | --- | --- | --- |
| 256 | 20 KB | 172 ms (67 ns/glyph/pass) | 123 ms (48) | yes |
| 1024 | 78 KB | 701 ms (68) | 506 ms (49) | yes |
| 2000 | 199 KB | 1345 ms (67) | 874 ms (44) | yes |

Blink applied every pass and reported the width the Python reference predicts.
GSUB's 16-bit lookup offsets cap a font at roughly 2,000 to 4,000 lookups, so one
text node can carry about a second of work per 10,000 glyphs.

### Exactness

- With 1000 units per em the width exceeded the exact advance sum by one layout
  unit per 8,000 px, a fixed-point scaling artifact in the font backend, and the
  artifact vanished at 10 px (`surplus.js`). With 1024 units per em, advances that
  are multiples of 64 units, and a 16 or 32 px font size, the surplus is zero up
  to 20,000 glyphs. Powers of two keep every scaling step exact.
- Both Blink and standalone HarfBuzz matched the reference on 64 of 64 start
  configurations of the fold font below.

### Chaining through a feature value

`font-feature-settings: 'cv01' calc(100cqw / 1px)` parses and takes effect: a
container's width becomes the feature value, and a Character Variant feature with
64 alternates per input glyph turns that value into one of 64 start configurations
(`fold.js`). So a step can be driven by the previous step's width exactly as the
flex chain is driven today, and the server's model is a cellular automaton
simulation rather than a layout emulation.

### Readout entropy

A count-based readout is useless. With a rule-30-style rewriting, the final width
took 3 distinct values over 64 start configurations, because the rule erases its
input. Two changes fix it (`fonts/fold.py`):

- four cell states, and under each (left, right) context the rule is a permutation
  of the cell state, so a pass never loses information;
- a final fold pass: a 64-state automaton reads the configuration left to right,
  and each state glyph has a distinct advance, so the width is a weighted sum over
  the automaton's path.

Result: 63 distinct widths over 64 start values, spread over about 1,000 px, about
10 bits of entropy. The readout modulus P must not exceed that entropy. If it does,
a bot can test whether any plausible readout cancels a candidate's offset and
thereby identify planted candidates without computing anything.

## Part 4. What a bot can do about it

The bot's best evaluator is no longer "run the flex formula". It must simulate
the rewriting system, which is a one-dimensional cellular automaton: the
sequential pass is a synchronous second-order automaton in skewed coordinates.

- **Two cell states**: bit-parallel simulation handles 64 cells per word
  operation, hundreds of times faster than HarfBuzz. Binary rules are out.
- **Many states, random permutation tables**: each cell update is a table lookup,
  about 2 to 5 ns, against HarfBuzz's 45 to 70 ns of coverage checks, class
  matching and buffer edits. rho is about 1/10 to 1/20.
- **Wide contexts and many states**: when the rule table is too large to
  tabulate, the bot's simulator must match contexts the way HarfBuzz does, and the
  gap narrows to a small constant.
- **Algebraic shortcuts**: linear rules (XOR) have closed forms; chaotic nonlinear
  rules have no known shortcut, and predicting general cellular automata is
  P-complete. This is where "probable" enters: the claim rests on the absence of
  a known algorithm, as hash proof of work's does.

So the honest estimate for a shaping-based puzzle is rho between 1/20 and 1/3,
against 1/1000 for the flex chain and about 1/1,000,000 for arithmetic compiled
into CSS. That is parity-class.

## Part 5. What the puzzle would look like

- One text string per page, shared by all candidates through `content: var(--text)`,
  so the HTML stays small. Each candidate carries a feature value and an offset in
  its inline style.
- Per candidate: one shaping of G glyphs through L passes and a fold, then
  `round(100cqw, 4px)` style readouts and the existing offset trapdoor. A
  2,000-glyph, 64-pass step costs about 30 ms in Blink; N = 60 candidates is about
  2 seconds.
- Server: plant K winners by simulating K automata, about 10 ms each in Python,
  far less in native code. Verify chance hits the same way.

## Part 6. Risks and unknowns

- Only Chromium on Linux was tested. Glyph advances come from the platform font
  backend, so Windows and macOS must be checked; power-of-two metrics are the
  mitigation, not a proof.
- Safari shapes with CoreText, not HarfBuzz. Firefox uses HarfBuzz.
- A data: font loads lazily; layout with a fallback font fires wrong beacons, so
  the server's lock-on-false-claim rule must become tolerant of early misses.
- HarfBuzz has internal work limits. None triggered at 2,000 passes over 10,000
  glyphs, but the design should stay well inside measured territory.
- Serving a 200 KB font per challenge is a bandwidth cost that the flex chain
  does not have. Smaller fonts with more glyphs per step trade the other way.

## Verdict

Flexbox has no path to asymmetry, and that is a theorem about its algorithm, not a
tuning problem. Text shaping has a credible path to parity-class asymmetry: the
engine runs a state-of-the-art interpreter, the work is intrinsic and DOM-free, the
result is exact and chainable, and the only shortcut left to a bot is a constant
factor plus an unproven hope for an algorithm nobody has.
