/**
 * GRD Owner App - privacy split (built by Skin, the AIGL app agent). See Privacy-Design.md.
 *
 * TWO spreadsheets, both owned by Paul:
 *   PRIVATE  "GRD Construction - CRM" (this script is bound to it): Leads, Calls, Estimates, Estimate Lines,
 *            Invoices, Items, Appointments, Photos (with job names), Stats, QuickBooks... NEVER shared with AIGL
 *            (except a logged, 24-hour "Support access" that Paul turns on himself).
 *   SHARED   "GRD <-> AIGL": AIGL Summary (counts and $ only), Approvals, Requests, Asks, Photos for website, Messages,
 *            Stats / StatsRaw (Facebook and Google page numbers).
 *            Shared with AIGL_EMAIL. This is the ONLY spreadsheet AIGL (Jason, the Command Center, Webby,
 *            Highlight) reads or writes.
 * Approvals, Requests, Asks and Messages LIVE in the shared sheet (the app reads and writes them there).
 * The AIGL Summary and Photos for website are written FROM the private sheet by syncShared() (hourly trigger).
 */

// AIGL's Google account that gets the shared sheet, website photo files and (only when Paul allows it) support access.
var AIGL_EMAIL = 'boboinchaos@gmail.com';
var SHARED_TITLE = 'GRD <-> AIGL (shared with AIGL, no customer info)';
var SUPPORT_HOURS = 24;
// Town-level areas for the summary. Anything else is counted as "Other area". Never a street address.
var AREAS = ['Clanton', 'Jemison', 'Thorsby', 'Maplesville', 'Verbena', 'Billingsley', 'Marbury', 'Prattville', 'Alabaster', 'Calera',
  'Montevallo', 'Columbiana', 'Pelham', 'Helena', 'Wilsonville', 'Randolph', 'Stanton', 'Lake Mitchell', 'Lay Lake'];

// Social stats (Stats, StatsRaw) are public-page numbers, not customer data, so they live in the shared sheet too:
// AIGL's Make scenario writes StatsRaw there without needing the private CRM.
var SHARED_TABS = ['Approvals', 'Requests', 'Asks', 'Messages', 'AIGL Summary', 'Photos for website', 'Stats', 'StatsRaw'];
// These must NEVER exist in the shared sheet (the Command Center refuses a sheet that has them).
var NEVER_SHARED = ['Leads', 'Calls', 'Customers', 'Estimates', 'Estimate Lines', 'Invoices', 'Items', 'Appointments', 'QuickBooks'];

function sharedId_() { return PropertiesService.getScriptProperties().getProperty('SHARED_SHEET_ID') || ''; }
var BOOKS_ = {};
/** The spreadsheet a tab lives in. Shared tabs go to the GRD <-> AIGL sheet once it exists. */
function bookFor_(name) {
  if (SHARED_TABS.indexOf(name) > -1 && sharedId_()) {
    if (!BOOKS_.shared) BOOKS_.shared = SpreadsheetApp.openById(sharedId_());
    return BOOKS_.shared;
  }
  return ss_();
}
function sh_(name) { return bookFor_(name).getSheetByName(name); }
function tabUrl_(name) { var b = bookFor_(name), s = b.getSheetByName(name); return b.getUrl() + (s ? '#gid=' + s.getSheetId() : ''); }

