// Renders a challenge as a static HTML page with no JavaScript.
//
// Structure of one candidate (D nested steps):
//   <p-k style="--n:17;--o:4242px;--b:url(...)">  candidate: seed width from n and nonce
//     <p-s class=d1>                              step: flex row, width from previous output
//       <p-c>                                     first flex item: its width is the output
//         <p-s class=d2> ... </p-s>               next step reads p-c width via cqw
//       </p-c><p-a></p-a><p-b></p-b>              two more flex items compete for space
//           ... <p-t><p-x></p-x></p-t>            tail computes readout, beacon on match
//
// The output item comes first so every nested step sits at x = 0. Positions never
// grow with depth, which keeps them far from any precision limit.
//
// Every value read through container units is rounded to a whole pixel at a point
// at least 1/128 px from a rounding tie, so the server's model (model.js) predicts
// every chain exactly. See ANALYSIS.md.

export function renderCss(p) {
  const { base: B, modulus: M, expand: A, period: P, seedOffset, steps } = p;
  const q = (pct) => `round(${pct}cqw + 0.0625px, 1px)`;  // tie-free read of an integer width
  const out = `round(100cqw + 0.0078125px, 1px)`;           // tie-free read of a flex output
  const css = [];
  css.push(`@property --w{syntax:"<length>";inherits:false;initial-value:-1px}`);
  // Carries each step's width into the next step. Registered so it computes to px.
  css.push(`@property --win{syntax:"<length>";inherits:true;initial-value:0px}`);
  css.push(`p-k,p-s,p-a,p-b,p-c,p-t,p-x{display:block}`);
  // The puzzle area is clipped to one pixel. Layout still runs for every box.
  css.push(`.pow{position:absolute;left:0;top:0;width:1px;height:1px;overflow:hidden}`);
  css.push(`p-k{container-type:inline-size;height:1px;overflow:hidden;` +
    `width:calc(${B}px + mod(var(--n) * 7919 + ${seedOffset}, ${M}) * 1px)}`);
  // Step width: previous flex output rounded to a pixel, expanded, plus the previous
  // step width and a secret per-depth constant, wrapped mod M.
  css.push(`p-s{display:flex;container-type:inline-size;` +
    `width:calc(${B}px + mod(${out} * ${A} + var(--win) + var(--k), ${M}px))}`);
  // Flex items (100cqw is the step width W, an integer). Bases sum to W plus a small
  // overshoot, so flex-shrink runs with small, precise amounts. Each min width sits a
  // few px below its basis, so items freeze and the resolution loop iterates.
  css.push(`p-a{flex:0 var(--sa) calc(${q(50)} + var(--ka));min-width:calc(${q(50)} + var(--ka) - var(--ua))}`);
  css.push(`p-b{flex:0 var(--sb) calc(${q(25)} + var(--kb));min-width:calc(${q(25)} + var(--kb) - var(--ub))}`);
  css.push(`p-c{flex:0 var(--sc) calc(${q(25)} + var(--kc));min-width:calc(${q(25)} + var(--kc) - var(--uc));` +
    `container-type:inline-size;--win:round(100cqw, 1px)}`);
  steps.forEach((s, i) => {
    css.push(`.d${i + 1}{--k:${s.k}px;--ka:${s.ka}px;--kb:${s.kb}px;--kc:${s.kc}px;` +
      `--ua:${s.ua}px;--ub:${s.ub}px;--uc:${s.uc}px;--sa:${s.sa};--sb:${s.sb};--sc:${s.sc}}`);
  });
  // Readout: final output rounded and expanded, plus the last step width and the
  // candidate's offset, mod P. The beacon loads only when it is exactly 0.
  css.push(`p-t{--w:mod(${out} * ${A} + var(--win) + var(--o), ${P}px)}`);
  css.push(`p-x{width:1px;height:1px}`);
  css.push(`@container style(--w: 0px){p-x{background-image:var(--b)}}`);
  return css.join('\n');
}

export function renderCandidate(p, n, beaconPrefix) {
  let open = '';
  let close = '';
  for (let d = 1; d <= p.depth; d++) {
    open += `<p-s class=d${d}><p-c>`;
    close += '</p-c><p-a></p-a><p-b></p-b></p-s>';
  }
  return `<p-k style="--n:${n};--o:${p.offsets[n]}px;--b:url(${beaconPrefix}${n}.gif)">` +
    `${open}<p-t><p-x></p-x></p-t>${close}</p-k>`;
}

// Full challenge page. `indices` renders a subset, which the tests use.
export function renderPage(p, {
  indices = null,
  beaconPrefix = `/pow/${p.nonce}/`,
  refresh = null,
  title = 'Checking your browser',
} = {}) {
  const ids = indices ?? Array.from({ length: p.candidates }, (_, i) => i + 1);
  const meta = refresh ? `<meta http-equiv="refresh" content="${refresh.delay};url=${refresh.url}">` : '';
  return `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">${meta}` +
    `<title>${title}</title><style>\n${renderCss(p)}\n` +
    `body{font:16px/1.5 system-ui,sans-serif;margin:3rem auto;max-width:32rem;padding:0 1rem}` +
    `</style></head><body>` +
    `<h1>${title}</h1><p>This page does a short amount of layout work in your browser. ` +
    `It needs no JavaScript and continues automatically.</p>` +
    `<p><a href="${refresh ? refresh.url : '#'}">Continue</a></p>` +
    `<div class="pow" aria-hidden="true">${ids.map(n => renderCandidate(p, n, beaconPrefix)).join('')}</div>` +
    `</body></html>`;
}
