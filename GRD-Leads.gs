/**
 * GRD Leads: website form + Paula calls -> Paul's private CRM sheet. Built by AIGL (Nov 30 2026).
 * Lives in Paul's Google account (paul@grdrenovators.com). Customer data stays in Paul's Drive;
 * lead emails go only to Paul. The one exception is Paul's own About Me answers (form=about, his
 * story for the website, no customer data): those go to Paul AND to AIGL so we can write his About page.
 *
 * One-time setup (in this project):
 *   1. Run setup() once and click Allow. It creates the "GRD Construction - CRM" sheet in Paul's Drive
 *      (Leads + Calls tabs) and makes a random VAPI_KEY.
 *   2. Deploy > New deployment > Web app: Execute as Me, Who has access: Anyone. Copy the /exec URL.
 *   3. Website: set GRD_PAULA.formEndpoint to the /exec URL.
 *   4. Paula (Vapi): set the assistant's Server URL to  <exec URL>?route=vapi&k=<VAPI_KEY>
 *      (see Script properties for VAPI_KEY) so end-of-call reports land in Calls + Leads.
 * Health check: GET the /exec URL -> {"ok":true,"service":"GRD leads"}.
 */
var TZ = 'America/Chicago';
var LEADS_HEADERS = ['Lead ID', 'Created', 'Source', 'Name', 'Phone', 'Email', 'Town / address', 'Project type', 'Details',
  'Timeline', 'Best time to call', 'Status', 'Estimate ($)', 'Job ($)', 'Next step', 'Call summary', 'Recording link', 'Notes',
  'SMS consent', 'Form check'];
var CALLS_HEADERS = ['Call time', 'Caller number', 'Duration (min)', 'Summary', 'Recording link', 'Lead ID', 'Ended reason', 'Notes', 'Channel'];
var FORM = {
  SOURCE: 'Website form',
  SERVICES: ['Kitchen Remodeling', 'Bathroom Remodeling', 'Whole-Home Renovations', 'Additions & Framing',
    'Decks & Outdoor Living', 'Home Repairs & Punch Lists', 'Something else'],
  MIN_SECONDS: 3, MAX_HOURS: 2, MAX_PER_HOUR: 30,
  ALLOWED_ORIGINS: ['https://grdrenovators.com', 'https://www.grdrenovators.com']
};

function props_() { return PropertiesService.getScriptProperties(); }
function ss_() { return SpreadsheetApp.openById(props_().getProperty('SHEET_ID')); }
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function fmt_(d, p) { return Utilities.formatDate(d, TZ, p); }
function stamp_() { return fmt_(new Date(), 'yyMMdd-HHmmss') + '-' + Math.floor(Math.random() * 90 + 10); }
function clip_(v, n) { return String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n); }
function cleanPhone_(p) { var d = String(p || '').replace(/[^\d]/g, ''); if (d.length === 10) d = '1' + d; return d ? '+' + d : ''; }
function prettyPhone_(p) { var d = cleanPhone_(p).replace('+1', ''); return d.length === 10 ? '(' + d.slice(0, 3) + ') ' + d.slice(3, 6) + '-' + d.slice(6) : String(p || ''); }

