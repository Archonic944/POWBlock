# POWBOX
-- to do: verify readme changes (convo in zed)
-- verify safari fix
-- change readme based on safari fix


A browser proof of work (POW) through SVG filter math! **No JavaScript is required for the client.** Passes automatically on Firefox (126+), Chromium (105+), and WebKit (16+), with no interaction from the user required.

Tested with default parameters, on the Apple M3 chip:

| Browser / engine | Tested version | Average completion time |
| --- | --- | --- |
| Chromium | 155.0.8059.84 | 4.69 seconds |
| Firefox | 148.0 | 4.57 seconds |
| WebKit (Playwright, not Safari) | 26.0 | 11.16 seconds |
| Safari | 26.6.2 | 11.09 seconds |

Each average covers three challenges in a real browser window at device pixel ratio 1. JavaScript was disabled except in Safari's WebDriver session; the challenge page itself contains no scripts. Timing runs from navigation until the welcome page, including the continuation flow. In the WebKit runs, the winning beacon arrived after 2.53–4.63 seconds; in Safari, after 4.43–4.80 seconds. The full navigation took longer.

## Why a proof of work?

A proof of work is a small puzzle that gets sent to your browser. It requires a little bit of computation and is completed (usually automatically, via JavaScript) within a few seconds.

Their purpose is to guard against bots. While there is no reason that a bot cannot solve them, they make bot traffic more expensive, decreasing its throughput. With a proof of work, websites are more resistant to denial-of-service attacks.

## Why no JavaScript?

Enabling JavaScript in your browser carries security risks.

Almost all of us still have JavaScript in our browsers enabled. Still, some people don't, and some websites try to support them. No-JS captchas already exist for these kinds of sites, but to my knowledge, there hasn't been a no-JS automatic proof of work yet.

## The work

