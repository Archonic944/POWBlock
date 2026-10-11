# csspow

Proof of work for clients with JavaScript disabled. The work is done by the
browser's layout engine, the result leaves the page as an image request, and the
server is Node.

## How it works

1. The server issues a page with a random nonce and N candidate subtrees. Each
   candidate is a chain of D nested flex rows.
2. Each step is a size container. It reads the previous output with `cqw`, computes
   its width with `round()`, `mod()` and secret per-depth constants, and runs a
   flex shrink with min-width freezing. Its first flex item's width is the step
   output, read by the next step.
3. A tail element computes a readout from the final output and the candidate's
   offset into a registered `--w`. A container style query matches only when the
   readout is 0, and then sets `background-image: var(--b)`, where `--b` is the
   candidate's beacon URL.
4. The server chose K candidates in advance and set their offsets so they hit. It
   computed those chains with an exact model of Blink's layout arithmetic, so it
   never runs a browser.
5. The page carries a meta refresh, which fires after the load event. The load
   event waits for the beacon images, so all layout is done before the browser
   moves on. `/continue` grants a signed pass cookie once all K planted candidates
   have been claimed.

Every chain is exactly predictable. ANALYSIS.md explains why, and what that means
for bots. ASYMMETRY.md analyzes whether any CSS primitive can deny bots a shortcut.
The flex chain gives a bot a shortcut of roughly 70 times; the raster puzzle below
brings that down to about 5.

## The raster puzzle

`PUZZLE=raster npm run serve` runs the second puzzle, in `src/raster/`. Its work is
done by Skia rather than by layout: each candidate is a float whose `shape-outside`
is an SVG image, and the SVG's filter runs eight rounds of a displacement map, a
difference blend against the source and a color matrix over a 512 pixel square.
Blink rasterizes it to find the float's shape, so the browser must execute the
whole chain, and the only shortcut left to a bot is a memory gather it cannot avoid.

The shape then decides where one pixel tall lines land beside the float. Four short
paragraphs stacked beside it have heights that depend on rows throughout the image.
Each height is read back by an absolutely positioned container sized with
`anchor-size()`, a style query turns it into a beacon, and a candidate counts as
claimed only when all four beacons arrive. The server plants winners with an exact
integer model of the chain (`model.js`, with a native build in `eval.c`), validated
pixel for pixel and height for height against Chromium 141.

| Measure, 512 px, 8 rounds, 24 candidates, 3 planted | Value |
| --- | --- |
| Chromium raster per candidate | about 60 ms |
| native model per candidate, loop only | 11 to 13 ms |
| native model per candidate, as the server runs it | about 35 ms, mostly process spawn |
| server per puzzle | about 0.3 s |
| client raster per puzzle | about 1.4 s |
| noscript client, time to pass | about 2.5 s, including a 1 s refresh delay |


## Running

```
npm install
npm run serve            # http://localhost:8080
                         # add ?show to the URL to watch the puzzle render
npm test                 # Chromium tests, client has JavaScript disabled
npm run validate         # compare the model with Chromium on every step of 40 puzzles
npm run bench            # layout cost by candidates and depth
npm run bench:e2e        # time for a noscript client to pass
```

The server needs only Node. The tests need a Chromium for Playwright.

## Parameters

| Name | Default | Meaning |
| --- | --- | --- |
| candidates | 600 | N, chains the client evaluates |
| depth | 24 | D, nested steps per chain |
| plantedCount | 8 | K, planted winners, all needed to pass |
| modulus | 61440 | step widths live in [1024, 62464), below 2^16 px |
| expand | 13 | multiplier on the rounded previous output |
| period | 65536 | P, readout modulus |

## Measurements on the development container

| Measure | Value |
| --- | --- |
| Chromium layout, default puzzle | about 1.1 s |
| noscript client, time to pass | about 2.5 s, including a 1 s refresh delay |
| server generation per puzzle | about 1.3 ms |
| model solving a whole puzzle | about 19 ms |

## Known limitations

- Readout line boxes use `vertical-align: top` so their height never depends on
  font metrics, which Blink rounds differently per device scale factor. Without
  it a Retina or zoomed display computed different heights and never passed.

- A bot with the model solves a puzzle about 60 times faster than Chromium. See
  ANALYSIS.md.
- Exactness is established for Chromium 141. Rerun `npm run validate` on new
  releases. Firefox and Safari are not covered.
- A bot driving a real browser can stop at its last planted hit, saving on average
  1/(K+1) of the work.
- Hidden background tabs may not run layout. That case is untested.
- The raster puzzle needs anchor positioning (Chrome 125 and later) and has only been
  checked on Chromium on Linux; Skia's CPU paths on other platforms are untested.