/** Creates the shared sheet (once) and moves Approvals / Requests / Asks / Messages rows into it. */
function setupSharedSheet_() {
  var p = PropertiesService.getScriptProperties(), id = sharedId_(), book;
  if (id) { try { book = SpreadsheetApp.openById(id); } catch (e) { id = ''; } }
  if (!id) {
    book = SpreadsheetApp.create(SHARED_TITLE);
    p.setProperty('SHARED_SHEET_ID', book.getId());
    try { DriveApp.getFileById(book.getId()).moveTo(rootFolder_()); } catch (e) {}
  }
  BOOKS_.shared = book;
  // Move rows that an older version kept in the private sheet.
  ['Approvals', 'Requests', 'Asks', 'Messages', 'Stats', 'StatsRaw'].forEach(function (name) {
    var old = ss_().getSheetByName(name);
    if (!old) return;
    var dest = book.getSheetByName(name) || book.insertSheet(name);
    if (old.getLastRow() > 0 && dest.getLastRow() <= 1) {
      var v = old.getDataRange().getValues();
      dest.clearContents();
      dest.getRange(1, 1, v.length, v[0].length).setValues(v);
      Logger.log('Moved ' + (v.length - 1) + ' rows of ' + name + ' to the shared sheet.');
    }
    old.setName('OLD ' + name + ' (moved to shared sheet, delete after checking)');
  });
  NEVER_SHARED.forEach(function (n) { if (book.getSheetByName(n)) throw new Error('The shared sheet has a "' + n + '" tab. Delete it: customer data must never be in the shared sheet.'); });
  var blank = book.getSheetByName('Sheet1');
  if (blank && book.getSheets().length > 1 && blank.getLastRow() === 0) book.deleteSheet(blank);
  if (AIGL_EMAIL) {
    try { book.addEditor(AIGL_EMAIL); } catch (e) { Logger.log('Could not share with ' + AIGL_EMAIL + ': ' + e.message); }
  }
  Logger.log('Shared sheet: ' + book.getUrl() + (AIGL_EMAIL ? ' (shared with ' + AIGL_EMAIL + ')' : ' (set AIGL_EMAIL in Shared.gs, then run setupOwnerApp again to share it)'));
  return book;
}

// ---------------------------------------------------------------------
// syncShared: hourly. Summary + website photos + support-access expiry.
// ---------------------------------------------------------------------
function syncShared() {
  // Trigger handler; returns nothing and runs at most every 5 minutes (it could be called from outside the app).
  var c = CacheService.getScriptCache();
  if (c.get('SYNC_RAN')) return;
  c.put('SYNC_RAN', '1', 300);
  if (!sharedId_()) return;
  var book = bookFor_(TABS.summary);
  NEVER_SHARED.forEach(function (n) { if (book.getSheetByName(n)) throw new Error('Shared sheet has a private tab "' + n + '". Not syncing until it is removed.'); });
  checkSupportExpiry_();
  writeSummary_();
  syncWebsitePhotos_();
}

/** Town-level area from a free-text address. Never returns anything finer than a town name. */
function area_(txt) {
  var t = String(txt || '').toLowerCase();
  for (var i = 0; i < AREAS.length; i++) if (t.indexOf(AREAS[i].toLowerCase()) > -1) return AREAS[i];
  return t ? 'Other area' : 'Unknown';
}
function tally_(rows, fn) { var m = {}; rows.forEach(function (r) { var k = fn(r) || 'Unknown'; m[k] = (m[k] || 0) + 1; }); return m; }

/**
 * The AIGL Summary as Key | Value rows: counts and dollar totals ONLY. No names, phones, emails, addresses, notes,
 * or IDs that point at a person. Keys are stable snake_case; breakdowns use "key.Bucket" (e.g. leads_month_by_source.Phone-Paula).
 */
