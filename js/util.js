// Shared helpers: formatting, dates, due-date maths. No DOM access here.

export const DEFAULT_CATEGORIES = [
  ['cat-travel', 'Travel'],
  ['cat-hotel-food', 'Hotel Food'],
  ['cat-grocery', 'Grocery'],
  ['cat-salaries', 'Salaries'],
  ['cat-household', 'Household Items'],
  ['cat-bills', 'Maintenance & Bills'],
  ['cat-insurance', 'Insurance & Investments'],
  ['cat-shopping', 'Shopping'],
  ['cat-misc', 'Miscellaneous'],
];

export const METHODS = ['Google Pay', 'Pluxee', 'Cash', 'Card', 'Bank Transfer', 'Other'];

export const FREQUENCIES = { 1: 'Monthly', 3: 'Quarterly', 6: 'Half-yearly', 12: 'Yearly' };

export const KINDS = { salary: 'Salary', bill: 'Bill', premium: 'Insurance premium', investment: 'Investment', other: 'Other' };

const inr0 = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
const inr2 = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
export function money(n) {
  n = Number(n) || 0;
  return Number.isInteger(n) ? inr0.format(n) : inr2.format(n);
}
export function moneyShort(n) {
  n = Number(n) || 0;
  if (Math.abs(n) >= 1e7) return '₹' + trim(n / 1e7) + 'Cr';
  if (Math.abs(n) >= 1e5) return '₹' + trim(n / 1e5) + 'L';
  if (Math.abs(n) >= 1e3) return '₹' + trim(n / 1e3) + 'k';
  return '₹' + Math.round(n);
}
function trim(x) { return x.toFixed(1).replace(/\.0$/, ''); }

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function uid() {
  const b = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
}

// ---- dates (all local, as YYYY-MM-DD / YYYY-MM strings) ----
const pad = n => String(n).padStart(2, '0');
export function ymd(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
export function today() { return ymd(new Date()); }
export function ym(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; }
export function thisMonth() { return ym(new Date()); }
export function parseYmd(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d || 1); }
export function addMonths(ymStr, n) {
  let [y, m] = ymStr.split('-').map(Number);
  m += n; y += Math.floor((m - 1) / 12); m = ((m - 1) % 12 + 12) % 12 + 1;
  return `${y}-${pad(m)}`;
}
export function daysInMonth(y, m) { return new Date(y, m, 0).getDate(); }
export function daysBetween(a, b) { return Math.round((parseYmd(b) - parseYmd(a)) / 86400000); }
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export function monthLabel(ymStr, long = false) {
  const [y, m] = ymStr.split('-').map(Number);
  return `${(long ? MONTHS_LONG : MONTHS)[m - 1]} ${y}`;
}
export function monthShort(ymStr) { return MONTHS[Number(ymStr.split('-')[1]) - 1]; }
export function dateLabel(s) {
  const t = today();
  if (s === t) return 'Today';
  if (daysBetween(s, t) === 1) return 'Yesterday';
  const d = parseYmd(s);
  return d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}
export function shortDate(s) {
  return parseYmd(s).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

// ---- recurring payments ----
// A recurring item is due every `frequency` months (1/3/6/12) in months that line up
// with `anchorMonth`, on `dueDay` (clamped to month length), starting at `startMonth`.
export function isDueMonth(r, ymStr) {
  const m = Number(ymStr.split('-')[1]);
  const f = Number(r.frequency) || 1;
  return ((m - (Number(r.anchorMonth) || 1)) % f + f) % f === 0;
}
export function dueDateFor(r, ymStr) {
  const [y, m] = ymStr.split('-').map(Number);
  return `${ymStr}-${pad(Math.min(Number(r.dueDay) || 1, daysInMonth(y, m)))}`;
}
export function paidFor(r, period, expenses) {
  let s = 0;
  for (const e of expenses) if (e.recurringId === r.id && e.period === period) s += Number(e.amount) || 0;
  return s;
}
// Every due occurrence of r between two months (inclusive), with payment status.
export function duesInRange(r, fromYm, toYm, expenses) {
  const out = [];
  let cur = r.startMonth && r.startMonth > fromYm ? r.startMonth : fromYm;
  const t = today();
  for (let guard = 0; cur <= toYm && guard < 400; guard++, cur = addMonths(cur, 1)) {
    if (!isDueMonth(r, cur)) continue;
    const date = dueDateFor(r, cur);
    const paid = paidFor(r, cur, expenses);
    const amount = Number(r.amount) || 0;
    let status;
    if (amount > 0 ? paid >= amount : paid > 0) status = 'paid';
    else if (paid > 0) status = 'partial';
    else if (date < t) status = 'overdue';
    else status = 'pending';
    out.push({ r, period: cur, date, paid, amount, status, daysLeft: daysBetween(t, date) });
  }
  return out;
}
// The occurrence a user cares about now: oldest unpaid (up to 12 months back), else the next one.
export function currentDue(r, expenses) {
  const now = thisMonth();
  const list = duesInRange(r, addMonths(now, -12), addMonths(now, 13), expenses);
  return list.find(d => d.status !== 'paid') || list[list.length - 1] || null;
}
// Items that need attention: overdue, partial, or due within the reminder window.
export function attentionList(recurring, expenses) {
  const out = [];
  for (const r of recurring) {
    if (!r.active) continue;
    const d = currentDue(r, expenses);
    if (!d) continue;
    const window = Math.max(Number(r.remindDays) || 0, 0);
    if (d.status === 'overdue' || d.status === 'partial' || (d.status === 'pending' && d.daysLeft <= window)) out.push(d);
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}
export function frequencyText(r) {
  const f = Number(r.frequency) || 1;
  const day = Number(r.dueDay) || 1;
  const sfx = day % 10 === 1 && day !== 11 ? 'st' : day % 10 === 2 && day !== 12 ? 'nd' : day % 10 === 3 && day !== 13 ? 'rd' : 'th';
  if (f === 1) return `Monthly · ${day}${sfx}`;
  const months = [];
  for (let k = 0; k < 12 / f; k++) months.push(MONTHS[((Number(r.anchorMonth) || 1) - 1 + k * f) % 12]);
  return `${FREQUENCIES[f]} · ${day}${sfx} ${months.join(', ')}`;
}

export function debounce(fn, ms) {
  let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}
