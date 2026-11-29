/**
 * Family Expenses – Google Sheet backend.
 *
 * Paste this whole file into Extensions → Apps Script of your Google Sheet,
 * run setup() once, then Deploy → New deployment → Web app
 * (Execute as: Me, Who has access: Anyone). See README for full steps.
 *
 * Security: every request must carry the secret key created by setup().
 * The key is stored in Script Properties (never in the sheet). Without it,
 * nobody can read or change anything.
 */

var TABLES = {
  expenses: {
    sheet: 'Expenses',
    cols: ['id', 'date', 'amount', 'category', 'method', 'merchant', 'note', 'user', 'recurringId', 'period',
      'createdAt', 'updatedAt', 'updatedBy', 'deleted', 'serverRev'],
    headers: ['ID', 'Date', 'Amount (₹)', 'Category', 'Paid with', 'Shop / paid to', 'Note', 'Spent by', 'Regular payment ID', 'For period',
      'Created (ms)', 'Updated (ms)', 'Updated by', 'Deleted', 'Rev'],
  },
  recurring: {
    sheet: 'Regular Payments',
    cols: ['id', 'name', 'kind', 'amount', 'frequency', 'anchorMonth', 'dueDay', 'remindDays', 'category', 'startMonth',
      'active', 'notes', 'updatedAt', 'updatedBy', 'deleted', 'serverRev'],
    headers: ['ID', 'Name', 'Type', 'Amount (₹)', 'Every N months', 'Due month (1-12)', 'Due day', 'Remind days before', 'Category', 'Start month',
      'Active', 'Notes', 'Updated (ms)', 'Updated by', 'Deleted', 'Rev'],
  },
  categories: {
    sheet: 'Categories',
    cols: ['id', 'name', 'order', 'hidden', 'updatedAt', 'updatedBy', 'deleted', 'serverRev'],
    headers: ['ID', 'Name', 'Order', 'Hidden', 'Updated (ms)', 'Updated by', 'Deleted', 'Rev'],
  },
};
var NUMERIC = { amount: 1, createdAt: 1, updatedAt: 1, serverRev: 1, frequency: 1, anchorMonth: 1, dueDay: 1, remindDays: 1, order: 1 };
var BOOLEAN = { deleted: 1, active: 1, hidden: 1 };
var MAX_BODY = 3 * 1024 * 1024;

// ===================================================================
// One-time setup – run this from the editor (select "setup", press Run)
// ===================================================================
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ss.setSpreadsheetTimeZone(Session.getScriptTimeZone());
  Object.keys(TABLES).forEach(function (t) { sheetFor_(t); });
  buildSummary_();
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('API_TOKEN')) props.setProperty('API_TOKEN', newToken_());
  if (!props.getProperty('REV')) props.setProperty('REV', '0');
  if (!props.getProperty('REMINDER_EMAILS')) props.setProperty('REMINDER_EMAILS', Session.getEffectiveUser().getEmail());
  // daily reminder job at ~7 AM
  ScriptApp.getProjectTriggers().forEach(function (tr) { if (tr.getHandlerFunction() === 'dailyJob') ScriptApp.deleteTrigger(tr); });
  ScriptApp.newTrigger('dailyJob').timeBased().everyDays(1).atHour(7).create();
  calendar_();
  var s1 = ss.getSheets()[0];
  if (s1.getName() === 'Sheet1' && s1.getLastRow() === 0) ss.deleteSheet(s1);
  Logger.log('✅ Setup complete.');
  Logger.log('Your SECRET KEY (keep it private): ' + props.getProperty('API_TOKEN'));
  Logger.log('Reminder emails go to: ' + props.getProperty('REMINDER_EMAILS') + '  (change with setReminderEmails)');
}

/** Show the secret key again. */
function showToken() { Logger.log(PropertiesService.getScriptProperties().getProperty('API_TOKEN')); }

/** Make a new secret key (use if it leaked). Both phones must reconnect afterwards. */
function rotateToken() {
  PropertiesService.getScriptProperties().setProperty('API_TOKEN', newToken_());
  Logger.log('New SECRET KEY: ' + PropertiesService.getScriptProperties().getProperty('API_TOKEN'));
}

/** Edit the emails below and run this to choose who gets the morning reminder email. */
function setReminderEmails() {
  var emails = 'you@gmail.com, son@gmail.com';
  PropertiesService.getScriptProperties().setProperty('REMINDER_EMAILS', emails);
  Logger.log('Reminder emails: ' + emails);
}

