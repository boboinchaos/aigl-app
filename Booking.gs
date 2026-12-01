/**
 * Booking.gs - Paula (Vapi) books free-estimate visits straight onto the calendar.
 * Built by Mr. Anderson (AIGL) for the "GRD Owner App - TEST" project. Adapted from the standalone
 * GRD Scheduling design (scheduling/apps-script/Scheduling.gs), simplified to Jason's rule:
 *
 *   Paula books the slot for real and tells the customer it's booked. Paul gets an email with a
 *   one-tap page and has 5 minutes to Confirm / Move / Cancel. If he does nothing it auto-confirms.
 *
 * How it plugs into the existing project (nothing here redefines an existing global):
 *   - doPost (FormLead.gs) routes Vapi tool calls here:   return schedulingPost_(e);
 *   - doGet  (Code.gs) routes Paul's page here:           return schedulingGet_(e);   (?sch=paul&id=..&k=..)
 *   - Paul's page calls schPageData / schPaulAction with google.script.run (token-checked).
 *   - schSweep runs every minute (trigger made by schSetup) and does the 5-minute auto-confirm.
 *     It exits without opening the Sheet when nothing is pending.
 *
 * Secrets: NONE in this file. Script properties:
 *   VAPI_TOOL_KEY  (required) long random string; Vapi tool URL ends in &k=<VAPI_TOOL_KEY>
 *   SCH_APP_URL    (recommended) this project's /exec URL, used in Paul's email link
 *
 * Tabs: 'Appointments' (created by schSetup; same column names the owner app's Estimates card reads)
 *       'Leads' (existing; matched by header name, case-insensitive; only headers that exist are filled)
 *
 * Every new global starts with "sch" or ends with "Sch_".
 */

// ---------------------------------------------------------------------------
// SETTINGS (from Scheduling.gs defaults; edit here)
// ---------------------------------------------------------------------------
var SCH_CFG = {
  tz: 'America/Chicago',
  workDays: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'],
  dayStartMin: 8 * 60,        // 8:00 AM
  dayEndMin: 17 * 60,         // visit must END by 5:00 PM
  estimateMin: 60,            // visit length
  bufferMin: 30,              // drive buffer before and after other calendar items
  noticeHours: 2,             // earliest bookable = now + 2 h
  daysAhead: 14,              // how far out Paula offers times
  stepMin: 30,                // slot grid Paula offers (a customer may still ask for any :00/:15/:30/:45)
  autoConfirmMin: 5,          // Paul's window to Confirm / Move / Cancel
  offerCount: 3,              // times offered when the asked time isn't open
  calendarName: '',           // '' = default calendar of the account the script runs as
  emailCustomers: false,      // TEST project: false = no emails to customers. Set true when Jason approves.
  paulName: 'Paul',
  bizName: 'GRD Construction',
  bizPhone: '(205) 479-3661',
  leadSource: 'Paula (voice)'
};

var SCH_TAB_APPTS = 'Appointments';
var SCH_TAB_LEADS = 'Leads';

// Status words. 'Waiting on Paul' and 'Callback needed' match the owner app's "needs Paul" list.
var SCH_ST = {
  PENDING: 'Waiting on Paul',          // booked + customer told; Paul's 5-minute window is open
  CONFIRMED: 'Confirmed',              // Paul tapped Looks good
  AUTO: 'Confirmed (auto)',            // nobody touched it for 5 minutes
  MOVED: 'Confirmed (Paul moved)',     // Paul moved it; he calls the customer
  CALLBACK: 'Callback needed',         // Paul cancelled; he calls the customer
  TEST: 'Cancelled (self-test)'
};

var SCH_APPT_HEADERS = [
  'Appt ID', 'Created', 'Status', 'Channel', 'Customer told', 'First name', 'Last name', 'Phone', 'Email',
  'Address / town', 'Job type', 'Notes from Paula', 'Start', 'End', 'Slot label', 'Confirmed at', 'Confirmed by',
  'Rescheduled at', 'Paul answered', 'Paul note', 'Event ID', 'Lead ID', 'Vapi call ID', 'Paul link', 'Paul token',
  'Notified', 'Updated', 'Log'
];

// Leads tab: field -> header names to look for (case-insensitive, first match wins).
var SCH_LEAD_COLS = {
  leadId: ['Lead ID', 'ID'],
  created: ['Created', 'Date', 'Timestamp', 'Received', 'Date added'],
  source: ['Source', 'Lead source'],
  name: ['Name', 'Full name', 'Customer', 'Customer name', 'Caller name'],
  first: ['First name', 'First'],
  last: ['Last name', 'Last'],
  phone: ['Phone', 'Phone number', 'Callback number', 'Cell', 'Mobile'],
  email: ['Email', 'E-mail', 'Email address'],
  address: ['Town / address', 'Address / town', 'Address', 'Town', 'City', 'Location', 'Project address'],
  project: ['Project type', 'Job type', 'Project', 'Service', 'Type'],
  details: ['Details', 'Project details', 'Message', 'Description'],
  status: ['Status', 'Stage'],
  nextStep: ['Next step', 'Next action'],
  appointment: ['Appointment', 'Estimate appointment', 'Appt', 'Estimate date'],
  notes: ['Notes']
};