function summaryRows_() {
  var now = new Date(), t0 = new Date(now); t0.setHours(0, 0, 0, 0);
  var w0 = new Date(t0); w0.setDate(w0.getDate() - (w0.getDay() + 6) % 7);
  var m0 = new Date(now.getFullYear(), now.getMonth(), 1);
  var inM = function (v) { var d = v ? new Date(v) : null; return d && d >= m0; };
  var out = [], add = function (k, v) { out.push([k, typeof v === 'number' ? Math.round(v * 100) / 100 : v]); };
  var sum = function (rs, k) { return rs.reduce(function (a, r) { return a + (Number(r[k]) || 0); }, 0); };

  add('as_of', now);
  var L = rows_(TABS.leads).filter(function (r) { return String(r['Lead ID']).indexOf('SAMPLE') !== 0; });
  var since = function (d) { return L.filter(function (r) { return new Date(r['Created']) >= d; }); };
  add('leads_today', since(t0).length); add('leads_week', since(w0).length); add('leads_month', since(m0).length);
  add('callbacks_due', L.filter(function (r) { return r['Status'] === 'New' || r['Status'] === 'Contacted'; }).length);
  var LT = since(t0);
  var tSrc = tally_(LT, function (r) { return String(r['Source'] || '').trim(); });
  Object.keys(tSrc).sort().forEach(function (k) { add('leads_today_by_source.' + k, tSrc[k]); });
  var tJob = tally_(LT, function (r) { return String(r['Project type'] || '').trim(); });
  Object.keys(tJob).sort().forEach(function (k) { add('leads_today_by_job_type.' + k, tJob[k]); });
  var LM = since(m0);
  var bySrc = tally_(LM, function (r) { return String(r['Source'] || '').trim(); });
  Object.keys(bySrc).sort().forEach(function (k) { add('leads_month_by_source.' + k, bySrc[k]); });
  var byJob = tally_(LM, function (r) { return String(r['Project type'] || '').trim(); });
  Object.keys(byJob).sort().forEach(function (k) { add('leads_month_by_job_type.' + k, byJob[k]); });
  var byArea = tally_(LM, function (r) { return area_(r['Town / address']); });
  Object.keys(byArea).sort().forEach(function (k) { add('leads_month_by_area.' + k, byArea[k]); });
  var st = tally_(L, function (r) { return r['Status']; });
  Object.keys(st).sort().forEach(function (k) { add('leads_by_status.' + k, st[k]); });

  var C = rows_(TABS.calls);
  add('paula_calls_today', C.filter(function (r) { return new Date(r['Call time']) >= t0; }).length);
  add('paula_calls_month', C.filter(function (r) { return new Date(r['Call time']) >= m0; }).length);

  var E = rows_(TABS.estimates);
  var es = E.filter(function (r) { return r['Status'] !== 'Draft' && inM(r['Sent date']); });
  var ea = E.filter(function (r) { return r['Status'] === 'Accepted' && inM(r['Accepted date']); });
  var eo = E.filter(function (r) { return r['Status'] === 'Sent'; });
  add('estimates_sent_month_count', es.length); add('estimates_sent_month_amount', sum(es, 'Total'));
  add('estimates_accepted_month_count', ea.length); add('estimates_accepted_month_amount', sum(ea, 'Total'));
  add('estimates_waiting_count', eo.length); add('estimates_waiting_amount', sum(eo, 'Total'));
  var srcWon = tally_(ea, function (r) { return r['Lead source'] || 'Unknown'; });
  Object.keys(srcWon).sort().forEach(function (k) {
    add('estimates_accepted_month_by_source.' + k + '.count', srcWon[k]);
    add('estimates_accepted_month_by_source.' + k + '.amount', sum(ea.filter(function (r) { return (r['Lead source'] || 'Unknown') === k; }), 'Total'));
  });

  var I = rows_(TABS.invoices).filter(function (r) { return r['Status'] !== 'Void' && r['Status'] !== 'Draft'; });
  var open = I.filter(function (r) { return Number(r['Balance']) > 0; });
  var late = open.filter(function (r) { return r['Due date'] && new Date(r['Due date']) < t0; });
  add('invoices_outstanding_count', open.length); add('invoices_outstanding_amount', sum(open, 'Balance'));
  add('invoices_overdue_count', late.length); add('invoices_overdue_amount', sum(late, 'Balance'));
  var ms = moneySummary_();
  add('collected_month_amount', ms.collected); add('collected_month_source', ms.collectedSource);

  var A = appointments_();
  add('appointments_need_paul', A.filter(function (a) { return a.needsPaul; }).length);
  add('appointments_upcoming', A.filter(function (a) { return !a.needsPaul && new Date(a.start) >= now; }).length);
  add('appointments_auto_booked', A.filter(function (a) { return a.auto && new Date(a.start) >= now; }).length);

  var q = qboBrief_();
  add('quickbooks_status', q.lastError ? 'Error' : q.connected ? 'Connected' : 'Not connected');
  add('quickbooks_last_sync', q.lastSync || '');
  add('photos_uploaded_month', rows_(TABS.photos).filter(function (r) { return inM(r['Uploaded']); }).length);
  var sup = supportStatus_();
  add('support_access', sup.on ? 'ON until ' + sup.until : 'Off');
  return out;
}
function writeSummary_() {
  var book = bookFor_(TABS.summary), sh = book.getSheetByName(TABS.summary) || book.insertSheet(TABS.summary, 0);
  var data = [['Key', 'Value']].concat(summaryRows_());
  sh.clearContents();
  sh.getRange(1, 1, data.length, 2).setValues(data);
  sh.getRange(1, 1, 1, 2).setFontWeight('bold').setBackground('#0E0E10').setFontColor('#FFFFFF');
  sh.setFrozenRows(1);
}

