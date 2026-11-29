// Small dependency-free charts. Colours come from CSS custom properties so they
// follow light/dark mode. Text always uses text colours, never series colours.
import { esc, money, moneyShort } from './util.js';

// Ranked horizontal bars (one hue): category / method / merchant breakdowns.
export function barList(rows, { total, max = 12 } = {}) {
  rows = rows.filter(r => r.value > 0).sort((a, b) => b.value - a.value);
  if (!rows.length) return '<p class="muted small">Nothing to show for this period.</p>';
  if (rows.length > max) {
    const rest = rows.slice(max - 1).reduce((s, r) => s + r.value, 0);
    rows = [...rows.slice(0, max - 1), { label: 'Other', value: rest }];
  }
  const top = rows[0].value;
  total ??= rows.reduce((s, r) => s + r.value, 0);
  return `<ul class="barlist" role="list">${rows.map(r => `
    <li title="${esc(r.label)}: ${esc(money(r.value))}">
      <div class="barlist-row"><span class="barlist-label">${esc(r.label)}</span>
        <span class="barlist-val">${esc(money(r.value))}<span class="muted"> · ${total ? Math.round(r.value / total * 100) : 0}%</span></span></div>
      <div class="barlist-track"><div class="barlist-fill" style="width:${Math.max(1, r.value / top * 100).toFixed(1)}%"></div></div>
    </li>`).join('')}</ul>`;
}

// Vertical bars over time with a hover/tap tooltip. points: [{label, value, title}]
export function columnChart(points, { height = 170 } = {}) {
  if (!points.length || points.every(p => !p.value)) return '<p class="muted small">No spending in this period.</p>';
  const W = 360, H = height, padL = 40, padB = 22, padT = 10;
  const maxV = niceMax(Math.max(...points.map(p => p.value)));
  const n = points.length, slot = (W - padL) / n, bw = Math.max(3, Math.min(36, slot * 0.62));
  const y = v => padT + (H - padT - padB) * (1 - v / maxV);
  const ticks = [0, maxV / 2, maxV];
  const every = Math.ceil(n / (n > 12 ? 8 : 12));
  let svg = `<svg class="colchart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Spending over time">`;
  for (const t of ticks) svg += `<line class="grid" x1="${padL}" x2="${W}" y1="${y(t)}" y2="${y(t)}"/><text class="axis" x="${padL - 6}" y="${y(t) + 4}" text-anchor="end">${esc(moneyShort(t))}</text>`;
  points.forEach((p, i) => {
    const x = padL + slot * i + (slot - bw) / 2, top = y(p.value), h = Math.max(0, H - padB - top);
    const r = Math.min(4, bw / 2, h);
    if (h > 0) svg += `<path class="col" d="M${x},${H - padB}V${top + r}q0,-${r} ${r},-${r}h${bw - 2 * r}q${r},0 ${r},${r}V${H - padB}Z"/>`;
    svg += `<rect class="hit" x="${padL + slot * i}" y="${padT}" width="${slot}" height="${H - padT}" data-tip="${esc(p.title || p.label)}: ${esc(money(p.value))}"/>`;
    if (i % every === 0) svg += `<text class="axis" x="${x + bw / 2}" y="${H - 6}" text-anchor="middle">${esc(p.label)}</text>`;
  });
  svg += `<line class="baseline" x1="${padL}" x2="${W}" y1="${H - padB}" y2="${H - padB}"/></svg>`;
  return `<div class="chartwrap">${svg}<div class="tip" hidden></div></div>`;
}

function niceMax(v) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v)), f = v / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
}

// Attach tooltip behaviour (call once on a container; uses delegation).
export function wireTooltips(root) {
  const show = e => {
    const hit = e.target.closest?.('.hit');
    const wrap = e.target.closest?.('.chartwrap');
    if (!wrap) return;
    const tip = wrap.querySelector('.tip');
    wrap.querySelectorAll('.hit.on').forEach(h => h.classList.remove('on'));
    if (!hit) { tip.hidden = true; return; }
    hit.classList.add('on');
    tip.textContent = hit.dataset.tip;
    tip.hidden = false;
    const wr = wrap.getBoundingClientRect(), hr = hit.getBoundingClientRect();
    const x = Math.min(Math.max(hr.left + hr.width / 2 - wr.left, 60), wr.width - 60);
    tip.style.left = x + 'px';
  };
  root.addEventListener('pointermove', show);
  root.addEventListener('pointerdown', show);
  root.addEventListener('pointerleave', () => root.querySelectorAll('.tip').forEach(t => t.hidden = true), true);
}
