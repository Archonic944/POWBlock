# Analysis: exact puzzle generation

The server must create puzzles whose winners it knows, without running a browser
and without solving the whole puzzle. This document explains how, and why the
result is exact for every candidate chain.

## The trapdoor

Each candidate n carries an offset o_n in its inline style. Its readout is

    w_n = (round(c_D) * A + W_D + o_n) mod P

where c_D and W_D are the last flex output and step width of its chain. The beacon
fires when w_n = 0.

To plant K winners, the server picks K candidates at random, evaluates only those
chains with the model, and sets o_n = -(round(c_D) * A + W_D) mod P. Every other
offset is uniform random. A planted offset is also uniform, because it is a
uniform-looking value shifted by a chain result the client has not computed. So
the client cannot tell planted from unplanted candidates without doing the layout.

| Party | Work |
| --- | --- |
| Server, generating | K chains in the model, about 1.3 ms per puzzle |
| Browser, solving | all N chains in Blink layout, about 1.1 s for N = 600 |
| Server, verifying a claim | a set lookup, or one model chain for an unplanted claim |

Every puzzle has exactly K planted winners. No puzzle is ever short of hits, and
none is rejected or regenerated.

## Why the model is exact

Two kinds of operation could make Chromium disagree with the model. Both are made
exact by construction, for every candidate.

### Reading container units

Chromium stores container sizes as doubles and converts cqw with double
arithmetic. Measured over thousands of widths, a read can come out a hair off the
exact value, enough to flip an exact rounding tie in about 6% of cases. The fix is
never to round at a tie:

| Read | Value | Distance from a tie |
| --- | --- | --- |
| integer width W, as `round(p*100cqw + 1/16px, 1px)` with p a multiple of 1/4 | multiple of 1/4, plus 1/16 | at least 1/16 px |
| flex output c, as `round(100cqw + 1/128px, 1px)` | multiple of 1/64, plus 1/128 | at least 1/128 px |
| step width, as `round(100cqw, 1px)` | an integer | 1/2 px |

The read error is below 1e-9 px in double precision. Even if a build used float32,
it would be below 1e-3 px for widths under 2^16, still eight times under 1/128.

### The flex step

Blink's LineFlexer (line_flexer.cc, Chromium 141) computes each item's shrink as

    extra = float(float(free * shrink) * basis) / double(sum of shrink * basis)

then converts it with FromFloatRound: cast to float, scale by 64, round half away
from zero. The parameters keep every float32 product an exact integer:

| Quantity | Bound | Why |
| --- | --- | --- |
| free space | whole px, at most 122 | bases and min widths are whole px, and items only freeze at their min width |
| shrink factor | 1 to 4 | parameter range |
| basis | at most 31,274 px | widths stay below 62,464 px |
| free * shrink * basis | under 15.3 million | below 2^24, so exact in float32 |

What remains is one double division and one double-to-float conversion. IEEE 754
defines both with a single correctly rounded result, and there is no multiply
followed by an add, so fused multiply-add cannot change anything. The model asserts
these bounds on every operation instead of assuming them.

### Other limits respected

- Widths stay below 2^16 px. Chromium stores specified widths as float32, which is
  exact for 1/64 px steps only below 2^18.
- Every calc value stays below one million px, where registered lengths clamp.
- The output item comes first in each flex row, so nested steps sit at x = 0 and
  positions never grow with depth.

## Evidence

| Test | Result |
| --- | --- |
| Chains compared step by step with Chromium 141 | 24,000 chains, 576,000 steps, 0 mismatches |
| Planted candidates fired in Chromium | 1,120 of 1,120 |
| Noscript clients passing on their first puzzle | 5 of 5 per test run |

The earlier design rounded at ties and filtered unsafe chains. It disagreed with
Chromium on 2% to 5% of chains; every disagreement traced to a read tie.

## Scope of the guarantee

The exactness argument depends on Blink's flex code and unit conversion as of
Chromium 141. If a future version changes LineFlexer's arithmetic, the model must
follow, so `npm run validate` should run against each new Chromium release.
Firefox and Safari use different layout units and code, so they are not covered.

## Can a bot use the model?

Yes. The model is a solver. Running it on all 600 candidates takes about 19 ms in
plain JavaScript and finds every planted winner. Chromium needs about 1.1 s for the
same puzzle, so a bot with the model is roughly 60 times faster than a human's
browser, and native code would widen the gap.

This is unavoidable in this design. Any function the server can evaluate cheaply
to plant winners, a bot can evaluate just as cheaply. The puzzle is public CSS, and
the flex algorithm is public source. What the puzzle still does:

- It costs a bot running a real browser the same as a human.
- It stops clients that do not lay out CSS at all.
- It forces a determined attacker to write a Blink-exact layout emulator. That is
  modest work for this one fixed step design.

Possible directions, none implemented:

- **Vary the step structure per puzzle**, drawing from flex, grid, floats and
  tables, so an emulator must cover much more of Blink exactly.
- **Make each step do more intrinsic work**, such as long flex lines with many
  freezing items, so emulation costs more per step. Blink's per-step overhead is
  fixed, so this narrows the gap without closing it.
