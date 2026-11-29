// Encrypted local storage.
// All app data lives in one object that is encrypted with AES-256-GCM using a key
// derived from the user's PIN/password (PBKDF2-SHA256). Nothing readable is stored
// on the device except the lock type and failed-attempt counter.
import { DEFAULT_CATEGORIES, uid, addMonths, thisMonth } from './util.js';

const DB_NAME = 'family-expenses';
const KDF_ITERATIONS = 400000;
const enc = new TextEncoder(), dec = new TextDecoder();

// ---------- IndexedDB key/value ----------
let dbp;
function db() {
  dbp ??= new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function kv(mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const tx = d.transaction('kv', mode);
    const req = fn(tx.objectStore('kv'));
    tx.oncomplete = () => res(req.result);
    tx.onerror = () => rej(tx.error);
  });
}
const kvGet = k => kv('readonly', s => s.get(k));
const kvSet = (k, v) => kv('readwrite', s => s.put(v, k));

// ---------- crypto ----------
const b64 = u8 => btoa(String.fromCharCode(...u8));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

async function deriveKey(secret, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', enc.encode(secret), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

// ---------- session ----------
let key = null, salt = null, iterations = KDF_ITERATIONS;
export let state = null;

export async function hasVault() { return !!(await kvGet('vault')); }
export function isUnlocked() { return !!key; }
export function lockKind() { try { return localStorage.getItem('fe.lockKind') || 'pin'; } catch { return 'pin'; } }

function nextMonth() { return addMonths(thisMonth(), 1); }

function freshState(name) {
  const s = {
    v: 1,
    profile: { name },
    settings: { autoLockMin: 5 },
    sync: { url: '', token: '', lastRev: 0, lastSync: 0, lastError: '' },
    tables: { expenses: {}, recurring: {}, categories: {} },
    dirty: {},
    templates: [],
  };
  // Fixed ids + updatedAt=1 so two phones seeding the same defaults don't create duplicates.
  DEFAULT_CATEGORIES.forEach(([id, n], i) => {
    s.tables.categories[id] = { id, name: n, order: i, hidden: false, updatedAt: 1, updatedBy: name, deleted: false };
    s.dirty['categories:' + id] = 1;
  });
  for (const [id, n] of [['rec-cook', 'Cook'], ['rec-cleaner', 'Cleaner']]) {
    s.tables.recurring[id] = {
      id, name: n, kind: 'salary', amount: 0, frequency: 1, anchorMonth: 1, dueDay: 1, remindDays: 2,
      category: 'Salaries', startMonth: nextMonth(), active: true, notes: '',
      updatedAt: 1, updatedBy: name, deleted: false,
    };
    s.dirty['recurring:' + id] = 1;
  }
  return s;
}

export async function createVault(secret, kind, name) {
  salt = crypto.getRandomValues(new Uint8Array(16));
  iterations = KDF_ITERATIONS;
  key = await deriveKey(secret, salt, iterations);
  state = freshState(name);
  try { localStorage.setItem('fe.lockKind', kind); } catch {}
  await persist();
}

export async function unlock(secret) {
  const v = await kvGet('vault');
  if (!v) throw new Error('No data');
  const s = unb64(v.salt), k = await deriveKey(secret, s, v.iter);
  let plain;
  try {
    plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(v.iv) }, k, unb64(v.ct));
  } catch { return false; } // wrong PIN -> GCM auth fails
  key = k; salt = s; iterations = v.iter;
  state = JSON.parse(dec.decode(plain));
  return true;
}

export async function changeSecret(oldSecret, newSecret, kind) {
  const v = await kvGet('vault');
  const k = await deriveKey(oldSecret, unb64(v.salt), v.iter);
  try { await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(v.iv) }, k, unb64(v.ct)); } catch { return false; }
  salt = crypto.getRandomValues(new Uint8Array(16));
  iterations = KDF_ITERATIONS;
  key = await deriveKey(newSecret, salt, iterations);
  try { localStorage.setItem('fe.lockKind', kind); } catch {}
  await persist();
  return true;
}

