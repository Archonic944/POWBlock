import { compute, stageSizes } from './model.js';
import { nativeColors } from './native.js';

const escapeHtml = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function preview(heights, matches, period) {
  return `<svg class="preview" viewBox="0 0 260 80" aria-hidden="true">${heights.map((h, j) => {
    const y = 4 + j * 18;
    return `<path d="M0 ${y + (h - 1) * 17 / period}H260" stroke="#1670c5"/><rect x="1" y="${y}" width="9" height="9" fill="${matches[j] ? '#21834d' : '#fff'}" stroke="${matches[j] ? '#21834d' : '#aaa'}"/>`;
  }).join('')}</svg>`;
}

function diagram(p, heights, candidate) {
  const sides = stageSizes(p.size, p.frame);
  const stages = [...sides, null].map((side, i) => `<figure><div class="stage-image" role="img" aria-label="Candidate ${candidate}, ${i === 0 ? 'source image' : `stage ${i}`}" style="--image:url(/result/${candidate}/stage/${i}.png)"></div><figcaption>${i === 0 ? 'Source' : side ? `Stage ${i}` : 'Four colors'}${side ? `<span>${side}²</span>` : ''}</figcaption></figure>`).join('');
  const rows = heights.map((h, j) => {
    const y = 127 + j * 57, gap = y + (h - 1) * 34 / p.period;
    return `<rect x="28" y="${y}" width="64" height="34" fill="#283a49"/><rect x="28" y="${gap}" width="64" height="2" fill="white"/><path d="M16 ${gap + 1}H116" stroke="#1670c5" stroke-width="2"/><path d="M116 ${gap + 1}H142V${y + 14}H158" fill="none" stroke="#81909b"/><text x="166" y="${y + 18}">Gap ${j + 1} · position ${h - 1}</text>`;
  }).join('');
  return `<div class="diagrams"><div class="stage-images">${stages}</div><svg class="diagram" viewBox="0 105 470 265" role="img" aria-label="The four computed gap positions">${rows}<text x="28" y="365">Blue line · 1 px high</text></svg></div>`;
}

export function renderResults(p) {
  const colors = (!p.useJs && nativeColors(p, p.cands)) || p.cands.map(cand => {
    const { image } = compute(p, cand);
    return Array.from({ length: 4 }, (_, j) => [...image.subarray(j * p.size * 4, j * p.size * 4 + 3)]);
  });
  const heights = colors.map(candidate => candidate.map(rgb => rgb.reduce((sum, v) => sum + v, 0) % p.period + 1));
  const cards = p.cands.map((_, index) => {
    const n = index + 1, measured = heights[index], target = p.offsets[n].map(v => v || p.period);
    const matches = measured.map((h, j) => h === target[j]), passed = matches.every(Boolean), decoy = !p.planted.includes(n);
    const outcome = decoy
      ? `<p><strong>${matches.filter(Boolean).length}/4 rows matched by chance.</strong></p><p><strong>${passed ? 'Reported' : 'Not reported'}:</strong> ${passed ? 'A complete decoy report temporarily blocks your IP address, even when all four rows match by chance.' : 'Your browser did not report a full match for this image. Reporting a decoy temporarily blocks your IP address, even if it matches by chance.'}</p>`
      : `<p><strong>${passed ? 'Passed' : 'Failed'}</strong>: <strong>${matches.filter(Boolean).length} of 4</strong> readings matched.</p>`;
    return `<details class="candidate${decoy ? ' decoy' : ''}"><summary><span class="candidate-title">Candidate ${n}${decoy ? '<span class="tag">decoy</span>' : '<span class="tag winner">required</span>'}</span>${preview(measured, matches, p.period)}</summary><div class="candidate-details">${diagram(p, measured, n)}<div class="explanation"><p>Add each color’s <strong>R + G + B</strong>. The remainder after division by <strong>${p.period}</strong> gives the gap position, starting at <strong>0</strong>.</p>
<p>The line fits in that gap, so <strong>height = gap + 1 px</strong>. The browser sends a beacon for each matching height; <strong>all four</strong> are needed to report a full match.</p>
<table><thead><tr><th>Color → gap</th><th>Height</th><th>Target</th><th>Match</th></tr></thead><tbody>${measured.map((h, j) => {
  const rgb = colors[index][j], sum = rgb.reduce((a, b) => a + b, 0);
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
  .candidate.decoy summary{background:#f0f2f4;color:#697580}
  .decoy .preview{opacity:.58}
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
  .stage-images{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:20px 12px;margin-bottom:20px}
  figure{margin:0;min-width:0}
  .stage-image{width:100%;aspect-ratio:1;image-rendering:pixelated;background:#f0f2f4 center/contain no-repeat}
  .candidate[open] .stage-image{background-image:var(--image)}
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
<p class="intro">Click any candidate for more information.</p><div class="candidates">${cards}</div></main></body></html>`;
}
