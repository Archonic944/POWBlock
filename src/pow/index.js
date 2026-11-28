// THE PROOF OF WORK. Everything about one puzzle: deriving it from a nonce, building
// its page and image, and judging the beacons a browser sends back. It holds no
// state about visitors and makes no decisions about them; that is src/gate/.
//
//   const pow = createPow({ secret, config });
//   const answer = pow.solve(nonce);              // the costly step: evaluates the planted candidates
//   const c = pow.challenge(nonce, answer);       // fast with a saved answer, solves without one
//   pow.page(c), pow.image(c)                     // the challenge page and its shared SVG, as a Document
//                                                 // (each page gets its own load token, see challengePageOptions)
//   c.report(n, part)                             // 'pending' | 'hit' | 'decoy' | 'ignored'
//   c.solved                                      // every planted candidate fully reported
//   pow.judge(nonce)                              // a challenge that only judges beacons, without the puzzle
import crypto from 'node:crypto';
import { deriveParams, plantedOf, answerBytes, renderPage, challengeSvg, challengePageOptions, challengePageValues, imageValues, candidateSvg, readings, DEFAULTS, READOUT_PARTS, ANSWER_BYTES_PER_PLANTED, LOAD_LENGTH } from './puzzle.js';
import { compileTemplate, fillTemplate, valueWriter } from './template.js';
import { renderResults, STAGE_BOX } from './results.js';
import { stageSizes } from './model.js';

export { READOUT_PARTS };

// A filled template: brotli bytes, or text for clients without brotli. emit(out) pushes
// the document's values to out.
const document = (template, emit) => ({
  brotli: () => { const w = valueWriter(template); emit(w); return w.compressed(); },
  text: () => fillTemplate(template, emit([])),
});

// One attempt at one puzzle: the beacons received so far. A candidate counts once all
// of its readout parts have reported. A complete report of a decoy means the client
// claimed a result it did not compute. params is the whole puzzle, when it is needed
// to build pages; judging needs only the planted candidates.
export class Challenge {
  constructor(nonce, planted, candidates, params = null) {
    this.nonce = nonce;
    this.params = params;
    this.candidates = candidates;
    this.planted = new Set(planted);
    this.parts = new Map();
    this.seen = new Set();
    this.hits = new Set();
    this.failed = false;
  }
  report(n, part) {
    if (this.failed || this.seen.has(n) || !(n >= 1 && n <= this.candidates) || !(part >= 0 && part < READOUT_PARTS)) return 'ignored';
    const got = this.parts.get(n) ?? new Set();
    got.add(part); this.parts.set(n, got);
    if (got.size < READOUT_PARTS) return 'pending';
    this.seen.add(n);
    if (this.planted.has(n)) { this.hits.add(n); return 'hit'; }
    this.failed = true;
    return 'decoy';
  }
  get solved() { return !this.failed && this.hits.size === this.planted.size; }
  // The beacons received so far, as plain data, for storing (see pow.judge).
  get state() { return { parts: [...this.parts].map(([n, got]) => [n, [...got]]), seen: [...this.seen], hits: [...this.hits], failed: this.failed }; }
  restore({ parts, seen, hits, failed }) {
    this.parts = new Map(parts.map(([n, got]) => [n, new Set(got)]));
    this.seen = new Set(seen); this.hits = new Set(hits); this.failed = failed;
    return this;
  }
}
const fullChallenge = p => new Challenge(p.nonce, p.planted, p.candidates, p);

// The templates a server can serve, by key. Each is compiled once per configuration
// (about half a second), or loaded prebuilt (see loadTemplate).
const TEMPLATES = {
  'page:shown': { render: p => renderPage(p, challengePageOptions(p.nonce, { show: true })), values: challengePageValues },
  'page:hidden': { render: p => renderPage(p, challengePageOptions(p.nonce, { show: false })), values: challengePageValues },
  image: { render: challengeSvg, values: imageValues },
};
export const TEMPLATE_KEYS = Object.keys(TEMPLATES);
const newLoad = () => crypto.randomBytes(LOAD_LENGTH / 2).toString('hex');

// prebuilt: templates by key, from loadTemplate. With them, nothing is compiled while
// serving, and a missing one is an error.
export function createPow({ secret, config = {}, prebuilt = null }) {
  const templates = new Map(prebuilt ? Object.entries(prebuilt) : []);
  const template = key => {
    if (!templates.has(key)) {
      if (prebuilt) throw new Error(`template ${key} was not prebuilt`);
      templates.set(key, compileTemplate(TEMPLATES[key].render, TEMPLATES[key].values, config));
    }
    return templates.get(key);
  };
  const p = { ...DEFAULTS, ...config };
  // The image depends only on the candidates, not on the answer.
  const placeholder = new Uint8Array(p.plantedCount * ANSWER_BYTES_PER_PLANTED);
  return {
    solve: nonce => answerBytes(deriveParams(secret, nonce, config)),
    challenge: (nonce, answer = null) => fullChallenge(deriveParams(secret, nonce, config, answer)),
    // state: a stored Challenge.state, to continue judging after a restart.
    judge: (nonce, state = null) => {
      const c = new Challenge(nonce, plantedOf(secret, nonce, config), p.candidates);
      return state ? c.restore(state) : c;
    },
    // A saved answer is checked against a fresh solve, for instance when loading a pool.
    verifyAnswer: (nonce, answer) => Buffer.from(answerBytes(deriveParams(secret, nonce, config))).equals(Buffer.from(answer)),
    // The challenge page. Templates assume no refresh delay; with one, the page is
    // rendered as plain text (slow, for experiments).
    page(c, { show = true, refreshDelaySec = 0, load = newLoad() } = {}) {
      if (refreshDelaySec) return Buffer.from(renderPage(c.params, challengePageOptions(c.nonce, { show, refreshDelaySec, load })));
      return document(template(show ? 'page:shown' : 'page:hidden'), out => challengePageValues(c.params, out, load));
    },
    image: c => document(template('image'), out => imageValues(c.params, out)),
    imageOf: nonce => { const params = deriveParams(secret, nonce, config, placeholder); return document(template('image'), out => imageValues(params, out)); },
    template,
    // The debug page reports every reading bit by bit and does not refresh.
    debugPage: (c, { continueUrl, debugPrefix }) =>
      Buffer.from(renderPage(c.params, { ...challengePageOptions(c.nonce, { load: newLoad() }), refresh: null, continueUrl, debugPrefix })),
    // Shown after a pass: how the solved puzzle worked.
    results: params => Buffer.from(renderResults(params)),
    stageImage(params, n, stage) {
      if (!params.planted.includes(n) || !(stage >= 0 && stage <= stageSizes(params.size, params.frame).length)) return null;
      return Buffer.from(candidateSvg(params, params.cands[n - 1], { stages: stage, box: STAGE_BOX }));
    },
    readings: (params, n) => readings(params, n),
  };
}
