import { stageSizes, READOUT_PARTS } from './model.js';
import { PAST_INTRO_COPY, TILE_COPY, sizeCondition, containerName } from './puzzle.js';

// Stage images are drawn at exactly this size (see candidateSvg's box), never scaled.
export const STAGE_BOX = 128;

// OPTIONAL, Chromium only: fixes lag and inconsistent rendering of the stage images.
// The page works without it; with JavaScript off, in other browsers, or if anything
// here fails, the stage images are the plain SVG backgrounds.
// Chromium recomputes an SVG image's filters whenever the zoom level changes, which
// lags, and at fractional zoom levels (67%, 80%, 90%, 110%, ...) it computes
// different pixels. Drawing each SVG once into a canvas at its natural size gives
// the exact pixels at any zoom, and zooming then scales a bitmap. Firefox and Safari
// render the SVGs correctly and are left alone.
const CHROMIUM_RASTER_SCRIPT = `<script>
// Optional (Chromium only): draws stage images into canvases. See results.js.
(() => {
  if (!navigator.userAgentData?.brands?.some(b => b.brand === 'Chromium')) return;
  const draw = el => {
    const fallback = () => el.classList.add('svg');
    try {
      const img = new Image();
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
          canvas.getContext('2d').drawImage(img, 0, 0);
          el.append(canvas);
        } catch { fallback(); }
      };
      img.onerror = fallback;
      img.src = el.dataset.src;
    } catch { fallback(); }
  };
  document.addEventListener('toggle', e => {
    const card = e.target;
    if (!card.open || !card.matches?.('details.candidate') || card.dataset.raster) return;
    card.dataset.raster = '1';
    card.querySelectorAll('.stage-image').forEach(draw);
  }, true);
  // Last, so a failure above leaves the SVG backgrounds in place.
  document.documentElement.classList.add('raster');
})();
</script>`;

// Code snippets, highlighted on the server so the page needs no script.
const tok = (cls, text) => `<span class="${cls}">${text}</span>`;
const codeBlock = (label, lines) => `<pre class="code" aria-label="${label}"><code>${lines.join('\n')}</code></pre>`;
const highlightCondition = condition => condition
  .replace(/[<>]/g, c => c === '<' ? '&lt;' : '&gt;')
  .replace(/[\d.]+px/g, m => tok('v', m))
  .replace(/height/, tok('f', 'height'))
  .replace(/[()]|&lt;/g, m => tok('p', m));
// The container query each of the candidate's rows matched (the challenge page's rule).
function sizeQuerySnippet(p, n, magic) {
  return codeBlock('Size queries', p.offsets[n].flatMap((r, j) => [
    ...(j ? [''] : []),
    tok('c', `/* row ${j + 1}: magic number ${magic[j]}, height ${magic[j] + 1}px */`),
    `${tok('k', '@container')} ${tok('n', containerName(r))} ${highlightCondition(sizeCondition(p, r))} ${tok('p', '{')}`,
    `  ${tok('n', 'r-x')} ${tok('p', '{')} ${tok('f', 'background-image')}${tok('p', ':')} ${tok('u', 'var')}${tok('p', '(')}--b${tok('p', ')')}${tok('p', ';')} ${tok('p', '}')}`,
    tok('p', '}'),
  ]));
}
// The background image request each matched row sends (its --b URL).
function requestSnippet(p, n) {
  return codeBlock('Background image requests', Array.from({ length: READOUT_PARTS }, (_, j) =>
    `${tok('m', 'GET')} ${tok('s', `/pow/${escapeHtml(p.nonce)}/${n}-${j}.gif`)}`));
}

const escapeHtml = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function preview(heights, matches, period) {
  return `<svg class="preview" viewBox="0 0 260 80" aria-hidden="true">${heights.map((h, j) => {
    const y = 4 + j * 18;
    return `<path d="M0 ${y + (h - 1) * 17 / period}H260" stroke="#1670c5"/><rect x="1" y="${y}" width="9" height="9" fill="${matches[j] ? '#21834d' : '#fff'}" stroke="${matches[j] ? '#21834d' : '#aaa'}"/>`;
  }).join('')}</svg>`;
}

function diagram(p, heights, candidate) {
  const sides = stageSizes(p.size, p.frame);
  const stages = [...sides, null].map((side, i) => `<figure><div class="stage-image" role="img" aria-label="Candidate ${candidate}, ${i === 0 ? 'source image' : `stage ${i}`}" data-src="/result/${candidate}/stage/${i}.svg" style="--image:url(/result/${candidate}/stage/${i}.svg)"></div><figcaption>${i === 0 ? 'Source' : side ? `Stage ${i}` : 'Four colors'}${side ? `<span>${side}²</span>` : ''}</figcaption></figure>`).join('');
  const rows = heights.map((h, j) => {
    const y = 127 + j * 57, gap = y + (h - 1) * 34 / p.period;
    return `<rect x="28" y="${y}" width="64" height="34" fill="#283a49"/><rect x="28" y="${gap}" width="64" height="2" fill="white"/><path d="M16 ${gap + 1}H116" stroke="#1670c5" stroke-width="2"/><path d="M116 ${gap + 1}H142V${y + 14}H158" fill="none" stroke="#81909b"/><text x="166" y="${y + 18}">Gap ${j + 1} · position ${h - 1}</text>`;
  }).join('');
  return `<div class="diagrams"><div class="stage-images">${stages}</div><svg class="diagram" viewBox="0 105 470 265" role="img" aria-label="The four computed gap positions">${rows}<text x="28" y="365">Blue line · 1 px high</text></svg></div>`;
}