export async function verifySecret(secret) {
  const v = await kvGet('vault');
  const k = await deriveKey(secret, unb64(v.salt), v.iter);
  try { await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(v.iv) }, k, unb64(v.ct)); return true; } catch { return false; }
}

export function lock() { key = null; state = null; }

let saving = Promise.resolve();
export function persist() {
  if (!key) return saving;
  const snapshot = JSON.stringify(state), k = key, sl = salt, it = iterations;
  saving = saving.then(async () => {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, enc.encode(snapshot)));
    await kvSet('vault', { v: 1, salt: b64(sl), iter: it, iv: b64(iv), ct: b64(ct) });
  }).catch(e => console.error('save failed', e));
  return saving;
}

export async function wipe() {
  lock();
  const d = await db(); d.close(); dbp = null;
  await new Promise(res => { const r = indexedDB.deleteDatabase(DB_NAME); r.onsuccess = r.onerror = r.onblocked = () => res(); });
  try { ['fe.lockKind', 'fe.fails', 'fe.lockUntil'].forEach(k => localStorage.removeItem(k)); } catch {}
}

// ---------- failed attempts (brute-force slowdown) ----------
export function lockoutRemaining() {
  try { return Math.max(0, Number(localStorage.getItem('fe.lockUntil') || 0) - Date.now()); } catch { return 0; }
}
export function recordFail() {
  try {
    const n = Number(localStorage.getItem('fe.fails') || 0) + 1;
    localStorage.setItem('fe.fails', n);
    if (n >= 5) localStorage.setItem('fe.lockUntil', Date.now() + Math.min(30000 * 2 ** (n - 5), 3600000));
    return n;
  } catch { return 0; }
}
export function clearFails() { try { localStorage.removeItem('fe.fails'); localStorage.removeItem('fe.lockUntil'); } catch {} }

// ---------- data access ----------
export const NUMERIC = new Set(['amount', 'createdAt', 'updatedAt', 'serverRev', 'frequency', 'anchorMonth', 'dueDay', 'remindDays', 'order']);
export const BOOLEAN = new Set(['deleted', 'active', 'hidden']);
export function normalize(rec) {
  const o = {};
  for (const [k, v0] of Object.entries(rec)) {
    let v = v0;
    if (NUMERIC.has(k)) v = v === '' || v == null ? 0 : Number(v);
    else if (BOOLEAN.has(k)) v = v === true || v === 'TRUE' || v === 'true';
    else { v = v == null ? '' : String(v); if (/^'[=+\-@]/.test(v)) v = v.slice(1); }
    o[k] = v;
  }
  return o;
}

let onChange = () => {};
export function setOnChange(fn) { onChange = fn; }

export function all(table) {
  return Object.values(state.tables[table]).filter(r => !r.deleted);
}
export function get(table, id) { const r = state.tables[table][id]; return r && !r.deleted ? r : null; }

export function save(table, rec) {
  const now = Date.now();
  const prev = state.tables[table][rec.id];
  const r = { ...(prev || {}), ...rec };
  r.id ||= uid();
  if (!prev && table === 'expenses') r.createdAt = now;
  r.updatedAt = Math.max(now, (prev?.updatedAt || 0) + 1);
  r.updatedBy = state.profile.name;
  r.deleted = !!r.deleted;
  state.tables[table][r.id] = r;
  state.dirty[table + ':' + r.id] = 1;
  persist();
  onChange(table);
  return r;
}
export function remove(table, id) {
  const r = state.tables[table][id];
  if (r) save(table, { ...r, deleted: true });
}

export function categories() {
  return all('categories').sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
}
export function users() {
  const set = new Set([state.profile.name]);
  for (const e of all('expenses')) if (e.user) set.add(e.user);
  return [...set];
}