function newToken_() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
}

// ===================================================================
// Web app API
// ===================================================================
function doGet() {
  return ContentService.createTextOutput('Family Expenses API is running.');
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) return json_({ ok: false, error: 'empty request' });
    if (e.postData.contents.length > MAX_BODY) return json_({ ok: false, error: 'request too large' });
    var body = JSON.parse(e.postData.contents);
    if (!checkToken_(body.token)) { Utilities.sleep(800); return json_({ ok: false, error: 'unauthorized' }); }
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(25000)) return json_({ ok: false, error: 'busy, try again' });
    try {
      switch (body.action) {
        case 'ping': return json_({ ok: true, rev: rev_() });
        case 'push': return json_(push_(body.changes || {}));
        case 'pull': return json_(pull_(Number(body.since) || 0));
        default: return json_({ ok: false, error: 'unknown action' });
      }
    } finally { lock.releaseLock(); }
  } catch (err) {
    return json_({ ok: false, error: 'server error: ' + (err && err.message ? err.message : err) });
  }
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function checkToken_(given) {
  var real = PropertiesService.getScriptProperties().getProperty('API_TOKEN');
  if (!real || typeof given !== 'string' || given.length !== real.length) return false;
  var diff = 0;
  for (var i = 0; i < real.length; i++) diff |= real.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

function rev_() { return Number(PropertiesService.getScriptProperties().getProperty('REV') || 0); }

function push_(changes) {
  var rev = rev_() + 1;
  var rejected = {};
  var wrote = false;
  Object.keys(changes).forEach(function (t) {
    if (!TABLES.hasOwnProperty(t)) return;
    var recs = changes[t];
    if (!Array.isArray(recs)) return;
    if (recs.length > 5000) throw new Error('too many records');
    var cols = TABLES[t].cols, sh = sheetFor_(t);
    var data = sh.getDataRange().getValues();
    var idx = {};
    for (var i = 1; i < data.length; i++) if (data[i][0] !== '') idx[String(data[i][0])] = i;
    var uCol = cols.indexOf('updatedAt');
    var appends = [];
    recs.forEach(function (rec) {
      if (!rec || typeof rec.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(rec.id)) return;
      var row = cols.map(function (c) { return c === 'serverRev' ? rev : toCell_(c, rec[c]); });
      var at = idx[rec.id];
      if (at === undefined) {
        appends.push(row);
        idx[rec.id] = -1 - (appends.length - 1); // pending append
      } else if (at < 0) {
        appends[-1 - at] = row; // same id twice in one batch: keep the later one
      } else if (Number(data[at][uCol]) >= Number(rec.updatedAt)) {
        (rejected[t] = rejected[t] || []).push(rowToObj_(cols, data[at]));
        return;
      } else {
        sh.getRange(at + 1, 1, 1, cols.length).setValues([row]);
        data[at] = row;
      }
      wrote = true;
    });
    if (appends.length) {
      var start = sh.getLastRow() + 1;
      var need = start + appends.length - 1 - sh.getMaxRows();
      if (need > 0) sh.insertRowsAfter(sh.getMaxRows(), need + 500); // new rows inherit the column formats
      sh.getRange(start, 1, appends.length, cols.length).setValues(appends);
    }
  });
  if (wrote) PropertiesService.getScriptProperties().setProperty('REV', String(rev));
  return { ok: true, rev: wrote ? rev : rev - 1, rejected: rejected };
}

function pull_(since) {
  var out = {};
  Object.keys(TABLES).forEach(function (t) {
    var cols = TABLES[t].cols, sh = sheetFor_(t);
    var data = sh.getDataRange().getValues();
    var rCol = cols.indexOf('serverRev');
    var list = [];
    for (var i = 1; i < data.length; i++) {
      if (data[i][0] === '') continue;
      if (Number(data[i][rCol]) > since) list.push(rowToObj_(cols, data[i]));
    }
    out[t] = list;
  });
  return { ok: true, rev: rev_(), changes: out };
}

function toCell_(col, v) {
  if (v === null || v === undefined) return '';
  if (NUMERIC[col]) { var n = Number(v); return isFinite(n) ? n : 0; }
  if (BOOLEAN[col]) return v === true || v === 'TRUE' || v === 'true' ? 'TRUE' : 'FALSE';
  var s = String(v).slice(0, 1000);
  if (/^[=+\-@]/.test(s)) s = "'" + s; // never let text become a formula
  return s;
}

function rowToObj_(cols, row) {
  var o = {};
  var tz = Session.getScriptTimeZone();
  for (var i = 0; i < cols.length; i++) {
    var v = row[i];
    if (v instanceof Date) v = Utilities.formatDate(v, tz, cols[i] === 'period' || cols[i] === 'startMonth' ? 'yyyy-MM' : 'yyyy-MM-dd');
    if (typeof v === 'string' && /^'[=+\-@]/.test(v)) v = v.slice(1);
    o[cols[i]] = v;
  }
  return o;
}

function sheetFor_(t) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var def = TABLES[t];
  var sh = ss.getSheetByName(def.sheet);
  if (!sh) {
    sh = ss.insertSheet(def.sheet);
    sh.getRange(1, 1, 1, def.headers.length).setValues([def.headers]).setFontWeight('bold').setBackground('#e8f0fe');
    sh.setFrozenRows(1);
    // Text columns stay as plain text so dates/periods are not reinterpreted.
    def.cols.forEach(function (c, i) {
      sh.getRange(2, i + 1, sh.getMaxRows() - 1, 1).setNumberFormat(NUMERIC[c] ? (c === 'amount' ? '#,##0.00' : '0') : '@');
    });
    [ 'id', 'createdAt', 'updatedAt', 'serverRev', 'recurringId' ].forEach(function (c) {
      var i = def.cols.indexOf(c);
      if (i >= 0) sh.hideColumns(i + 1);
    });
  }
  return sh;
}

function buildSummary_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName('Summary') || ss.insertSheet('Summary', 0);
  sh.clear();
  sh.getRange('A1').setValue('Monthly spending by category').setFontWeight('bold');
  sh.getRange('A2').setFormula(
    "=IFERROR(QUERY({ARRAYFORMULA(LEFT(Expenses!B2:B,7)),Expenses!D2:D,Expenses!C2:C,Expenses!N2:N}," +
    "\"select Col1, sum(Col3) where Col1 <> '' and Col4 <> 'TRUE' group by Col1 pivot Col2 order by Col1 desc label Col1 'Month'\",0),\"No data yet\")");
  sh.getRange('A30').setValue('Monthly spending by person').setFontWeight('bold');
  sh.getRange('A31').setFormula(
    "=IFERROR(QUERY({ARRAYFORMULA(LEFT(Expenses!B2:B,7)),Expenses!H2:H,Expenses!C2:C,Expenses!N2:N}," +
    "\"select Col1, sum(Col3) where Col1 <> '' and Col4 <> 'TRUE' group by Col1 pivot Col2 order by Col1 desc label Col1 'Month'\",0),\"No data yet\")");
}

