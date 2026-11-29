import * as S from './store.js';
import * as Sync from './sync.js';
import { barList, columnChart, wireTooltips } from './charts.js';
import {
  METHODS, FREQUENCIES, KINDS, money, esc, uid, today, thisMonth, ym, addMonths, parseYmd, ymd,
  monthLabel, monthShort, dateLabel, shortDate, duesInRange, currentDue, attentionList, frequencyText,
  dueDateFor, debounce,
} from './util.js';

const VERSION = '1.0.0';
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const root = $('#app');

const ui = {
  route: 'home',
  exp: { month: thisMonth(), user: 'all', cat: '', q: '' },
  rep: { mode: 'month', anchor: thisMonth(), user: 'all', from: thisMonth() + '-01', to: today() },
  pendingRender: false,
};

// =====================================================================
// Boot, lock & setup
// =====================================================================
async function boot() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
  if (await S.hasVault()) renderLock(); else renderSetup('name');
}

function renderSetup(step, data = {}) {
  closeModal();
  if (step === 'name') {
    root.innerHTML = `
    <div class="center-screen">
      <img src="icons/icon-192.png" alt="" class="logo">
      <h1>Family Expenses</h1>
      <p class="muted">Track daily spending, bills and salaries for the whole family. Everything stays on this phone, encrypted, and in your own Google Sheet.</p>
      <form id="f" class="stack">
        <label>Who uses this phone?<input name="name" required maxlength="24" placeholder="e.g. Dad, Rohan" autocomplete="off"></label>
        <p class="muted small">This name is shown next to the expenses entered on this phone.</p>
        <button class="primary big">Continue</button>
      </form>
    </div>`;
    $('#f').onsubmit = e => { e.preventDefault(); renderSetup('secret', { name: e.target.name.value.trim() }); };
  } else if (step === 'secret') {
    const kind = data.kind || 'pin';
    root.innerHTML = `
    <div class="center-screen">
      <h1>Protect the app</h1>
      <p class="muted">You will need this every time you open the app. It also encrypts your data on this phone.</p>
      <div class="seg" role="tablist">
        <button type="button" class="${kind === 'pin' ? 'on' : ''}" data-k="pin">6-digit PIN</button>
        <button type="button" class="${kind === 'password' ? 'on' : ''}" data-k="password">Password</button>
      </div>
      <form id="f" class="stack">
        ${secretInputs(kind, 'new')}
        <p class="err" id="err"></p>
        <button class="primary big">Create</button>
      </form>
      <button class="link" id="back">Back</button>
    </div>`;
    $$('.seg button').forEach(b => b.onclick = () => renderSetup('secret', { ...data, kind: b.dataset.k }));
    $('#back').onclick = () => renderSetup('name');
    $('#f').onsubmit = async e => {
      e.preventDefault();
      const a = e.target.s1.value, b = e.target.s2.value, err = checkSecret(kind, a, b);
      if (err) { $('#err').textContent = err; return; }
      $('#err').textContent = 'Setting up…';
      e.target.querySelector('button').disabled = true;
      await S.createVault(a, kind, data.name);
      S.clearFails();
      startSession();
      ui.route = 'settings';
      render();
      openConnect(true);
    };
  }
}

function secretInputs(kind, mode) {
  const pin = kind === 'pin';
  const attrs = pin ? 'inputmode="numeric" pattern="[0-9]*" maxlength="8"' : 'maxlength="64"';
  const auto = mode === 'new' ? 'new-password' : 'current-password';
  return `
    <label>${pin ? 'PIN (6–8 digits)' : 'Password (at least 8 characters)'}<input name="s1" type="password" ${attrs} autocomplete="${auto}" required></label>
    <label>Type it again<input name="s2" type="password" ${attrs} autocomplete="${auto}" required></label>`;
}
function checkSecret(kind, a, b) {
  if (kind === 'pin' && !/^\d{6,8}$/.test(a)) return 'PIN must be 6 to 8 digits.';
  if (kind === 'password' && a.length < 8) return 'Password must be at least 8 characters.';
  if (kind === 'pin' && /^(\d)\1+$/.test(a)) return 'Please avoid a PIN with all the same digit.';
  if (kind === 'pin' && ('0123456789'.includes(a) || '9876543210'.includes(a))) return 'Please avoid an easy sequence like 123456.';
  if (a !== b) return 'The two entries do not match.';
  return '';
}

function renderLock(msg = '') {
  closeModal();
  const pin = S.lockKind() === 'pin';
  root.innerHTML = `
  <div class="center-screen lock">
    <img src="icons/icon-192.png" alt="" class="logo">
    <h1>Family Expenses</h1>
    <p class="muted" id="lockmsg">${esc(msg || (pin ? 'Enter your PIN' : 'Enter your password'))}</p>
    ${pin ? `
      <div class="dots" id="dots" aria-live="polite"></div>
      <div class="keypad">
        ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => `<button type="button" data-d="${n}">${n}</button>`).join('')}
        <button type="button" data-d="del" aria-label="Delete">⌫</button>
        <button type="button" data-d="0">0</button>
        <button type="button" data-d="ok" class="ok" aria-label="Unlock">✓</button>
      </div>` : `
      <form id="pf" class="stack"><input type="password" name="p" autocomplete="current-password" aria-label="Password" required>
      <button class="primary big">Unlock</button></form>`}
    <p class="err" id="err"></p>
    <button class="link" id="forgot">Forgot ${pin ? 'PIN' : 'password'}?</button>
  </div>`;
  let entry = '';
  const err = $('#err');
  const attempt = async secret => {
    const wait = S.lockoutRemaining();
    if (wait) { err.textContent = `Too many attempts. Try again in ${Math.ceil(wait / 1000)} s.`; return; }
    err.textContent = 'Checking…';
    const ok = await S.unlock(secret);
    if (ok) { S.clearFails(); startSession(); render(); Sync.syncNow(); return; }
    const n = S.recordFail();
    err.textContent = n >= 5 ? `Wrong. Locked for ${Math.ceil(S.lockoutRemaining() / 1000)} s.` : `Wrong ${pin ? 'PIN' : 'password'}. ${5 - n} tries before a delay.`;
    entry = ''; paint();
  };
  const paint = () => { const d = $('#dots'); if (d) d.innerHTML = '<span></span>'.repeat(entry.length) || '<i>&nbsp;</i>'; };
  if (pin) {
    paint();
    $$('.keypad button').forEach(b => b.onclick = () => {
      const d = b.dataset.d;
      if (d === 'del') entry = entry.slice(0, -1);
      else if (d === 'ok') { if (entry.length >= 4) attempt(entry); return; }
      else if (entry.length < 8) entry += d;
      paint();
    });
    document.onkeydown = e => {
      if (!$('.keypad')) { document.onkeydown = null; return; }
      if (/^\d$/.test(e.key) && entry.length < 8) { entry += e.key; paint(); }
      else if (e.key === 'Backspace') { entry = entry.slice(0, -1); paint(); }
      else if (e.key === 'Enter' && entry.length >= 4) attempt(entry);
    };
  } else {
    $('#pf').onsubmit = e => { e.preventDefault(); attempt(e.target.p.value); e.target.p.value = ''; };
  }
  $('#forgot').onclick = async () => {
    const ans = prompt('Your data on this phone is encrypted with your PIN, so it cannot be recovered without it.\n\nIf this phone was syncing with Google Sheets, you can reset the app and reconnect — your synced expenses will come back. Anything not yet synced will be lost.\n\nType RESET to erase this phone\'s data.');
    if (ans && ans.trim().toUpperCase() === 'RESET') { await S.wipe(); renderSetup('name'); }
  };
}

// ---------- session: auto-lock & sync scheduling ----------
let activityAt = Date.now(), hiddenAt = 0, timers = [];
const scheduleSync = debounce(() => Sync.syncNow(), 2500);

