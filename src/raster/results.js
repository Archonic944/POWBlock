import { stageSizes } from './model.js';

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
    if (!colors) return `<div class="candidate decoy"><div class="decoy-body"><span class="candidate-title">Candidate ${n}<span class="tag">decoy</span></span><p>Didn’t match, so it didn’t fire.</p></div></div>`;
    const measured = colors.map(rgb => rgb.reduce((sum, v) => sum + v, 0) % p.period + 1), target = p.offsets[n].map(v => v || p.period);
    const matches = measured.map((h, j) => h === target[j]), passed = matches.every(Boolean);
    const outcome = `<p><strong>${passed ? 'Passed' : 'Failed'}</strong>: <strong>${matches.filter(Boolean).length} of 4</strong> readings matched.</p>`;
    return `<details class="candidate"><summary><span class="candidate-title">Candidate ${n}<span class="tag winner">required</span></span>${preview(measured, matches, p.period)}</summary><div class="candidate-details">${diagram(p, measured, n)}<div class="explanation"><p>Add each color’s <strong>R + G + B</strong>. The remainder after division by <strong>${p.period}</strong> gives the gap position, starting at <strong>0</strong>.</p>
<p>The line fits in that gap, so <strong>height = gap + 1 px</strong>. The browser sends a beacon for each matching height; <strong>all four</strong> are needed to report a full match.</p>
<table><thead><tr><th>Color → gap</th><th>Height</th><th>Target</th><th>Match</th></tr></thead><tbody>${measured.map((h, j) => {
  const rgb = colors[j], sum = rgb.reduce((a, b) => a + b, 0);
  return `<tr><th scope="row"><span class="color-label"><i class="swatch" style="background:rgb(${rgb.join(',')})"></i>Color ${j + 1}</span><code class="color-sum">${rgb.join(' + ')} = ${sum}</code><code class="gap-value">${sum} mod ${p.period} = <strong>${h - 1}</strong></code></th><td>${h} px</td><td>${target[j]} px</td><td>${matches[j] ? 'Yes' : 'No'}</td></tr>`;
}).join('')}</tbody></table>
${outcome}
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
  .candidate-title{display:flex;align-items:center;justify-content:space-between;gap:16px;font-weight:600}
  .tag{font-size:12px;font-weight:500;color:#697580}
  .tag.winner{color:#21834d}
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
  strong{font-weight:650}
  table{border-collapse:collapse;width:100%;font-size:14px;font-variant-numeric:tabular-nums;margin:24px 0}
  th,td{text-align:left;padding:9px 6px;border-bottom:1px solid #e2e7eb}
  thead th{font-weight:500;color:#697580}
  .puzzle-id{font-size:12px;color:#697580;overflow-wrap:anywhere}
  .color-label{display:flex;align-items:center;gap:7px;margin-bottom:6px}
  .swatch{display:inline-block;width:18px;height:18px;border:1px solid #0002;border-radius:3px}
  .color-sum,.gap-value{display:block;font-size:11px;font-weight:400;white-space:nowrap}
  tbody th{font-weight:500}
  @media(max-width:700px){body{padding:28px 16px}
  .candidate-details{grid-template-columns:1fr;padding:20px;gap:24px}
  .diagrams{position:static;max-width:470px}
  .candidates{grid-template-columns:1fr}
  th,td{padding:9px 3px}table{font-size:12px}
  }
  
  </style></head><body><main><h1>You passed the CSS proof of work.</h1>
<p><a href="/reset">Reset my session</a></p>
<p class="puzzle-id">Puzzle nonce <code>${escapeHtml(p.nonce)}</code></p>
<p class="intro">Click any candidate for more information.</p><div class="candidates">${cards}</div></main>${CHROMIUM_RASTER_SCRIPT}</body></html>`;
}
