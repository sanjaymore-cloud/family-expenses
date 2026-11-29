// Two-way sync with the Google Apps Script attached to the family Google Sheet.
// Push: every record changed locally since the last sync.
// Pull: every record the server changed since our last pull (by server revision).
// Conflicts: the edit with the later updatedAt wins.
import { state, persist, normalize } from './store.js';

const TABLES = ['expenses', 'recurring', 'categories'];
let running = null;
let listeners = [];
export function onSyncStatus(fn) { listeners.push(fn); }
function emit() { listeners.forEach(f => { try { f(status()); } catch {} }); }

export function status() {
  if (!state) return { configured: false };
  return {
    configured: !!(state.sync.url && state.sync.token),
    running: !!running,
    pending: Object.keys(state.dirty).length,
    lastSync: state.sync.lastSync,
    lastError: state.sync.lastError,
  };
}

async function call(url, token, action, extra = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 45000);
  try {
    // text/plain avoids a CORS preflight, which Apps Script cannot answer.
    const res = await fetch(url, {
      method: 'POST', redirect: 'follow', signal: ctrl.signal, cache: 'no-store',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ token, action, ...extra }),
    });
    const text = await res.text();
    let j;
    try { j = JSON.parse(text); } catch { throw new Error('Unexpected reply from Google. Check the web app URL and that it is deployed for "Anyone".'); }
    if (!j.ok) throw new Error(j.error === 'unauthorized' ? 'The secret key was rejected.' : j.error || 'Sync failed');
    return j;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('Google did not respond in time.');
    if (e instanceof TypeError) throw new Error(navigator.onLine ? 'Could not reach Google. Check the web app URL.' : 'You are offline.');
    throw e;
  } finally { clearTimeout(timer); }
}

export function validUrl(u) {
  return /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(u);
}

export async function testConnection(url, token) {
  if (!validUrl(url)) throw new Error('That does not look like an Apps Script web app URL (it should end in /exec).');
  await call(url, token, 'ping');
}

export function syncNow() {
  if (!state || !state.sync.url || !state.sync.token) return Promise.resolve(false);
  if (running) return running;
  running = (async () => {
    emit();
    const { url, token } = state.sync;
    try {
      // ---- push ----
      const keys = Object.keys(state.dirty);
      if (keys.length) {
        const changes = {}, sent = {};
        for (const k of keys) {
          const [t, id] = k.split(':');
          const rec = state.tables[t]?.[id];
          if (!rec) { delete state.dirty[k]; continue; }
          (changes[t] ||= []).push(rec);
          sent[k] = rec.updatedAt;
        }
        const r = await call(url, token, 'push', { changes });
        for (const k of Object.keys(sent)) {
          const [t, id] = k.split(':');
          if (state.tables[t][id]?.updatedAt === sent[k]) delete state.dirty[k];
        }
        // Server had a newer copy: take it.
        for (const [t, recs] of Object.entries(r.rejected || {})) {
          if (!TABLES.includes(t)) continue;
          for (const rec of recs) {
            const n = normalize(rec);
            const local = state.tables[t][n.id];
            if (!local || local.updatedAt <= n.updatedAt) { state.tables[t][n.id] = n; delete state.dirty[t + ':' + n.id]; }
          }
        }
      }
      // ---- pull ----
      const p = await call(url, token, 'pull', { since: state.sync.lastRev || 0 });
      for (const [t, recs] of Object.entries(p.changes || {})) {
        if (!TABLES.includes(t)) continue;
        for (const rec of recs) {
          const n = normalize(rec);
          if (!n.id) continue;
          const local = state.tables[t][n.id];
          if (local && state.dirty[t + ':' + n.id] && local.updatedAt > n.updatedAt) continue;
          state.tables[t][n.id] = n;
          if (local && local.updatedAt <= n.updatedAt) delete state.dirty[t + ':' + n.id];
        }
      }
      state.sync.lastRev = Number(p.rev) || state.sync.lastRev;
      state.sync.lastSync = Date.now();
      state.sync.lastError = '';
      await persist();
      return true;
    } catch (e) {
      state.sync.lastError = e.message;
      await persist();
      return false;
    } finally {
      running = null;
      emit();
    }
  })();
  return running;
}

// Setup code = one string holding URL + key, to make setting up the second phone easy.
export function makeSetupCode(url, token) { return 'FE1.' + btoa(JSON.stringify({ u: url, t: token })); }
export function readSetupCode(code) {
  code = code.trim();
  if (!code.startsWith('FE1.')) return null;
  try { const o = JSON.parse(atob(code.slice(4))); return o.u && o.t ? { url: o.u, token: o.t } : null; } catch { return null; }
}
