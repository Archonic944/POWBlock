# csspow

Proof of work for clients with JavaScript disabled. The work is done by the
browser's rendering engine, the answer leaves the page as an image request, and
the server is plain Node.

## The puzzle

The server hands the browser a page of N candidates. Each candidate is a float
whose `shape-outside` is a small SVG image, and the browser has to find out how
tall each of four short paragraphs becomes when its lines wrap around that float.

1. **The image.** The SVG draws a 512 by 512 pattern of one-pixel stripes. Its
   filter subtracts three more stripe patterns to make the source, and pushes the
   source's 448 by 448 interior through 8 rounds of SVG filters: a displacement map
   that moves each pixel by an amount read from a displacement field, a difference
   blend against the source, a color matrix and a fold. The interior is a torus:
   before each round it is tiled over the image, so a displacement that runs off
   the right or bottom edge comes back in on the left or top, and the displacement
   field is a permutation of the torus. The stripes keep the source from
   repeating, so no two pixels' paths see the same source values. Field and stripes
   derive from the server's secret and the nonce, so every candidate is unique and
   the output is chaotic.
2. **The digest.** Five more filter groups fold every interior pixel of the
   chain's result into one digest pixel, and every pixel is blended with the
   digest before the shape is selected. Every pixel the chain computes therefore
   decides every pixel of the shape, and the browser, which rasterizes the image
   to find the float's shape, runs all of it. A bot gets no shortcut, as the next
   section explains.
3. **The measurement.** A pixel is in the shape when its final red value is in
   one fixed set of 8 values and its green value in another, so about 0.4% of
   pixels are in for any candidate. Lines of a paragraph beside the float can only
   start on rows where the shape leaves enough free width, so the paragraph height
   depends on the rightmost selected pixel of every row. Four stacked paragraphs
   with different line widths give four heights.
4. **The answer.** Each paragraph closes a `position: relative` wrapper that also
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
5. **The trapdoor.** K of the N candidates are planted: the server ran the chain
   itself with an exact model of the browsers' arithmetic and chose their offsets
   so all four beacons fire. The other candidates carry uniformly random offsets,
   and the real readings are close enough to uniform mod 17 that a bot ranking
   candidates by offset likelihood saves no measurable work. The server
   evaluates a decoy only if all four of its beacons arrive, which happens by
   chance with probability 1/17^4, on about 1 page in 2,100. If the model then
   says the browser could not have read those heights, the challenge is locked.
6. **The pass.** A meta refresh fires after the load event, which waits for the
   beacon images, so the work is done before the browser moves on. `/continue`
   grants a signed pass cookie once all K planted candidates have been claimed.

ASYMMETRY.md records why flexbox and text shaping could not deny a bot a shortcut
and how the raster puzzle gets the bot's edge down to about 4 to 6 times.

## Why every pixel counts

Each pixel of the chain's result depends on one pixel per round, along its
displacement path, and the readout depends only on the rightmost selected pixel of
the rows the paragraphs reach. Without the digest, a bot computed just the pixels
it scanned from the right of those rows, each from its own path through the two
small pattern tiles, and skipped the rest.

The least work any exact bot can do follows from the model alone. Write P for the
pixels whose final values the readout needs and D for one displacement step. P
needs round 8 on P, round 7 on D(P), round 6 on D(D(P)), and so on, so a bot that
evaluates every (round, pixel) node it needs exactly once evaluates the sum over r
of |D^r(P)| nodes. `experiments/bot-path.c` counts it and checks the bot against
the evaluator; on 60 candidates per row:

| Design | interior pixels the readout needs | least node evaluations, as a share of the browser's |
| --- | --- | --- |
| no digest | 28 to 32% | 14 to 17% |
| digest only | 100% | 41 to 43% |
| digest on a torus with a permutation field | 100% | 100% |

A bot can also deduplicate. A node's value is a function of the source values along
its path, so two paths that see the same source values give the same node, and a
bot that numbers the distinct sequences computes each only once. On a source of
flat rectangles that left 21 to 28% of the nodes: neighbours, and pixels a field
cell apart, often saw identical sequences, and the output repeated exactly under a
shift of one pixel on 9 to 13% of pixels. With the stripes it leaves all but about
one node per candidate, and no shift, including shifts by the stripes' periods,
repeats more than about 0.001% of pixels, as for unrelated pixels.

