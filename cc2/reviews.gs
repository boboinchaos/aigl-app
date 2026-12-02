
// ================= REVIEW AGENT (added Dec 2) =================
// Asks customers for a Google review, follows up twice, and stops when they review or opt out.
// Lives in Paul's CRM sheet ("Reviews" tab): customer info never goes to the AIGL shared sheet.
// Email goes out from Paul's own Workspace account. Texts go from Paul's own phone (one tap), so no texting service is needed.
// Google rules: ask every customer the same way (no "only if you were happy"), never offer anything in return.

var REV_TAB = 'Reviews';
var REV_HEAD = ['ID', 'Added', 'Name', 'Phone', 'Email', 'Job', 'Job date', 'Source', 'Status', 'Asked', 'Last sent', 'Sends', 'Texts', 'Notes'];
var REV_DAYS = [3, 7];            // reminder after 3 days, final note after 7
var REV_PAST_PER_DAY = 10;        // past customers get asked 10 a day, so Gmail doesn't flag it

function revSheet_() {
  var b = ss_(), sh = b.getSheetByName(REV_TAB);
  if (!sh) { sh = b.insertSheet(REV_TAB); sh.appendRow(REV_HEAD); sh.setFrozenRows(1); sh.getRange(1, 1, 1, REV_HEAD.length).setFontWeight('bold'); }
  return sh;
}
function revLink_() { return PropertiesService.getScriptProperties().getProperty('REVIEW_LINK') || ''; }
function revFirst_(n) { return String(n || '').trim().split(/\s+/)[0] || 'there'; }
function revRows_() {
  var sh = revSheet_(), v = sh.getDataRange().getValues(), h = v[0], out = [];
  for (var i = 1; i < v.length; i++) { var o = { _row: i + 1 }; h.forEach(function (k, j) { o[k] = v[i][j]; }); out.push(o); }
  return out;
}
function revSet_(row, obj) {
  var sh = revSheet_(), h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  Object.keys(obj).forEach(function (k) { var c = h.indexOf(k); if (c > -1) sh.getRange(row, c + 1).setValue(obj[k]); });
}
function revMsg_(r, kind) {
  var first = revFirst_(r['Name']), job = String(r['Job'] || 'project').trim(), link = revLink_(), past = r['Source'] === 'Past customer';
  var sign = '\n\nPaul Dopson\nGRD Construction';
  if (kind === 'ask') return past
    ? 'Hi ' + first + ', this is Paul with GRD Construction. We did your ' + job + ' a while back, and I hope it\'s holding up great. Would you take 30 seconds to share how it went on Google? It means a lot to a small local business.\n\n' + link + sign
    : 'Hi ' + first + ', thanks for trusting GRD Construction with your ' + job + '. Would you take 30 seconds to share how it went on Google? It means a lot to a small local business.\n\n' + link + sign;
  if (kind === 'reminder') return 'Hi ' + first + ', just a quick reminder in case it got buried. If you have a second, a Google review of your ' + job + ' would really help us out.\n\n' + link + sign;
  return 'Hi ' + first + ', last note from me, I promise. If you ever get a minute, here\'s the link to share how your ' + job + ' went. Thanks again for choosing GRD.\n\n' + link + sign;
}
function revSmsBody_(r, kind) {
  var first = revFirst_(r['Name']), job = String(r['Job'] || 'project').trim(), link = revLink_();
  if (kind === 'ask') return 'Hi ' + first + ', it\'s Paul with GRD Construction. Thanks for having us do your ' + job + '! Would you take 30 seconds to share how it went on Google? ' + link;
  return 'Hi ' + first + ', Paul with GRD again. If you get a second, a quick Google review of your ' + job + ' would really help us out: ' + link;
}
function revEmail_(r, kind) {
  var to = String(r['Email'] || '').trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to) || !revLink_()) return false;
  var subj = kind === 'ask' ? 'How did we do, ' + revFirst_(r['Name']) + '?' : kind === 'reminder' ? 'Quick favor from GRD Construction' : 'Last note from GRD Construction';
  MailApp.sendEmail({ to: to, subject: subj, body: revMsg_(r, kind) + '\n\n(Reply STOP and we won\'t ask again.)', name: 'Paul Dopson, GRD Construction' });
  return true;
}
function revView_(r) {
  var due = r['Phone'] && ['Asked', 'Reminder sent'].indexOf(r['Status']) > -1;
  return { id: r['ID'], name: r['Name'], phone: r['Phone'], email: r['Email'], job: r['Job'], source: r['Source'], status: r['Status'],
           asked: r['Asked'] ? new Date(r['Asked']).toISOString() : '', sends: Number(r['Sends']) || 0, texts: Number(r['Texts']) || 0,
           sms: r['Phone'] ? revSmsBody_(r, Number(r['Texts']) ? 'reminder' : 'ask') : '' };
}