/** Run once. Creates the CRM sheet in Paul's Drive and the Vapi key. Safe to run again. */
function setup() {
  var p = props_(), id = p.getProperty('SHEET_ID'), ss;
  if (id) { ss = SpreadsheetApp.openById(id); }
  else { ss = SpreadsheetApp.create('GRD Construction - CRM'); p.setProperty('SHEET_ID', ss.getId()); }
  tab_(ss, 'Leads', LEADS_HEADERS); tab_(ss, 'Calls', CALLS_HEADERS);
  var first = ss.getSheetByName('Sheet1'); if (first && ss.getSheets().length > 1) ss.deleteSheet(first);
  if (!p.getProperty('VAPI_KEY')) p.setProperty('VAPI_KEY', Utilities.getUuid().replace(/-/g, ''));
  if (!p.getProperty('PAUL_EMAIL')) p.setProperty('PAUL_EMAIL', Session.getEffectiveUser().getEmail());
  Logger.log('CRM sheet: ' + ss.getUrl());
}
function tab_(ss, name, headers) {
  var sh = ss.getSheetByName(name) || ss.insertSheet(name);
  var have = sh.getLastColumn() ? sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String) : [];
  headers.forEach(function (h) { if (have.indexOf(h) < 0) { have.push(h); } });
  sh.getRange(1, 1, 1, have.length).setValues([have]).setFontWeight('bold').setBackground('#0F2A44').setFontColor('#ffffff');
  sh.setFrozenRows(1);
}
function append_(name, o) {
  var sh = ss_().getSheetByName(name);
  var h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  sh.appendRow(h.map(function (k) { return o.hasOwnProperty(k) ? o[k] : ''; }));
}
function mailPaul_(subject, lines) {
  var to = props_().getProperty('PAUL_EMAIL'); if (!to) return;
  try { MailApp.sendEmail({ to: to, name: 'GRD website', subject: subject, body: lines.join('\n') }); }
  catch (err) { Logger.log('Email failed: ' + err.message); }
}

function doGet() { return json_({ ok: true, service: 'GRD leads' }); }

function doPost(e) {
  var p = (e && e.parameter) || {};
  try {
    if (p.form === 'estimate') return formLead_(p);
    if (p.route === 'vapi') return vapiReport_(e, p);
    if (p.form === 'about') return aboutMe_(p);
    if (p.route === 'chat') return typedChat_(e);
  } catch (err) { Logger.log('doPost error: ' + err.message); }
  return json_({ ok: true });
}

/* ---------- Website estimate form ---------- */
function formLead_(p) {
  var ok = json_({ ok: true }), why = spamCheck_(p);
  if (why) { Logger.log('Form dropped: ' + why); return ok; }
  var cache = CacheService.getScriptCache(), n = Number(cache.get('form_count') || 0);
  if (n >= FORM.MAX_PER_HOUR) { Logger.log('Form dropped: hourly cap'); return ok; }
  cache.put('form_count', String(n + 1), 3600);

  var name = clip_(p.name, 80), phone = cleanPhone_(p.phone), town = clip_(p.town, 80);
  var service = FORM.SERVICES.indexOf(p.service) > -1 ? p.service : 'Something else';
  var details = clip_(p.details, 1000);
  var consent = p.sms_consent === 'yes' ? 'Yes ' + fmt_(new Date(), 'yyyy-MM-dd HH:mm') + ' (website form)' : '';
  var id = 'GRD-' + stamp_(), lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    append_('Leads', { 'Lead ID': id, 'Created': new Date(), 'Source': FORM.SOURCE, 'Name': name, 'Phone': phone,
      'Email': clip_(p.email, 120), 'Town / address': town, 'Project type': service, 'Details': details,
      'Status': 'New', 'Next step': 'Call back', 'SMS consent': consent, 'Form check': 'passed' });
  } finally { lock.releaseLock(); }
  mailPaul_('New estimate request: ' + name + ' (' + service + ')', ['New free-estimate request from grdrenovators.com', '',
    'Name: ' + name, 'Phone: ' + prettyPhone_(phone), 'Town: ' + (town || '-'), 'Job: ' + service, 'Details: ' + (details || '-'),
    '', "It's on the Leads tab of your GRD Construction - CRM sheet as " + id + '.']);
  return ok;
}
function spamCheck_(p) {
  if (p.company_site) return 'honeypot';
  var t = Number(p.t || 0), age = (Date.now() - t) / 1000;
  if (!t || age < FORM.MIN_SECONDS) return 'too fast';
  if (age > FORM.MAX_HOURS * 3600) return 'stale';
  var origin = String(p._origin || '');
  if (origin && FORM.ALLOWED_ORIGINS.indexOf(origin) < 0) return 'origin';
  var digits = String(p.phone || '').replace(/\D/g, '');
  if (!(digits.length === 10 || (digits.length === 11 && digits[0] === '1'))) return 'phone';
  if (!String(p.name || '').trim() || String(p.name).length > 80) return 'name';
  var links = (String(p.details || '') + ' ' + String(p.name || '')).match(/https?:\/\/|www\./gi) || [];
  if (links.length > 1) return 'links';
  if (/<[a-z][\s\S]*>/i.test(String(p.details || ''))) return 'html';
  return '';
}

