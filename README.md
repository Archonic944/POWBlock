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
   the source, and a color matrix. Source and matrices derive from the server's
   secret and the nonce, so every candidate is unique and the output is chaotic.
   Blink rasterizes the image with Skia to find the float's shape, so the browser
   must run the whole chain.
2. **The measurement.** The shape's alpha is thresholded. Lines of a paragraph
   beside the float can only start on rows where the shape leaves enough free
   width, so the paragraph height depends on the rightmost opaque pixel of every
   row. Four stacked paragraphs with different line widths give four heights.
3. **The answer.** An absolutely positioned sibling takes each paragraph's height
   through `anchor-size()`, a child reads it with `cqh`, CSS adds a per-candidate
   offset and reduces mod 17, and a container style query matches only on 0.
   The match sets `background-image` to `/pow/<nonce>/<n>-<j>.gif`. That request
   is the answer; the browser does not know it answered anything.
4. **The trapdoor.** K of the N candidates are planted: the server ran the chain
   itself with an exact model of Skia's arithmetic and chose their offsets so all
   four beacons fire. The other candidates carry offsets drawn from the heights of
   other real candidates, so they look identical, and the server never evaluates
   them beyond a cheap threshold calibration. A beacon from an unplanted
   candidate that the model says is wrong locks the challenge.
5. **The pass.** A meta refresh fires after the load event, which waits for the
   beacon images, so the work is done before the browser moves on. `/continue`
   grants a signed pass cookie once all K planted candidates have been claimed.

ASYMMETRY.md records why flexbox and text shaping could not deny a bot a shortcut
and how the raster puzzle gets the bot's edge down to about 5 times.

## Running

```
npm install
npm run serve            # http://localhost:8080
                         # add ?show to the URL to watch the puzzle render
npm test                 # Chromium tests, client has JavaScript disabled
npm run validate         # compare the model with Chromium on 10 puzzles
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
| candidates | 24 | N, floats the client rasterizes |
| plantedCount | 4 | K, planted winners, all needed to pass |
| size | 512 | float size in px; work is size squared times rounds |
| rounds | 8 | filter rounds per candidate |
| paragraphs | 4 lists of line widths | readout paragraphs, 24 one-pixel lines each |
| period | 17 | modulus of the readout; must not divide the size |
| tailMass | 0.003 | share of pixels above the per-candidate threshold |

## Measurements on the development container

| Measure | Value |
| --- | --- |
| Chromium raster per candidate | about 60 ms |
| native model per candidate, loop only | 11 to 13 ms |
| native model per candidate, as the server runs it | about 35 ms, mostly process spawn |
| server per decoy (threshold calibration) | about 8 ms |
| server per puzzle, 24 candidates, 4 planted | about 0.3 s |
| client per puzzle, 24 candidates | about 1.3 s |
| noscript client, time to pass | about 3 s, including a 1 s refresh delay |

At the defaults the client spends about 4.5 times what the server does. A bot
that skips the work and guesses which candidates are planted succeeds 1 time in
10,626, and every wrong guess locks the challenge, so rate-limit challenges per
client. A bot that does the work can stop once it has found all 4 plants, which
takes 20 of 24 evaluations on average.

## Known limitations

- Exactness is tested in CI on Linux, Windows and macOS, with Playwright's Chromium 141
  and the installed Chrome stable, at device pixel ratios 1,
  1.25 and 2. The workflow reruns weekly to catch new Chrome releases. Rerun
  `npm run validate` on new releases. Firefox and Safari are not supported.
- Needs anchor positioning (Chrome 125 and later).
- Readout line boxes use `vertical-align: top` so their height never depends on
  font metrics, which Blink rounds differently per device scale factor.
- A bot can stop at its last planted hit, saving on average 1/(K+1) of the work.
- The server does not rate-limit challenges itself; put it behind a limiter.
- Hidden background tabs may not run layout. That case is untested.
- The first puzzles after a server starts draw decoy offsets from a pool seeded
  with 32 reference candidates; the pool grows with every evaluation.