export function renderResults(p) {
  // Planted colors were kept when the puzzle was made, so this page evaluates nothing.
  // Decoys are never evaluated, and a client that passed cannot have fired one.
  const cards = p.cands.map((_, index) => {
    const n = index + 1, colors = p.colors[n];
    if (!colors) return `<div class="candidate decoy"><div class="decoy-body"><span class="candidate-title">Candidate ${n}</span><p>${READOUT_PARTS} background images were not requested. This puzzle was a decoy, and if you had requested background images for it, we would have known you didn't actually render the SVGs, and would ban you.</p></div></div>`;
    // Magic numbers are (R + G + B) mod period; a target is the magic number whose
    // height (magic + 1) fires that row's background image.
    const magic = colors.map(rgb => rgb.reduce((sum, v) => sum + v, 0) % p.period), target = p.offsets[n].map(v => (v || p.period) - 1);
    const measured = magic.map(m => m + 1), matches = magic.map((m, j) => m === target[j]), passed = matches.every(Boolean), mark = passed ? '✓' : '✗';
    return `<details class="candidate"><summary><span class="candidate-title">Candidate ${n}</span>${preview(measured, matches, p.period)}</summary><div class="candidate-details">${diagram(p, measured, n)}<div class="explanation">
<p class="magic">Magic numbers (from SVG rendering): ${magic.join(', ')}</p>
<p class="targets">Targets: ${target.join(', ')}</p>
<p>Size query matched ${mark}</p>
${sizeQuerySnippet(p, n, magic)}
<p>All four background images requested ${mark}</p>
${requestSnippet(p, n)}
</div></div></details>`;
  }).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Welcome</title><style>
  *{box-sizing:border-box}
  body{font:16px/1.55 system-ui,sans-serif;color:#22313d;background:#fafbfc;margin:0;padding:48px 24px}
  main{max-width:1180px;margin:auto}
  h1{font-size:32px;line-height:1.2;margin:0 0 12px}
  p{margin:0 0 18px}
  .intro{margin-bottom:30px}
  .candidates{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:16px;align-items:start}
  .candidate{background:white;border:1px solid #b8c9d6;border-radius:8px;overflow:hidden}
  .candidate.decoy{border-color:#d9dfe4}
  .decoy-body{padding:14px;background:#f0f2f4;color:#697580}
  .decoy-body p{margin:8px 0 0;font-size:14px}
  summary{cursor:pointer;padding:14px;list-style:none}
  summary::-webkit-details-marker{display:none}
  summary:hover{background:#eaf2f8}
  summary:focus-visible{outline:3px solid #1670c5;outline-offset:-3px}
  .candidate-title{display:block;font-weight:600}
  .preview{display:block;width:100%;margin-top:12px}
  .candidate[open]{grid-column:1/-1}
  .candidate[open] summary{border-bottom:1px solid #d9dfe4}
  .candidate[open] .preview{max-width:260px}
  .candidate-details{padding:28px;display:grid;grid-template-columns:minmax(260px,.85fr) minmax(0,1.15fr);gap:36px}
  .candidate:not([open]) .candidate-details{display:none}
  .diagrams{align-self:start;position:sticky;top:24px}
  .stage-images{display:grid;grid-template-columns:repeat(auto-fill,${STAGE_BOX}px);gap:20px 12px;margin-bottom:20px}
  figure{margin:0;min-width:0}
  .stage-image{width:${STAGE_BOX}px;height:${STAGE_BOX}px;background:#f0f2f4 center no-repeat;display:grid;place-items:center}
  .candidate[open] .stage-image{background-image:var(--image)}
  .raster .candidate[open] .stage-image:not(.svg){background-image:none}
  .stage-image canvas{display:block;image-rendering:pixelated}
  figcaption{font-size:13px;margin-top:6px}figcaption span{display:block;color:#697580}
  .diagram{width:100%;height:auto}
  .diagram text{font:18px system-ui,sans-serif;fill:#425768}
  .explanation{min-width:0}
  .explanation p{font-variant-numeric:tabular-nums}
  .code{background:#000;color:#e6e6e6;font:13px/1.6 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;padding:14px 16px;border-radius:6px;overflow-x:auto;margin:-6px 0 24px;white-space:pre}
  .code .c{color:#7f848e;font-style:italic}.code .k{color:#c678dd}.code .n{color:#e5c07b}.code .v{color:#d19a66}
  .code .f{color:#61afef}.code .u{color:#56b6c2}.code .p{color:#abb2bf}.code .m{color:#98c379;font-weight:600}.code .s{color:#e6e6e6}
  .puzzle-id{font-size:12px;color:#697580;overflow-wrap:anywhere}
  @media(max-width:700px){body{padding:28px 16px}
  .candidate-details{grid-template-columns:1fr;padding:20px;gap:24px}
  .diagrams{position:static;max-width:470px}
  .candidates{grid-template-columns:1fr}
  }
  
  </style></head><body><main><h1>You passed the CSS proof of work.</h1>
${PAST_INTRO_COPY}${TILE_COPY}
<p><a href="/reset">Reset my session</a></p>
<p class="puzzle-id">Puzzle nonce <code>${escapeHtml(p.nonce)}</code></p>
<p class="intro">Click any candidate for more information.</p><div class="candidates">${cards}</div></main>${CHROMIUM_RASTER_SCRIPT}</body></html>`;
}
