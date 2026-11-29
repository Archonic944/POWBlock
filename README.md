# POWBlock

A browser proof of work (POW) through SVG filter math! **No JavaScript is required for the client.** Passes automatically on Firefox (126+), Chromium (105+), and WebKit (16+), with no interaction from the user required.

Times on my machine (Apple M3):

| Browser / engine | Tested version | Average completion time |
| --- | --- | --- |
| Chromium | 157.0.8103.78 | 2.84 seconds |
| Firefox | 148.0 | 3.23 seconds |
| Safari | 26.6.2 | 4.66 seconds |

Each reported average covers three challenges at device pixel ratio 1 (2 in Safari). JavaScript was disabled except in Safari's WebDriver session; the challenge page itself contains no scripts. Timing runs from navigation until the server accepts the solution.

## Why a proof of work?

A proof of work is a small puzzle that gets sent to your browser. It requires a little bit of computation and is completed (usually automatically, via JavaScript) within a few seconds.

Their purpose is to guard against bots. While there is no reason that a bot cannot solve them, they make a bot swarm's traffic more expensive, decreasing their throughput. With a proof of work, websites are more resistant to denial-of-service attacks.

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

This happens about a million times (1024x1024), and in just one round of the computation. Through more SVG filters (`feOffset`, `feBlend`, `feColorMatrix`, and `feComponentTransfer`), the displaced image is **split into sixteen tiles**, and corresponding pixels are combined. That leaves us with one tile, making the image 1/4 of its original width and height.

In other words, each time we run the displacement map, we shrink the image, again and again until it's just four pixels.

![Candidate diagram](artifacts/candidate-diagram/diagram.png)
*A diagram of the whole process.*

Rinse and repeat through more rounds of the same filters, and before you know it, we have a 4x4 image! The final round reduces the image from 4x4 to 1x4, instead of what you'd expect, 1x1. That's to facilitate the next step.

> \* Well, maybe not. The image isn't a fully random jumble of pixels, since that would be very expensive to send to the browser. Not great to send a 3MB image to each client during a DDoS attack (which is where a proof of work is useful). Instead, the image is semi-random, using repeating patterns of colored lines. In early experiments, it didn't seem like this generation method could be exploited, but you never know...

## The proof

Now that we have performed the displacement filters, how do we read the values back to the server? With JavaScript, it would be easy: you just write some code that sends a rasterized output to the server. Without JavaScript, we have to get creative.