The first row is the old puzzle: about a sixth of the browser's work was enough.
The digest makes P the whole interior, but positive offsets push every path right
and down, so the top left of the early rounds lies on no path, and independent
random rectangles let two pixels read the same pixel, so some pixels are read by
none. The torus removes the edges and the permutation removes the collisions, so
|D^r(P)| = |P| in every round and the least work is every blend, matrix and fold the
browser computes. Only the displacement covers more: the frame too, as WebKit
requires (below), which the next primitive discards.

The pieces, each needed for the bound:

- **Digest.** Inside one filter, Skia caches a result only for an identical requested
  rectangle (`SkImageFilter_Base::filterImage`), so a fold that read the chain at
  several offsets would recompute the chain for each. Each fold level is therefore
  its own filter on a nested group: an outer filter's `SourceGraphic` is the inner
  group's rendered result, computed once however often it is read. A level reads
  its input at up to 16 offsets (`feOffset`), combines the copies with difference
  blends, folds into 128..255 and writes the result into the frame with `feMerge`,
  so the interior passes through unchanged. The interior folds into the right frame
  strip, then into the bottom-right 64 by 64 corner, then 4 by 4 at a time to one
  pixel. Difference-only steps keep the digest close to uniform, about 6.7 of 7
  bits per channel; a step with a matrix shrinks values toward 128.
- **Broadcast.** The digest pixel is tiled over the image in three steps of 8 by 8
  copies. Firefox's `feTile` copies one tile at a time
  (`FilterNodeTileSoftware::Render`), so tiling a 1 by 1 source over 512 by 512
  pixels cost it 20 ms per candidate.
- **Torus.** Before each round an `feTile` copies the interior over the frame, so a
  read at p + o lands on (p + o) mod 448. The blend, matrix and fold are cropped to
  the interior. The displacement is not: WebKit fetches a displacement's input only
  inside the displacement's own region and reads anything outside it as transparent
  (`FEDisplacementMapSoftwareApplier::apply`), and the reads reach into the frame's
  wrapped copies. Cropping it broke every candidate in WebKit and Safari.
- **Permutation field.** The 32 by 32 field cell, which divides 448, cuts its rows
  into bands of even heights, rearranges them and rotates them by an odd amount,
  and does the same to each band's columns. Every shift is then odd, as the
  displacement scale of 510 requires, and p -> p + o(p) is a bijection of the torus.
- **Stripes.** Two column patterns of periods 23 and 21 and two row patterns of
  periods 25 and 19, one pixel per stripe with a random color. The products 483 and
  475 exceed 448, so no two columns or rows of the torus carry the same stripes.
  The source is the first pattern, 224..255 per channel, minus the other three,
  0..31 each, so every channel depends on all four periods and stays in 131..255.
  A channel that depended on only some of them would repeat exactly under shifts
  by their multiples. The SVG draws only the first pattern; the filter builds the
  other three from floods, as it builds the map, and subtracts them with
  difference blends. WebKit draws the `SourceGraphic` into a linear-light buffer
  (`LegacyRenderSVGResourceFilter::applyResource`), so layers composited there add
  in linear light: a version that added the stripes with plus-lighter matched in
  Chromium and Firefox and failed every candidate in WebKit and Safari.

A digest has about 20 bits, so a bot that guessed it instead of computing it would
first need a guess that the offsets confirm; with about one candidate value in a
million, guessing costs far more than computing.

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
  The torus's tiles copy those values unchanged.
- **Tainted maps.** Firefox and WebKit treat a displacement map derived from the
  rendered element as tainted and skip the displacement, as the spec requires.
  The map is rebuilt inside the filter from `feFlood` primitives.
- **Matrix arithmetic.** Firefox uses 1/128 fixed point and Skia floats. Entries
  are halves and biases sit a quarter step from any rounding boundary. A matrix's
  three rows are distinct: with equal red and green rows in the selecting matrix,
  red always equals green, and a pixel is selected only when one value is in both
  sets. With probability (15/16)^8 none is, so about one secret in ten selected no
  pixel at all, every candidate read the same heights, and the planted candidate
  showed in its offsets.
