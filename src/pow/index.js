// THE PROOF OF WORK. Everything about one puzzle: deriving it from a nonce, building
// its page and image, and judging the beacons a browser sends back. It holds no
// state about visitors and makes no decisions about them; that is src/gate/.
//
//   const pow = createPow({ secret, config });
//   const answer = pow.solve(nonce);              // the costly step: evaluates the planted candidates
//   const c = pow.challenge(nonce, answer);       // fast with a saved answer, solves without one
//   pow.page(c), pow.image(c)                     // the challenge page and its shared SVG, as a Document
//   c.report(n, part)                             // 'pending' | 'hit' | 'decoy' | 'ignored'
//   c.solved                                      // every planted candidate fully reported
import { deriveParams, answerBytes, renderPage, challengeSvg, challengePageOptions, challengePageValues, imageValues, candidateSvg, readings, READOUT_PARTS } from './puzzle.js';
import { compileTemplate, fillTemplate, fillCompressed } from './template.js';
import { renderResults, STAGE_BOX } from './results.js';
import { stageSizes } from './model.js';

export { READOUT_PARTS };

// A filled template: brotli bytes, or text for clients without brotli.
const document = (template, values) => ({ brotli: () => fillCompressed(template, values), text: () => fillTemplate(template, values) });

// One attempt at one puzzle: the beacons received so far. A candidate counts once all
// of its readout parts have reported. A complete report of a decoy means the client
// claimed a result it did not compute.
export class Challenge {
  constructor(params) {
    this.params = params;
    this.nonce = params.nonce;
    this.planted = new Set(params.planted);
    this.parts = new Map();
    this.seen = new Set();
    this.hits = new Set();
    this.failed = false;
  }
  report(n, part) {
    if (this.failed || this.seen.has(n) || !(n >= 1 && n <= this.params.candidates) || !(part >= 0 && part < READOUT_PARTS)) return 'ignored';
    const got = this.parts.get(n) ?? new Set();
    got.add(part); this.parts.set(n, got);
    if (got.size < READOUT_PARTS) return 'pending';
    this.seen.add(n);
    if (this.planted.has(n)) { this.hits.add(n); return 'hit'; }
    this.failed = true;
    return 'decoy';
  }
  get solved() { return !this.failed && this.hits.size === this.planted.size; }
}

export function createPow({ secret, config = {} }) {
  const templates = new Map();
  const template = (key, render, values) => {
    if (!templates.has(key)) templates.set(key, compileTemplate(render, values, config));
    return templates.get(key);
  };
  return {
    solve: nonce => answerBytes(deriveParams(secret, nonce, config)),
    challenge: (nonce, answer = null) => new Challenge(deriveParams(secret, nonce, config, answer)),
    // A saved answer is checked against a fresh solve, for instance when loading a pool.
    verifyAnswer: (nonce, answer) => Buffer.from(answerBytes(deriveParams(secret, nonce, config))).equals(Buffer.from(answer)),
    page(c, { show = true, refreshDelaySec = 0 } = {}) {
      const t = template(`page:${show}:${refreshDelaySec}`, p => renderPage(p, challengePageOptions(p.nonce, { show, refreshDelaySec })), challengePageValues);
      return document(t, challengePageValues(c.params));
    },
    image: c => document(template('image', challengeSvg, imageValues), imageValues(c.params)),
    // The debug page reports every reading bit by bit and does not refresh.
    debugPage: (c, { continueUrl, debugPrefix }) =>
      Buffer.from(renderPage(c.params, { ...challengePageOptions(c.nonce), refresh: null, continueUrl, debugPrefix })),
    // Shown after a pass: how the solved puzzle worked.
    results: params => Buffer.from(renderResults(params)),
    stageImage(params, n, stage) {
      if (!params.planted.includes(n) || !(stage >= 0 && stage <= stageSizes(params.size, params.frame).length)) return null;
      return Buffer.from(candidateSvg(params, params.cands[n - 1], { stages: stage, box: STAGE_BOX }));
    },
    readings: (params, n) => readings(params, n),
  };
}