function startSession() {
  document.onkeydown = null;
  S.setOnChange(() => { scheduleSync(); render(); });
  Sync.onSyncStatus(paintSync);
  activityAt = Date.now();
  timers.forEach(clearInterval);
  timers = [
    setInterval(() => { if (S.isUnlocked() && Date.now() - activityAt > lockMs()) doLock(); }, 10000),
    setInterval(() => { if (S.isUnlocked() && !document.hidden) Sync.syncNow(); }, 5 * 60000),
  ];
}
const lockMs = () => (Number(S.state?.settings.autoLockMin) || 5) * 60000;
function doLock() { timers.forEach(clearInterval); timers = []; S.lock(); renderLock(); }
['pointerdown', 'keydown', 'input'].forEach(ev => addEventListener(ev, () => { activityAt = Date.now(); }, true));
document.addEventListener('visibilitychange', () => {
  if (!S.isUnlocked()) return;
  if (document.hidden) { hiddenAt = Date.now(); S.persist(); }
  else {
    if (hiddenAt && Date.now() - hiddenAt > Math.min(lockMs(), 60000)) return doLock();
    activityAt = Date.now();
    Sync.syncNow();
  }
});
addEventListener('online', () => S.isUnlocked() && Sync.syncNow());
addEventListener('pagehide', () => S.isUnlocked() && S.persist());

// =====================================================================
// Shell & routing
// =====================================================================
const TABS = [
  ['home', 'Home', '<path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/>'],
  ['expenses', 'Expenses', '<path d="M5 4h14v16l-3-2-2 2-2-2-2 2-2-2-3 2z"/><path d="M9 9h6M9 13h6"/>'],
  ['bills', 'Bills', '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>'],
  ['reports', 'Reports', '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>'],
  ['settings', 'Settings', '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'],
];