Work comes from filtering a large image (1024 x 1024) through multiple rounds of [SVG displacement filters](https://developer.mozilla.org/en-US/docs/Web/SVG/Reference/Element/feDisplacementMap).
A displacement filter uses another image (called the displacement map) as a key to move pixels.

The key thing about this filter is that it causes **computational work** to happen automatically when your browser renders an SVG. This is the basis for the entire JavaScript-free proof of work.

The client receives an SVG of size 1024x1024 that's essentially random, unpredictable noise. It also gets a smaller displacement map to use for the displacement filter.*

For each output pixel, the browser has to:
1. read the displacement map (a repeating pattern up to 32x32 pixels),
2. compute which input position to read using colors from the displacement map, and
3. copy that pixel into a new image.

This happens about a million times (1024x1024). Our maps are constructed so that the final result is a **permutation of the old image.** Since gajillions of permutations exist, this specific one is impossible to guess. The client has to *actually* do the work!*

That's just one round of the computation. Through more SVG filters (`feOffset`, `feBlend`, `feColorMatrix`, and `feComponentTransfer`), the displaced image is **split into sixteen tiles**, and corresponding pixels are combined. That leaves us with one tile, making the image 1/4 of its original width and height.

In other words, each time we run the displacement map, we shrink the image, again and again until it's just four pixels.

![Candidate diagram](artifacts/candidate-diagram/diagram.png)
*A diagram of the whole process.*

Rinse and repeat through more rounds of the same filters, and before you know it, we have a 4x4 image! The final round reduces the image from 4x4 to 1x4, instead of what you'd expect, 1x1. That's to facilitate the next step.

![A meme](artifacts/powmeme.jpg)
*Those four pixels are the result of all our browser's hard work...*


> \* Well, maybe not. The image isn't a fully random jumble of pixels, since that would be very expensive to send to the browser. Not great to send a 3MB image to each client during a DDoS attack (which is where a proof of work is useful). Instead, the image is semi-random, using repeating patterns of colored lines. In early experiments, it didn't seem like this generation method could be exploited, but you never know...

## The proof

Now that we have performed the displacement filters, how do we read the values back to the server? With JavaScript, it would be easy: you just write some code that sends a rasterized output to the server. Without JavaScript, we have to get creative.

First, we turn each color into `(R + G + B) mod 17` using `feComponentTransfer` and `feColorMatrix`. These "magic numbers" (which is what I will be calling them, since they aren't technically colors anymore) are what trigger calls to the server.

Then, using `feTile`, we turn our image into four 17-pixel-tall vertical strips, stacked on top of each other. Using `feBlend`, `feComponentTransfer`, and `feColorMatrix`, we poke one hole (a 1px tall horizontal transparent line) into each strip. Each hole's y-level corresponds to the magic number. So, if all of the magic numbers were 0, there would be a hole at the top of each strip.

> I know this is a little confusing because it looks like one long strip. But, it's four separate strips, I promise.

For the final readout, we create four HTML paragraph-like blocks. The goal is essentially to make the height of each of these paragraphs match the height of each strip. As in, if the magic number is 7, the height should be 7 (8 actually, since the line itself adds a pixel). That way, using CSS size queries, we can read the magic numbers out to the server.

To do this, we use the CSS [`shape-outside`](https://developer.mozilla.org/en-US/docs/Web/CSS/shape-outside) property on a float. It makes text flow around the opaque parts of the SVG. Each of the four paragraphs starts at the beginning of one of the strips, and continues until the hole. That's because of what we put in the paragraph: one 1-pixel-tall inline box. The browser keeps looking for a spot to put the text, until it finds the hole. The height of the paragraph gets extended until we reach the hole, making the height of the paragraph magic number + 1.

But that's not all! Now it's time to report the results. To do this, we let the browser choose a nice background image for the paragraph. This is called a beacon image because requesting it signals to the server that a reading matched its target.

The rules for a background image are simple: each paragraph has a unique background image to be fetched if its height `mod 17` matches a target (0–16) sent by the server. We can do this with [CSS size queries](https://developer.mozilla.org/en-US/docs/Web/CSS/CSS_containment/Container_queries). We only fetch the background image if the paragraph's height `mod 17` matches its target, and that background image is tied to a specific puzzle and one of its four readings.

Once all four images have been requested, the client has officially claimed that puzzle as a hit. And thus, we can check the client's solution to the puzzle.

## Asymmetry

Let's say your no-JS-friendly site is getting hit with some sort of DDoS attack. There's tens of thousands of requests coming at you every second.

Luckily, you have POWBOX in place. These bots would have to spend a ton of time solving SVG puzzles, reducing their throughput, and reducing how many other attacks they can juggle at once. Unless *they don't do the puzzles, and report false answers instead.*

And because you need to check if the answer is correct, *YOU* have to do the puzzle.

Now it's you stuck with all the work, and you just made the attack worse. We need **asymmetry**: less work is done per puzzle by the server than the client. With a traditional hash-based proof of work, asymmetry is easy to achieve. The server only calculates one hash while the client has to try thousands.

We will likely never achieve that level of cryptographic asymmetry in CSS, but we can get close through **decoys**.

There's a few steps involved in this:

### 1. Send a lot more puzzles

The idea is to make the server have to do less work than the client.
To make this happen, we send many different puzzles, some of which are "decoys" that don't matter and are *not*
solved by the server. Not knowing which is which, the browser solves every puzzle, like a total sucker, preventing the server from being drowned with the same amount of computation as the client. Generating the puzzles is trivial compared to solving them.

### 2. Make sure decoys don't trigger a hit


Recall from the previous section that each reading either matches its target height, requesting its beacon image, or doesn't. A candidate "hits" only when all four readings match. With the default configuration, only the planted candidate should hit. If the client claims it, we let them through. If they claim a decoy, we block them; otherwise, they could just claim every candidate.

That leaves a problem: with a randomly generated target, there is about a 1/17 chance that a reading naturally hits. To narrow these odds, we have four paragraph readings in each puzzle (one for each of the four colored pixels from the earlier section), making the odds $\frac{1}{17^4}$. There is still a very small chance that a decoy will hit, resulting in a false block from the site: about 0.048% per challenge with 40 decoys.

### 3. Rig one puzzle to be correct

Under that model, there is a 0.0012% chance that **each** puzzle hits by chance. Since the server needs to let the client through, and there's no readout for incorrect puzzles, we need at least one puzzle to be correct. Therefore, we can rig one puzzle during generation to be correct: solve it, and set each target to its calculated paragraph height `mod 17`. Preliminary observation has not shown a quickly observable difference in a "rigged" puzzle (which would defeat our decoy solution).

## Disadvantages over a traditional proof of work


- **Extremely dependent on browser rendering:** The puzzle's result is entirely dependent on how a browser decides to render the SVG. The puzzle is designed to give the same answer across different browsers. However, an update to a browser's rendering pipeline could cause a difference of a few pixels, requiring POWBOX to be updated. It's possible that POWBOX will stop working if it is not updated for a few years.
- **Potential for guessing:** Under a standard cryptographic proof of work, bots will never guess the correct answer without doing the work. However, with POWBOX's default configuration, bots can just guess one out of the 41 puzzles, and there is a 1 in 41 chance that a bot slips through. So, the demo blocks the client identity and IP for an hour after even one complete decoy report. That includes accidental hits, and can affect other users sharing the IP.
- **Doesn't work in Tor Safest:** I originally wanted to make a proof of work that worked in Tor's Safest configuration, the gold standard for secure browsing. The configuration disables JavaScript, but what I didn't realize is it also disables SVG rendering. Oh well. On the bright side, Tor has its own no-JS cryptographic proof of work for onion services [built into the protocol](https://spec.torproject.org/hspow-spec/). Security conscious users might choose to not render SVGs anyway, so a more broadly compatible POW is still an avenue for future research.



---

to delete ... 
## The computation

Each candidate starts with a 1024 × 1024 image. Every round does the same thing:

1. **Displace.** Wrap the current image at its edges and apply an SVG displacement
   map. The map is a permutation: every input pixel is read exactly once.
2. **Combine.** Divide the displaced image into sixteen tiles. Combine corresponding
   pixels from those tiles, using a difference blend, a fixed color matrix, and a
   component-transfer fold after each additional input.
3. **Shrink.** The combined tile is the next round's input, with one quarter of the
   width and height.

The working sizes are **1024 → 256 → 64 → 16 → 4**. At the last round, the same
operation runs at four vertically translated positions, producing four colors.
Each position reads all sixteen remaining pixels. There is no separate digest
pass, broadcast, or blend back into the original image.

The source consists of four colored stripe patterns: two column patterns with
periods 37 and 31, and two row patterns with periods 41 and 29. Their combined
periods exceed the working image. The first pattern has channel values 224–255;
subtracting the other three, each 0–31, keeps the source in 131–255.

The operation that combines two RGB pixels `a` and `b` is:

```
d = abs(a - b)
v = clamp(M * d + 64, 0, 255)
result = max(v, 255 - v)

M = [ 1  1 -1 ]
    [ 1 -1  1 ]
    [-1  1  1 ]
```

Every step uses integer bytes. The SVG uses a bias of `64.25/255` so different
engine implementations round to those same integers. The fold keeps the next
displacement's input in 128–255. The sixteen tile indices follow `(5*k) mod 16`,
which visits every tile and starts with two tiles in different rows and columns.

## Why the whole image is needed

Every round partitions a permutation of its input into complete, disjoint groups.
Every group produces one pixel for the next round. No working pixel is discarded,
and every intermediate combine contributes to that group's result. Each of the
four final colors uses all sixteen pixels of the last image, so each answer
depends on the entire shared computation leading to those pixels.

At the default size, all four answers use **1,048,620 color combines**. A solver
following the computation cannot save work by inspecting only the right edge of
some rows or only a few final pixels. Source stripes also avoid the repeated flat
regions that previously allowed identical input sequences to be reused.

This is a dependency argument, not a cryptographic lower bound. Native code can
still implement the operations more efficiently than a browser. The tests check
the permutation and complete coverage; `experiments/computation-stats.mjs` checks
output frequencies and repeated first input pairs on reproducible samples.

## The readout

Each final color becomes `(R + G + B) mod 17`. The SVG draws four narrow strips,
each seventeen pixels tall, with one transparent row at its computed value.

One full-width, one-pixel line fits through each gap. Its containing paragraph is
therefore 1–17 pixels tall. An absolutely positioned size container follows that
height, and one of seventeen shared container-query rules requests the matching
beacon image. Four fixed-height sections keep the readings independent.

Before the SVG loads, its float is a solid square. Every line lands below that
square, outside the accepted height range. No extra loading probe is needed.

The server still supplies planted candidates and decoys, requires all four
beacons for a claim, and grants a pass after all planted candidates are claimed.
The candidate count, planted count, beacon protocol, lockout, and continuation
flow are unchanged.

After a pass, the success page keeps the completed candidates for the lifetime of
the pass (one hour by default). Click a candidate to open its stage and gap diagram,
computed heights, target heights, and comparison result. Decoys are faded and
labeled. This review also works with JavaScript disabled; the displayed values are
recomputed by the evaluator. Completed puzzles are held in memory and disappear
when the server restarts.

## Exactness across engines

- Displacements are positive odd integers, `2*v - 255`, with map channels 128–159.
  This avoids differences in rounding negative offsets.
- The map is built from floods, merges, and tiles. Using the rendered source as
  the displacement map would make it tainted in Firefox and WebKit.
- Each field cell divides its working image. Equal even-sized row and column
  bands are shuffled and rotated by odd amounts, preserving a permutation.
- A 64-pixel wrap margin covers the displacement reads. The displacement primitive
  includes that margin because WebKit restricts input reads to its own region.
- Only colors in 128–255 enter a displacement; WebKit's conversion through 8-bit
  linearRGB preserves those values. The other stripe patterns are subtracted in
  the filter, avoiding differences in source compositing.
- The matrix has integer coefficients and quarter-step biases; the fold table
  also avoids rounding boundaries. The final shape's alpha is exactly 0 or 255.
- Each round is a filter on a nested group. Its input is the preceding group's
  rendered image, so reading sixteen tiles does not rerun earlier rounds.
- Firefox rasterizes shapes at device pixels. Firefox-only zoom rules align the
  puzzle to that grid; half-pixel query ranges absorb layout rounding. The readout
  uses size container queries and ordinary absolute positioning, with no anchors
  or style queries.

## Running

```
npm install
npm run serve          # http://localhost:8080
                       # Shows the four readings per candidate; /?show=0 hides them
                       # /?debug disables refresh and logs measured/model heights
npm test               # Chromium, including clients with JavaScript disabled
npm run validate       # pixel and height comparisons on ten puzzles

node experiments/stage-probe.mjs chromium firefox webkit
node experiments/readout-probe.mjs chromium webkit
node experiments/engine-validate.mjs webkit 1 1.25 1.5 2
node experiments/computation-stats.mjs 5000 --pairs
```

The server needs Node and a C compiler for `src/raster/eval.c`; it falls back to
the JavaScript model without a compiler. Browser checks use Playwright. Set
`CHROME_PATH` to use an installed Chromium binary, or `CHROME_CHANNEL=chrome` for
Google Chrome. The engine probes also support `ff:<path>` for stock Firefox.

Defaults are in `src/raster/puzzle.js`:

| Parameter | Default | Meaning |
| --- | --- | --- |
| candidates | 41 | Images the browser computes |
| plantedCount | 1 | Planted candidates required to pass |
| size | 1088 | SVG side, including the wrap margin |
| frame | 64 | Wrap margin |
| period | 17 | Possible values of each of the four readings |

`size - frame` must be a power of four from 4 to 4096. The image must also have
room for the four readout sections. There are no separate round-count, selection-density,
paragraph-width, or line-count parameters.

Puzzles may be generated ahead of time:

```
export POW_SECRET=$(node -e "console.log(crypto.randomBytes(32).toString('hex'))")
node tools/generate-pool.mjs 50000 pool.jsonl
POW_POOL=pool.jsonl node src/server.js
```

Pool entries contain the answers and must be protected like the secret. **Generate
new pools after this computation change**; earlier entries contain different answers.

## Validation and measurements

The tests compare the native and JavaScript models, prove complete dependency
coverage for a small image, compare every intermediate SVG stage, exercise every
possible readout channel byte and gap position, and run the no-JavaScript flow.
CI additionally checks Chrome, Firefox, WebKit, and Safari across platforms.

Local validation passed in Chromium 152, Firefox 148, and WebKit 26 on macOS:
every intermediate pixel, final gap, and measured answer matched the evaluator.
The no-JavaScript flow also passed at device pixel ratios 1, 1.25, and 2 in all
three engines, plus 1.5 in Firefox and WebKit. Three default Chromium challenges
took 3.46–3.53 seconds each, including the continuation flow.

A local sample of 5,000 default-size candidates took about **11.9 ms per candidate**
in the native evaluator. The four output distributions were consistent with
uniformity in that sample; the joint chi-square statistic was 83,432 for 83,520
degrees of freedom. All 65,536 first input pairs were distinct in the candidate
checked by `--pairs`. These are measurements of the current construction, not the
older full-size chain.

`ASYMMETRY.md` records the earlier designs and their measurements. Older experiments
that rebuild those designs are historical; the stage probe, engine validation,
computation statistics, and tests above cover the current implementation.

Firefox and WebKit can cache an identical SVG, so candidates must remain fresh.
Background-tab behavior and Safari on iOS have not been validated. Challenge rate
limiting remains the responsibility of the deployment.