/* ---------- Paula (Vapi) end-of-call reports ---------- */
function vapiReport_(e, p) {
  if (!p.k || p.k !== props_().getProperty('VAPI_KEY')) return json_({ ok: false });
  var body = {}; try { body = JSON.parse(e.postData.contents); } catch (x) { return json_({ ok: true }); }
  var m = body.message || {};
  if (m.type !== 'end-of-call-report') return json_({ ok: true });
  var call = m.call || {}, cust = call.customer || m.customer || {};
  var web = call.type === 'webCall' || !cust.number;
  var channel = web ? 'Website chat' : 'Phone-Paula';
  var summary = clip_((m.analysis && m.analysis.summary) || m.summary || '', 2000);
  var secs = Number(m.durationSeconds || 0);
  if (!secs && m.startedAt && m.endedAt) secs = (Date.parse(m.endedAt) - Date.parse(m.startedAt)) / 1000;
  var rec = m.recordingUrl || (m.artifact && m.artifact.recordingUrl) || '';
  var sd = (m.analysis && m.analysis.structuredData) || {};
  var phone = cleanPhone_(sd.phone || cust.number || '');
  var talked = secs >= 20 || summary;
  var id = talked ? 'GRD-' + stamp_() : '';
  var lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    append_('Calls', { 'Call time': new Date(m.endedAt || Date.now()), 'Caller number': phone, 'Duration (min)': Math.round(secs / 6) / 10,
      'Summary': summary, 'Recording link': rec, 'Lead ID': id, 'Ended reason': clip_(m.endedReason, 80), 'Channel': channel });
    if (talked) append_('Leads', { 'Lead ID': id, 'Created': new Date(), 'Source': channel, 'Name': clip_(sd.name, 80), 'Phone': phone,
      'Email': clip_(sd.email, 120), 'Town / address': clip_(sd.town || sd.address, 120), 'Project type': clip_(sd.projectType || sd.service, 80),
      'Details': clip_(sd.details, 1000), 'Best time to call': clip_(sd.bestTime, 80), 'Status': 'New', 'Next step': 'Call back',
      'Call summary': summary, 'Recording link': rec });
  } finally { lock.releaseLock(); }
  if (talked) mailPaul_('Paula talked with ' + (sd.name || prettyPhone_(phone) || 'a website visitor'), ['Paula just finished a ' + (web ? 'website chat' : 'phone call') + '.', '',
    'Caller: ' + (sd.name || '-') + '  ' + (prettyPhone_(phone) || ''), 'Summary: ' + (summary || '-'), rec ? 'Recording: ' + rec : '', '',
    "It's on the Leads tab of your GRD Construction - CRM sheet as " + id + '.']);
  return json_({ ok: true });
}