/** Job code: a short, stable code for a job name, so before/after photos pair up without showing the name. */
function jobCode_(job) {
  var dg = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, String(job || '').toLowerCase().trim());
  return 'J-' + dg.slice(0, 3).map(function (b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join('').toUpperCase();
}
function neutralName_(fileId, code, phase) { return 'GRD_' + code + '_' + phase + '_' + String(fileId).slice(-6) + '.jpg'; }
/** Shares one photo FILE (never its folder) with AIGL, with a neutral file name. */
function sharePhotoFile_(fileId, code, phase) {
  var f = DriveApp.getFileById(fileId);
  var neutral = neutralName_(fileId, code, phase);
  if (f.getName() !== neutral) f.setName(neutral);
  f.setDescription('');
  if (AIGL_EMAIL) { try { f.addViewer(AIGL_EMAIL); } catch (e) {} }
  return f;
}
/** Copies new photo rows to the shared "Photos for website" tab: job code, phase, link. No job names or notes. */
function syncWebsitePhotos_() {
  var book = bookFor_('Photos for website'), sh = book.getSheetByName('Photos for website');
  if (!sh) return;
  var have = {};
  rows_('Photos for website').forEach(function (r) { have[r['File ID']] = 1; });
  rows_(TABS.photos).forEach(function (r) {
    var id = String(r['File ID'] || '');
    if (!id || have[id]) return;
    var code = r['Job code'] || jobCode_(r['Job']);
    try {
      var f = sharePhotoFile_(id, code, r['Phase']);
      appendByHeader_('Photos for website', { 'Uploaded': r['Uploaded'] ? new Date(r['Uploaded']) : '', 'Job': code, 'Phase': r['Phase'], 'File name': neutralName_(id, code, r['Phase']),
        'Photo link': f.getUrl(), 'File ID': id, 'Ask ID': r['Ask ID'] || '', 'Website status': 'New', 'Note for website': '' });
      have[id] = 1;
    } catch (e) { Logger.log('Photo ' + id + ': ' + e.message); }
  });
}

// ---------------------------------------------------------------------
// Support access: Paul lets AIGL into the PRIVATE sheet for 24 hours. Logged. Auto-revoked.
// ---------------------------------------------------------------------
function logAccess_(action, until) {
  var sh = ss_().getSheetByName('Access Log');
  if (!sh) { sh = ss_().insertSheet('Access Log'); sh.appendRow(['Time', 'Action', 'Who', 'By', 'Until']); sh.getRange(1, 1, 1, 5).setFontWeight('bold'); }
  sh.appendRow([new Date(), action, AIGL_EMAIL, LAST_USER_ || 'automatic', until || '']);
}
function supportStatus_() {
  var u = PropertiesService.getScriptProperties().getProperty('SUPPORT_UNTIL');
  return { aiglEmail: !!AIGL_EMAIL, until: u || '', on: !!u && new Date(u) > new Date(), shared: !!sharedId_() };
}
/** Called from Settings. on=true shares the private CRM sheet with AIGL_EMAIL for 24 hours. */
function supportAccess(pin, on) {
  var user;
  try { user = auth_(pin); } catch (e) { return { error: e.message }; }
  if (!AIGL_EMAIL) return { error: 'AIGL\'s email isn\'t set in the app yet.' };
  var p = PropertiesService.getScriptProperties(), file = DriveApp.getFileById(ss_().getId());
  if (on) {
    var until = new Date(Date.now() + SUPPORT_HOURS * 3600000);
    file.addEditor(AIGL_EMAIL);
    p.setProperty('SUPPORT_UNTIL', until.toISOString());
    ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'revokeSupportAccess') ScriptApp.deleteTrigger(t); });
    ScriptApp.newTrigger('revokeSupportAccess').timeBased().after(SUPPORT_HOURS * 3600000).create();
    logAccess_('Support access ON', until);
    if (NOTIFY_EMAIL) MailApp.sendEmail(NOTIFY_EMAIL, 'GRD: Paul turned on support access (24 hours)', 'You can open the GRD CRM sheet until ' + Utilities.formatDate(until, TZ, 'EEE M/d h:mm a') + '. It closes automatically. Everything you open is your responsibility to keep private.', { name: 'GRD Owner App' });
  } else {
    revokeSupportAccess_();
  }
  return { ok: true, support: supportStatus_() };
}
/** Removes AIGL from the private sheet. Runs from the 24-hour trigger, the hourly sync, or Paul's switch. */
function revokeSupportAccess() { revokeSupportAccess_(); }   // trigger handler (harmless if called early)
function revokeSupportAccess_() {
  var p = PropertiesService.getScriptProperties();
  try { if (AIGL_EMAIL) DriveApp.getFileById(ss_().getId()).removeEditor(AIGL_EMAIL); } catch (e) {}
  if (p.getProperty('SUPPORT_UNTIL')) logAccess_('Support access OFF', '');
  p.deleteProperty('SUPPORT_UNTIL');
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'revokeSupportAccess') ScriptApp.deleteTrigger(t); });
}
function checkSupportExpiry_() {
  var u = PropertiesService.getScriptProperties().getProperty('SUPPORT_UNTIL');
  if (u && new Date(u) <= new Date()) revokeSupportAccess_();
}