- **Digest arithmetic.** Difference blends are exact on opaque pixels of any value:
  Skia computes s + d - 2 min(s, d) for opaque inputs, and Firefox passes difference
  to Skia. Offsets, tiles and merges copy pixels.
- **Shape selection.** Engines turn `shape-image-threshold` into a byte
  differently (Blink truncates, Firefox floors, WebKit rounds), so the shape is
  built from alpha that is exactly 0 or 255: a discrete table marks selected red
  and green values, and a matrix sets alpha to their logical AND.
- **Edges.** Older Blink ignores the image's last column. The SVG clips everything
  but the interior, which also keeps the frame, where the torus's copies and the
  digest's work live, out of the shape.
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

Pools record offsets the model computed, so a pool made before a change to the
chain, such as the digest, must be generated again.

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
| size | 512 | float size in px |
| frame | 64 | frame width; size - frame, the torus, must be a multiple of 64 |
| rounds | 8 | filter rounds per candidate; work is (size - frame) squared times rounds |
| paragraphs | 4 lists of line widths | readout paragraphs, 24 one-pixel lines each |
| period | 17 | modulus of the readout |
| selectPerBand | 1 | shape: per channel, values selected from each band of 16 in 128..255 |

## Measurements on the development container

| Measure | Value |
| --- | --- |
| client per candidate: Chromium 141, Firefox 157 | about 105 and 68 ms |
| native bot per candidate, the whole torus (`eval.c`), the least work possible | about 17 ms |
| native bot per candidate, one path per interior pixel (`experiments/bot-path.c`) | about 30 ms |
| server per puzzle, one core | about 17 ms per planted candidate plus 20 ms; decoys cost nothing |
| server per puzzle, 41 candidates, 1 planted, one core | about 36 ms |
| client per puzzle, 41 candidates: Chromium, Firefox | about 4.3 and 2.8 s |
| page, 41 candidates: raw, gzip, brotli | 1.9 MB, 151 KB, 49 KB |
| noscript client, time to pass | the client time plus a 1 s refresh delay |

At the defaults the client spends about 100 times what the server does. The
cheapest exact bot computes every node the browser computes, about 17 ms per
candidate, an edge of about 6 times over Chromium and 4 over Firefox. Before the
digest, a bot that scanned the reached rows from the right along each pixel's path
needed about 7 ms, and one that also evaluated each needed node once would have
needed about a sixth of the browser's work. In Chromium the digest's last two
levels and the mix cost about 20 ms per candidate; the displacement over the whole
image, which WebKit needs, and the source's floods and blends add more. With
one planted candidate, a bot that does the work stops at the first match, after
21 of 41 evaluations on average, and a bot that skips the work and guesses
succeeds 1 time in 41. Every wrong guess locks the challenge, so rate-limit
challenges per client. More planted candidates make both much harder: with 4 of
24, a bot needs 20 of 24 evaluations and a guess succeeds 1 time in 10,626.

## Known limitations

- Exactness is tested in CI on every push and weekly: Playwright's Chromium and
  Chrome stable on Linux, Windows and macOS at device pixel ratios 1, 1.25 and
  2; stock Firefox on all three at 1, 1.25, 1.5 and 2; real Safari on macOS;
  Playwright's WebKit at 1, 1.25, 1.5 and 2. The digest and the torus were checked
  locally in Chromium 141 and Firefox 157 (every stage at 128 px, every height and
  beacon at full size, Firefox at 1, 1.25, 1.5 and 2); WebKit and Safari rely on
  CI.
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
  ranks the 41 candidates by offset likelihood needs 21.12 to 21.32 evaluations,
  against 21 in random order, and 20.84 to 20.99 at period 31
  (`experiments/readout-leak.py`). The line widths were narrowed with the stripes:
  with the old widths the last paragraph ended near the float's bottom, where every
  line fits, its readings bunched mod 17, and a bot needed only 20.3.
- Each candidate's SVG carries the same 13 KB of digest filters. They come first in
  the SVG and the data URL is percent-encoded, so gzip finds most repeats and
  brotli, which browsers offer over HTTPS, all of them.
- Some older probes in `experiments/` rebuild the chain as it was before the
  digest and say so; `experiments/stage-probe.mjs` covers the current one.
