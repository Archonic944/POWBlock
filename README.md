# csspow

Proof of work for clients with JavaScript disabled. The work is done by the
browser's rendering engine, the answer leaves the page as an image request, and
the server is plain Node.

## The puzzle

The server hands the browser a page of N candidates. Each candidate is a float
whose `shape-outside` is a small SVG image, and the browser has to find out how
tall each of four short paragraphs becomes when its lines wrap around that float.

1. **The image.** The SVG draws a 512 by 512 source from two rectangle patterns
   and pushes it through 8 rounds of SVG filters: a displacement map that moves
   each pixel by an amount read from other pixels, a difference blend against
   the source, a color matrix and a fold. Source and patterns derive from the
   server's secret and the nonce, so every candidate is unique and the output is
   chaotic. The browser rasterizes the image to find the float's shape, so it
   must run the whole chain.
2. **The measurement.** A pixel is in the shape when its final red value is in
   one fixed set of 8 values and its green value in another, so about 0.4% of
   pixels are in for any candidate. Lines of a paragraph beside the float can only
   start on rows where the shape leaves enough free width, so the paragraph height
   depends on the rightmost selected pixel of every row. Four stacked paragraphs
   with different line widths give four heights.
3. **The answer.** Each paragraph closes a `position: relative` wrapper that also
   holds the paragraphs before it. An absolutely positioned reader with `top: 0`
   and `bottom: 0` takes the wrapper's height and is a size container. The
   reader's container name picks the remainder mod 17 that the candidate needs,
   and the rule for that name is a size query listing every height with that
   remainder, each as a range of plus or minus half a pixel (2,048 ranges in 68
   rules, the same on every page). A match sets `background-image` to
   `/pow/<nonce>/<n>-<j>.gif`. That request is the answer; the browser does not
   know it answered anything. A one-line probe above the paragraphs makes every
   reading on a layout made before the shape image loads larger than any height
   in the lists, so a stale layout never fires a beacon.
4. **The trapdoor.** K of the N candidates are planted: the server ran the chain
   itself with an exact model of the browsers' arithmetic and chose their offsets
   so all four beacons fire. The other candidates carry uniformly random offsets,
   and the real readings are close enough to uniform mod 17 that a bot ranking
   candidates by offset likelihood saves no measurable work. The server
   evaluates a decoy only if all four of its beacons arrive, which happens by
   chance with probability 1/17^4, on about 1 page in 2,100. If the model then
   says the browser could not have read those heights, the challenge is locked.
5. **The pass.** A meta refresh fires after the load event, which waits for the
   beacon images, so the work is done before the browser moves on. `/continue`
   grants a signed pass cookie once all K planted candidates have been claimed.

ASYMMETRY.md records why flexbox and text shaping could not deny a bot a shortcut
and how the raster puzzle gets the bot's edge down to about 5 times.

## One model for every engine

Chromium, Firefox and Safari compute every pixel and every line position the
same way, and one integer model predicts all of them. Each place the engines
differed is neutralized in the page itself, the same way for every engine, except
one Firefox rule:

- **Displacement rounding.** WebKit computes `x + int(k + 0.5)`, which lands a
  negative offset k on k + 1. Map values are 128 to 159, so offsets are 1 to 63.
- **Displacement color.** WebKit passes a displacement's input through 8-bit
  linearRGB and back, which changes 73 values below 128 and none above. Every
  displaced image holds 128 to 255 only: the source does, and a fold
  `max(w, 255 - w)` after each matrix brings its output back into that range.
- **Tainted maps.** Firefox and WebKit treat a displacement map derived from the
  rendered element as tainted and skip the displacement, as the spec requires.
  The map is rebuilt inside the filter from `feFlood` primitives.
- **Matrix arithmetic.** Firefox uses 1/128 fixed point and Skia floats. Entries
  are halves and biases sit a quarter step from any rounding boundary.
- **Shape selection.** Engines turn `shape-image-threshold` into a byte
  differently (Blink truncates, Firefox floors, WebKit rounds), so the shape is
  built from alpha that is exactly 0 or 255: a discrete table marks selected red
  and green values, and a matrix sets alpha to their logical AND.
- **Edges.** Older Blink ignores the image's last column. The SVG clips everything
  but the interior, which also keeps the frame out of the shape.
- **Anchors.** WebKit does not evaluate container queries against the size of an
  anchor-positioned container, and Firefox does not re-lay out an anchor-sized box
  when its anchor moves. The readers use no anchors.
- **Device pixel ratio.** Firefox rasterizes the shape at device pixels. Its ratio
  is always 60/n for an integer n, so a Firefox-only rule per n zooms the puzzle by
  n/60, and the half-pixel ranges of the readout absorb the float error that
  zoom brings.

## Running

```
npm install
npm run serve            # http://localhost:8080
                         # add ?show to the URL to watch the puzzle render
                         # /?debug: no refresh; the server prints the browser's
                         # measurements next to the model's for every candidate
npm test                 # Chromium tests, client has JavaScript disabled
npm run validate         # compare the model with Chromium on 10 puzzles
```