/** A deep-link button into Paul's app (only Paul can open it: the app is @grdrenovators.com only). */
function appLink_(view, id, label) {
  var base = '';
  try { base = ScriptApp.getService().getUrl() || ''; } catch (e) {}
  base = PropertiesService.getScriptProperties().getProperty('APP_URL') || base;
  if (!base || !id) return null;
  return { text: label || 'Open in the app', url: base + '?view=' + encodeURIComponent(view) + '&id=' + encodeURIComponent(id) };
}

/** Paul-only notifications (full details allowed). Goes to the account the app runs as: Paul. */
function notifyPaul_(subject, body) {
  try { MailApp.sendEmail(Session.getEffectiveUser().getEmail(), subject, body, { name: 'GRD Owner App' }); } catch (e) {}
}

/**
 * Installable edit trigger on the SHARED sheet (Jason edits there): stamps Updated / Launched / Submitted /
 * Completed, same as the simple onEdit used to do when these tabs lived in the private sheet.
 */
function onSharedEdit(e) {
  try {
    var sh = e.range.getSheet(), name = sh.getName();
    if (e.range.getRow() < 2) return;
    if (name === TABS.approvals) return onApprovalEdit_(sh, e.range);
    if (name === TABS.asks) return onAskEdit_(sh, e.range);
    if (name === TABS.requests) {
      var header = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
      var col = header[e.range.getColumn() - 1];
      if (col !== 'Status' && col !== 'Reply from AIGL') return;
      var upd = header.indexOf('Updated') + 1;
      if (upd) sh.getRange(e.range.getRow(), upd).setValue(new Date());
    }
  } catch (err) {}
}