// ===================================================================
// Reminders: Google Calendar events + morning email
// ===================================================================
function calendar_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('CAL_ID');
  var cal = id ? CalendarApp.getCalendarById(id) : null;
  if (!cal) {
    cal = CalendarApp.createCalendar('Family Expenses – Payments', { color: CalendarApp.Color.BLUE });
    props.setProperty('CAL_ID', cal.getId());
  }
  return cal;
}

function readTable_(t) {
  var cols = TABLES[t].cols, data = sheetFor_(t).getDataRange().getValues(), out = [];
  for (var i = 1; i < data.length; i++) {
    if (data[i][0] === '') continue;
    var o = rowToObj_(cols, data[i]);
    Object.keys(o).forEach(function (k) {
      if (NUMERIC[k]) o[k] = Number(o[k]) || 0;
      else if (BOOLEAN[k]) o[k] = o[k] === true || o[k] === 'TRUE';
      else o[k] = String(o[k]);
    });
    if (!o.deleted) out.push(o);
  }
  return out;
}

function pad_(n) { return (n < 10 ? '0' : '') + n; }
function addMonths_(ym, n) {
  var y = +ym.slice(0, 4), m = +ym.slice(5, 7) + n;
  y += Math.floor((m - 1) / 12); m = ((m - 1) % 12 + 12) % 12 + 1;
  return y + '-' + pad_(m);
}