First, we turn each color into `(R + G + B) mod 17` using `feComponentTransfer` and `feColorMatrix`. These "magic numbers" (which is what I will be calling them, since they aren't technically colors anymore) are what trigger calls to the server.

Then, using `feTile`, we turn our image into four 17-pixel-tall vertical strips, stacked on top of each other. Using `feBlend`, `feComponentTransfer`, and `feColorMatrix`, we poke one hole (a 1px tall horizontal transparent line) into each strip. **Each hole's y-level corresponds to the magic number.** So, if all of the magic numbers were 0, there would be a hole at the top of each strip.

> I know this is a little confusing because it looks like one long strip. But, it's four separate strips, I promise.

For the final readout, we create four HTML paragraph-like blocks. The goal is essentially to make the height of each of these paragraphs match the height of each strip. As in, if the magic number is 7, the height should be 7 (8 actually, since the line itself adds a pixel). That way, using CSS size queries, we can read the magic numbers out to the server.

To do this, we use the CSS [`shape-outside`](https://developer.mozilla.org/en-US/docs/Web/CSS/shape-outside) property on a float. It makes text flow around the opaque parts of the SVG. Each of the four paragraphs starts at the beginning of one of the strips, and continues until the hole. That's because of what we put in the paragraph: one 1-pixel-tall inline box. The browser keeps looking for a spot to put the text, until it finds the hole. The height of the paragraph gets extended until we reach the hole, making the height of the paragraph magic number + 1.

But that's not all! Now it's time to report the results. To do this, we let the browser choose a nice background image for the paragraph. This is called a beacon image.

The rules for a background image are simple: each paragraph has a unique background image to be fetched if its height `mod 17` matches a target (0–16) sent by the server. We can do this with [CSS size queries](https://developer.mozilla.org/en-US/docs/Web/CSS/CSS_containment/Container_queries). We only fetch the background image if the paragraph's height `mod 17` matches its target, and that background image is tied to a specific puzzle and one of its four readings.

If all four images have been requested, the client has officially claimed that puzzle as a "hit". There is guaranteed to be one puzzle that "hits" per batch (with default settings), so the client's response is essentially choosing which puzzle out of, say, 42, matched its targets. And thus, we can check the client's solution to the puzzle.

## Asymmetry

Let's say your no-JS-friendly site is getting hit with some sort of DDoS attack. There's tens of thousands of requests coming at you every second.

Luckily, you have powblock in place. These bots would have to spend a ton of time solving SVG puzzles, reducing their throughput, and reducing how many other attacks they can juggle at once. Unless *they don't do the puzzles, and report false answers instead.*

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

## Continuing to the next page

The page must go to the next step automatically when all puzzles are complete. To do this, it uses a meta refresh and two images.

- **The hold image (`wait.gif`):** The page loads this image at the start. The server does not send the image until the puzzles are complete.
- **The sensor image (`done.gif`):** When all tiles have the "complete" height, meaning they are fully rendered, a CSS size query requests `done.gif`. The server then sends `wait.gif`. The page finishes loading, and the refresh starts.

Each page load gets a random 8-character token, to prevent issues with browser caching.

## Disadvantages over a traditional proof of work


- **Extremely dependent on browser rendering:** The puzzle's result is entirely dependent on how a browser decides to render the SVG. The puzzle is designed to give the same answer across different browsers. However, an update to a browser's rendering pipeline could cause a difference of a few pixels, requiring powblock to be updated. It's possible that powblock will stop working if it is not updated for a few years.
- **Potential for guessing:** Under a standard cryptographic proof of work, bots will never guess the correct answer without doing the work. However, with powblock's default configuration, bots can just declare one out of the 41 puzzles as the hit, and there is a 1 in 41 chance that a bot slips through. So, the demo blocks the IP address for an hour after even one complete decoy report. That includes accidental hits, and can affect other users sharing the IP.
- **Doesn't work in Tor Safest:** I originally wanted to make a proof of work that worked in Tor's Safest configuration, the gold standard for secure browsing. The configuration disables JavaScript, but what I didn't realize is it also disables SVG rendering. Oh well. On the bright side, Tor has its own no-JS cryptographic proof of work for onion services [built into the protocol](https://spec.torproject.org/hspow-spec/). Security conscious users might choose to not render SVGs anyway, so a more broadly compatible POW is still an avenue for future research.
- **Weak against a GPU:** The puzzle is very parallelizable. A good GPU takes just a millisecond or two to solve one puzzle.

## Pooling

Solving a challenge's planted puzzle takes around 20ms on my machine (native C implementation), which is the only expensive part of making a challenge. The demo server solves puzzles ahead of time: a pool of 1 million answers, 12 bytes each.

Every challenge has the same HTML, CSS, and SVG text except for about 36,000 numbers per file. Each file is compressed once into a brotli "recipe" (`src/pow/brotli.js`) with the numbers left as placeholders. Serving a challenge writes its numbers into directly into the compressed template's bit stream. This lets us do most of the compression work up front, so we don't have to Brotli compress megabytes of text ever time we serve a puzzle.

Which puzzle a visitor gets is decided in `src/gate/`, separately from the proof of work in `src/pow/`:

- A visitor (an IP address) keeps one puzzle for two minutes. Reloading doesn't change it, because the puzzle is picked by a keyed hash of the IP address, the window's start time, and a reroll number.
- A failed attempt gets a different puzzle, up to three times per window.
- A pool puzzle is retired when someone solves it, not when it is served. One solve buys exactly one pass, so collecting puzzles and solving them ahead of time doesn't make passes cheaper.
- A pass is tied to the IP address that earned it and lasts an hour.

The current demo is adapted to run on Cloudflare. It uses a Worker to serve the pages, stores the pool of 1 million answers in R2, and the gate state is stored in a Durable Object.

## Important files

| File | Purpose |
| --- | --- |
| `src/server.js` | HTTP server that connects the proof of work and the gate (`npm run serve`) |
| `src/worker.js` | The same for Cloudflare Workers (`npm run worker:dev`; setup steps in `wrangler.jsonc`) |
| `src/gate/durable.js` | The gate as a Durable Object, with its state in SQLite |
| `src/pow/index.js` | Proof-of-work entry point |
| `src/pow/puzzle.js` | Derives + renders a puzzle based on a nonce |
| `src/pow/model.js` | Integer model of the shrinking displacement computation |
| `src/pow/eval.c` / `src/pow/native.js` | Native C version of the model, used to solve puzzles quickly |
| `src/pow/template.js` | Builds challenge pages by filling fixed-width values into a compiled template |
| `src/pow/brotli.js` | Minimal brotli encoder that compresses each template once into a reusable "recipe" (to prevent repeated compression work) |
| `src/pow/results.js` | The results page shown after a pass |
| `src/gate/index.js` | Assigns puzzles to visitors and handles rerolls, passes, and blocks |
| `src/gate/pool.js` | Pool of puzzles solved ahead of time |
| `tools/generate-pool.mjs` | Fills a pool file with solved puzzle answers |
| `tools/build-templates.mjs` | Prebuilds the brotli templates the Worker ships with |
| `test/raster.test.js` | Main test suite |
| `test/worker-smoke.mjs` | End-to-end check of the Worker under `wrangler dev` |
| `test/raster-validate.js` | Validates actual SVG rendering in Chromium vs. expected output |
| `.github/workflows/` | CI: Chromium, Chrome, Firefox, WebKit, and Safari checks |
| `ASYMMETRY.md` | Notes and measurements from earlier designs |
| `experiments/` | One-off experiments |