Puzzles can be generated ahead of time. Each pool entry is about 300 bytes (nonce,
planted candidates and offsets); the page is rebuilt from it on
demand, each entry is served once, and the server generates puzzles itself when the
pool runs out. The pool is as sensitive as the secret: whoever holds it knows every
answer.

```
export POW_SECRET=$(node -e "console.log(crypto.randomBytes(32).toString('hex'))")
node tools/generate-pool.mjs 50000 pool.jsonl     # one worker per core
POW_POOL=pool.jsonl node src/server.js
```

The server needs only Node, and a C compiler for the native evaluator in
`src/raster/eval.c` (it falls back to JavaScript). The tests need Chromium for
Playwright.

Open the page with JavaScript disabled to try it. In show mode each tile is one
candidate: blue bars are the readout paragraphs wrapping around the float, black
dots trace the rest of the shape's edge, and a box turns green when a beacon fires.

## Parameters

Defaults live in `src/raster/puzzle.js` and can be overridden with the server's
`config` option.

| Name | Default | Meaning |
| --- | --- | --- |
| candidates | 41 | N, floats the client rasterizes |
| plantedCount | 1 | K, planted winners, all needed to pass |
| size | 512 | float size in px; work is size squared times rounds |
| rounds | 8 | filter rounds per candidate |
| paragraphs | 4 lists of line widths | readout paragraphs, 24 one-pixel lines each |
| period | 17 | modulus of the readout |
| selectPerBand | 1 | shape: per channel, values selected from each band of 16 in 128..255 |

## Measurements on the development container

| Measure | Value |
| --- | --- |
| client per candidate: Chromium 141, Firefox 157, WebKit 26 | 64, 53 and 63 ms |
| native bot per candidate, whole images (`experiments/bot-chain2.c`, `eval.c`) | 12 to 15 ms |
| native bot per candidate, one pixel at a time along its path (`experiments/bot-path.c`) | about 5 ms |
| server per puzzle, one core | about 15 ms per planted candidate plus 5 ms; decoys cost nothing |
| server per puzzle, 41 candidates, 1 planted, one core | about 25 ms |
| pool generation, 4 cores | about 7 ms per puzzle, 6 minutes per 50,000; about 460 bytes per entry |
| client per puzzle, 41 candidates: Chrome, Firefox, WebKit | about 2.8, 2.4 and 4 s |
| noscript client, time to pass | the client time plus a 1 s refresh delay |

At the defaults the client spends about 100 times what the server does. A bot that
follows each pixel's displacement path through the two small pattern tiles, scans
each row from the right and stops at the first shape pixel needs only about 21% of
the interior pixels and about 5 ms per candidate, an edge of about 10 to 13 times
over a browser (Chromium 69 ms, Firefox 52 to 65 ms per candidate on the same
machine). A bot that computes whole images, as the browser does, has an edge of
about 3.5 to 5 times. With
one planted candidate, a bot that does the work stops at the first match, after
21 of 41 evaluations on average, and a bot that skips the work and guesses
succeeds 1 time in 41. Every wrong guess locks the challenge, so rate-limit
challenges per client. More planted candidates make both much harder: with 4 of
24, a bot needs 20 of 24 evaluations and a guess succeeds 1 time in 10,626.

## Known limitations

- Exactness is tested in CI on every push and weekly: Playwright's Chromium and
  Chrome stable on Linux, Windows and macOS at device pixel ratios 1, 1.25 and
  2; stock Firefox on all three at 1, 1.25, 1.5 and 2; real Safari on macOS;
  Playwright's WebKit at 1, 1.25, 1.5 and 2. Locally, Firefox 157 also passes at
  0.8, 1.1 and 1.75.
- Needs size container queries (Chrome 105, Firefox 110, Safari 16) and
  `shape-outside` with SVG filters. Passes: Firefox 148, 151 and 157,
  Chromium 141, Safari 26 (Playwright WebKit). Firefox ESR 140 passes at device
  pixel ratios 1 and 2 but not 1.25, where its zoom does not line puzzle pixels
  up with device pixels. Firefox ESR 128 computes different shapes and fails at
  every ratio. Safari on iOS is untested. The height lists make each page about 4 KB larger gzipped
  than an arithmetic readout with container style queries, which Firefox only
  has from 151.
- Firefox and WebKit cache rasterized SVG images, so reloading the same puzzle is
  nearly free. Puzzles never repeat, so this does not help a client.
- Readout line boxes use `vertical-align: top` so their height never depends on
  font metrics, which Blink rounds differently per device scale factor.
- A bot can stop at its last planted hit, saving on average 1/(K+1) of the work.
- The server does not rate-limit challenges itself; put it behind a limiter.
- Hidden background tabs may not run layout. That case is untested.
- A bot that learns the distribution of real readings from 10,000 candidates and
  ranks the 41 candidates by offset likelihood needs 20.86 evaluations, against 21
  in random order and 20.85 with period 7. Larger periods leak more: 20.55 at 23,
  19.51 at 31 (`experiments/readout-leak.py`).
