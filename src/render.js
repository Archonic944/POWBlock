// Renders a challenge as a static HTML page with no JavaScript.
//
// Structure of one candidate (D nested steps):
//   <p-k style="--n:17;--b:url(...)">          candidate: width seeded from n and nonce
//     <p-s class=d1>                            step: flex row, width read from parent via cqw
//       <p-a></p-a><p-b></p-b>                  two flex items that compete for space
//       <p-c>                                   third flex item: its width is the step output
//         <p-s class=d2> ... </p-s>             next step reads p-c width via cqw
//           ... <p-t><p-x></p-x></p-t>          tail reads final width, beacon fires on match

export function renderCss(p) {
  const { base: B, modulus: M, expand: A, period: P, seedOffset, target, steps } = p;
  const css = [];
  // Registered so the style query compares lengths numerically, not as text.
  css.push(`@property --w{syntax:"<length>";inherits:false;initial-value:-1px}`);
  // Carries each step's own width into the next step, so rounding the flex output
  // never merges two different chains. Registered so it computes to plain px.
  css.push(`@property --win{syntax:"<length>";inherits:true;initial-value:0px}`);
  css.push(`p-k,p-s,p-a,p-b,p-c,p-t,p-x{display:block}`);
  // The puzzle area is clipped to one pixel. Layout still runs for every box.
  css.push(`.pow{position:absolute;left:0;top:0;width:1px;height:1px;overflow:hidden}`);
  // Candidate: a size container whose width is a pure function of its index and the nonce.
  css.push(`p-k{container-type:inline-size;height:1px;overflow:hidden;` +
    `width:calc(${B}px + mod(var(--n) * 7919 + ${seedOffset}, ${M}) * 1px)}`);
  // Step: reads the enclosing container width (the previous flex output), rounds it to
  // a whole pixel, expands it, adds the previous step's width and a secret per-depth
  // constant, and wraps the sum mod M.
  css.push(`p-s{display:flex;container-type:inline-size;` +
    `width:calc(${B}px + mod(round(100cqw, 1px) * ${A} + var(--win) + var(--k), ${M}px))}`);
  // Flex items (100cqw here is the step width): bases sum to more than the step width, so flex-shrink runs. The min
  // widths make some items freeze and force the redistribution loop to iterate.
  css.push(`p-a{flex:0 2 calc(75cqw + var(--ka));min-width:calc(25cqw + var(--ma))}`);
  css.push(`p-b{flex:0 1 calc(50cqw + var(--kb));min-width:calc(37.5cqw + var(--mb))}`);
  css.push(`p-c{flex:0 3 calc(62.5cqw + var(--kc));min-width:calc(12.5cqw + var(--mc));` +
    `container-type:inline-size;--win:100cqw}`);
  // Per-depth secret constants. Without them the chain would be one fixed function
  // that an attacker could tabulate once and reuse for every challenge.
  steps.forEach((s, i) => {
    css.push(`.d${i + 1}{--k:${s.k}px;--ka:${s.ka}px;--kb:${s.kb}px;--kc:${s.kc}px;` +
      `--ma:${s.ma}px;--mb:${s.mb}px;--mc:${s.mc}px}`);
  });
  // Readout: final output rounded and reduced mod P. The beacon loads only on a match.
  css.push(`p-t{--w:mod(round(100cqw, 1px), ${P}px)}`);
  css.push(`p-x{width:1px;height:1px}`);
  css.push(`@container style(--w: ${target}px){p-x{background-image:var(--b)}}`);
  return css.join('\n');
}

export function renderCandidate(p, n, beaconPrefix) {
  let open = '';
  let close = '';
  for (let d = 1; d <= p.depth; d++) {
    open += `<p-s class=d${d}><p-a></p-a><p-b></p-b><p-c>`;
    close += '</p-c></p-s>';
  }
  return `<p-k style="--n:${n};--b:url(${beaconPrefix}${n}.gif)">` +
    `${open}<p-t><p-x></p-x></p-t>${close}</p-k>`;
}

// Full challenge page. `indices` lets the verifier render a single candidate.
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