/** Runs every morning (and can be run by hand to test). */
function dailyJob() {
  var tz = Session.getScriptTimeZone();
  var now = new Date();
  var today = Utilities.formatDate(now, tz, 'yyyy-MM-dd');
  var thisYm = today.slice(0, 7);
  var recs = readTable_('recurring'), exps = readTable_('expenses');
  var paid = {};
  exps.forEach(function (e) { if (e.recurringId) { var k = e.recurringId + '|' + e.period; paid[k] = (paid[k] || 0) + e.amount; } });

  var dues = [];
  recs.forEach(function (r) {
    if (!r.active) return;
    var f = r.frequency || 1;
    for (var k = -3; k <= 2; k++) {
      var ym = addMonths_(thisYm, k);
      if (r.startMonth && ym < r.startMonth) continue;
      var m = +ym.slice(5, 7);
      if ((((m - (r.anchorMonth || 1)) % f) + f) % f !== 0) continue;
      var dim = new Date(+ym.slice(0, 4), m, 0).getDate();
      var date = ym + '-' + pad_(Math.min(r.dueDay || 1, dim));
      var p = paid[r.id + '|' + ym] || 0;
      var isPaid = r.amount > 0 ? p >= r.amount : p > 0;
      var daysLeft = Math.round((new Date(date + 'T00:00:00') - new Date(today + 'T00:00:00')) / 86400000);
      dues.push({ r: r, period: ym, date: date, paid: p, isPaid: isPaid, daysLeft: daysLeft });
    }
  });

  syncCalendar_(dues);

  var attention = dues.filter(function (d) { return !d.isPaid && d.daysLeft <= (d.r.remindDays || 0) && d.daysLeft >= -90; })
    .sort(function (a, b) { return a.date < b.date ? -1 : 1; });
  var emails = PropertiesService.getScriptProperties().getProperty('REMINDER_EMAILS');
  if (attention.length && emails) {
    var fmt = function (n) { return '₹' + Number(n).toLocaleString('en-IN'); };
    var lines = attention.map(function (d) {
      var when = d.daysLeft < 0 ? 'OVERDUE by ' + (-d.daysLeft) + ' day(s)' : d.daysLeft === 0 ? 'due TODAY' : 'due in ' + d.daysLeft + ' day(s)';
      return '• ' + d.r.name + ' – ' + (d.r.amount ? fmt(d.r.amount) : 'amount not set') + ' – ' + when + ' (' + d.date + ')' +
        (d.paid ? ' – paid so far ' + fmt(d.paid) : '');
    });
    MailApp.sendEmail({
      to: emails,
      subject: 'Family Expenses: ' + attention.length + ' payment' + (attention.length > 1 ? 's' : '') + ' need attention',
      body: 'Good morning!\n\nThese payments need attention:\n\n' + lines.join('\n') +
        '\n\nOpen the Family Expenses app and tap Pay to record them.\n',
    });
  }
}

function syncCalendar_(dues) {
  var cal = calendar_();
  var props = PropertiesService.getScriptProperties();
  var map = JSON.parse(props.getProperty('EVENTS') || '{}');
  var tz = Session.getScriptTimeZone();
  var seen = {};
  dues.forEach(function (d) {
    var key = d.r.id + '|' + d.period;
    seen[key] = 1;
    var title = (d.isPaid ? '✅ Paid: ' : '💰 Pay: ') + d.r.name + (d.r.amount ? ' ₹' + Number(d.r.amount).toLocaleString('en-IN') : '');
    var ev = map[key] ? safeEvent_(cal, map[key]) : null;
    if (!ev) {
      if (d.isPaid || d.daysLeft < -3) return; // don't create events for things already done/old
      var start = new Date(d.date + 'T09:00:00');
      ev = cal.createEvent(title, start, new Date(start.getTime() + 30 * 60000), { description: d.r.notes || '' });
      map[key] = ev.getId();
    } else if (ev.getTitle() !== title) {
      ev.setTitle(title);
    }
    ev.removeAllReminders();
    if (!d.isPaid) {
      var days = Math.min(Math.max(d.r.remindDays || 0, 0), 27);
      if (days > 0) ev.addPopupReminder(days * 1440);
      ev.addPopupReminder(0);
    }
  });
  // Remove future events for items that were deleted, paused or rescheduled.
  var today = Utilities.formatDate(new Date(), tz, 'yyyy-MM');
  Object.keys(map).forEach(function (key) {
    var period = key.split('|')[1];
    if (seen[key]) return;
    if (period >= today) { var ev = safeEvent_(cal, map[key]); if (ev) ev.deleteEvent(); delete map[key]; }
    else if (period < addMonths_(today, -6)) delete map[key];
  });
  props.setProperty('EVENTS', JSON.stringify(map));
}

function safeEvent_(cal, id) {
  try { return cal.getEventById(id); } catch (e) { return null; }
}