/* ---------- Paul's About Me interview (app.aigl.dev/grd-about) ---------- */
var ABOUT = { AIGL_EMAIL: 'jason@aigl.dev', ORIGINS: ['https://app.aigl.dev'], MAX_PER_DAY: 20 };
function aboutMe_(p) {
  var ok = json_({ ok: true });
  if (p.company_site) return ok;
  var origin = String(p._origin || '');
  if (origin && ABOUT.ORIGINS.indexOf(origin) < 0) { Logger.log('About dropped: origin ' + origin); return ok; }
  var cache = CacheService.getScriptCache(), n = Number(cache.get('about_count') || 0);
  if (n >= ABOUT.MAX_PER_DAY) return ok;
  cache.put('about_count', String(n + 1), 21600);
  var items = []; try { items = JSON.parse(p.answers || '[]'); } catch (x) { return ok; }
  items = items.slice(0, 40).map(function (a) { return { q: clip_(a.q, 300), a: String(a.a == null ? '' : a.a).replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').trim().slice(0, 4000) }; })
    .filter(function (a) { return a.q; });
  if (!items.length) return ok;
  var ss = ss_(), sh = ss.getSheetByName('About Me');
  if (!sh) { sh = ss.insertSheet('About Me'); sh.getRange(1, 1, 1, 4).setValues([['Submitted', 'Round', 'Question', 'Answer']])
    .setFontWeight('bold').setBackground('#0F2A44').setFontColor('#ffffff'); sh.setFrozenRows(1); sh.setColumnWidth(3, 320); sh.setColumnWidth(4, 600); }
  var round = clip_(p.round || fmt_(new Date(), 'yyyy-MM-dd HH:mm'), 40), now = new Date();
  sh.getRange(sh.getLastRow() + 1, 1, items.length, 4).setValues(items.map(function (a) { return [now, round, a.q, a.a]; }))
    .setWrap(true).setVerticalAlignment('top');
  var done = p.final === 'yes';
  var body = ['Paul\'s About Me answers for grdrenovators.com' + (done ? ' (finished)' : ' (saved so far)'), ''];
  items.forEach(function (a) { body.push(a.q, a.a ? a.a : '(skipped)', ''); });
  body.push('Also saved on the "About Me" tab of the GRD Construction - CRM sheet.');
  var to = [props_().getProperty('PAUL_EMAIL'), ABOUT.AIGL_EMAIL].filter(String).join(',');
  if (done) { try { MailApp.sendEmail({ to: to, name: 'GRD About Me', subject: 'GRD About Me answers' , body: body.join('\n') }); } catch (err) { Logger.log('About email failed: ' + err.message); } }
  return ok;
}

/* ---------- Paula typed chat (website panel when the voice call isn't connected) ----------
 * The panel posts {input, previousChatId, page} as text/plain JSON to <exec URL>?route=chat and shows d.reply.
 * Every message is logged on the "Chats" tab. As soon as a phone number shows up, a lead is created on Leads
 * (Source "Website chat (typed)") and Paul gets the email with the whole conversation so far.
 * Replies: a short scripted Paula collects name, phone, town and job so no typed lead is ever lost. */
var CHAT = { MAX_PER_HOUR: 300 };
function typedChat_(e) {
  var body = {}; try { body = JSON.parse((e.postData && e.postData.contents) || '{}'); } catch (x) {}
  var text = clip_(body.input, 1000);
  if (!text) return json_({ reply: "I didn't catch that. What can I help you with?" });
  var cache = CacheService.getScriptCache(), n = Number(cache.get('chat_count') || 0);
  if (n >= CHAT.MAX_PER_HOUR) return json_({ reply: 'Paula is swamped right now. Call or text (205) 479-3661 and we\'ll get right back to you.' });
  cache.put('chat_count', String(n + 1), 3600);
  var sid = /^C-[\w-]{6,40}$/.test(String(body.previousChatId || '')) ? body.previousChatId : 'C-' + stamp_();
  var page = clip_(body.page, 120);
  var lock = LockService.getScriptLock(); lock.waitLock(10000);
  var ss = ss_(), sh = ss.getSheetByName('Chats');
  try {
    if (!sh) { sh = ss.insertSheet('Chats'); sh.getRange(1, 1, 1, 6).setValues([['Time', 'Chat ID', 'Who', 'Message', 'Page', 'Lead ID']])
      .setFontWeight('bold').setBackground('#0F2A44').setFontColor('#ffffff'); sh.setFrozenRows(1); sh.setColumnWidth(4, 520); }
    sh.appendRow([new Date(), sid, 'Visitor', text, page, '']);
  } finally { lock.releaseLock(); }

  var st = JSON.parse(cache.get('chat_' + sid) || '{}');
  st.lines = (st.lines || []).concat(['Visitor: ' + text]).slice(-30);

  var reply = '';
  // Phase 2 (needs Jason's OK + a Vapi private key + one more Google permission): real Paula replies via the Vapi Chat API.

  // Pull contact details out of everything the visitor typed.
  var all = st.lines.filter(function (l) { return l.indexOf('Visitor: ') === 0; }).map(function (l) { return l.slice(9); }).join(' \n ');
  var m = all.match(/(\+?1[\s.-]?)?\(?\b([2-9]\d{2})\)?[\s.-]?(\d{3})[\s.-]?(\d{4})\b/);
  var phone = m ? cleanPhone_(m[2] + m[3] + m[4]) : '';
  var email = ((all.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i) || [])[0] || '').toLowerCase();
  var contact = phone ? prettyPhone_(phone) : email;
  if (!st.step) st.step = 0;
  if (!reply) {
    if (!contact) {
      reply = st.step === 0
        ? "Hey there, this is Paula with GRD Construction! I can get Paul to reach out about that. What's your name and the best phone number or email for you?"
        : "Gotcha. What's the best phone number or email for Paul to reach you?";
    } else if (!st.leadId) {
      reply = "Perfect, thank you! Paul will reach out to you at " + contact + ". What town is the job in, and what are you looking to get done?";
    } else {
      reply = "Got it, I added that to your notes for Paul. Anything else he should know before he calls?";
    }
    st.step++;
  }
  st.lines = st.lines.concat(['Paula: ' + reply]).slice(-30);

  var newLead = false;
  if (contact && !st.leadId) {
    st.leadId = 'GRD-' + stamp_(); newLead = true;
    var nm = (all.match(/(?:my name is|i'?m|this is|name'?s)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/i) || [])[1] || '';
    var lk = LockService.getScriptLock(); lk.waitLock(10000);
    try {
      append_('Leads', { 'Lead ID': st.leadId, 'Created': new Date(), 'Source': 'Website chat (typed)', 'Name': clip_(nm, 80), 'Phone': phone, 'Email': clip_(email, 120),
        'Next step': phone ? 'Call back' : 'Email back',
        'Details': clip_(all, 1000), 'Status': 'New', 'Call summary': 'Typed chat with Paula on ' + (page || 'the website') });
    } finally { lk.releaseLock(); }
  } else if (st.leadId) {
    try { var lsh = ss.getSheetByName('Leads'), h = lsh.getRange(1, 1, 1, lsh.getLastColumn()).getValues()[0].map(String);
      var ids = lsh.getRange(2, h.indexOf('Lead ID') + 1, Math.max(lsh.getLastRow() - 1, 1), 1).getValues().map(function (r) { return String(r[0]); });
      var row = ids.lastIndexOf(st.leadId); if (row > -1) lsh.getRange(row + 2, h.indexOf('Details') + 1).setValue(clip_(all, 1000));
    } catch (x) { Logger.log('Lead update: ' + x.message); }
  }
  try { sh.appendRow([new Date(), sid, 'Paula', reply, page, st.leadId || '']); } catch (x) {}
  cache.put('chat_' + sid, JSON.stringify(st), 21600);
  if (newLead) mailPaul_('Website chat lead: ' + contact, ['Someone typed to Paula on grdrenovators.com and left a way to reach them.', '',
    'Phone: ' + (phone ? prettyPhone_(phone) : '-'), 'Email: ' + (email || '-'), '', 'Conversation so far:', st.lines.join('\n'), '',
    "It's on the Leads tab of your GRD Construction - CRM sheet as " + st.leadId + ' (full chat on the Chats tab).']);
  return json_({ reply: reply, id: sid });
}