function render() {
  if (!S.isUnlocked()) return;
  if (!$('#view')) {
    root.innerHTML = `
      <header class="top"><h1 id="title"></h1><button class="syncpill" id="syncpill" type="button"></button></header>
      <main id="view" tabindex="-1"></main>
      <button class="fab" type="button" data-act="add" aria-label="Add expense"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></button>
      <nav class="tabs">${TABS.map(([id, label, icon]) => `<button type="button" data-tab="${id}"><svg viewBox="0 0 24 24">${icon}</svg><span>${label}</span><b class="badge" hidden></b></button>`).join('')}</nav>`;
    $('#syncpill').onclick = () => { if (Sync.status().configured) Sync.syncNow(); else { ui.route = 'settings'; render(); } };
    $$('.tabs button').forEach(b => b.onclick = () => { ui.route = b.dataset.tab; render(); $('#view').scrollTop = 0; scrollTo(0, 0); });
    wireTooltips($('#view'));
  }
  const view = $('#view');
  // Don't wipe a field the user is typing in; render again when they leave it.
  const ae = document.activeElement;
  if (ae && view.contains(ae) && /INPUT|SELECT|TEXTAREA/.test(ae.tagName) && ae.type !== 'button') {
    if (!ui.pendingRender) { ui.pendingRender = true; ae.addEventListener('blur', () => { ui.pendingRender = false; setTimeout(render, 0); }, { once: true }); }
    return;
  }
  $$('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === ui.route));
  $('#title').textContent = TABS.find(t => t[0] === ui.route)[1];
  $('.fab').hidden = ui.route === 'settings';
  view.innerHTML = { home: viewHome, expenses: viewExpenses, bills: viewBills, reports: viewReports, settings: viewSettings }[ui.route]();
  ({ expenses: wireExpenses, reports: wireReports, settings: wireSettings }[ui.route] || (() => {}))();
  const att = attentionList(S.all('recurring'), S.all('expenses')).length;
  const badge = $('.tabs [data-tab="bills"] .badge');
  badge.hidden = !att; badge.textContent = att;
  try { att ? navigator.setAppBadge?.(att) : navigator.clearAppBadge?.(); } catch {}
  paintSync();
}

function paintSync() {
  const p = $('#syncpill');
  if (!p || !S.isUnlocked()) return;
  const s = Sync.status();
  let cls = '', text;
  if (!s.configured) { text = 'Not syncing'; cls = 'warn'; }
  else if (s.running) { text = 'Syncing…'; }
  else if (s.lastError) { text = navigator.onLine ? 'Sync issue' : 'Offline'; cls = 'warn'; }
  else if (s.pending) { text = `${s.pending} to sync`; }
  else { text = s.lastSync ? 'Synced ' + ago(s.lastSync) : 'Synced'; cls = 'ok'; }
  p.className = 'syncpill ' + cls;
  p.textContent = text;
  p.title = s.lastError || '';
  if (ui.route === 'settings' && !document.activeElement?.closest?.('#view')) {
    const box = $('#syncbox'); if (box) { box.innerHTML = syncBox(); wireSyncBox(); }
  }
}
function ago(t) {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return m + ' min ago';
  const h = Math.round(m / 60);
  if (h < 24) return h + ' h ago';
  return new Date(t).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

// Global click delegation for common actions
document.addEventListener('click', e => {
  const a = e.target.closest('[data-act]');
  if (!a || !S.isUnlocked()) return;
  const id = a.dataset.id, act = a.dataset.act;
  if (act === 'add') openExpense(null);
  else if (act === 'edit-exp') openExpense(S.get('expenses', id));
  else if (act === 'pay') { const r = S.get('recurring', id); if (r) openPay(r, a.dataset.period); }
  else if (act === 'rec') { const r = S.get('recurring', id); if (r) openRecurringDetail(r); }
  else if (act === 'add-rec') openRecurringForm(null);
  else if (act === 'close') closeModal();
  else if (act === 'go') { ui.route = a.dataset.to; render(); }
});

// =====================================================================
// Helpers for expense data
// =====================================================================
const me = () => S.state.profile.name;
function expensesBetween(from, to, user = 'all') {
  return S.all('expenses').filter(e => e.date >= from && e.date <= to && (user === 'all' || e.user === user));
}
const sum = list => list.reduce((s, e) => s + (Number(e.amount) || 0), 0);
function groupSum(list, keyFn) {
  const m = new Map();
  for (const e of list) { const k = keyFn(e) || '—'; m.set(k, (m.get(k) || 0) + (Number(e.amount) || 0)); }
  return [...m].map(([label, value]) => ({ label, value }));
}
const monthEnd = ymStr => ymd(new Date(+ymStr.slice(0, 4), +ymStr.slice(5, 7), 0));

function expenseItem(e) {
  const title = e.merchant || e.category;
  const bits = [e.merchant ? e.category : '', e.method, e.user, e.note].filter(Boolean);
  return `<li><button type="button" class="exp" data-act="edit-exp" data-id="${esc(e.id)}">
    <span class="exp-main"><span class="exp-title">${esc(title)}</span><span class="exp-sub">${esc(bits.join(' · '))}</span></span>
    <span class="exp-amt">${esc(money(e.amount))}</span></button></li>`;
}

function userChips(cur, name) {
  const us = S.users();
  if (us.length < 2) return '';
  return `<div class="chips scroll" role="group" aria-label="Person">${['all', ...us].map(u =>
    `<button type="button" class="chip ${cur === u ? 'on' : ''}" data-${name}="${esc(u)}">${u === 'all' ? 'Everyone' : esc(u)}</button>`).join('')}</div>`;
}

// =====================================================================
// Home
// =====================================================================
function viewHome() {
  const m = thisMonth(), from = m + '-01', to = monthEnd(m);
  const list = expensesBetween(from, to);
  const total = sum(list);
  const prevM = addMonths(m, -1);
  // compare with the same number of days of last month
  const dayN = new Date().getDate();
  const prevList = expensesBetween(prevM + '-01', prevM + '-' + String(Math.min(dayN, +monthEnd(prevM).slice(8))).padStart(2, '0'));
  const prevTotal = sum(prevList);
  let delta = '';
  if (prevTotal > 0) {
    const pct = Math.round((total - prevTotal) / prevTotal * 100);
    delta = `<span class="muted">${pct === 0 ? 'Same as' : Math.abs(pct) + '% ' + (pct > 0 ? 'more than' : 'less than')} this time last month</span>`;
  }
  const byUser = groupSum(list, e => e.user).sort((a, b) => b.value - a.value);
  const att = attentionList(S.all('recurring'), S.all('expenses'));
  const recent = S.all('expenses').sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt).slice(0, 8);
  return `
  <section class="hero card">
    <div class="muted">${esc(monthLabel(m, true))} · everyone</div>
    <div class="hero-num">${esc(money(total))}</div>
    ${delta}
    ${byUser.length > 1 ? `<div class="split">${byUser.map(u => `<span><b>${esc(u.label)}</b> ${esc(money(u.value))}</span>`).join('')}</div>` : ''}
  </section>
  ${att.length ? `<section class="card"><h2>Needs attention</h2><ul class="duelist">${att.map(dueItem).join('')}</ul></section>` : ''}
  <section class="card"><h2>Top categories this month</h2>${barList(groupSum(list, e => e.category), { max: 5, total })}</section>
  <section class="card"><div class="h2row"><h2>Recent</h2><button class="link" data-act="go" data-to="expenses">See all</button></div>
    ${recent.length ? `<ul class="explist">${recent.map(e => `${expenseItem(e).replace('<span class="exp-sub">', `<span class="exp-sub">${esc(dateLabel(e.date))} · `)}`).join('')}</ul>` : `<p class="muted">No expenses yet. Tap <b>+</b> to add your first one.</p>`}
  </section>`;
}

function dueText(d) {
  if (d.status === 'paid') return `Paid ${money(d.paid)}`;
  if (d.status === 'partial') return `Paid ${money(d.paid)} of ${money(d.amount)}`;
  if (d.status === 'overdue') return `Overdue by ${-d.daysLeft} day${d.daysLeft === -1 ? '' : 's'}`;
  if (d.daysLeft === 0) return 'Due today';
  if (d.daysLeft === 1) return 'Due tomorrow';
  return `Due in ${d.daysLeft} days`;
}
function statusChip(d) {
  const cls = { paid: 'good', partial: 'warning', overdue: 'critical', pending: d.daysLeft <= (Number(d.r.remindDays) || 0) ? 'warning' : 'neutral' }[d.status];
  const icon = { good: '✓', warning: '!', critical: '!', neutral: '•' }[cls];
  return `<span class="status ${cls}"><i aria-hidden="true">${icon}</i>${esc(dueText(d))}</span>`;
}
function dueItem(d) {
  return `<li class="due">
    <button type="button" class="due-main" data-act="rec" data-id="${esc(d.r.id)}">
      <span class="exp-title">${esc(d.r.name)}</span>
      <span class="exp-sub">${esc(shortDate(d.date))} · ${d.amount ? esc(money(d.amount)) : 'amount not set'}</span>
      ${statusChip(d)}
    </button>
    ${d.status !== 'paid' ? `<button type="button" class="btn small" data-act="pay" data-id="${esc(d.r.id)}" data-period="${d.period}">Pay</button>` : ''}
  </li>`;
}

// =====================================================================
// Expenses list
// =====================================================================
function viewExpenses() {
  const f = ui.exp;
  const cats = S.categories();
  return `
  <div class="monthnav"><button type="button" class="icon" data-nav="-1" aria-label="Previous month">‹</button>
    <b>${esc(monthLabel(f.month, true))}</b>
    <button type="button" class="icon" data-nav="1" aria-label="Next month" ${f.month >= thisMonth() ? 'disabled' : ''}>›</button></div>
  ${userChips(f.user, 'euser')}
  <div class="filters">
    <input type="search" id="q" placeholder="Search shop, note…" value="${esc(f.q)}" aria-label="Search">
    <select id="fcat" aria-label="Category"><option value="">All categories</option>${cats.map(c => `<option ${f.cat === c.name ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
  </div>
  <div id="explist">${expenseListHtml()}</div>`;
}
function expenseListHtml() {
  const f = ui.exp, q = f.q.trim().toLowerCase();
  let list = expensesBetween(f.month + '-01', monthEnd(f.month), f.user);
  if (f.cat) list = list.filter(e => e.category === f.cat);
  if (q) list = list.filter(e => [e.merchant, e.note, e.category, e.method, e.user].join(' ').toLowerCase().includes(q));
  list.sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
  if (!list.length) return `<p class="muted center">No expenses${q || f.cat ? ' match' : ''} for ${esc(monthLabel(f.month, true))}.</p>`;
  const days = new Map();
  for (const e of list) { if (!days.has(e.date)) days.set(e.date, []); days.get(e.date).push(e); }
  return `<p class="total-line"><span>${list.length} expense${list.length > 1 ? 's' : ''}</span><b>${esc(money(sum(list)))}</b></p>` +
    [...days].map(([d, es]) => `<section class="day"><h3><span>${esc(dateLabel(d))}</span><span>${esc(money(sum(es)))}</span></h3><ul class="explist">${es.map(expenseItem).join('')}</ul></section>`).join('');
}
function wireExpenses() {
  $$('[data-nav]').forEach(b => b.onclick = () => { ui.exp.month = addMonths(ui.exp.month, +b.dataset.nav); render(); });
  $$('[data-euser]').forEach(b => b.onclick = () => { ui.exp.user = b.dataset.euser; render(); });
  $('#fcat').onchange = e => { ui.exp.cat = e.target.value; $('#explist').innerHTML = expenseListHtml(); };
  $('#q').oninput = e => { ui.exp.q = e.target.value; $('#explist').innerHTML = expenseListHtml(); };
}

// =====================================================================
// Add / edit expense
// =====================================================================
function merchantMemory() {
  const m = new Map();
  for (const e of S.all('expenses').sort((a, b) => a.updatedAt - b.updatedAt)) if (e.merchant) m.set(e.merchant.toLowerCase(), e);
  return m;
}

function openExpense(e, preset = {}) {
  const isNew = !e;
  const x = e ? { ...e } : { date: today(), amount: '', category: '', method: S.state.settings.lastMethod || 'Google Pay', user: me(), merchant: '', note: '', ...preset };
  const cats = S.categories().filter(c => !c.hidden || c.name === x.category);
  if (x.category && !cats.some(c => c.name === x.category)) cats.push({ name: x.category });
  const rec = x.recurringId ? S.state.tables.recurring[x.recurringId] : null;
  const mem = merchantMemory();
  const tpls = S.state.templates || [];
  const people = S.users();
  if (x.user && !people.includes(x.user)) people.push(x.user);
  openModal(`
  <form id="ef" class="sheet-body" autocomplete="off">
    <div class="sheet-head"><h2>${isNew ? 'Add expense' : 'Edit expense'}</h2><button type="button" class="icon" data-act="close" aria-label="Close">✕</button></div>
    ${isNew && tpls.length ? `<div class="chips scroll tpls">${tpls.map((t, i) => `<button type="button" class="chip" data-tpl="${i}">${esc(t.merchant || t.category)} · ${esc(money(t.amount))}</button>`).join('')}</div>` : ''}
    ${rec ? `<p class="note">Payment for <b>${esc(rec.name)}</b> · ${esc(monthLabel(x.period, true))}</p>` : ''}
    <label class="amount"><span aria-hidden="true">₹</span><input name="amount" inputmode="decimal" placeholder="0" value="${esc(x.amount)}" aria-label="Amount" required></label>
    <fieldset><legend>Category</legend><div class="chips wrap">${cats.map(c => radioChip('category', c.name, x.category === c.name)).join('')}</div></fieldset>
    <fieldset><legend>Paid with</legend><div class="chips wrap">${METHODS.map(m => radioChip('method', m, x.method === m)).join('')}</div></fieldset>
    <div class="row2">
      <label>Date<input type="date" name="date" value="${esc(x.date)}" required></label>
      <label>Spent by<select name="user">${people.map(u => `<option ${u === x.user ? 'selected' : ''}>${esc(u)}</option>`).join('')}</select></label>
    </div>
    <label>Shop / paid to<input name="merchant" maxlength="80" list="merchants" value="${esc(x.merchant)}" placeholder="e.g. Reliance Fresh"></label>
    <datalist id="merchants">${[...mem.values()].slice(-200).map(e => `<option value="${esc(e.merchant)}">`).join('')}</datalist>
    <label>Note<input name="note" maxlength="200" value="${esc(x.note)}" placeholder="Optional"></label>
    ${isNew ? '<label class="check"><input type="checkbox" name="tpl"> Save as a quick template</label>' : ''}
    <p class="err" id="err"></p>
    <div class="actions">
      ${!isNew ? '<button type="button" class="btn danger" id="del">Delete</button>' : ''}
      <button class="btn primary">Save</button>
    </div>
  </form>`);
  const f = $('#ef');
  if (isNew) setTimeout(() => f.amount.focus(), 250);
  $$('[data-tpl]', f).forEach(b => b.onclick = () => {
    const t = tpls[+b.dataset.tpl];
    f.amount.value = t.amount; f.merchant.value = t.merchant || '';
    setRadio(f, 'category', t.category); setRadio(f, 'method', t.method);
  });
  f.merchant.onchange = () => {
    const prev = mem.get(f.merchant.value.trim().toLowerCase());
    if (prev && !f.querySelector('input[name=category]:checked')) setRadio(f, 'category', prev.category);
  };
  f.onsubmit = ev => {
    ev.preventDefault();
    const amount = Math.round(parseFloat(String(f.amount.value).replace(/[,₹\s]/g, '')) * 100) / 100;
    const category = f.querySelector('input[name=category]:checked')?.value;
    const method = f.querySelector('input[name=method]:checked')?.value || 'Other';
    const err = !(amount > 0 && amount < 1e9) ? 'Enter an amount.' : !category ? 'Pick a category.' : !f.date.value ? 'Pick a date.' : '';
    if (err) { $('#err').textContent = err; return; }
    const rec2 = { ...x, amount, category, method, date: f.date.value, user: f.user.value, merchant: f.merchant.value.trim(), note: f.note.value.trim() };
    if (isNew && f.tpl?.checked) {
      const t = { amount, category, method, merchant: rec2.merchant };
      S.state.templates = [t, ...(S.state.templates || []).filter(o => JSON.stringify(o) !== JSON.stringify(t))].slice(0, 12);
    }
    S.state.settings.lastMethod = method;
    closeModal();
    S.save('expenses', rec2);
    toast(isNew ? 'Expense added' : 'Saved');
  };
  $('#del')?.addEventListener('click', () => {
    if (!confirm('Delete this expense?')) return;
    closeModal();
    S.remove('expenses', x.id);
    toast('Deleted', () => S.save('expenses', { ...S.state.tables.expenses[x.id], deleted: false }));
  });
}
const radioChip = (name, v, on) => `<label class="chip"><input type="radio" name="${name}" value="${esc(v)}" ${on ? 'checked' : ''}><span>${esc(v)}</span></label>`;
function setRadio(f, name, v) { const i = [...f.querySelectorAll(`input[name=${name}]`)].find(i => i.value === v); if (i) i.checked = true; }

// =====================================================================
// Bills, premiums & salaries
// =====================================================================
function viewBills() {
  const recs = S.all('recurring').sort((a, b) => a.name.localeCompare(b.name));
  const exps = S.all('expenses');
  const card = r => {
    const d = currentDue(r, exps);
    return `<li class="due ${r.active ? '' : 'inactive'}">
      <button type="button" class="due-main" data-act="rec" data-id="${esc(r.id)}">
        <span class="exp-title">${esc(r.name)} <span class="muted">· ${r.amount ? esc(money(r.amount)) : '<em>set amount</em>'}</span></span>
        <span class="exp-sub">${esc(frequencyText(r))}${r.active ? '' : ' · paused'}</span>
        ${d && r.active ? statusChip(d) : ''}
      </button>
      ${d && r.active && d.status !== 'paid' ? `<button type="button" class="btn small" data-act="pay" data-id="${esc(r.id)}" data-period="${d.period}">Pay</button>` : ''}
    </li>`;
  };
  const sal = recs.filter(r => r.kind === 'salary'), other = recs.filter(r => r.kind !== 'salary');
  const m = thisMonth();
  const salDue = sal.filter(r => r.active).map(r => duesInRange(r, m, m, exps)[0]).filter(Boolean);
  const salPaid = salDue.filter(d => d.status === 'paid').length;
  return `
  <section class="card"><div class="h2row"><h2>Salaries</h2>${salDue.length ? `<span class="muted small">${salPaid} of ${salDue.length} paid for ${esc(monthShort(m))}</span>` : ''}</div>
    ${sal.length ? `<ul class="duelist">${sal.map(card).join('')}</ul>` : '<p class="muted">No salaries set up.</p>'}</section>
  <section class="card"><h2>Bills, premiums & investments</h2>
    ${other.length ? `<ul class="duelist">${other.map(card).join('')}</ul>` : '<p class="muted">Add LIC, Star Health, PPF, electricity, gas and any other regular payment so the app can remind you.</p>'}</section>
  <button type="button" class="btn primary block" data-act="add-rec">+ Add a regular payment</button>
  <p class="muted small center">Reminders also arrive as Google Calendar alerts and a morning email when something is due (set up in the Google Sheet).</p>`;
}

const PRESETS = [
  { name: 'LIC premium', kind: 'premium', frequency: 12, category: 'Insurance & Investments', remindDays: 15 },
  { name: 'Star Health premium', kind: 'premium', frequency: 12, category: 'Insurance & Investments', remindDays: 15 },
  { name: 'PPF deposit', kind: 'investment', frequency: 12, category: 'Insurance & Investments', remindDays: 10, notes: 'Deposit before the 5th of the month to earn interest for that month.' },
  { name: 'Electricity bill', kind: 'bill', frequency: 1, category: 'Maintenance & Bills', remindDays: 3 },
  { name: 'Gas cylinder / piped gas', kind: 'bill', frequency: 1, category: 'Maintenance & Bills', remindDays: 3 },
  { name: 'Society maintenance', kind: 'bill', frequency: 1, category: 'Maintenance & Bills', remindDays: 3 },
  { name: 'Internet / mobile', kind: 'bill', frequency: 1, category: 'Maintenance & Bills', remindDays: 3 },
  { name: 'Cook', kind: 'salary', frequency: 1, category: 'Salaries', remindDays: 2 },
  { name: 'Cleaner', kind: 'salary', frequency: 1, category: 'Salaries', remindDays: 2 },
];

function openRecurringForm(r, preset = null) {
  const isNew = !r;
  if (isNew && !preset) {
    openModal(`<div class="sheet-body">
      <div class="sheet-head"><h2>Add a regular payment</h2><button type="button" class="icon" data-act="close" aria-label="Close">✕</button></div>
      <p class="muted">Pick one to start, or create your own.</p>
      <div class="presets">${PRESETS.map((p, i) => `<button type="button" class="btn" data-p="${i}">${esc(p.name)}</button>`).join('')}
      <button type="button" class="btn primary" data-p="custom">Something else…</button></div></div>`);
    $$('[data-p]').forEach(b => b.onclick = () => openRecurringForm(null, b.dataset.p === 'custom' ? { kind: 'bill', frequency: 1, category: 'Maintenance & Bills', remindDays: 3 } : PRESETS[+b.dataset.p]));
    return;
  }
  const x = r ? { ...r } : { name: '', amount: '', dueDay: new Date().getDate(), anchorMonth: new Date().getMonth() + 1, active: true, notes: '', startMonth: thisMonth(), ...preset };
  const exps = S.all('expenses');
  const cur = r ? currentDue(r, exps) : null;
  const dueDate = cur ? cur.date : dueDateFor(x, x.startMonth);
  const cats = S.categories();
  openModal(`
  <form id="rf" class="sheet-body" autocomplete="off">
    <div class="sheet-head"><h2>${isNew ? 'New regular payment' : 'Edit ' + esc(x.name)}</h2><button type="button" class="icon" data-act="close" aria-label="Close">✕</button></div>
    <label>Name<input name="name" required maxlength="60" value="${esc(x.name)}" placeholder="e.g. LIC policy 1234"></label>
    <div class="row2">
      <label>Amount (₹)<input name="amount" inputmode="decimal" value="${esc(x.amount || '')}" placeholder="0"></label>
      <label>Type<select name="kind">${Object.entries(KINDS).map(([k, v]) => `<option value="${k}" ${x.kind === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
    </div>
    <div class="row2">
      <label>How often<select name="frequency">${Object.entries(FREQUENCIES).map(([k, v]) => `<option value="${k}" ${+x.frequency === +k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <label>${isNew ? 'First due date' : 'Next due date'}<input type="date" name="due" value="${esc(dueDate)}" required></label>
    </div>
    <div class="row2">
      <label>Remind me (days before)<input name="remindDays" type="number" min="0" max="28" value="${esc(x.remindDays ?? 3)}"></label>
      <label>Category<select name="category">${cats.map(c => `<option ${c.name === x.category ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
    </div>
    <label>Notes<input name="notes" maxlength="200" value="${esc(x.notes)}" placeholder="Policy number, account, etc."></label>
    <label class="check"><input type="checkbox" name="active" ${x.active ? 'checked' : ''}> Active (remind me)</label>
    <p class="err" id="err"></p>
    <div class="actions">${!isNew ? '<button type="button" class="btn danger" id="del">Delete</button>' : ''}<button class="btn primary">Save</button></div>
  </form>`);
  const f = $('#rf');
  f.onsubmit = ev => {
    ev.preventDefault();
    const amount = Math.round((parseFloat(String(f.amount.value).replace(/[,₹\s]/g, '')) || 0) * 100) / 100;
    const due = f.due.value;
    if (!f.name.value.trim()) { $('#err').textContent = 'Enter a name.'; return; }
    const d = parseYmd(due);
    const out = {
      ...x, name: f.name.value.trim(), amount, kind: f.kind.value, frequency: +f.frequency.value,
      remindDays: Math.min(28, Math.max(0, parseInt(f.remindDays.value) || 0)), category: f.category.value,
      notes: f.notes.value.trim(), active: f.active.checked, dueDay: d.getDate(), anchorMonth: d.getMonth() + 1,
    };
    if (isNew || due !== dueDate) out.startMonth = ym(d);
    delete out.due;
    closeModal();
    S.save('recurring', out);
    toast('Saved');
  };
  $('#del')?.addEventListener('click', () => {
    if (!confirm(`Delete "${x.name}"? Past payments stay in your expenses.`)) return;
    closeModal(); S.remove('recurring', x.id); toast('Deleted');
  });
}

function openRecurringDetail(r) {
  const exps = S.all('expenses');
  const now = thisMonth();
  const hist = duesInRange(r, addMonths(now, -12), addMonths(now, Number(r.frequency) >= 12 ? 12 : 2), exps).reverse();
  const payments = exps.filter(e => e.recurringId === r.id).sort((a, b) => b.date.localeCompare(a.date));
  const cur = currentDue(r, exps);
  openModal(`<div class="sheet-body">
    <div class="sheet-head"><h2>${esc(r.name)}</h2><button type="button" class="icon" data-act="close" aria-label="Close">✕</button></div>
    <p><b>${r.amount ? esc(money(r.amount)) : 'Amount not set'}</b> · ${esc(frequencyText(r))}${r.notes ? `<br><span class="muted">${esc(r.notes)}</span>` : ''}</p>
    ${cur && r.active ? `<p>${statusChip(cur)}</p>` : ''}
    <div class="actions left">
      ${cur && cur.status !== 'paid' ? `<button type="button" class="btn primary" data-act="pay" data-id="${esc(r.id)}" data-period="${cur.period}">Mark paid</button>` : `<button type="button" class="btn primary" data-act="pay" data-id="${esc(r.id)}">Record a payment</button>`}
      <button type="button" class="btn" id="edit">Edit</button>
    </div>
    <h3>Schedule</h3>
    ${hist.length ? `<table class="tbl"><thead><tr><th>Period</th><th>Due</th><th class="num">Paid</th><th>Status</th></tr></thead><tbody>
      ${hist.map(d => `<tr><td>${esc(monthLabel(d.period))}</td><td>${esc(shortDate(d.date))}</td><td class="num">${d.paid ? esc(money(d.paid)) : '—'}</td><td>${esc({ paid: 'Paid', partial: 'Partly paid', overdue: 'Overdue', pending: 'Upcoming' }[d.status])}</td></tr>`).join('')}
    </tbody></table>` : '<p class="muted">No due dates yet.</p>'}
    <h3>Payments</h3>
    ${payments.length ? `<ul class="explist">${payments.map(e => expenseItem({ ...e, merchant: monthLabel(e.period || e.date.slice(0, 7)) + ' · ' + shortDate(e.date) })).join('')}</ul>` : '<p class="muted">No payments recorded yet.</p>'}
  </div>`);
  $('#edit').onclick = () => openRecurringForm(r);
}

function openPay(r, period) {
  const exps = S.all('expenses');
  const now = thisMonth();
  const dues = duesInRange(r, addMonths(now, -12), addMonths(now, 12), exps);
  let target = dues.find(d => d.period === period) || currentDue(r, exps) || dues[0];
  const options = dues.filter(d => d.status !== 'paid' || d.period === target?.period);
  const remaining = target ? Math.max(0, target.amount - target.paid) : r.amount;
  openModal(`
  <form id="pf2" class="sheet-body" autocomplete="off">
    <div class="sheet-head"><h2>Pay ${esc(r.name)}</h2><button type="button" class="icon" data-act="close" aria-label="Close">✕</button></div>
    <label class="amount"><span aria-hidden="true">₹</span><input name="amount" inputmode="decimal" value="${esc(remaining || '')}" placeholder="0" aria-label="Amount" required></label>
    ${target && target.paid ? `<p class="muted small">Already paid ${esc(money(target.paid))} of ${esc(money(target.amount))} for this period.</p>` : ''}
    <div class="row2">
      <label>For<select name="period">${options.map(d => `<option value="${d.period}" ${d.period === target?.period ? 'selected' : ''}>${esc(monthLabel(d.period))}${d.status === 'overdue' ? ' (overdue)' : d.period > now ? ' (advance)' : ''}</option>`).join('')}</select></label>
      <label>Paid on<input type="date" name="date" value="${today()}" required></label>
    </div>
    <fieldset><legend>Paid with</legend><div class="chips wrap">${METHODS.map(m => radioChip('method', m, m === (r.kind === 'salary' ? 'Cash' : 'Google Pay'))).join('')}</div></fieldset>
    <label>Note<input name="note" maxlength="200" placeholder="${r.kind === 'salary' ? 'e.g. advance, bonus, 2 days leave' : 'e.g. receipt number'}"></label>
    <p class="err" id="err"></p>
    <div class="actions"><button class="btn primary">Save payment</button></div>
  </form>`);
  const f = $('#pf2');
  f.period.onchange = () => {
    const d = dues.find(x => x.period === f.period.value);
    if (d) f.amount.value = Math.max(0, d.amount - d.paid) || '';
  };
  f.onsubmit = ev => {
    ev.preventDefault();
    const amount = Math.round(parseFloat(String(f.amount.value).replace(/[,₹\s]/g, '')) * 100) / 100;
    if (!(amount > 0)) { $('#err').textContent = 'Enter the amount paid.'; return; }
    const per = f.period.value || ym(new Date());
    closeModal();
    S.save('expenses', {
      amount, date: f.date.value, category: r.category || 'Miscellaneous',
      method: f.querySelector('input[name=method]:checked')?.value || 'Other',
      merchant: r.name, note: f.note.value.trim() || (per > now ? 'Advance' : ''), user: me(), recurringId: r.id, period: per,
    });
    toast(`${r.name}: ${money(amount)} recorded`);
  };
}

// =====================================================================
// Reports
// =====================================================================
function reportRange() {
  const r = ui.rep, a = r.anchor;
  const y = +a.slice(0, 4);
  switch (r.mode) {
    case 'month': return { from: a + '-01', to: monthEnd(a), label: monthLabel(a, true), months: [a] };
    case '6m': { const s = addMonths(a, -5); return { from: s + '-01', to: monthEnd(a), label: `${monthLabel(s)} – ${monthLabel(a)}`, months: monthsBetween(s, a) }; }
    case 'year': return { from: `${y}-01-01`, to: `${y}-12-31`, label: String(y), months: monthsBetween(`${y}-01`, `${y}-12`) };
    case 'fy': { const fy = +a.slice(5, 7) >= 4 ? y : y - 1; return { from: `${fy}-04-01`, to: `${fy + 1}-03-31`, label: `FY ${fy}–${String(fy + 1).slice(2)} (Apr–Mar)`, months: monthsBetween(`${fy}-04`, `${fy + 1}-03`) }; }
    default: { const f = r.from <= r.to ? r.from : r.to, t = r.from <= r.to ? r.to : r.from; return { from: f, to: t, label: `${shortDate(f)} – ${shortDate(t)}`, months: monthsBetween(f.slice(0, 7), t.slice(0, 7)) }; }
  }
}
function monthsBetween(a, b) { const out = []; for (let m = a; m <= b && out.length < 240; m = addMonths(m, 1)) out.push(m); return out; }
const STEP = { month: 1, '6m': 6, year: 12, fy: 12 };

function viewReports() {
  const r = ui.rep, rg = reportRange();
  const list = expensesBetween(rg.from, rg.to, r.user);
  const total = sum(list);
  const tdy = today();
  const elapsedMonths = rg.months.filter(m => m + '-01' <= tdy).length || 1;
  let trend;
  if (rg.months.length === 1) {
    const m = rg.months[0], days = +monthEnd(m).slice(8);
    const byDay = groupSum(list, e => e.date);
    const map = new Map(byDay.map(d => [d.label, d.value]));
    trend = columnChart(Array.from({ length: days }, (_, i) => { const d = `${m}-${String(i + 1).padStart(2, '0')}`; return { label: String(i + 1), value: map.get(d) || 0, title: shortDate(d) }; }));
  } else {
    const map = new Map(groupSum(list, e => e.date.slice(0, 7)).map(d => [d.label, d.value]));
    trend = columnChart(rg.months.map(m => ({ label: rg.months.length > 12 ? monthShort(m)[0] : monthShort(m), value: map.get(m) || 0, title: monthLabel(m) })));
  }
  const recs = S.all('recurring');
  const exps = S.all('expenses');
  const recRows = recs.map(rc => {
    const dues = duesInRange(rc, rg.from.slice(0, 7), rg.to.slice(0, 7), exps).filter(d => d.date <= tdy || d.status === 'paid');
    const paid = sum(list.filter(e => e.recurringId === rc.id));
    return { rc, paid, due: dues.length, done: dues.filter(d => d.status === 'paid').length };
  }).filter(x => x.paid || x.due);
  return `
  <div class="seg wide" role="tablist">${[['month', 'Month'], ['6m', '6 mths'], ['year', 'Year'], ['fy', 'FY'], ['custom', 'Custom']].map(([k, v]) =>
    `<button type="button" data-mode="${k}" class="${r.mode === k ? 'on' : ''}">${v}</button>`).join('')}</div>
  ${r.mode === 'custom' ? `<div class="row2"><label>From<input type="date" id="rfrom" value="${r.from}"></label><label>To<input type="date" id="rto" value="${r.to}"></label></div>` :
    `<div class="monthnav"><button type="button" class="icon" data-rnav="-1" aria-label="Previous">‹</button><b>${esc(rg.label)}</b><button type="button" class="icon" data-rnav="1" aria-label="Next" ${rg.to >= tdy ? 'disabled' : ''}>›</button></div>`}
  ${userChips(r.user, 'ruser')}
  <section class="tiles">
    <div class="tile"><span class="muted">Total spent</span><b>${esc(money(total))}</b></div>
    ${rg.months.length > 1 ? `<div class="tile"><span class="muted">Average / month</span><b>${esc(money(Math.round(total / elapsedMonths)))}</b></div>` : ''}
    <div class="tile"><span class="muted">Entries</span><b>${list.length}</b></div>
  </section>
  <section class="card"><h2>${rg.months.length === 1 ? 'Day by day' : 'Month by month'}</h2>${trend}</section>
  <section class="card"><h2>By category</h2>${barList(groupSum(list, e => e.category), { total })}</section>
  ${r.user === 'all' && S.users().length > 1 ? `<section class="card"><h2>By person</h2>${barList(groupSum(list, e => e.user), { total })}</section>` : ''}
  <section class="card"><h2>By payment method</h2>${barList(groupSum(list, e => e.method), { total })}</section>
  <section class="card"><h2>Top shops & payees</h2>${barList(groupSum(list.filter(e => e.merchant), e => e.merchant), { max: 8, total })}</section>
  ${recRows.length ? `<section class="card"><h2>Bills, premiums & salaries</h2><table class="tbl"><thead><tr><th>Item</th><th class="num">Paid</th><th class="num">Due dates paid</th></tr></thead><tbody>
    ${recRows.map(x => `<tr><td>${esc(x.rc.name)}</td><td class="num">${esc(money(x.paid))}</td><td class="num">${x.done} / ${x.due}</td></tr>`).join('')}</tbody></table></section>` : ''}
  <div class="actions noprint"><button type="button" class="btn" id="csv">Export CSV</button><button type="button" class="btn" id="print">Print / Save PDF</button></div>`;
}
function wireReports() {
  $$('[data-mode]').forEach(b => b.onclick = () => { ui.rep.mode = b.dataset.mode; ui.rep.anchor = thisMonth(); render(); });
  $$('[data-rnav]').forEach(b => b.onclick = () => { ui.rep.anchor = addMonths(ui.rep.anchor, STEP[ui.rep.mode] * b.dataset.rnav); render(); });
  $$('[data-ruser]').forEach(b => b.onclick = () => { ui.rep.user = b.dataset.ruser; render(); });
  $('#rfrom')?.addEventListener('change', e => { ui.rep.from = e.target.value; e.target.blur(); render(); });
  $('#rto')?.addEventListener('change', e => { ui.rep.to = e.target.value; e.target.blur(); render(); });
  $('#csv').onclick = () => { const rg = reportRange(); exportCsv(expensesBetween(rg.from, rg.to, ui.rep.user), `expenses_${rg.from}_${rg.to}.csv`); };
  $('#print').onclick = () => print();
}

function exportCsv(list, filename) {
  const recName = id => S.state.tables.recurring[id]?.name || '';
  const cell = v => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop spreadsheet formula injection
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = [['Date', 'Amount', 'Category', 'Paid with', 'Shop / paid to', 'Note', 'Spent by', 'Regular payment', 'For period']];
  list.sort((a, b) => a.date.localeCompare(b.date)).forEach(e => rows.push([e.date, e.amount, e.category, e.method, e.merchant, e.note, e.user, recName(e.recurringId), e.period]));
  const blob = new Blob(['﻿' + rows.map(r => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' });
  const file = new File([blob], filename, { type: 'text/csv' });
  if (navigator.canShare?.({ files: [file] })) { navigator.share({ files: [file] }).catch(() => {}); return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// =====================================================================
// Settings
// =====================================================================
function syncBox() {
  const s = Sync.status(), st = S.state.sync;
  if (!s.configured) return `<p>This phone is not connected to your Google Sheet yet, so nothing is backed up or shared.</p>
    <button type="button" class="btn primary" id="connect">Connect Google Sheet</button>`;
  return `<p>${s.running ? 'Syncing now…' : s.lastSync ? `Last synced ${esc(ago(s.lastSync))}.` : 'Not synced yet.'}
    ${s.pending ? ` ${s.pending} change${s.pending > 1 ? 's' : ''} waiting to upload.` : ''}</p>
    ${s.lastError ? `<p class="err">${esc(s.lastError)}</p>` : ''}
    <p class="muted small">Web app: …${esc(st.url.slice(-18))}</p>
    <div class="actions left"><button type="button" class="btn primary" id="syncnow">Sync now</button>
    <button type="button" class="btn" id="showcode">Set up another phone</button>
    <button type="button" class="btn danger" id="disconnect">Disconnect</button></div>`;
}
function viewSettings() {
  const st = S.state;
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  return `
  ${!standalone ? `<section class="card note"><h2>Install on your home screen</h2>
    <p><b>iPhone:</b> in Safari tap the Share button, then <b>Add to Home Screen</b>.<br><b>Android:</b> in Chrome tap ⋮, then <b>Add to Home screen</b> / <b>Install app</b>.</p></section>` : ''}
  <section class="card"><h2>Google Sheet sync</h2><div id="syncbox">${syncBox()}</div></section>
  <section class="card"><h2>This phone</h2>
    <form id="namef" class="row2 end"><label>Name on this phone's expenses<input name="n" maxlength="24" value="${esc(st.profile.name)}" required></label><button class="btn">Save</button></form>
  </section>
  <section class="card"><h2>Security</h2>
    <label>Lock automatically after<select id="autolock">${[1, 2, 5, 10, 15].map(m => `<option value="${m}" ${+st.settings.autoLockMin === m ? 'selected' : ''}>${m} minute${m > 1 ? 's' : ''} idle</option>`).join('')}</select></label>
    <div class="actions left"><button type="button" class="btn" id="chpin">Change PIN / password</button><button type="button" class="btn" id="locknow">Lock now</button></div>
  </section>
  <section class="card"><h2>Categories</h2>
    <ul class="simple">${S.categories().map((c, i, arr) => `<li class="${c.hidden ? 'inactive' : ''}"><span>${esc(c.name)}${c.hidden ? ' <span class="muted">(hidden)</span>' : ''}</span>
      <span class="btns"><button type="button" class="icon" data-cup="${esc(c.id)}" ${i === 0 ? 'disabled' : ''} aria-label="Move up">↑</button><button type="button" class="icon" data-cdown="${esc(c.id)}" ${i === arr.length - 1 ? 'disabled' : ''} aria-label="Move down">↓</button><button type="button" class="icon" data-cedit="${esc(c.id)}" aria-label="Edit">✎</button></span></li>`).join('')}</ul>
    <button type="button" class="btn" id="addcat">+ Add category</button>
  </section>
  ${(st.templates || []).length ? `<section class="card"><h2>Quick templates</h2><ul class="simple">${st.templates.map((t, i) => `<li><span>${esc(t.merchant || t.category)} · ${esc(money(t.amount))}</span><button type="button" class="icon" data-tdel="${i}" aria-label="Remove">✕</button></li>`).join('')}</ul></section>` : ''}
  <section class="card"><h2>Data</h2>
    <div class="actions left"><button type="button" class="btn" id="csvall">Export all expenses (CSV)</button><button type="button" class="btn danger" id="reset">Erase this phone</button></div>
  </section>
  <p class="muted small center">Family Expenses v${VERSION}</p>`;
}
function wireSettings() {
  wireSyncBox();
  $('#namef').onsubmit = e => { e.preventDefault(); S.state.profile.name = e.target.n.value.trim() || S.state.profile.name; S.persist(); e.target.n.blur(); toast('Saved'); render(); };
  $('#autolock').onchange = e => { S.state.settings.autoLockMin = +e.target.value; S.persist(); e.target.blur(); toast('Saved'); };
  $('#locknow').onclick = doLock;
  $('#chpin').onclick = openChangeSecret;
  $('#addcat').onclick = () => editCategory(null);
  $$('[data-cedit]').forEach(b => b.onclick = () => editCategory(S.get('categories', b.dataset.cedit)));
  const move = (id, dir) => {
    const cats = S.categories(), i = cats.findIndex(c => c.id === id), j = i + dir;
    if (j < 0 || j >= cats.length) return;
    [cats[i], cats[j]] = [cats[j], cats[i]];
    cats.forEach((c, k) => { if (c.order !== k) S.save('categories', { ...c, order: k }); });
  };
  $$('[data-cup]').forEach(b => b.onclick = () => move(b.dataset.cup, -1));
  $$('[data-cdown]').forEach(b => b.onclick = () => move(b.dataset.cdown, 1));
  $$('[data-tdel]').forEach(b => b.onclick = () => { S.state.templates.splice(+b.dataset.tdel, 1); S.persist(); render(); });
  $('#csvall').onclick = () => exportCsv(S.all('expenses'), `all_expenses_${today()}.csv`);
  $('#reset').onclick = async () => {
    const pending = Object.keys(S.state.dirty).length;
    const ans = prompt(`This erases all data on THIS phone.${pending ? `\n\n⚠️ ${pending} change(s) have not been synced to Google Sheets yet and will be lost.` : '\n\nData already in Google Sheets is not affected.'}\n\nType ERASE to continue.`);
    if (ans?.trim().toUpperCase() === 'ERASE') { timers.forEach(clearInterval); await S.wipe(); location.reload(); }
  };
}
function wireSyncBox() {
  $('#connect')?.addEventListener('click', () => openConnect(false));
  $('#syncnow')?.addEventListener('click', async () => { const ok = await Sync.syncNow(); toast(ok ? 'Synced' : 'Sync failed: ' + S.state.sync.lastError); render(); });
  $('#disconnect')?.addEventListener('click', () => {
    if (!confirm('Stop syncing this phone with Google Sheets? Data on this phone is kept.')) return;
    Object.assign(S.state.sync, { url: '', token: '', lastRev: 0, lastError: '' });
    S.persist(); render();
  });
  $('#showcode')?.addEventListener('click', async () => {
    const ok = await askSecret('Enter your PIN / password to show the setup code');
    if (!ok) return;
    const code = Sync.makeSetupCode(S.state.sync.url, S.state.sync.token);
    openModal(`<div class="sheet-body"><div class="sheet-head"><h2>Set up another phone</h2><button type="button" class="icon" data-act="close" aria-label="Close">✕</button></div>
      <p>On the other phone, open the app, choose <b>Connect Google Sheet</b> and paste this code.</p>
      <textarea readonly class="code" rows="5">${esc(code)}</textarea>
      <p class="muted small">⚠️ This code gives full access to your family's expense data. Only share it with family, ideally in person. Do not post it in group chats. If it leaks, run <b>rotateToken</b> in the Apps Script and set up both phones again.</p>
      <div class="actions"><button type="button" class="btn primary" id="copy">Copy code</button></div></div>`);
    $('#copy').onclick = async () => { try { await navigator.clipboard.writeText(code); toast('Copied'); } catch { $('.code').select(); } };
  });
}

function openConnect(fromSetup) {
  openModal(`
  <form id="cf" class="sheet-body" autocomplete="off">
    <div class="sheet-head"><h2>Connect Google Sheet</h2><button type="button" class="icon" data-act="close" aria-label="Close">✕</button></div>
    <p class="muted">${fromSetup ? 'Last step. ' : ''}Paste the <b>setup code</b> from the first phone, <i>or</i> the web app URL and secret key from the Apps Script (see the setup guide).</p>
    <label>Setup code<textarea name="code" rows="3" placeholder="FE1.…"></textarea></label>
    <p class="center muted small">— or —</p>
    <label>Web app URL<input name="url" type="url" placeholder="https://script.google.com/macros/s/…/exec"></label>
    <label>Secret key<input name="token" type="password" autocomplete="off"></label>
    <p class="err" id="err"></p>
    <div class="actions">${fromSetup ? '<button type="button" class="btn" data-act="close">Skip for now</button>' : ''}<button class="btn primary">Connect</button></div>
  </form>`);
  const f = $('#cf');
  f.onsubmit = async ev => {
    ev.preventDefault();
    const err = $('#err');
    let url = f.url.value.trim(), token = f.token.value.trim();
    if (f.code.value.trim()) {
      const c = Sync.readSetupCode(f.code.value);
      if (!c) { err.textContent = 'That setup code is not valid.'; return; }
      ({ url, token } = c);
    }
    if (!url || !token) { err.textContent = 'Paste a setup code, or both the URL and key.'; return; }
    err.textContent = 'Connecting…';
    try { await Sync.testConnection(url, token); } catch (e) { err.textContent = e.message; return; }
    Object.assign(S.state.sync, { url, token, lastRev: 0, lastError: '' });
    // Make sure everything local gets uploaded to this sheet.
    for (const t of ['expenses', 'recurring', 'categories']) for (const id of Object.keys(S.state.tables[t])) S.state.dirty[t + ':' + id] = 1;
    await S.persist();
    closeModal();
    toast('Connected. Syncing…');
    const ok = await Sync.syncNow();
    toast(ok ? 'All synced' : 'Sync problem: ' + S.state.sync.lastError);
    render();
  };
}

function openChangeSecret() {
  let kind = S.lockKind();
  const draw = () => {
    openModal(`<form id="csf" class="sheet-body">
      <div class="sheet-head"><h2>Change PIN / password</h2><button type="button" class="icon" data-act="close" aria-label="Close">✕</button></div>
      <label>Current ${S.lockKind() === 'pin' ? 'PIN' : 'password'}<input name="old" type="password" ${S.lockKind() === 'pin' ? 'inputmode="numeric"' : ''} autocomplete="current-password" required></label>
      <div class="seg"><button type="button" data-k="pin" class="${kind === 'pin' ? 'on' : ''}">PIN</button><button type="button" data-k="password" class="${kind === 'password' ? 'on' : ''}">Password</button></div>
      ${secretInputs(kind, 'new')}
      <p class="err" id="err"></p>
      <div class="actions"><button class="btn primary">Change</button></div></form>`);
    $$('#csf .seg button').forEach(b => b.onclick = () => { kind = b.dataset.k; draw(); });
    $('#csf').onsubmit = async e => {
      e.preventDefault();
      const f = e.target, err = checkSecret(kind, f.s1.value, f.s2.value);
      if (err) { $('#err').textContent = err; return; }
      $('#err').textContent = 'Changing…';
      const ok = await S.changeSecret(f.old.value, f.s1.value, kind);
      if (!ok) { $('#err').textContent = 'Current PIN / password is wrong.'; return; }
      closeModal(); toast('Changed');
    };
  };
  draw();
}

function askSecret(title) {
  return new Promise(res => {
    openModal(`<form id="ask" class="sheet-body"><div class="sheet-head"><h2>${esc(title)}</h2><button type="button" class="icon" data-act="close" aria-label="Close">✕</button></div>
      <input name="s" type="password" ${S.lockKind() === 'pin' ? 'inputmode="numeric"' : ''} autocomplete="current-password" aria-label="PIN or password" required>
      <p class="err" id="err"></p><div class="actions"><button class="btn primary">OK</button></div></form>`, () => res(false));
    $('#ask').onsubmit = async e => {
      e.preventDefault();
      if (S.lockoutRemaining()) { $('#err').textContent = 'Too many attempts. Wait a moment.'; return; }
      if (await S.verifySecret(e.target.s.value)) { S.clearFails(); modalOnClose = null; closeModal(); res(true); }
      else { S.recordFail(); $('#err').textContent = 'Wrong.'; }
    };
  });
}

function editCategory(c) {
  openModal(`<form id="catf" class="sheet-body"><div class="sheet-head"><h2>${c ? 'Edit category' : 'New category'}</h2><button type="button" class="icon" data-act="close" aria-label="Close">✕</button></div>
    <label>Name<input name="n" maxlength="40" required value="${esc(c?.name || '')}"></label>
    ${c ? `<label class="check"><input type="checkbox" name="h" ${c.hidden ? 'checked' : ''}> Hide when adding expenses</label>` : ''}
    <p class="err" id="err"></p><div class="actions"><button class="btn primary">Save</button></div></form>`);
  $('#catf').onsubmit = e => {
    e.preventDefault();
    const n = e.target.n.value.trim();
    if (S.categories().some(o => o.name.toLowerCase() === n.toLowerCase() && o.id !== c?.id)) { $('#err').textContent = 'That category already exists.'; return; }
    closeModal();
    if (c) {
      if (n !== c.name) {
        const old = c.name;
        for (const x of S.all('expenses').filter(x => x.category === old)) S.save('expenses', { ...x, category: n });
        for (const x of S.all('recurring').filter(x => x.category === old)) S.save('recurring', { ...x, category: n });
      }
      S.save('categories', { ...c, name: n, hidden: e.target.h.checked });
    } else {
      S.save('categories', { id: 'cat-' + uid().slice(0, 10), name: n, order: S.categories().length, hidden: false });
    }
    toast('Saved');
  };
}

// =====================================================================
// Modal & toast
// =====================================================================
let modalOnClose = null;
function openModal(html, onClose = null) {
  closeModal();
  modalOnClose = onClose;
  const m = document.createElement('div');
  m.id = 'modal';
  m.innerHTML = `<div class="backdrop" data-act="close"></div><div class="sheet" role="dialog" aria-modal="true">${html}</div>`;
  document.body.appendChild(m);
  document.body.classList.add('modal-open');
  requestAnimationFrame(() => m.classList.add('open'));
}
function closeModal() {
  const m = $('#modal');
  if (!m) return;
  m.remove();
  document.body.classList.remove('modal-open');
  const cb = modalOnClose; modalOnClose = null; cb?.();
}
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });

function toast(msg, undo) {
  $('.toast')?.remove();
  const t = document.createElement('div');
  t.className = 'toast'; t.setAttribute('role', 'status');
  t.innerHTML = `<span>${esc(msg)}</span>${undo ? '<button type="button">Undo</button>' : ''}`;
  if (undo) t.querySelector('button').onclick = () => { undo(); t.remove(); };
  document.body.appendChild(t);
  setTimeout(() => t.remove(), undo ? 6000 : 2500);
}

boot();