// ---------------------------------------------------------------------------
// SMALL HELPERS
// ---------------------------------------------------------------------------
function schSs_() { return ss_(); }
function schFmt_(d, p) { return Utilities.formatDate(d, SCH_CFG.tz, p); }
function schParseLocal_(ymd, hhmm) { return Utilities.parseDate(ymd + ' ' + hhmm, SCH_CFG.tz, 'yyyy-MM-dd HH:mm'); }
function schToDate_(v) { if (v instanceof Date) return v; if (!v) return null; var d = new Date(v); return isNaN(d.getTime()) ? null : d; }
function schPad_(n) { return ('0' + n).slice(-2); }
function schStamp_() { return schFmt_(new Date(), 'yyMMdd-HHmmss'); }
function schToken_() { return Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '').slice(0, 16); }
function schDigits_(p) { var d = String(p || '').replace(/[^\d]/g, ''); return d.length === 11 && d[0] === '1' ? d.slice(1) : d; }
function schPrettyPhone_(p) { var d = schDigits_(p); return d.length === 10 ? '(' + d.slice(0, 3) + ') ' + d.slice(3, 6) + '-' + d.slice(6) : String(p || ''); }
function schEsc_(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function schProps_() { return PropertiesService.getScriptProperties(); }

/** "Tuesday, November 18 at 9 AM" (or "today at 2:30 PM" / "tomorrow, Tuesday November 18 at 9 AM"). */
function schLabel_(d) {
  var today = schFmt_(new Date(), 'yyyy-MM-dd'), day = schFmt_(d, 'yyyy-MM-dd');
  var tmr = schFmt_(new Date(Date.now() + 86400000), 'yyyy-MM-dd');
  var t = schFmt_(d, 'm') === '0' ? schFmt_(d, 'h a') : schFmt_(d, 'h:mm a');
  var when = day === today ? 'today' : day === tmr ? 'tomorrow, ' + schFmt_(d, 'EEEE MMMM d') : schFmt_(d, 'EEEE, MMMM d');
  return when + ' at ' + t;
}
function schCode_(d) { return schFmt_(d, 'yyyy-MM-dd HH:mm'); }

function schCal_() {
  if (!SCH_CFG.calendarName) return CalendarApp.getDefaultCalendar();
  var cals = CalendarApp.getCalendarsByName(SCH_CFG.calendarName);
  return cals.length ? cals[0] : CalendarApp.createCalendar(SCH_CFG.calendarName, { timeZone: SCH_CFG.tz });
}

/** Where Paul's notification goes: NOTIFY_EMAIL (project global), else the script owner. */
function schNotifyTo_() {
  var to = '';
  try { if (typeof NOTIFY_EMAIL !== 'undefined' && NOTIFY_EMAIL) to = String(NOTIFY_EMAIL); } catch (e) {}
  if (!to) { try { to = Session.getEffectiveUser().getEmail(); } catch (e) {} }
  return to;
}

function schAppUrl_() {
  var p = schProps_();
  return p.getProperty('SCH_APP_URL') || ScriptApp.getService().getUrl() || '';
}

// ---------------------------------------------------------------------------
// DATE / TIME WORDS FROM PAULA -> real dates
// ---------------------------------------------------------------------------
/** Accepts YYYY-MM-DD, M/D, M/D/YYYY, today, tomorrow, weekday names ("next tuesday"). Returns 'yyyy-MM-dd' or ''. */
function schParseDate_(s) {
  s = String(s || '').trim().toLowerCase();
  if (!s) return '';
  var m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return m[1] + '-' + schPad_(m[2]) + '-' + schPad_(m[3]);
  var now = new Date(), year = Number(schFmt_(now, 'yyyy'));
  m = s.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
  if (m) {
    var y = m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : year;
    var ymd = y + '-' + schPad_(m[1]) + '-' + schPad_(m[2]);
    if (!m[3] && ymd < schFmt_(now, 'yyyy-MM-dd')) ymd = (y + 1) + '-' + schPad_(m[1]) + '-' + schPad_(m[2]);
    return ymd;
  }
  if (/today/.test(s)) return schFmt_(now, 'yyyy-MM-dd');
  if (/tomorrow/.test(s)) return schFmt_(new Date(now.getTime() + 86400000), 'yyyy-MM-dd');
  var days = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  for (var i = 0; i < 7; i++) {
    if (s.indexOf(days[i]) > -1) {
      var plus = /next week/.test(s) ? 7 : 0;      // "tuesday" / "next tuesday" = the coming one
      for (var dd = 1; dd <= 7; dd++) {
        var d = new Date(now.getTime() + dd * 86400000);
        if (schFmt_(d, 'EEE').toLowerCase().slice(0, 3) === days[i]) return schFmt_(new Date(d.getTime() + plus * 86400000), 'yyyy-MM-dd');
      }
    }
  }
  return '';
}

/** Accepts 14:00, 2pm, 2:30 pm, 9, noon. Bare 1-6 = PM. Returns 'HH:mm' or ''. */
function schParseTime_(s) {
  s = String(s || '').trim().toLowerCase();
  if (!s) return '';
  if (/noon/.test(s)) return '12:00';
  var m = s.match(/(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?/);
  if (!m) return '';
  var h = Number(m[1]), min = Number(m[2] || 0), ap = m[3] ? m[3].charAt(0) : '';
  if (ap === 'p' && h < 12) h += 12;
  if (ap === 'a' && h === 12) h = 0;
  if (!ap && h >= 1 && h <= 6) h += 12;
  if (h > 23 || min > 59) return '';
  return schPad_(h) + ':' + schPad_(min);
}

// ---------------------------------------------------------------------------
// CALENDAR: busy times and open slots
// ---------------------------------------------------------------------------
/**
 * Busy blocks between from and to on the calendar. Skips events the owner declined and the event
 * excludeId. All-day events count as busy only when the title says so (OFF, out, vacation, closed,
 * busy, holiday, no estimates), because Google marks all-day events "Free" by default.
 */
function schBusy_(from, to, excludeId) {
  var out = [];
  schCal_().getEvents(from, to).forEach(function (ev) {
    if (excludeId && ev.getId() === excludeId) return;
    try { if (ev.getMyStatus() === CalendarApp.GuestStatus.NO) return; } catch (e) {}
    if (ev.isAllDayEvent()) {
      if (!/\b(off|out|vacation|closed|busy|holiday|no estimates?)\b/i.test(ev.getTitle())) return;
      out.push({ s: ev.getAllDayStartDate().getTime(), e: ev.getAllDayEndDate().getTime() });
      return;
    }
    out.push({ s: ev.getStartTime().getTime(), e: ev.getEndTime().getTime() });
  });
  return out;
}

/** '' if start is a time Paula may book; otherwise a short reason. strictGrid = only 30-minute grid times. */
function schSlotProblem_(start, strictGrid) {
  var c = SCH_CFG, now = Date.now();
  var dow = schFmt_(start, 'EEE').toLowerCase().slice(0, 3);
  if (c.workDays.indexOf(dow) < 0) return c.paulName + ' doesn\'t do estimates on ' + schFmt_(start, 'EEEE') + 's.';
  if (start.getTime() < now + c.noticeHours * 3600000) return 'That\'s a little too soon. ' + c.paulName + ' needs at least ' + c.noticeHours + ' hours\' notice.';
  if (start.getTime() > now + (c.daysAhead + 1) * 86400000) return 'That\'s further out than the calendar is open right now (' + c.daysAhead + ' days).';
  var mins = Number(schFmt_(start, 'H')) * 60 + Number(schFmt_(start, 'm'));
  if (mins < c.dayStartMin || mins + c.estimateMin > c.dayEndMin) return 'Estimate visits run between 8 AM and 5 PM.';
  if ((mins - c.dayStartMin) % (strictGrid ? c.stepMin : 15) !== 0) return 'Please pick a time on the quarter hour.';
  return '';
}

function schIsFree_(start, busy) {
  var c = SCH_CFG, s = start.getTime() - c.bufferMin * 60000, e = start.getTime() + (c.estimateMin + c.bufferMin) * 60000;
  return !busy.some(function (b) { return b.s < e && b.e > s; });
}

function schStillFree_(start, excludeId) {
  var c = SCH_CFG;
  var from = new Date(start.getTime() - (c.bufferMin + 1) * 60000), to = new Date(start.getTime() + (c.estimateMin + c.bufferMin + 1) * 60000);
  return schIsFree_(start, schBusy_(from, to, excludeId));
}

/** Up to max open grid slots closest to target, at least 90 minutes apart. partOfDay 'morning'|'afternoon'|''. */
function schOpenSlots_(target, partOfDay, max, excludeId) {
  var c = SCH_CFG, now = new Date(), end = new Date(now.getTime() + (c.daysAhead + 1) * 86400000);
  var busy = schBusy_(now, end, excludeId), cands = [];
  for (var dd = 0; dd <= c.daysAhead; dd++) {
    var ymd = schFmt_(new Date(now.getTime() + dd * 86400000), 'yyyy-MM-dd');
    for (var m = c.dayStartMin; m + c.estimateMin <= c.dayEndMin; m += c.stepMin) {
      var s = schParseLocal_(ymd, schPad_(Math.floor(m / 60)) + ':' + schPad_(m % 60));
      if (!schSlotProblem_(s, true) && schIsFree_(s, busy)) cands.push(s);
    }
  }
  var t = target.getTime();
  function pod(d) {
    if (!partOfDay) return 0;
    var h = Number(schFmt_(d, 'H'));
    if (/morn/i.test(partOfDay)) return h < 12 ? 0 : 1;
    if (/after|eve/i.test(partOfDay)) return h >= 12 ? 0 : 1;
    return 0;
  }
  cands.sort(function (a, b) { return (pod(a) - pod(b)) || (Math.abs(a.getTime() - t) - Math.abs(b.getTime() - t)); });
  var picked = [];
  cands.forEach(function (s) {
    if (picked.length >= max) return;
    if (picked.every(function (p) { return Math.abs(p.getTime() - s.getTime()) >= 90 * 60000; })) picked.push(s);
  });
  picked.sort(function (a, b) { return a - b; });
  return picked;
}

/** "Tuesday at 9 AM, Tuesday at 1 PM, or Wednesday at 9 AM" + machine codes for book_appointment. */
function schSayList_(slots) {
  var labels = slots.map(schLabel_);
  var say = labels.length > 1 ? labels.slice(0, -1).join(', ') + ', or ' + labels[labels.length - 1] : labels[0];
  return say + '. (Booking codes, do not read aloud: ' + slots.map(schCode_).join(' | ') + ')';
}

// ---------------------------------------------------------------------------
// APPOINTMENTS TAB
// ---------------------------------------------------------------------------
function schApptSheet_() {
  var sh = schSs_().getSheetByName(SCH_TAB_APPTS);
  if (!sh) throw new Error('Appointments tab missing. Run schSetup() once.');
  return sh;
}

function schAppts_() {
  var sh = schApptSheet_();
  if (sh.getLastRow() < 2) return [];
  var v = sh.getDataRange().getValues(), h = v.shift().map(String);
  return v.map(function (r, i) {
    var o = { _row: i + 2 };
    h.forEach(function (k, j) { o[k] = r[j]; });
    return o;
  }).filter(function (o) { return o['Appt ID']; });
}
function schApptById_(id) { return schAppts_().filter(function (a) { return String(a['Appt ID']) === String(id); })[0] || null; }

function schSetAppt_(a, fields, logLine) {
  var sh = schApptSheet_(), h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  fields['Updated'] = new Date();
  if (logLine) fields['Log'] = (a['Log'] ? a['Log'] + '\n' : '') + schFmt_(new Date(), 'M/d h:mm:ss a') + ' ' + logLine;
  Object.keys(fields).forEach(function (k) {
    var c = h.indexOf(k);
    if (c > -1) { sh.getRange(a._row, c + 1).setValue(fields[k]); a[k] = fields[k]; }
  });
}

function schAppendAppt_(o) {
  var sh = schApptSheet_(), h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  sh.appendRow(h.map(function (k) { return o.hasOwnProperty(k) ? o[k] : ''; }));
  return schApptById_(o['Appt ID']);
}

/** The sweep only opens the Sheet when this flag is set. */
function schMarkPending_(on) {
  if (on) schProps_().setProperty('SCH_PENDING', String(Date.now()));
  else schProps_().deleteProperty('SCH_PENDING');
}

// ---------------------------------------------------------------------------
// LEADS TAB (match by header name, case-insensitive; only headers that exist)
// ---------------------------------------------------------------------------
function schLeadMap_(header) {
  var low = header.map(function (h) { return String(h).trim().toLowerCase(); }), map = {};
  Object.keys(SCH_LEAD_COLS).forEach(function (f) {
    for (var i = 0; i < SCH_LEAD_COLS[f].length; i++) {
      var c = low.indexOf(SCH_LEAD_COLS[f][i].toLowerCase());
      if (c > -1) { map[f] = c; return; }
    }
  });
  return map;
}

/** Picks a Status value that exists in the Settings list (column B) if the project has one. */
function schLeadStatus_(isNew) {
  var opts = [];
  try { if (typeof list_ === 'function') opts = list_('B') || []; } catch (e) {}
  var want = ['Estimate scheduled', 'Estimate booked', 'Appointment set', 'Scheduled', 'Booked'];
  for (var i = 0; i < want.length; i++) {
    var hit = opts.filter(function (o) { return o.toLowerCase() === want[i].toLowerCase(); })[0];
    if (hit) return hit;
  }
  if (!isNew) return '';                 // unknown vocabulary: leave an existing lead's status alone
  return opts.length ? opts[0] : 'New';
}

/**
 * Adds or updates the customer's Leads row. Match = same 10-digit phone (newest row wins).
 * New row: fills every mapped column. Existing row: fills blanks, appends to Details/Notes, always
 * updates Appointment / Next step. Source is set only on new rows or when blank (keeps the original source).
 * Returns { id, row, created }.
 */
function schUpsertLead_(a, apptText) {
  var sh = schSs_().getSheetByName(SCH_TAB_LEADS);
  if (!sh || sh.getLastColumn() < 1) return { id: '', row: 0, created: false };
  var v = sh.getDataRange().getValues(), h = v[0], M = schLeadMap_(h);
  var phone = schDigits_(a['Phone']), row = 0;
  if (M.phone != null && phone) {
    for (var i = v.length - 1; i >= 1; i--) { if (schDigits_(v[i][M.phone]) === phone) { row = i + 1; break; } }
  }
  var name = (String(a['First name'] || '') + ' ' + String(a['Last name'] || '')).trim();
  var details = [a['Job type'] ? 'Estimate: ' + a['Job type'] : '', a['Notes from Paula'] || ''].filter(String).join(' - ');
  var vals = {
    created: new Date(), source: SCH_CFG.leadSource, name: name, first: a['First name'] || '', last: a['Last name'] || '',
    phone: schPrettyPhone_(a['Phone']), email: a['Email'] || '', address: a['Address / town'] || '', project: a['Job type'] || '',
    details: details, nextStep: apptText, appointment: apptText
  };
  if (!row) {
    var id = 'GRD-' + schStamp_();
    vals.leadId = id;
    vals.status = schLeadStatus_(true);
    var out = h.map(function () { return ''; });
    Object.keys(M).forEach(function (f) { if (vals[f] != null && vals[f] !== '') out[M[f]] = vals[f]; });
    sh.appendRow(out);
    return { id: id, row: sh.getLastRow(), created: true };
  }
  var cur = v[row - 1];
  function put(f, val) { if (M[f] == null || val === '' || val == null) return; try { sh.getRange(row, M[f] + 1).setValue(val); } catch (e) { Logger.log('Leads ' + f + ': ' + e.message); } }
  ['name', 'first', 'last', 'email', 'address', 'project', 'source'].forEach(function (f) {
    if (M[f] != null && String(cur[M[f]]).trim() === '') put(f, vals[f]);
  });
  put('appointment', apptText);
  put('nextStep', apptText);
  var st = schLeadStatus_(false); if (st) put('status', st);
  var noteCol = M.details != null ? 'details' : M.notes != null ? 'notes' : '';
  if (noteCol) {
    var prev = String(cur[M[noteCol]] || '');
    put(noteCol, (prev ? prev + ' | ' : '') + schFmt_(new Date(), 'M/d h:mm a') + ' Paula: ' + (details || 'estimate booked'));
  }
  return { id: M.leadId != null ? String(cur[M.leadId]) : '', row: row, created: false };
}

/** Updates the Appointment / Next step text on the lead row for an appointment (after confirm/move/cancel). */
function schLeadNote_(a, text) {
  try {
    var sh = schSs_().getSheetByName(SCH_TAB_LEADS);
    if (!sh) return;
    var v = sh.getDataRange().getValues(), M = schLeadMap_(v[0]), phone = schDigits_(a['Phone']);
    if (M.phone == null) return;
    for (var i = v.length - 1; i >= 1; i--) {
      if (schDigits_(v[i][M.phone]) === phone) {
        if (M.appointment != null) sh.getRange(i + 1, M.appointment + 1).setValue(text);
        if (M.nextStep != null) sh.getRange(i + 1, M.nextStep + 1).setValue(text);
        return;
      }
    }
  } catch (e) { Logger.log('schLeadNote_: ' + e.message); }
}

// ---------------------------------------------------------------------------
// CALENDAR EVENTS
// ---------------------------------------------------------------------------
function schEventText_(a, pending) {
  var name = (String(a['First name']) + ' ' + String(a['Last name'] || '')).trim();
  var title = (pending ? 'Estimate (Paul: 5 min to change) - ' : 'Estimate - ') + name + ' (' + a['Job type'] + ', ' + a['Address / town'] + ')';
  var desc = [
    'Free estimate - ' + a['Job type'],
    'Customer: ' + name,
    'Phone: ' + schPrettyPhone_(a['Phone']),
    a['Email'] ? 'Email: ' + a['Email'] : '',
    'Address / town: ' + a['Address / town'],
    a['Notes from Paula'] ? 'Paula\'s notes: ' + a['Notes from Paula'] : '',
    'Booked by Paula (' + (a['Channel'] || 'voice') + '). Appt ID ' + a['Appt ID'],
    'No prices were given. Paula never quotes prices.',
    a['Paul link'] ? '\nConfirm, move or cancel: ' + a['Paul link'] : ''
  ].filter(String).join('\n');
  return { title: title, desc: desc };
}

function schCreateEvent_(a) {
  var t = schEventText_(a, true), start = schToDate_(a['Start']), end = schToDate_(a['End']);
  var ev = schCal_().createEvent(t.title, start, end, { description: t.desc, location: String(a['Address / town'] || '') });
  try { ev.setColor(CalendarApp.EventColor.GRAY); } catch (e) {}
  // Phone buzz trick from Scheduling.gs: a pop-up reminder ~1 minute from now (only inside Google's 4-week limit).
  try {
    var mins = Math.floor((start.getTime() - Date.now()) / 60000) - 1;
    if (mins > 0 && mins <= 40320) { ev.removeAllReminders(); ev.addPopupReminder(mins); ev.addPopupReminder(60); }
  } catch (e) {}
  return ev.getId();
}

function schEvent_(a) { try { return a['Event ID'] ? schCal_().getEventById(String(a['Event ID'])) : null; } catch (e) { return null; } }

function schFinalizeEvent_(a) {
  var ev = schEvent_(a);
  if (!ev) return;
  var t = schEventText_(a, false);
  ev.setTitle(t.title);
  ev.setDescription(t.desc);
  try { ev.setColor(CalendarApp.EventColor.GREEN); } catch (e) {}
  try { ev.removeAllReminders(); ev.addPopupReminder(60); ev.addPopupReminder(24 * 60); } catch (e) {}
}

// ---------------------------------------------------------------------------
// VAPI TOOL ENDPOINT (called from doPost)
// ---------------------------------------------------------------------------
function schJson_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

/**
 * Vapi tool-call webhook. Neo routes here from doPost. Apps Script can't read request headers,
 * so the shared secret comes in the URL: ...exec?route=vapi&k=<VAPI_TOOL_KEY>.
 * Always answers {"results":[{"toolCallId","result"}]} with a short sentence Paula can say.
 */
function schedulingPost_(e) {
  var body = {};
  try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (x) { return schJson_({ error: 'bad json' }); }
  var msg = body.message || body;
  var list = msg.toolCallList || msg.toolCalls || (msg.toolWithToolCallList || []).map(function (t) { return t.toolCall; }) || [];
  if (!list.length && body.tool) list = [{ id: 'test', function: { name: body.tool, arguments: body.args || {} } }];   // curl test format

  var key = schProps_().getProperty('VAPI_TOOL_KEY');
  var given = String((e && e.parameter && e.parameter.k) || '');
  if (!key || given !== key) {
    return schJson_({ results: list.map(function (tc) { return { toolCallId: tc.id || '', result: 'Not booked: the scheduling system refused the request. Take their details and tell them Paul will call to set a time.' }; }), error: 'not allowed' });
  }
  var meta = schMeta_(msg);
  var results = list.map(function (tc) {
    var fn = tc.function || {}, args = fn.arguments || tc.arguments || {};
    if (typeof args === 'string') { try { args = JSON.parse(args); } catch (x) { args = {}; } }
    var out;
    try { out = schRunTool_(fn.name || tc.name, args, meta); }
    catch (err) {
      Logger.log('Tool ' + (fn.name || tc.name) + ' failed: ' + (err && err.stack || err));
      out = 'Not booked: the calendar had a hiccup. Take their name, number, address and project, and tell them Paul will call to set the time.';
    }
    return { toolCallId: tc.id || '', result: out };
  });
  return schJson_({ results: results });
}

function schMeta_(m) {
  var call = m.call || {}, cust = call.customer || m.customer || {};
  var t = String(call.type || '');
  return {
    callId: call.id || '',
    channel: /PhoneCall/i.test(t) ? 'phone' : t === 'webCall' ? 'web' : (t ? t : 'voice'),
    callerNumber: cust.number || ''
  };
}

function schRunTool_(name, a, meta) {
  switch (String(name || '')) {
    case 'check_availability': return schCheckAvailability_(a);
    case 'book_appointment': return schBook_(a, meta);
    default: return 'Unknown tool ' + name + '. Take their details and tell them Paul will call to set a time.';
  }
}

// ---- check_availability --------------------------------------------------
/** args: preferred_date, preferred_time, part_of_day ('morning'|'afternoon'|'any'). Returns a sentence. */
function schCheckAvailability_(a) {
  var pod = String(a.part_of_day || '').toLowerCase();
  if (pod === 'any') pod = '';
  var ymd = schParseDate_(a.preferred_date), hhmm = schParseTime_(a.preferred_time);
  var target = new Date(Date.now() + SCH_CFG.noticeHours * 3600000), note = '';
  if (ymd) {
    target = schParseLocal_(ymd, hhmm || (/after/.test(pod) ? '13:30' : /morn/.test(pod) ? '09:00' : '10:00'));
    if (hhmm) {
      var problem = schSlotProblem_(target, false);
      if (!problem && schStillFree_(target, null)) {
        return 'Yes, ' + schLabel_(target) + ' is open. Confirm their details, then book it. (Booking code, do not read aloud: ' + schCode_(target) + ')';
      }
      note = problem || 'That exact time is taken.';
    } else {
      var dayProblem = schSlotProblem_(schParseLocal_(ymd, '12:00'), false);
      if (/doesn't do estimates|further out/.test(dayProblem)) note = dayProblem;
    }
  }
  var slots = schOpenSlots_(target, pod, SCH_CFG.offerCount, null);
  if (!slots.length) return 'No open estimate times in the next ' + SCH_CFG.daysAhead + ' days. Take their details and tell them Paul will call to set a time.';
  return (note ? note + ' ' : '') + 'The closest open times are ' + schSayList_(slots);
}

// ---- book_appointment ----------------------------------------------------
/**
 * args: date (YYYY-MM-DD or words), time (HH:MM or words) or slot_start (ISO), first_name, last_name,
 * phone, email, address_or_town, job_type, notes.
 */
function schBook_(a, meta) {
  var c = SCH_CFG;
  var phone = String(a.phone || '').trim() || meta.callerNumber || '';
  var need = [];
  if (!String(a.first_name || '').trim()) need.push('their first name');
  if (schDigits_(phone).length < 10) need.push('a 10-digit phone number');
  if (!String(a.address_or_town || '').trim()) need.push('the address or town');
  if (!String(a.job_type || '').trim()) need.push('what kind of project it is');
  var start = null;
  if (a.slot_start && !a.date) start = schToDate_(a.slot_start);
  else {
    var ymd = schParseDate_(a.date), hhmm = schParseTime_(a.time);
    if (ymd && hhmm) start = schParseLocal_(ymd, hhmm);
  }
  if (!start) need.push('the day and time (use a booking code from check_availability)');
  if (need.length) return 'Not booked yet. I still need ' + need.join(', ') + '.';

  var problem = schSlotProblem_(start, false);
  if (problem) {
    var alt = schOpenSlots_(start, '', c.offerCount, null);
    return 'Not booked: ' + problem + (alt.length ? ' The closest open times are ' + schSayList_(alt) : '');
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  var appt;
  try {
    // Same caller, same time, already booked (Vapi retry): hand back the same booking.
    var dup = schAppts_().filter(function (x) {
      var xs = schToDate_(x['Start']);
      return schDigits_(x['Phone']) === schDigits_(phone) && xs && xs.getTime() === start.getTime() &&
        [SCH_ST.PENDING, SCH_ST.CONFIRMED, SCH_ST.AUTO, SCH_ST.MOVED].indexOf(String(x['Status'])) > -1;
    })[0];
    if (dup) return 'Booked. ' + dup['First name'] + ' is on Paul\'s calendar for ' + schLabel_(schToDate_(dup['Start'])) + '. (Appointment ' + dup['Appt ID'] + ', do not read aloud.)';

    // Double-booking guard: re-check live under the lock.
    if (!schStillFree_(start, null)) {
      var alts = schOpenSlots_(start, '', c.offerCount, null);
      return 'Not booked: that time was just taken. ' + (alts.length ? 'The closest open times are ' + schSayList_(alts) : 'Take their details and tell them Paul will call to set a time.');
    }

    var id = 'APT-' + schStamp_() + '-' + Math.floor(Math.random() * 90 + 10), tok = schToken_();
    var base = schAppUrl_();
    var row = {
      'Appt ID': id, 'Created': new Date(), 'Status': SCH_ST.PENDING, 'Channel': meta.channel || 'voice',
      'Customer told': 'Booked (told in call)',
      'First name': String(a.first_name).trim(), 'Last name': String(a.last_name || '').trim(),
      'Phone': schPrettyPhone_(phone), 'Email': String(a.email || '').trim(),
      'Address / town': String(a.address_or_town).trim(), 'Job type': String(a.job_type).trim(),
      'Notes from Paula': String(a.notes || '').trim().slice(0, 1000),
      'Start': start, 'End': new Date(start.getTime() + c.estimateMin * 60000), 'Slot label': schLabel_(start),
      'Vapi call ID': meta.callId || '', 'Paul token': tok,
      'Paul link': base ? base + '?sch=paul&id=' + id + '&k=' + tok : '',
      'Updated': new Date(), 'Log': schFmt_(new Date(), 'M/d h:mm:ss a') + ' booked by Paula (' + (meta.channel || 'voice') + ')'
    };
    appt = schAppendAppt_(row);
    schSetAppt_(appt, { 'Event ID': schCreateEvent_(appt) });
    schMarkPending_(true);
  } finally {
    try { lock.releaseLock(); } catch (x) {}
  }

  // Outside the lock: lead row + Paul's email (slow parts).
  try {
    var lead = schUpsertLead_(appt, 'Free estimate ' + schFmt_(schToDate_(appt['Start']), 'EEE M/d h:mm a') + ' (booked by Paula, Paul has ' + c.autoConfirmMin + ' min to change)');
    if (lead.id) schSetAppt_(appt, { 'Lead ID': lead.id });
  } catch (err) { Logger.log('Lead upsert failed: ' + err.message); }
  try { schNotifyPaul_(appt, 'booked'); } catch (err) { Logger.log('Notify failed: ' + err.message); }

  return 'Booked. ' + appt['First name'] + ' is on Paul\'s calendar for ' + appt['Slot label'] + ' at ' + appt['Address / town'] +
    '. Paul has the details and will reach out only if anything needs to change. (Appointment ' + appt['Appt ID'] + ', do not read aloud.)';
}

// ---------------------------------------------------------------------------
// NOTIFICATIONS
// ---------------------------------------------------------------------------
function schNotifyPaul_(a, kind) {
  var to = schNotifyTo_();
  if (!to) { Logger.log('No NOTIFY_EMAIL and no owner email; Paul notification skipped.'); return; }
  var c = SCH_CFG, name = (String(a['First name']) + ' ' + String(a['Last name'] || '')).trim();
  var subj, lines;
  if (kind === 'booked') {
    subj = 'Paula booked an estimate: ' + name + ', ' + a['Slot label'] + ' (' + c.autoConfirmMin + ' min to change)';
    lines = [
      'Paula just booked a free estimate and told the customer they\'re booked.',
      '',
      'When:  ' + a['Slot label'] + ' (' + c.estimateMin + ' min)',
      'Who:   ' + name + '  ' + schPrettyPhone_(a['Phone']),
      'Job:   ' + a['Job type'],
      'Where: ' + a['Address / town'],
      a['Email'] ? 'Email: ' + a['Email'] : '',
      a['Notes from Paula'] ? 'Notes: ' + a['Notes from Paula'] : '',
      '',
      'Need to MOVE or CANCEL it? You have ' + c.autoConfirmMin + ' minutes: ' + (a['Paul link'] || '(set Script property SCH_APP_URL to get a link here)'),
      'Do nothing and it confirms itself. It\'s already on the calendar.'
    ];
  } else if (kind === 'auto') {
    subj = 'Estimate confirmed (auto): ' + name + ', ' + a['Slot label'];
    lines = ['No change in ' + c.autoConfirmMin + ' minutes, so it\'s confirmed on the calendar.', '',
      name + '  ' + schPrettyPhone_(a['Phone']) + ' - ' + a['Job type'] + ', ' + a['Address / town'], '',
      'Still need to move or cancel it? ' + (a['Paul link'] || '') + '  (then call the customer)'];
  }
  MailApp.sendEmail({ to: to, subject: subj, body: lines.filter(function (x) { return x !== ''; }).join('\n'), name: 'Paula (GRD booking)' });
  schSetAppt_(a, { 'Notified': (a['Notified'] ? a['Notified'] + ' ' : '') + kind });
}

/** Customer emails are OFF in TEST (SCH_CFG.emailCustomers). */
function schEmailCustomer_(a, kind, oldLabel) {
  if (!SCH_CFG.emailCustomers || !a['Email']) return;
  var c = SCH_CFG, subj, body;
  var tail = '\n\nQuestions or need to change it? Call ' + c.bizPhone + '.\n\n' + c.bizName;
  if (kind === 'confirmed') {
    subj = 'You\'re booked: free estimate ' + a['Slot label'];
    body = 'Hi ' + a['First name'] + ',\n\nYou\'re booked for a free estimate with ' + c.paulName + ' from ' + c.bizName + '.\n\nWhen: ' + a['Slot label'] +
      ' (about ' + c.estimateMin + ' minutes)\nWhere: ' + a['Address / town'] + '\nWhat: ' + a['Job type'] + tail;
  } else if (kind === 'moved') {
    subj = 'New time: free estimate ' + a['Slot label'];
    body = 'Hi ' + a['First name'] + ',\n\n' + c.paulName + ' had to move your free estimate (it was ' + oldLabel + '). New time: ' + a['Slot label'] + '.' + tail;
  } else if (kind === 'cancelled') {
    subj = 'About your free estimate ' + a['Slot label'];
    body = 'Hi ' + a['First name'] + ',\n\n' + c.paulName + ' can\'t make ' + a['Slot label'] + ' after all. He\'ll call you to set a new time.' + tail;
  } else return;
  MailApp.sendEmail({ to: String(a['Email']).trim(), subject: subj, body: body, name: c.bizName });
  schSetAppt_(a, { 'Notified': (a['Notified'] ? a['Notified'] + ' ' : '') + 'cust-' + kind });
}

// ---------------------------------------------------------------------------
// EVERY-MINUTE SWEEP: the 5-minute auto-confirm
// ---------------------------------------------------------------------------
function schSweep() {
  if (!schProps_().getProperty('SCH_PENDING')) return;          // nothing pending: don't open the Sheet
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    var now = Date.now(), still = 0;
    schAppts_().forEach(function (a) {
      if (String(a['Status']) !== SCH_ST.PENDING) return;
      var created = schToDate_(a['Created']);
      if (created && now - created.getTime() >= SCH_CFG.autoConfirmMin * 60000) schConfirm_(a, SCH_ST.AUTO, 'Auto (no change in ' + SCH_CFG.autoConfirmMin + ' min)');
      else still++;
    });
    if (!still) schMarkPending_(false);
  } finally { lock.releaseLock(); }
}

function schConfirm_(a, status, by) {
  schSetAppt_(a, { 'Status': status, 'Confirmed at': new Date(), 'Confirmed by': by }, 'confirmed by ' + by);
  schFinalizeEvent_(a);
  schLeadNote_(a, 'Free estimate ' + schFmt_(schToDate_(a['Start']), 'EEE M/d h:mm a') + ' (confirmed)');
  if (status === SCH_ST.AUTO) { try { schNotifyPaul_(a, 'auto'); } catch (e) { Logger.log(e.message); } }
  try { schEmailCustomer_(a, 'confirmed'); } catch (e) { Logger.log(e.message); }
}

// ---------------------------------------------------------------------------
// PAUL'S PAGE (called from doGet: ?sch=paul&id=..&k=..)
// ---------------------------------------------------------------------------
function schedulingGet_(e) {
  var p = (e && e.parameter) || {};
  var t = HtmlService.createTemplate(SCH_PAGE_HTML);
  t.id = String(p.id || '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 40);
  t.k = String(p.k || '').replace(/[^a-f0-9]/gi, '').slice(0, 80);
  return t.evaluate().setTitle('GRD Estimate')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1');
}

function schAuthAppt_(id, k) {
  var a = schApptById_(id);
  if (!a || !a['Paul token'] || String(a['Paul token']) !== String(k)) throw new Error('This link is not valid any more.');
  return a;
}

/** Page data for Paul's page (token-checked; no tokens returned). */
function schPageData(id, k) {
  var a = schAuthAppt_(id, k), c = SCH_CFG, created = schToDate_(a['Created']);
  return {
    id: a['Appt ID'], status: a['Status'], when: a['Slot label'],
    name: (String(a['First name']) + ' ' + String(a['Last name'] || '')).trim(),
    phone: schPrettyPhone_(a['Phone']), tel: '+1' + schDigits_(a['Phone']), email: a['Email'],
    job: a['Job type'], where: a['Address / town'], notes: a['Notes from Paula'],
    secondsLeft: a['Status'] === SCH_ST.PENDING && created ? Math.max(0, Math.round(c.autoConfirmMin * 60 - (Date.now() - created.getTime()) / 1000)) : 0,
    slots: schOpenSlots_(schToDate_(a['Start']), '', 5, a['Event ID']).map(function (d) { return { start: d.toISOString(), label: schLabel_(d) }; })
  };
}

/** Paul taps a button. action: confirm | move | cancel.  p = { start (ISO, for move), note }. */
function schPaulAction(id, k, action, p) {
  p = p || {};
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var a = schAuthAppt_(id, k), now = new Date(), note = String(p.note || '').slice(0, 500);
    if (a['Status'] === SCH_ST.CALLBACK || a['Status'] === SCH_ST.TEST) throw new Error('This one was already cancelled.');
    if (action === 'confirm') {
      if (a['Status'] === SCH_ST.PENDING) schConfirm_(a, SCH_ST.CONFIRMED, 'Paul');
      else schSetAppt_(a, { 'Status': SCH_ST.CONFIRMED, 'Confirmed by': 'Paul (after ' + a['Status'] + ')' }, 'Paul OK\'d it');
      schSetAppt_(a, { 'Paul answered': now, 'Paul note': note });
    } else if (action === 'move') {
      var s = schToDate_(p.start);
      if (!s || s.getTime() < Date.now()) throw new Error('Pick a time first.');
      if (!schStillFree_(s, a['Event ID']) && !p.force) return { warn: 'Something is already on your calendar near ' + schLabel_(s) + '. Tap again to use it anyway.', forceNeeded: true };
      var old = a['Slot label'], end = new Date(s.getTime() + SCH_CFG.estimateMin * 60000), ev = schEvent_(a);
      if (ev) ev.setTime(s, end);
      schSetAppt_(a, { 'Start': s, 'End': end, 'Slot label': schLabel_(s), 'Rescheduled at': now, 'Paul answered': now, 'Paul note': note,
        'Status': SCH_ST.MOVED, 'Confirmed at': a['Confirmed at'] || now, 'Confirmed by': 'Paul (moved)' }, 'Paul moved it from ' + old);
      schFinalizeEvent_(a);
      schLeadNote_(a, 'Free estimate ' + schFmt_(s, 'EEE M/d h:mm a') + ' (Paul moved it; call customer)');
      try { schEmailCustomer_(a, 'moved', old); } catch (e) { Logger.log(e.message); }
    } else if (action === 'cancel') {
      var ev2 = schEvent_(a);
      if (ev2) { try { ev2.deleteEvent(); } catch (e) {} }
      schSetAppt_(a, { 'Status': SCH_ST.CALLBACK, 'Paul answered': now, 'Paul note': note, 'Event ID': '' }, 'Paul cancelled; he will call the customer');
      schLeadNote_(a, 'Estimate ' + schFmt_(schToDate_(a['Start']), 'EEE M/d h:mm a') + ' cancelled by Paul - call customer to rebook');
      try { schEmailCustomer_(a, 'cancelled'); } catch (e) { Logger.log(e.message); }
    } else throw new Error('Unknown action');
    return schPageData(id, k);
  } finally { try { lock.releaseLock(); } catch (x) {} }
}

var SCH_PAGE_HTML = [
  '<!DOCTYPE html><html><head><base target="_top"><style>',
  'body{font:17px/1.4 -apple-system,Segoe UI,Roboto,sans-serif;margin:0;background:#f4f4f5;color:#111}',
  '.w{max-width:480px;margin:0 auto;padding:16px}.card{background:#fff;border-radius:14px;padding:16px;margin:0 0 12px;box-shadow:0 1px 3px #0002}',
  'h1{font-size:20px;margin:0 0 4px}.m{color:#666;font-size:15px}.b{display:block;width:100%;padding:14px;margin:8px 0;border:0;border-radius:10px;font-size:17px;font-weight:600}',
  '.g{background:#16a34a;color:#fff}.r{background:#b91c1c;color:#fff}.n{background:#e4e4e7;color:#111}.tag{display:inline-block;padding:2px 8px;border-radius:8px;background:#fef3c7;font-size:14px}',
  'a.b{text-align:center;text-decoration:none;box-sizing:border-box}textarea{width:100%;box-sizing:border-box;font:inherit;padding:8px;border-radius:8px;border:1px solid #ccc}',
  '</style></head><body><div class="w" id="app"><div class="card">Loading...</div></div>',
  '<script>',
  'var ID=<?!= JSON.stringify(id) ?>, K=<?!= JSON.stringify(k) ?>, D=null, FORCE=false, T=null;',
  'function h(s){return String(s==null?"":s).replace(/[&<>"\']/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;","\'":"&#39;"}[c];});}',
  'function run(fn,args){return new Promise(function(res,rej){var r=google.script.run.withSuccessHandler(res).withFailureHandler(rej);r[fn].apply(r,args);});}',
  'function fail(e){document.getElementById("app").innerHTML="<div class=card>"+h(e&&e.message||e)+"</div>";}',
  'function render(){var d=D,pend=d.status==="Waiting on Paul",gone=d.status==="Callback needed"||/self-test/.test(d.status);',
  ' var s="<div class=card><h1>"+h(d.when)+"</h1><span class=tag>"+h(d.status)+"</span>";',
  ' if(pend)s+=" <span class=m id=cd></span>";',
  ' s+="<p><b>"+h(d.name)+"</b><br>"+h(d.job)+"<br>"+h(d.where)+"<br><a href=\'tel:"+h(d.tel)+"\'>"+h(d.phone)+"</a>"+(d.email?"<br>"+h(d.email):"")+"</p>"+(d.notes?"<p class=m>"+h(d.notes)+"</p>":"")+"</div>";',
  ' if(!gone){s+="<div class=card><textarea id=note rows=2 placeholder=\'Note (optional)\'></textarea>";',
  '  s+="<button class=\'b g\' onclick=\'act(\\"confirm\\")\'>Looks good</button>";',
  '  s+="<p class=m>Move it to:</p>"+d.slots.map(function(x){return "<button class=\'b n\' onclick=\'mv(\\""+x.start+"\\")\'>"+h(x.label)+"</button>";}).join("");',
  '  s+="<button class=\'b r\' onclick=\'if(confirm(\\"Cancel this estimate? You will need to call the customer.\\"))act(\\"cancel\\")\'>Cancel it (I\'ll call them)</button></div>";}',
  ' s+="<a class=\'b n\' href=\'tel:"+h(d.tel)+"\'>Call "+h(d.name)+"</a>";',
  ' document.getElementById("app").innerHTML=s; if(pend)tick();}',
  'function tick(){clearInterval(T);var left=D.secondsLeft;T=setInterval(function(){left--;var el=document.getElementById("cd");if(!el){clearInterval(T);return;}',
  ' el.textContent=left>0?("auto-confirms in "+Math.floor(left/60)+":"+("0"+left%60).slice(-2)):"confirming now";if(left<=0)clearInterval(T);},1000);}',
  'function note(){var n=document.getElementById("note");return n?n.value:"";}',
  'function act(a){run("schPaulAction",[ID,K,a,{note:note()}]).then(function(d){D=d;render();}).catch(fail);}',
  'function mv(st){run("schPaulAction",[ID,K,"move",{start:st,note:note(),force:FORCE}]).then(function(r){if(r&&r.forceNeeded){FORCE=true;alert(r.warn);return;}FORCE=false;D=r;render();alert("Moved. Please call the customer to let them know.");}).catch(fail);}',
  'run("schPageData",[ID,K]).then(function(d){D=d;render();}).catch(fail);',
  '</script></body></html>'
].join('\n');

// ---------------------------------------------------------------------------
// ONE-TIME SETUP + SELF-TEST (run from the editor)
// ---------------------------------------------------------------------------
function schSetup() {
  var ss = schSs_(), log = [];
  // 0) Script properties: make the Vapi key here (never typed anywhere) and set the app URL.
  var props = schProps_();
  if (!props.getProperty('VAPI_TOOL_KEY')) { props.setProperty('VAPI_TOOL_KEY', schToken_() + schToken_()); log.push('Created VAPI_TOOL_KEY.'); }
  if (!props.getProperty('SCH_APP_URL')) props.setProperty('SCH_APP_URL', 'https://script.google.com/macros/s/AKfycbxA-HOhyBdMlkRn68rjXoUG8qI4Pb2zeJdC1L_AqPztUH2iX--wmNAIBxampgNssr8L/exec');
  // 1) Appointments tab
  var ap = ss.getSheetByName(SCH_TAB_APPTS);
  if (!ap) { ap = ss.insertSheet(SCH_TAB_APPTS); log.push('Created tab ' + SCH_TAB_APPTS + '.'); }
  if (ap.getLastRow() === 0 || ap.getLastColumn() === 0) {
    ap.getRange(1, 1, 1, SCH_APPT_HEADERS.length).setValues([SCH_APPT_HEADERS]).setFontWeight('bold').setBackground('#0E0E10').setFontColor('#FFFFFF');
    ap.setFrozenRows(1);
    log.push('Wrote ' + SCH_APPT_HEADERS.length + ' Appointments headers.');
  } else {
    var have = ap.getRange(1, 1, 1, ap.getLastColumn()).getValues()[0].map(String);
    var missing = SCH_APPT_HEADERS.filter(function (x) { return have.indexOf(x) < 0; });
    if (missing.length) { ap.getRange(1, have.length + 1, 1, missing.length).setValues([missing]).setFontWeight('bold'); log.push('Added Appointments columns: ' + missing.join(', ')); }
    else log.push('Appointments headers OK.');
  }
  var hdr = ap.getRange(1, 1, 1, ap.getLastColumn()).getValues()[0].map(String);
  ap.hideColumns(hdr.indexOf('Paul token') + 1);
  // 2) Leads tab
  var ld = ss.getSheetByName(SCH_TAB_LEADS);
  if (!ld) log.push('WARNING: no "' + SCH_TAB_LEADS + '" tab. Bookings will still work but no lead rows will be written.');
  else {
    var lh = ld.getRange(1, 1, 1, Math.max(1, ld.getLastColumn())).getValues()[0];
    var M = schLeadMap_(lh);
    if (M.appointment == null) { ld.getRange(1, lh.length + 1).setValue('Appointment').setFontWeight('bold'); log.push('Added "Appointment" column at the end of Leads.'); M = schLeadMap_(ld.getRange(1, 1, 1, ld.getLastColumn()).getValues()[0]); }
    var hdrs = ld.getRange(1, 1, 1, ld.getLastColumn()).getValues()[0];
    log.push('Leads columns Paula fills: ' + Object.keys(M).map(function (f) { return f + '="' + hdrs[M[f]] + '"'; }).join(', '));
    if (M.phone == null) log.push('WARNING: Leads has no Phone column, so bookings always add a new lead row.');
  }
  // 3) Trigger
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'schSweep') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('schSweep').timeBased().everyMinutes(1).create();
  log.push('schSweep trigger: every minute (auto-confirm after ' + SCH_CFG.autoConfirmMin + ' min).');
  // 4) Calendar, mail, properties (never logs secret values)
  var cal = schCal_();
  log.push('Calendar: "' + cal.getName() + '" (' + cal.getId() + ').');
  log.push('Paul notifications go to: ' + (schNotifyTo_() || '(nobody - set NOTIFY_EMAIL)') + (typeof NOTIFY_EMAIL !== 'undefined' && NOTIFY_EMAIL ? '' : ' (NOTIFY_EMAIL blank, using script owner)'));
  log.push('MailApp quota left today: ' + MailApp.getRemainingDailyQuota());
  log.push('VAPI_TOOL_KEY: ' + (schProps_().getProperty('VAPI_TOOL_KEY') ? 'set' : 'MISSING - set it in Project Settings > Script properties'));
  log.push('Link base for Paul\'s page: ' + (schAppUrl_() || '(unknown - set Script property SCH_APP_URL to the /exec URL)'));
  log.push('Customer emails: ' + (SCH_CFG.emailCustomers ? 'ON' : 'OFF (SCH_CFG.emailCustomers=false)'));
  Logger.log(log.join('\n'));
  return log;
}

/**
 * End-to-end test against the real calendar and Leads tab: check_availability -> book_appointment
 * through schedulingPost_ (with the real VAPI_TOOL_KEY), verifies the event + rows, then cancels the
 * test event, marks the appointment 'Cancelled (self-test)' and removes the test lead row it created.
 * Sends one "[booked]" email to NOTIFY_EMAIL (proves mail works).
 */
function schSelfTest() {
  var key = schProps_().getProperty('VAPI_TOOL_KEY');
  if (!key) throw new Error('Set Script property VAPI_TOOL_KEY first.');
  function call(name, args) {
    var e = { parameter: { route: 'vapi', k: key }, postData: { contents: JSON.stringify({ message: { type: 'tool-calls',
      call: { id: 'selftest-call', type: 'webCall' }, toolCallList: [{ id: 'selftest-' + name, type: 'function', function: { name: name, arguments: args } }] } }) } };
    var out = JSON.parse(schedulingPost_(e).getContent());
    return out.results && out.results[0] ? out.results[0].result : JSON.stringify(out);
  }
  var log = [];
  // 0) Bad key is refused
  var bad = JSON.parse(schedulingPost_({ parameter: { route: 'vapi', k: 'wrong' }, postData: { contents: '{"message":{"toolCallList":[{"id":"x","function":{"name":"check_availability","arguments":{}}}]}}' } }).getContent());
  log.push('0) Wrong key refused: ' + (bad.error === 'not allowed' ? 'PASS' : 'FAIL ' + JSON.stringify(bad)));
  // 1) Availability (tomorrow-or-later morning)
  var day = schFmt_(new Date(Date.now() + 86400000), 'yyyy-MM-dd');
  var avail = call('check_availability', { preferred_date: day, part_of_day: 'morning' });
  log.push('1) check_availability: ' + avail);
  var m = avail.match(/(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})/);
  if (!m) { Logger.log(log.join('\n') + '\nFAIL: no booking code returned.'); return log; }
  // 2) Book it
  var booked = call('book_appointment', { date: m[1], time: m[2], first_name: 'Selftest', last_name: 'Paula',
    phone: '205-555-0199', address_or_town: '123 Test St, Clanton', job_type: 'deck (SELF-TEST)', notes: 'Automated self-test. Ignore.' });
  log.push('2) book_appointment: ' + booked);
  var idm = booked.match(/APT-[\d-]+/);
  if (!idm) { Logger.log(log.join('\n') + '\nFAIL: not booked.'); return log; }
  var a = schApptById_(idm[0]), ev = schEvent_(a);
  log.push('3) Appointments row ' + a._row + ': status "' + a['Status'] + '", slot "' + a['Slot label'] + '", Paul link ' + (a['Paul link'] ? 'present' : 'MISSING'));
  log.push('4) Calendar event: ' + (ev ? 'PASS "' + ev.getTitle() + '" ' + ev.getStartTime() : 'FAIL not found'));
  // 3) Same slot again must be refused (double-booking guard) for a different caller
  var again = call('book_appointment', { date: m[1], time: m[2], first_name: 'Other', phone: '205-555-0198', address_or_town: 'Calera', job_type: 'test' });
  log.push('5) Double-booking guard: ' + (/^Not booked/.test(again) ? 'PASS' : 'FAIL') + ' -> ' + again);
  // 4) Leads row
  var leadRow = 0;
  var ld = schSs_().getSheetByName(SCH_TAB_LEADS);
  if (ld) {
    var v = ld.getDataRange().getValues(), M = schLeadMap_(v[0]);
    for (var i = v.length - 1; i >= 1; i--) { if (M.phone != null && schDigits_(v[i][M.phone]) === '2055550199') { leadRow = i + 1; break; } }
    log.push('6) Leads row: ' + (leadRow ? 'PASS row ' + leadRow + ' -> ' + JSON.stringify(v[leadRow - 1].filter(String)) : 'FAIL not found'));
  }
  // 5) Clean up
  if (ev) { try { ev.deleteEvent(); } catch (e) {} }
  schSetAppt_(a, { 'Status': SCH_ST.TEST, 'Event ID': '' }, 'self-test cleaned up');
  if (leadRow && ld) ld.deleteRow(leadRow);
  var left = schAppts_().filter(function (x) { return x['Status'] === SCH_ST.PENDING; }).length;
  if (!left) schMarkPending_(false);
  log.push('7) Cleanup: test event deleted, appointment marked "' + SCH_ST.TEST + '"' + (leadRow ? ', test lead row deleted.' : '.'));
  Logger.log(log.join('\n'));
  return log;
}