/** App: the list for the Reviews screen. */
function revList(cred) {
  auth_(cred);
  var rows = revRows_().reverse().slice(0, 150).map(revView_);
  var n = { total: rows.length, reviewed: rows.filter(function (r) { return r.status === 'Reviewed'; }).length };
  return { linkReady: !!revLink_(), rows: rows, counts: n };
}
/** App: add one customer (just finished a job). Sends the email right away if there's an email and the review link is set. */
function revAdd(cred, p) {
  auth_(cred);
  p = p || {};
  var name = String(p.name || '').trim().slice(0, 80);
  if (!name) return { error: 'Add the customer\'s name.' };
  var id = 'RV-' + stamp_() + '-' + Math.floor(Math.random() * 900 + 100);
  var r = { 'ID': id, 'Added': new Date(), 'Name': name, 'Phone': String(p.phone || '').trim().slice(0, 30), 'Email': String(p.email || '').trim().slice(0, 120),
            'Job': String(p.job || '').trim().slice(0, 80), 'Job date': p.jobDate || '', 'Source': p.past ? 'Past customer' : 'New job', 'Status': 'Ready', 'Sends': 0, 'Texts': 0 };
  var sh = revSheet_(); sh.appendRow(REV_HEAD.map(function (k) { return r.hasOwnProperty(k) ? r[k] : ''; }));
  r._row = sh.getLastRow();
  if (!p.past && revEmail_(r, 'ask')) { revSet_(r._row, { 'Status': 'Asked', 'Asked': new Date(), 'Last sent': new Date(), 'Sends': 1 }); r['Status'] = 'Asked'; r['Sends'] = 1; }
  return { ok: true, row: revView_(r) };
}
/** App: paste a list of past customers, one per line: Name, phone, email, job. They get asked 10 a day by email. */
function revAddMany(cred, text) {
  auth_(cred);
  var added = 0, skipped = 0;
  String(text || '').split(/\r?\n/).slice(0, 500).forEach(function (line) {
    var parts = line.split(/[,\t;]/).map(function (s) { return s.trim(); }).filter(Boolean);
    if (!parts.length) return;
    var o = { name: parts[0], past: true };
    parts.slice(1).forEach(function (x) { if (/@/.test(x)) o.email = x; else if (/\d{3}.*\d{4}/.test(x)) o.phone = x; else if (!o.job) o.job = x; });
    var r = revAdd(cred, o); if (r && r.ok) added++; else skipped++;
  });
  return { ok: true, added: added, skipped: skipped };
}
/** App: Paul tapped "Text it" (the text goes from his own phone). */
function revTexted(cred, id) {
  auth_(cred);
  var r = revRows_().filter(function (x) { return x['ID'] === id; })[0]; if (!r) return { error: 'Not found.' };
  var texts = (Number(r['Texts']) || 0) + 1;
  revSet_(r._row, { 'Texts': texts, 'Last sent': new Date(), 'Status': r['Status'] === 'Ready' ? 'Asked' : r['Status'], 'Asked': r['Asked'] || new Date() });
  return { ok: true };
}
/** App: mark Reviewed / Opted out / Ready again. */
function revMark(cred, id, status) {
  auth_(cred);
  if (['Reviewed', 'Opted out', 'Ready'].indexOf(status) < 0) return { error: 'Unknown status.' };
  var r = revRows_().filter(function (x) { return x['ID'] === id; })[0]; if (!r) return { error: 'Not found.' };
  revSet_(r._row, { 'Status': status });
  return { ok: true };
}
/** Daily (7:30 AM): asks past customers (10/day), sends the 3-day reminder and the 7-day last note by email. Stops at Reviewed / Opted out. */
function revDaily() {
  if (!revLink_()) return;
  var now = Date.now(), pastSent = 0;
  revRows_().forEach(function (r) {
    var st = r['Status'], last = r['Last sent'] ? new Date(r['Last sent']).getTime() : 0, days = (now - last) / 86400000;
    try {
      if (st === 'Ready' && r['Source'] === 'Past customer' && pastSent < REV_PAST_PER_DAY) {
        if (revEmail_(r, 'ask')) { pastSent++; revSet_(r._row, { 'Status': 'Asked', 'Asked': new Date(), 'Last sent': new Date(), 'Sends': (Number(r['Sends']) || 0) + 1 }); }
      } else if (st === 'Asked' && days >= REV_DAYS[0]) {
        if (revEmail_(r, 'reminder')) revSet_(r._row, { 'Status': 'Reminder sent', 'Last sent': new Date(), 'Sends': (Number(r['Sends']) || 0) + 1 });
      } else if (st === 'Reminder sent' && days >= REV_DAYS[1] - REV_DAYS[0]) {
        if (revEmail_(r, 'final')) revSet_(r._row, { 'Status': 'Done asking', 'Last sent': new Date(), 'Sends': (Number(r['Sends']) || 0) + 1 });
        else revSet_(r._row, { 'Status': 'Done asking' });
      }
    } catch (e) { revSet_(r._row, { 'Notes': 'Email problem: ' + e.message }); }
  });
}
/** Run once from the editor: makes the Reviews tab and the daily 7:30 AM run. Set REVIEW_LINK in Project Settings > Script properties once the Google Business Profile is live. */
function revSetup() {
  revSheet_();
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'revDaily') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('revDaily').timeBased().everyDays(1).atHour(7).nearMinute(30).inTimezone(TZ).create();
  Logger.log('Review agent ready. Review link set: ' + (revLink_() ? 'yes' : 'NO - add REVIEW_LINK when the Google Business Profile is live'));
}
