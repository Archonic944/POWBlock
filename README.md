# csspow

Proof of work for clients with JavaScript disabled. The work is done by the
browser's layout engine, the result leaves the page as an image request, and the
server is Node.

## How it works

1. The server issues a page with a random nonce and N candidate subtrees. Each
   candidate is a chain of D nested flex rows.
2. Each step is a size container. It reads the previous step's output with `cqw`,
   computes its own width with `round()`, `mod()` and a secret per-depth constant,
   and runs a flex-shrink with min-width freezing. Its third flex item's width is
   the step output, read by the next step.
3. A tail element reduces the final output mod P into a registered `--w`. A
   container style query matches only when `--w` equals the server's target, and
   only then sets `background-image: var(--b)`, where `--b` is the candidate's
   beacon URL from its inline style.
4. The beacon request is the answer. The server re-renders just that one
   candidate in a warm headless Chromium and checks the readout.
5. The page carries a meta refresh. It fires after the load event, which waits
   for the beacon images, so all work is done before the browser moves on.
   `/continue` grants a signed pass cookie once K hits have verified.

All parameters derive from HMAC(secret, nonce), so nothing but a small
in-memory record per live challenge is stored.

## Running

```
npm install
npm run serve            # http://localhost:8080
npm test                 # Chromium tests, client has JavaScript disabled
npm run bench            # layout cost by candidates and depth
npm run bench:e2e        # time for a noscript client to pass
```

Requires a Chromium for Playwright. The tests use the same browser for the
client and the verifier.

## Parameters

| Name | Default | Meaning |
| --- | --- | --- |
| candidates | 600 | N, chains the client evaluates |
| depth | 24 | D, nested steps per chain |
| expectedHits | 13 | N / P, average hits per challenge |
| required | 8 | K, verified hits needed to pass |
| modulus | 2^20 | width state space, keeps chains from merging |
| expand | 13 | multiplier on the rounded previous output |

## Measurements on the development container

| Measure | Value |
| --- | --- |
| layout cost per step | about 65 µs |
| default challenge, time to pass | about 2.2 s, including a 1 s refresh delay |
| server verification per claim | about 8 ms |
| chains sharing a final state | under 5% |

## Known limitations

- Only Chromium has been tested. Other engines use different subpixel units, so
  they need their own verifier or a coarser rounding scheme.
- Beacons fire as soon as each candidate is laid out, so a bot driving a real
  browser can stop at its K-th hit. Requiring 8 hits from 13 expected keeps its
  saving to roughly a third of the work.
- Hit counts are Poisson. About 5% of challenges have fewer than K hits and are
  reissued.
- Hidden background tabs may not run layout. That case is untested.
