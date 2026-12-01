/**
 * GRD Construction - Owner App (v2 of the GRD owner portal).
 * Built by Skin (AIGL app agent) for Paul Dopson.
 *
 * Bound to the "GRD Construction - CRM" Google Sheet (Extensions > Apps Script).
 * Deploy as a web app. See How-to-deploy.md.
 *
 * Screens: Today (daily stats) | Photos (job photos to Drive) | Talk (voice requests to AIGL)
 *          | Approve (blog articles, posts and ads waiting on Paul's OK) | Leads | Reports,
 *          plus "Asks": things AIGL needs from Paul (Asks tab), shown at the top of Today,
 *          a Money tab (priced estimates + invoices, Estimates.gs; optional QuickBooks Online, QuickBooks.gs)
 *          and "Estimate appointments" on Today (site visits booked by Paula; read-only from the
 *          GRD Scheduling project's Appointments tab). Estimate DOCUMENTS and estimate APPOINTMENTS are separate.
 *          all from the same Sheet. SeedApprovals.gs holds the 10 Round 1 blog articles for seedApprovals().
 *
 * No passwords, PINs, API keys or tokens live in this file. The optional app PIN is kept in
 * Project Settings > Script properties (APP_PIN), never in code.
 */

// =====================================================================
// CONFIG: Jason edits these
// =====================================================================

// Where "Talk to us" notifications go (Jason's email). Leave blank and no email is sent.
var NOTIFY_EMAIL = 'jason@aigl.dev';

// How people get in (see Auth.gs and Device-Sign-In.md):
//   'device' = DEFAULT. No Google sign-in. A one-time setup link registers the phone (device token, 180 days,
//              renewed on use), with a 6-digit PIN as the fallback. Deploy with Who has access: Anyone.
//   'domain' = OPTIONAL, off by default: the old @grdrenovators.com Google sign-in check (deploy access: domain).
//              Phones signed into several Google accounts can hit Google's "unable to open this file" error.
var AUTH_MODE = 'device';
var ALLOWED_DOMAIN = 'grdrenovators.com';
// Extra individual Google accounts allowed in when AUTH_MODE = 'domain' only. Lowercase.
// PRIVACY: never add AIGL / Jason here. The app shows customer names and phone numbers, which AIGL must not see.
// AIGL works from the shared "GRD <-> AIGL" sheet only (Shared.gs, Privacy-Design.md).
var ALLOWED_EMAILS = [];

// Drive folder tree (created by setupOwnerApp): GRD Construction / Job Photos / <Job> / <before|during|after>
var ROOT_FOLDER_NAME = 'GRD Construction';
var PHOTOS_FOLDER_NAME = 'Job Photos';
var REQUESTS_FOLDER_NAME = 'Voice Requests';
var DRAFTS_FOLDER_NAME = 'Blog drafts';   // Google Doc previews made by seedApprovals()

// Home-screen / browser icon. Upload icon-192.png from this folder to grdrenovators.com/assets/ (see guide).
var ICON_URL = 'https://www.grdrenovators.com/assets/grd-logo.png';

var TZ = 'America/Chicago';
var PHASES = ['before', 'during', 'after'];
var REQUEST_STATUSES = ['New', 'Working', 'Done'];
var ASK_TYPES = ['Photos', 'Info', 'Approval', 'Other'];
var ASK_STATUSES = ['Open', 'In progress', 'Done'];
var WEBSITE_STATUSES = ['New', 'Use on website', 'On website', 'Skip'];
var APPROVAL_TYPES = ['Blog article', 'Facebook post', 'Facebook ad', 'Google post', 'Email', 'Other'];
// Draft = Paul can't see it yet. Waiting on Paul = shows in his queue. Launched = live (Jason fills Live link).
var APPROVAL_STATUSES = ['Draft', 'Waiting on Paul', 'Approved', 'Changes requested', 'Launched'];
var MAX_UPLOAD_BYTES = 20 * 1024 * 1024; // per photo or voice note, after the phone shrinks it

var TABS = {
  leads: 'Leads', calls: 'Calls', website: 'Website', settings: 'Settings',
  stats: 'Stats', statsRaw: 'StatsRaw', photos: 'Photos', requests: 'Requests', approvals: 'Approvals', asks: 'Asks',
  estimates: 'Estimates', estimateLines: 'Estimate Lines', invoices: 'Invoices', items: 'Items', quickbooks: 'QuickBooks', messages: 'Messages', summary: 'AIGL Summary', webPhotos: 'Photos for website',
  appointments: 'Appointments'   // created and written by the GRD Scheduling project; this app only reads it
};

// Column headers for the new tabs. setupOwnerApp() writes these. The app reads by header name,
// so columns can be moved, but keep the header text exactly as written.
var HEADERS = {
  Stats: [
    'Date',
    'FB followers', 'FB new follows', 'FB views', 'FB reach', 'FB post engagements',
    'FB new reviews', 'FB total reviews',
    'GBP data date', 'GBP calls', 'GBP website clicks', 'GBP direction requests',
    'GBP views (Search)', 'GBP views (Maps)', 'GBP new reviews', 'GBP rating', 'GBP total reviews',
    'Notes'
  ],
  // Make drops the raw Facebook / Google API answers here; processRawStats() turns them into a Stats row.
  StatsRaw: [
    'Date', 'FB page JSON', 'FB insights JSON', 'FB ratings JSON', 'GBP performance JSON', 'GBP reviews JSON',
    'Processed', 'Problems'
  ],
  Photos: [
    'Uploaded', 'Job', 'Phase', 'File name', 'Photo link', 'File ID', 'Job folder link',
    'Note', 'Uploaded by', 'Website status', 'Ask ID', 'Job code'
  ],
  // SHARED with AIGL: no job names, no notes. Photo files are shared one by one with neutral names.
  // "Job" here is a job CODE (e.g. J-2FF34C), never the job name, which can contain a customer's name.
  'Photos for website': ['Uploaded', 'Job', 'Phase', 'File name', 'Photo link', 'File ID', 'Website status', 'Ask ID', 'Note for website'],
  // SHARED with AIGL: Key | Value rows, counts and $ only. Rewritten every hour by syncShared().
  'AIGL Summary': ['Key', 'Value'],
  // Things AIGL needs from Paul. Exact schema shared with Jason's Command Center: don't rename these.
  // Priced estimate documents and invoices (Estimates.gs). QBO columns are filled only when QuickBooks is connected.
  Estimates: [
    'Estimate ID', 'Created', 'Status', 'Lead ID', 'Lead source', 'Customer', 'Phone', 'Email', 'Address', 'Job type',
    'Scope', 'Exclusions', 'Notes', 'Terms', 'Valid until', 'Subtotal', 'Discount', 'Tax rate %', 'Tax', 'Total',
    'Photo IDs', 'PDF link', 'Sent date', 'Sent to', 'Accepted date', 'Declined date', 'Invoice IDs',
    'QBO customer ID', 'QBO estimate ID', 'QBO sync status', 'Updated'
  ],
  'Estimate Lines': ['Doc ID', 'Line #', 'Section', 'Description', 'Qty', 'Unit', 'Rate', 'Amount', 'Item ID'],
  Invoices: [
    'Invoice ID', 'Created', 'Status', 'Kind', 'Estimate ID', 'Lead ID', 'Lead source', 'Customer', 'Phone', 'Email', 'Address',
    'Job type', 'Notes', 'Terms', 'Due date', 'Subtotal', 'Discount', 'Tax rate %', 'Tax', 'Total', 'Amount paid',
    'Balance', 'Paid date', 'PDF link', 'Sent date', 'Sent to', 'Sent via',
    'QBO customer ID', 'QBO invoice ID', 'QBO pay link', 'QBO sync status', 'Updated'
  ],
  Items: ['Item ID', 'Name', 'Description', 'Unit', 'Rate', 'Section', 'Type', 'Taxable', 'Active', 'QBO item ID'],
  // Key | Value status rows (Status, Last sync, Error, Company, Environment), written by QuickBooks.gs, read by the Command Center.
  QuickBooks: ['Key', 'Value'],
  // Sheet thread: only used when there's no Google Chat space (CHAT_SPACE). Same as the Command Center's fallback.
  Messages: ['Time', 'From', 'Text', 'Kind', 'Title'],
  Asks: [
    'Ask ID', 'Created', 'From', 'Title', 'Details', 'Type', 'Target count', 'Uploaded count',
    'Status', "Paul's reply", 'Completed'
  ],
  // One queue for anything we want to launch for Paul. Ad columns are shown to Paul read-only.
  Approvals: [
    'ID', 'Type', 'Title', 'Status', 'Summary', 'Copy text', 'Preview link', 'Preview image(s)',
    'Service page', 'Slug', 'Ad budget', 'Ad run dates', 'Ad audience', 'Ad details',
    "Paul's notes", 'Notes audio', 'Submitted', 'Decided', 'Launched', 'Live link', 'Source'
  ],
  Requests: [
    'Request ID', 'Created', 'From', 'Type', 'Message / transcript', 'Audio link', 'Audio seconds',
    'Status', 'Reply from AIGL', 'Updated'
  ]
};

// =====================================================================
// WEB APP
// =====================================================================

var DEEP_VIEWS = ['lead', 'appointment', 'approval', 'ask', 'estimate', 'invoice', 'request'];
/** Deep links from Chat alert buttons: /exec?view=lead&id=L-0042 opens that item in the app. */
function doGet(e) {
  var t = HtmlService.createTemplateFromFile('Index');
  var p = (e && e.parameter) || {}, view = String(p.view || ''), id = String(p.id || '');
  t.deepJson = (DEEP_VIEWS.indexOf(view) > -1 && /^[\w.:-]{1,60}$/.test(id)) ? JSON.stringify({ view: view, id: id }) : 'null';
  // Sign-in bootstrap: ?setup=<code> (one-time setup link) and ?d=<device token> (home-screen link). Format-checked only;
  // the server checks them for real on the first call. Nothing else from the URL reaches the page.
  t.bootJson = JSON.stringify({
    setup: /^[a-f0-9]{32}$/.test(String(p.setup || '')) ? p.setup : '',
    d: /^[a-f0-9]{48,96}$/.test(String(p.d || '')) ? p.d : '',
    mode: AUTH_MODE
  });
  return t.evaluate()
    .setTitle('GRD Command Center')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover')
    .addMetaTag('apple-mobile-web-app-capable', 'yes')
    .addMetaTag('mobile-web-app-capable', 'yes')
    .setFaviconUrl(ICON_URL);
}

/** Lets Index.html pull in Styles.html and App.html. */
function include(name) {
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}

// =====================================================================
// AUTH
// =====================================================================

function currentUser_() {
  var email = '';
  try { email = Session.getActiveUser().getEmail() || ''; } catch (e) {}
  return email.toLowerCase();
}

/** Returns a label for who is using the app, or throws. Every server call goes through this. */
/** Every server call goes through this. cred = 'D:<device token>' from the phone. */
var LAST_USER_ = '';
function auth_(cred) {
  if (AUTH_MODE !== 'domain') return (LAST_USER_ = deviceAuth_(cred));
  var email = currentUser_();
  var ok = !!email && (
    ALLOWED_EMAILS.map(function (e) { return e.toLowerCase(); }).indexOf(email) > -1 ||
    email.split('@')[1] === ALLOWED_DOMAIN
  );
  if (!ok) throw new Error('DOMAIN: This app is only for GRD Construction. Sign in with your @' + ALLOWED_DOMAIN + ' Google account.');
  return (LAST_USER_ = email);
}

// =====================================================================
// SHEET HELPERS
// =====================================================================

// Standalone project (GRD Command Center): the CRM sheet id lives in Script property SHEET_ID.
var SS_CACHE_ = null;
function ss_() { return SS_CACHE_ || (SS_CACHE_ = SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('SHEET_ID'))); }

function rows_(name) {
  var sh = sh_(name);
  if (!sh || sh.getLastRow() < 2) return [];
  var values = sh.getDataRange().getValues();
  var header = values.shift();
  return values
    .filter(function (r) { return r.join('') !== ''; })
    .map(function (r) {
      var o = {};
      header.forEach(function (h, i) {
        var v = r[i];
        o[h] = (v instanceof Date) ? v.toISOString() : v;
      });
      return o;
    });
}

function list_(col) {
  var sh = ss_().getSheetByName(TABS.settings);
  if (!sh) return [];
  return sh.getRange(col + '2:' + col + '20').getValues()
    .map(function (r) { return String(r[0]).trim(); })
    .filter(String);
}

/** Appends a row to a tab, matching values to header names. */
function appendByHeader_(tabName, obj) {
  var sh = sh_(tabName);
  if (!sh) throw new Error('The "' + tabName + '" tab is missing. Run setupOwnerApp() once.');
  var header = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  sh.appendRow(header.map(function (h) { return obj.hasOwnProperty(h) ? obj[h] : ''; }));
}

function stamp_(d) { return Utilities.formatDate(d || new Date(), TZ, 'yyyyMMdd-HHmmss'); }

// =====================================================================
// DRIVE HELPERS
// =====================================================================

function childFolder_(parent, name) {
  var it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}

function folderFromProp_(key, fallbackParent, fallbackName) {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty(key);
  if (id) {
    try { return DriveApp.getFolderById(id); } catch (e) { /* deleted or moved: recreate below */ }
  }
  var f = childFolder_(fallbackParent(), fallbackName);
  props.setProperty(key, f.getId());
  return f;
}

function rootFolder_() {
  return folderFromProp_('ROOT_FOLDER_ID', function () { return DriveApp.getRootFolder(); }, ROOT_FOLDER_NAME);
}
function photosFolder_() { return folderFromProp_('PHOTOS_FOLDER_ID', rootFolder_, PHOTOS_FOLDER_NAME); }
function requestsFolder_() { return folderFromProp_('REQUESTS_FOLDER_ID', rootFolder_, REQUESTS_FOLDER_NAME); }

/** Cleans a job name so it is safe as a folder name. */
function cleanJob_(name) {
  var s = String(name || '').replace(/[\\\/:*?"<>|#%]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s.slice(0, 60);
}

function decodeDataUrl_(dataUrl, fallbackType) {
  var m = String(dataUrl || '').match(/^data:([^;,]+)?(;base64)?,(.*)$/);
  if (!m || !m[2]) throw new Error('The file did not come through. Please try again.');
  var bytes = Utilities.base64Decode(m[3]);
  if (bytes.length > MAX_UPLOAD_BYTES) throw new Error('That file is too big.');
  return { bytes: bytes, type: m[1] || fallbackType };
}

// =====================================================================
// CALLED BY THE APP
// =====================================================================

/** Everything the app needs in one call. */
function getData(pin) {
  var user;
  try { user = auth_(pin); } catch (e) { return { error: e.message }; }
  var leads = rows_(TABS.leads);
  var stats = rows_(TABS.stats).sort(function (a, b) { return new Date(a['Date']) - new Date(b['Date']); }).slice(-45);
  return {
    user: user,
    authMode: AUTH_MODE,
    generated: new Date().toISOString(),
    leads: leads,
    calls: rows_(TABS.calls),
    website: rows_(TABS.website),
    sources: list_('A'),
    statuses: list_('B'),
    stats: stats,
    jobs: listJobs_(),
    photos: rows_(TABS.photos).slice(-60).reverse(),
    requests: rows_(TABS.requests).slice(-40).reverse(),
    approvals: approvals_(),
    asks: asks_(),
    privacy: supportStatus_(),
    money: money_(),
    appointments: appointments_(),
    notifyConfigured: !!NOTIFY_EMAIL,
    sample: leads.some(function (r) { return String(r['Lead ID']).indexOf('SAMPLE') === 0; })
  };
}

/** Job folders under Job Photos, most recently used first. */
function listJobs_() {
  var out = [];
  try {
    var it = photosFolder_().getFolders();
    while (it.hasNext()) {
      var f = it.next();
      out.push({ name: f.getName(), updated: f.getLastUpdated().toISOString(), url: f.getUrl() });
    }
  } catch (e) { return []; }
  out.sort(function (a, b) { return a.updated < b.updated ? 1 : -1; });
  return out.slice(0, 40);
}

/** Lead status change from the Leads tab (same as the old portal). */
function setStatus(pin, leadId, status) {
  try { auth_(pin); } catch (e) { return { error: e.message }; }
  if (list_('B').indexOf(status) < 0) return { error: 'Unknown status: ' + status };
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sh = ss_().getSheetByName(TABS.leads);
    var values = sh.getDataRange().getValues();
    var header = values[0];
    var idCol = header.indexOf('Lead ID');
    var stCol = header.indexOf('Status');
    var notesCol = header.indexOf('Notes');
    for (var i = 1; i < values.length; i++) {
      if (String(values[i][idCol]) === String(leadId)) {
        sh.getRange(i + 1, stCol + 1).setValue(status);
        if (notesCol > -1) {
          var st = Utilities.formatDate(new Date(), TZ, 'M/d h:mm a');
          var prev = String(values[i][notesCol] || '');
          sh.getRange(i + 1, notesCol + 1).setValue((prev ? prev + ' | ' : '') + st + ' status: ' + status);
        }
        lock.releaseLock();
        return getData(pin);
      }
    }
    return { error: 'Lead not found: ' + leadId };
  } finally {
    try { lock.releaseLock(); } catch (e) {}
  }
}

/**
 * One photo from the Photos screen.
 * p = { job, phase, dataUrl, note, index }
 */
function uploadPhoto(pin, p) {
  var user;
  try { user = auth_(pin); } catch (e) { return { error: e.message }; }
  try {
    var job = cleanJob_(p && p.job);
    if (!job) return { error: 'Pick a job or type a job name first.' };
    var phase = String(p.phase || '').toLowerCase();
    if (PHASES.indexOf(phase) < 0) return { error: 'Pick Before, During or After.' };
    var file = decodeDataUrl_(p.dataUrl, 'image/jpeg');
    if (String(file.type).indexOf('image/') !== 0) return { error: 'That is not a photo.' };

    var jobFolder = childFolder_(photosFolder_(), job);
    var phaseFolder = childFolder_(jobFolder, phase);
    var ext = file.type === 'image/png' ? 'png' : 'jpg';
    var code = jobCode_(job);
    // Neutral file name (job code, not the job name): the file itself may be shared with AIGL for the website.
    var name = 'GRD_' + code + '_' + phase + '_' + stamp_() + '_' + (Number(p.index) || 1) + '.' + ext;
    var created = phaseFolder.createFile(Utilities.newBlob(file.bytes, file.type, name));
    var note = String(p.note || '').slice(0, 500);

    appendByHeader_(TABS.photos, {
      'Uploaded': new Date(), 'Job': job, 'Phase': phase, 'File name': name,
      'Photo link': created.getUrl(), 'File ID': created.getId(), 'Job folder link': jobFolder.getUrl(),
      'Note': note, 'Uploaded by': user, 'Website status': 'New', 'Ask ID': String(p.askId || ''), 'Job code': code
    });
    if (sharedId_()) {
      try {
        sharePhotoFile_(created.getId(), code, phase);   // renames to the same neutral name used below
        appendByHeader_(TABS.webPhotos, { 'Uploaded': new Date(), 'Job': code, 'Phase': phase, 'File name': neutralName_(created.getId(), code, phase),
          'Photo link': created.getUrl(), 'File ID': created.getId(), 'Ask ID': String(p.askId || ''), 'Website status': 'New', 'Note for website': '' });
      } catch (e) {}
    }
    var ask = p.askId ? countAskPhotos_(String(p.askId), user) : null;
    return { ok: true, job: job, phase: phase, name: name, url: created.getUrl(), fileId: created.getId(), ask: ask };
  } catch (e) {
    return { error: 'Upload failed: ' + e.message };
  }
}

/**
 * A "Talk to us" request.
 * r = { transcript, audioDataUrl (optional), mimeType, seconds }
 */
function saveRequest(pin, r) {
  var user;
  try { user = auth_(pin); } catch (e) { return { error: e.message }; }
  try {
    var text = String((r && r.transcript) || '').trim().slice(0, 5000);
    var hasAudio = !!(r && r.audioDataUrl);
    if (!text && !hasAudio) return { error: 'Nothing to send yet.' };

    var id = 'REQ-' + stamp_();
    var audioUrl = '', blob = null;
    if (hasAudio) {
      var file = decodeDataUrl_(r.audioDataUrl, r.mimeType || 'audio/webm');
      var type = String(file.type || '').split(';')[0];
      var ext = type.indexOf('mp4') > -1 || type.indexOf('m4a') > -1 || type.indexOf('aac') > -1 ? 'm4a'
        : type.indexOf('ogg') > -1 ? 'ogg' : type.indexOf('wav') > -1 ? 'wav' : type.indexOf('mpeg') > -1 ? 'mp3' : 'webm';
      blob = Utilities.newBlob(file.bytes, type, id + '.' + ext);
      var saved = requestsFolder_().createFile(blob);
      if (text) saved.setDescription(text.slice(0, 1000));
      audioUrl = saved.getUrl();
    }

    appendByHeader_(TABS.requests, {
      'Request ID': id, 'Created': new Date(), 'From': user, 'Type': hasAudio ? 'Voice' : 'Typed',
      'Message / transcript': text, 'Audio link': audioUrl, 'Audio seconds': Math.round(Number(r.seconds) || 0),
      'Status': 'New', 'Reply from AIGL': '', 'Updated': new Date()
    });

    notifyJason_(id, user, text, audioUrl, blob, Math.round(Number(r.seconds) || 0));
    postChatAlert_('Request from Paul', hasAudio ? 'Voice note, ' + Math.round(Number(r.seconds) || 0) + ' sec' : 'Typed', [['Request', id], ['What he said', text.slice(0, 500) || '(listen to the voice note)']],
      [audioUrl ? { text: 'Play the voice note', url: audioUrl } : null, appLink_('request', id, 'Open in the app')]);
    return { ok: true, id: id, requests: rows_(TABS.requests).slice(-40).reverse() };
  } catch (e) {
    return { error: 'Could not send: ' + e.message };
  }
}

function notifyJason_(id, user, text, audioUrl, blob, seconds) {
  if (!NOTIFY_EMAIL) return;
  var subject = 'GRD app: new request from Paul (' + id + ')';
  var body = [
    'Paul sent a request from the GRD Owner App.',
    '',
    'From: ' + user,
    'When: ' + Utilities.formatDate(new Date(), TZ, 'EEE M/d h:mm a'),
    audioUrl ? ('Voice note (' + seconds + ' sec): ' + audioUrl) : 'Typed message (no audio)',
    '',
    'What he said' + (audioUrl ? ' (live transcript, may be rough):' : ':'),
    text || '(no transcript, listen to the voice note)',
    '',
    'Update the Status (New / Working / Done) and "Reply from AIGL" on the Requests tab:',
    tabUrl_(TABS.requests)
  ].join('\n');
  var opts = { name: 'GRD Owner App' };
  if (blob && blob.getBytes().length < 8 * 1024 * 1024) opts.attachments = [blob];
  MailApp.sendEmail(NOTIFY_EMAIL, subject, body, opts);
}

// =====================================================================
// ONE-TIME SETUP (Jason runs these from the Apps Script editor)
// =====================================================================

/**
 * Creates the Stats, Photos and Requests tabs (if missing) with headers and dropdowns,
 * and the Drive folders GRD Construction / Job Photos and GRD Construction / Voice Requests.
 * Safe to run more than once.
 */
function setupOwnerApp() {
  editorOnly_();
  var ss = ss_();
  setupSharedSheet_();
  Object.keys(HEADERS).forEach(function (name) {
    var bk = bookFor_(name);
    var sh = bk.getSheetByName(name) || bk.insertSheet(name);
    if (sh.getLastRow() === 0) {
      sh.getRange(1, 1, 1, HEADERS[name].length).setValues([HEADERS[name]])
        .setFontWeight('bold').setBackground('#0E0E10').setFontColor('#FFFFFF');
      sh.setFrozenRows(1);
    } else {
      // Tab already there (e.g. Photos from an earlier version): add any missing columns at the end.
      var have = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
      HEADERS[name].forEach(function (h) {
        if (have.indexOf(h) < 0) {
          sh.getRange(1, sh.getLastColumn() + 1).setValue(h).setFontWeight('bold').setBackground('#0E0E10').setFontColor('#FFFFFF');
          have.push(h);
        }
      });
    }
  });
  var asksSh = sh_(TABS.asks);
  var asksHeader = asksSh.getRange(1, 1, 1, asksSh.getLastColumn()).getValues()[0];
  [['Type', ASK_TYPES], ['Status', ASK_STATUSES]].forEach(function (v) {
    var col = asksHeader.indexOf(v[0]) + 1;
    if (col) asksSh.getRange(2, col, 999, 1).setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(v[1], true).build());
  });

  var req = sh_(TABS.requests);
  var reqHeader = req.getRange(1, 1, 1, req.getLastColumn()).getValues()[0];
  var stCol = reqHeader.indexOf('Status') + 1;
  if (stCol) {
    req.getRange(2, stCol, 999, 1).setDataValidation(
      SpreadsheetApp.newDataValidation().requireValueInList(REQUEST_STATUSES, true).build());
  }
  var ph = sh_(TABS.webPhotos);
  var phHeader = ph.getRange(1, 1, 1, ph.getLastColumn()).getValues()[0];
  var wsCol = phHeader.indexOf('Website status') + 1;
  if (wsCol) {
    ph.getRange(2, wsCol, 999, 1).setDataValidation(
      SpreadsheetApp.newDataValidation().requireValueInList(WEBSITE_STATUSES, true).build());
  }

  var ap = sh_(TABS.approvals);
  var apHeader = ap.getRange(1, 1, 1, ap.getLastColumn()).getValues()[0];
  [['Type', APPROVAL_TYPES], ['Status', APPROVAL_STATUSES]].forEach(function (v) {
    var col = apHeader.indexOf(v[0]) + 1;
    if (col) ap.getRange(2, col, 999, 1).setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(v[1], true).build());
  });
  ap.setColumnWidth(apHeader.indexOf('Copy text') + 1, 260);

  [[TABS.estimates, EST_STATUSES], [TABS.invoices, INV_STATUSES]].forEach(function (x) {
    var sh2 = ss.getSheetByName(x[0]), hh = sh2.getRange(1, 1, 1, sh2.getLastColumn()).getValues()[0], col = hh.indexOf('Status') + 1;
    if (col) sh2.getRange(2, col, 999, 1).setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(x[1], true).build());
  });
  seedItems_();
  moneyFolder_();
  qboStatusTab_();

  var root = rootFolder_();
  var photos = photosFolder_();
  var voice = requestsFolder_();
  Logger.log('Tabs ready: Stats, StatsRaw, Photos, Requests, Approvals, Asks');
  Logger.log('Drive: ' + root.getUrl());
  Logger.log('Job Photos folder: ' + photos.getUrl());
  Logger.log('Voice Requests folder: ' + voice.getUrl());
  if (!NOTIFY_EMAIL) Logger.log('Reminder: NOTIFY_EMAIL is blank, so no request emails will be sent.');
}

/** Adds the daily check trigger (7 AM Central). Run once. Running again replaces it. */
function installTriggers() {
  editorOnly_();
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'dailyCheck') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('dailyCheck').timeBased().everyDays(1).atHour(7).inTimezone(TZ).create();
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'syncShared' || t.getHandlerFunction() === 'onSharedEdit') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('syncShared').timeBased().everyHours(1).create();
  if (sharedId_()) ScriptApp.newTrigger('onSharedEdit').forSpreadsheet(sharedId_()).onEdit().create();
  syncShared();
  Logger.log('Daily check trigger installed for 7 AM ' + TZ + ' (turns StatsRaw into Stats, then checks for problems).');
}

// =====================================================================
// DAILY STATS: StatsRaw (filled by Make) -> Stats (read by the app)
// =====================================================================

/** Which API metric names feed which Stats column. First name found wins (Meta renames metrics). */
var FB_METRICS = {
  'FB new follows': ['page_daily_follows_unique', 'page_daily_follows'],
  'FB views': ['page_media_view', 'page_views_total'],
  'FB reach': ['page_total_media_view_unique', 'page_impressions_unique'],
  'FB post engagements': ['page_post_engagements']
};
var GBP_METRICS = {
  'GBP calls': ['CALL_CLICKS'],
  'GBP website clicks': ['WEBSITE_CLICKS'],
  'GBP direction requests': ['BUSINESS_DIRECTION_REQUESTS'],
  'GBP views (Search)': ['BUSINESS_IMPRESSIONS_DESKTOP_SEARCH', 'BUSINESS_IMPRESSIONS_MOBILE_SEARCH'],
  'GBP views (Maps)': ['BUSINESS_IMPRESSIONS_DESKTOP_MAPS', 'BUSINESS_IMPRESSIONS_MOBILE_MAPS']
};

function json_(v) {
  if (v === '' || v == null) return null;
  if (typeof v === 'object') return v;
  try { return JSON.parse(String(v)); } catch (e) { return { _bad: String(v).slice(0, 80) }; }
}
function ymd_(d) { return Utilities.formatDate(d, TZ, 'yyyy-MM-dd'); }
function toDay_(v) {
  if (v instanceof Date) return ymd_(v);
  var s = String(v || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  var d = new Date(s); return isNaN(d) ? '' : ymd_(d);
}
function apiError_(o, label) {
  if (!o) return '';
  if (o._bad) return label + ': not JSON';
  if (o.error) return label + ': ' + (o.error.message || JSON.stringify(o.error)).slice(0, 160);
  return '';
}

/**
 * Turns each unprocessed StatsRaw row into one Stats row (one row per date, updated in place if it exists).
 * Blank JSON = that source is not connected, so its Stats cells stay blank and the app says "Not connected yet".
 * Returns a list of problems for the morning email.
 */
function processRawStats() { editorOnly_(); return processRawStats_(); }
function processRawStats_() {
  var raw = sh_(TABS.statsRaw), stats = sh_(TABS.stats);
  if (!raw || !stats || raw.getLastRow() < 2) return [];
  var rv = raw.getDataRange().getValues(), rh = rv[0];
  var c = function (name) { return rh.indexOf(name); };
  var problems = [];

  for (var i = 1; i < rv.length; i++) {
    var r = rv[i];
    if (r[c('Processed')] !== '' || r.join('') === '') continue;
    var day = toDay_(r[c('Date')]);
    if (!day) { raw.getRange(i + 1, c('Problems') + 1).setValue('No date'); continue; }
    var out = { 'Date': day }, errs = [];
    var dayStart = new Date(day + 'T00:00:00'), dayEnd = new Date(dayStart.getTime() + 86400000);

    // Facebook page fields: followers_count, rating_count
    var page = json_(r[c('FB page JSON')]);
    if (page) {
      var e1 = apiError_(page, 'FB page'); if (e1) errs.push(e1);
      if (page.followers_count != null) out['FB followers'] = Number(page.followers_count);
      else if (page.fan_count != null) out['FB followers'] = Number(page.fan_count);
      if (page.rating_count != null) out['FB total reviews'] = Number(page.rating_count);
    }
    // Facebook insights: { data: [ { name, values: [ { value, end_time } ] } ] }
    var ins = json_(r[c('FB insights JSON')]);
    if (ins) {
      var e2 = apiError_(ins, 'FB insights'); if (e2) errs.push(e2);
      var byName = {};
      (ins.data || []).forEach(function (m) {
        var vals = m.values || [];
        var last = vals.length ? vals[vals.length - 1].value : null;
        if (typeof last === 'number') byName[m.name] = last;
      });
      Object.keys(FB_METRICS).forEach(function (col) {
        for (var k = 0; k < FB_METRICS[col].length; k++) {
          if (byName.hasOwnProperty(FB_METRICS[col][k])) { out[col] = byName[FB_METRICS[col][k]]; break; }
        }
      });
    }
    // Facebook ratings/recommendations: { data: [ { created_time, recommendation_type } ] }
    var rat = json_(r[c('FB ratings JSON')]);
    if (rat) {
      var e3 = apiError_(rat, 'FB reviews'); if (e3) errs.push(e3);
      if (!e3) out['FB new reviews'] = (rat.data || []).filter(function (x) {
        var t = new Date(x.created_time); return t >= dayStart && t < dayEnd;
      }).length;
    }
    // Google performance: { multiDailyMetricTimeSeries: [ { dailyMetricTimeSeries: [ { dailyMetric, timeSeries: { datedValues: [ { date, value } ] } } ] } ] }
    var perf = json_(r[c('GBP performance JSON')]);
    if (perf) {
      var e4 = apiError_(perf, 'GBP performance'); if (e4) errs.push(e4);
      var sums = {}, latest = '';
      (perf.multiDailyMetricTimeSeries || []).forEach(function (grp) {
        (grp.dailyMetricTimeSeries || []).forEach(function (s) {
          ((s.timeSeries || {}).datedValues || []).forEach(function (dv) {
            sums[s.dailyMetric] = (sums[s.dailyMetric] || 0) + Number(dv.value || 0); // Google leaves out value when it is 0
            if (dv.date) {
              var ds = dv.date.year + '-' + ('0' + dv.date.month).slice(-2) + '-' + ('0' + dv.date.day).slice(-2);
              if (ds > latest) latest = ds;
            }
          });
        });
      });
      if (!e4 && Object.keys(sums).length) {
        Object.keys(GBP_METRICS).forEach(function (col) {
          out[col] = GBP_METRICS[col].reduce(function (a, m) { return a + (sums[m] || 0); }, 0);
        });
        out['GBP data date'] = latest || '';
      }
    }
    // Google reviews: { averageRating, totalReviewCount, reviews: [ { createTime } ] }
    var rev = json_(r[c('GBP reviews JSON')]);
    if (rev) {
      var e5 = apiError_(rev, 'GBP reviews'); if (e5) errs.push(e5);
      if (!e5) {
        if (rev.averageRating != null) out['GBP rating'] = Number(rev.averageRating);
        if (rev.totalReviewCount != null) out['GBP total reviews'] = Number(rev.totalReviewCount);
        out['GBP new reviews'] = (rev.reviews || []).filter(function (x) {
          var t = new Date(x.createTime); return t >= dayStart && t < dayEnd;
        }).length;
      }
    }
    if (errs.length) out['Notes'] = errs.join(' | ');

    upsertStats_(stats, out);
    raw.getRange(i + 1, c('Processed') + 1).setValue(new Date());
    raw.getRange(i + 1, c('Problems') + 1).setValue(errs.join(' | '));
    if (errs.length) problems.push('Stats ' + day + ': ' + errs.join(' | '));
  }
  return problems;
}

/** Writes a Stats row for out.Date, replacing that date's row if there is one. */
function upsertStats_(sh, out) {
  var values = sh.getDataRange().getValues(), header = values[0];
  var dCol = header.indexOf('Date');
  var row = header.map(function (h) { return out.hasOwnProperty(h) ? out[h] : ''; });
  for (var i = 1; i < values.length; i++) {
    if (toDay_(values[i][dCol]) === out['Date']) { sh.getRange(i + 1, 1, 1, row.length).setValues([row]); return; }
  }
  sh.appendRow(row);
}

/**
 * Runs every morning. Emails Jason (NOTIFY_EMAIL) only when something needs him:
 *  - the Stats tab has not been filled for 2+ days although a source was connected before
 *  - a request from Paul is still "New" after 24 hours
 */
function dailyCheck() {
  // Trigger handler. With "Anyone" access it could be called from outside, so it returns nothing and runs at most hourly.
  var c = CacheService.getScriptCache();
  if (c.get('DAILY_RAN')) return;
  c.put('DAILY_RAN', '1', 3600);
  var problems = [];
  try { problems = problems.concat(processRawStats_()); } catch (e) { problems.push('processRawStats failed: ' + e.message); }
  // QuickBooks errors can name customers, so the details go to Paul only; Jason just gets a count.
  try {
    var qp = qboDailySync_();
    if (qp.length) { notifyPaul_('GRD app: QuickBooks sync problems', qp.join('\n')); problems.push('QuickBooks sync had ' + qp.length + ' problem(s). Paul got the details; ask him to turn on Support access if he wants you to look.'); }
  } catch (e) { problems.push('QuickBooks sync failed to run.'); }
  try { syncShared(); } catch (e) { problems.push('Shared-sheet sync failed: ' + e.message); }
  if (!NOTIFY_EMAIL) return;

  var stats = rows_(TABS.stats);
  if (stats.length) {
    var last = stats.reduce(function (m, r) { var d = new Date(r['Date']); return d > m ? d : m; }, new Date(0));
    var days = Math.floor((new Date() - last) / 86400000);
    if (days >= 2) problems.push('Stats tab: last row is ' + days + ' days old. Check the Make scenario "GRD daily social stats".');
  }

  var stale = rows_(TABS.requests).filter(function (r) {
    return r['Status'] === 'New' && (new Date() - new Date(r['Created'])) > 86400000;
  });
  if (stale.length) {
    problems.push(stale.length + ' request(s) from Paul still marked New after 24 hours:');
    stale.forEach(function (r) { problems.push('  - ' + r['Request ID'] + ': ' + String(r['Message / transcript']).slice(0, 120)); });
  }

  if (problems.length) {
    MailApp.sendEmail(NOTIFY_EMAIL, 'GRD app: morning check', problems.join('\n') + '\n\n' + bookFor_(TABS.approvals).getUrl(), { name: 'GRD Owner App' });
  }
}

/**
 * Simple trigger: when Jason edits Status or "Reply from AIGL" on the Requests tab,
 * stamp the Updated column so Paul sees when it changed. Needs no installing.
 */
function onEdit(e) {
  try {
    var sh = e.range.getSheet();
    if (sh.getName() === TABS.approvals && e.range.getRow() >= 2) return onApprovalEdit_(sh, e.range);
    if (sh.getName() === TABS.asks && e.range.getRow() >= 2) return onAskEdit_(sh, e.range);
    if (sh.getName() !== TABS.requests || e.range.getRow() < 2) return;
    var header = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    var col = header[e.range.getColumn() - 1];
    if (col !== 'Status' && col !== 'Reply from AIGL') return;
    var upd = header.indexOf('Updated') + 1;
    if (upd) sh.getRange(e.range.getRow(), upd).setValue(new Date());
  } catch (err) {}
}

// =====================================================================
// APPROVALS: blog articles, Facebook posts and ads, Google posts, emails
// =====================================================================

/** What Paul sees: everything except Draft. Waiting on Paul first, then the newest. */
function approvals_() {
  var order = { 'Waiting on Paul': 0, 'Changes requested': 1, 'Approved': 2, 'Launched': 3 };
  return rows_(TABS.approvals)
    .filter(function (r) { return r['ID'] && r['Status'] && r['Status'] !== 'Draft'; })
    .sort(function (a, b) {
      var oa = order.hasOwnProperty(a['Status']) ? order[a['Status']] : 9, ob = order.hasOwnProperty(b['Status']) ? order[b['Status']] : 9;
      if (oa !== ob) return oa - ob;
      if (oa === 0) return 0; // waiting items keep sheet order (top row first)
      var da = String(a['Decided'] || a['Submitted']), db = String(b['Decided'] || b['Submitted']);
      return da === db ? 0 : (db > da ? 1 : -1);
    })
    .slice(0, 60);
}

/**
 * Paul taps Approve or Request changes.
 * a = { id, decision: 'Approved' | 'Changes requested', notes, audioDataUrl (optional), mimeType, seconds }
 * Only updates the row and emails Jason. Nothing is published, posted or paid for here.
 */
function decideApproval(pin, a) {
  var user;
  try { user = auth_(pin); } catch (e) { return { error: e.message }; }
  var decision = String(a && a.decision || '');
  if (decision !== 'Approved' && decision !== 'Changes requested') return { error: 'Unknown choice.' };
  var notes = String(a.notes || '').trim().slice(0, 5000);
  if (decision === 'Changes requested' && !notes && !a.audioDataUrl) return { error: 'Say or type what to change first.' };

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sh = sh_(TABS.approvals);
    if (!sh) return { error: 'The Approvals tab is missing.' };
    var values = sh.getDataRange().getValues(), h = values[0];
    var col = function (n) { return h.indexOf(n) + 1; };
    for (var i = 1; i < values.length; i++) {
      if (String(values[i][col('ID') - 1]) !== String(a.id)) continue;
      var item = {};
      h.forEach(function (k, j) { item[k] = values[i][j]; });
      if (item['Status'] === 'Launched') return { error: 'This one is already live.' };

      var audioUrl = '', blob = null, seconds = Math.round(Number(a.seconds) || 0);
      if (a.audioDataUrl) {
        var file = decodeDataUrl_(a.audioDataUrl, a.mimeType || 'audio/webm');
        var type = String(file.type || '').split(';')[0];
        var ext = type.indexOf('mp4') > -1 ? 'm4a' : type.indexOf('ogg') > -1 ? 'ogg' : 'webm';
        blob = Utilities.newBlob(file.bytes, type, 'changes_' + item['ID'] + '_' + stamp_() + '.' + ext);
        audioUrl = requestsFolder_().createFile(blob).getUrl();
      }
      var now = new Date();
      var line = Utilities.formatDate(now, TZ, 'M/d h:mm a') + ' ' + (decision === 'Approved' ? 'APPROVED' : 'CHANGES') + (notes ? ': ' + notes : (audioUrl ? ': (voice note)' : ''));
      var prev = String(item["Paul's notes"] || '');
      var r = i + 1;
      sh.getRange(r, col('Status')).setValue(decision);
      sh.getRange(r, col("Paul's notes")).setValue(prev ? prev + '\n' + line : line);
      sh.getRange(r, col('Decided')).setValue(now);
      if (audioUrl && col('Notes audio')) sh.getRange(r, col('Notes audio')).setValue(audioUrl);
      lock.releaseLock();

      notifyApproval_(item, decision, notes, audioUrl, blob, seconds, user);
      postChatAlert_('Approval decision', 'Paul ' + (decision === 'Approved' ? 'APPROVED' : 'wants changes on') + ' ' + item['Type'] + ': ' + item['Title'],
        [['Item', item['ID']]].concat(item['Type'] === 'Facebook ad' && item['Ad budget'] ? [['Ad budget', item['Ad budget']]] : []).concat(notes ? [["Paul's words", notes.slice(0, 500)]] : []),
        [audioUrl ? { text: 'Play his voice note', url: audioUrl } : (item['Preview link'] ? { text: 'Open preview', url: item['Preview link'] } : null), appLink_('approval', item['ID'], 'Open in the app')]);
      return { ok: true, approvals: approvals_() };
    }
    return { error: 'Could not find that item. Pull to refresh.' };
  } catch (e) {
    return { error: 'Not saved: ' + e.message };
  } finally {
    try { lock.releaseLock(); } catch (x) {}
  }
}

function notifyApproval_(item, decision, notes, audioUrl, blob, seconds, user) {
  if (!NOTIFY_EMAIL) return;
  var isAd = item['Type'] === 'Facebook ad';
  var subject = 'GRD: Paul ' + (decision === 'Approved' ? 'APPROVED' : 'wants CHANGES on') + ' ' + item['Type'] + ': ' + item['Title'];
  var lines = [
    'Paul ' + (decision === 'Approved' ? 'approved' : 'asked for changes on') + ' this in the GRD Owner App.',
    '',
    'Item: ' + item['ID'] + ' · ' + item['Type'] + ' · ' + item['Title'],
    'By: ' + user + ' at ' + Utilities.formatDate(new Date(), TZ, 'EEE M/d h:mm a')
  ];
  if (isAd) lines.push('Ad budget: ' + item['Ad budget'] + ' · Run dates: ' + item['Ad run dates'] + ' · Audience: ' + item['Ad audience']);
  if (item['Preview link']) lines.push('Preview: ' + item['Preview link']);
  if (notes) lines.push('', "Paul's words" + (audioUrl ? ' (live transcript, may be rough):' : ':'), notes);
  if (audioUrl) lines.push('', 'Voice note (' + seconds + ' sec): ' + audioUrl);
  lines.push('', decision === 'Approved'
    ? 'Nothing was launched or charged. When you publish or launch it, fill in Launched and Live link on the Approvals tab; Paul will see a "Live" link.'
    : 'Make the changes, then set Status back to "Waiting on Paul" so it shows up in his queue again.');
  lines.push(tabUrl_(TABS.approvals));
  var opts = { name: 'GRD Owner App' };
  if (blob && blob.getBytes().length < 8 * 1024 * 1024) opts.attachments = [blob];
  MailApp.sendEmail(NOTIFY_EMAIL, subject, lines.join('\n'), opts);
}

/** onEdit helper: Jason pastes a Live link -> Status Launched + Launched date. Status back to Waiting -> Submitted date. */
function onApprovalEdit_(sh, range) {
  var h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  var name = h[range.getColumn() - 1], r = range.getRow();
  var cell = function (n) { return sh.getRange(r, h.indexOf(n) + 1); };
  if (name === 'Live link' && String(range.getValue()).trim()) {
    if (!cell('Launched').getValue()) cell('Launched').setValue(new Date());
    cell('Status').setValue('Launched');
  }
  if (name === 'Status' && range.getValue() === 'Waiting on Paul') cell('Submitted').setValue(new Date());
}

/**
 * One-time: loads the 10 Round 1 blog articles (SeedApprovals.gs) into the Approvals tab and makes a
 * Google Doc preview of each in Drive: GRD Construction / Blog drafts.
 * 02 (Chilton County permits) and 06 (septic) go in as "Waiting on Paul"; the other 8 as "Approved".
 * Skips any article whose ID is already on the tab, so it is safe to run again.
 */
function seedApprovals() {
  editorOnly_();
  var sh = sh_(TABS.approvals);
  if (!sh) { setupOwnerApp(); sh = sh_(TABS.approvals); }
  var have = rows_(TABS.approvals).map(function (r) { return String(r['ID']); });
  var drafts = childFolder_(rootFolder_(), DRAFTS_FOLDER_NAME);
  var now = new Date(), added = 0;
  SEED_ARTICLES.forEach(function (a) {
    var id = 'BLOG-' + a.num;
    if (have.indexOf(id) > -1) return;
    var doc = mdToDoc_(a.num + ' ' + a.title, a.title, a.summary, a.body, a.image);
    DriveApp.getFileById(doc.getId()).moveTo(drafts);
    if (AIGL_EMAIL) { try { doc.addEditor(AIGL_EMAIL); } catch (e) {} }   // blog drafts hold no customer info
    appendByHeader_(TABS.approvals, {
      'ID': id, 'Type': 'Blog article', 'Title': a.title,
      'Status': a.waiting ? 'Waiting on Paul' : 'Approved',
      'Summary': a.summary, 'Copy text': a.body, 'Preview link': doc.getUrl(), 'Preview image(s)': a.image,
      'Service page': a.servicePage, 'Slug': a.slug,
      "Paul's notes": a.waiting ? '' : 'Reviewed by Jason',
      'Submitted': now, 'Decided': a.waiting ? '' : now, 'Source': 'blog/' + a.file
    });
    added++;
  });
  Logger.log('Added ' + added + ' articles. Google Doc previews: ' + drafts.getUrl());
  seedAsks();
}

/** Very small Markdown -> Google Doc converter for the article previews. */
function mdToDoc_(docName, title, summary, md, imageUrl) {
  var doc = DocumentApp.create(docName), body = doc.getBody();
  body.clear();
  body.appendParagraph(title).setHeading(DocumentApp.ParagraphHeading.TITLE);
  if (summary) body.appendParagraph(summary).setItalic(true);
  if (imageUrl) {
    try {
      var img = body.appendImage(UrlFetchApp.fetch(imageUrl).getBlob());
      var w = img.getWidth(), ht = img.getHeight(), max = 450;
      if (w > max) { img.setWidth(max); img.setHeight(Math.round(ht * max / w)); }
    } catch (e) { body.appendParagraph('Featured photo: ' + imageUrl); }
  }
  var plain = function (t) { return t.replace(/\*\*(.+?)\*\*/g, '$1').replace(/(^|\s)_(.+?)_(?=\s|$)/g, '$1$2').replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)'); };
  String(md).split('\n').forEach(function (line) {
    var t = line.trim();
    if (!t) return;
    var m;
    if ((m = t.match(/^(#{1,3})\s+(.*)$/))) {
      if (m[1].length === 1) return; // the title is already at the top
      body.appendParagraph(plain(m[2])).setHeading(m[1].length === 2 ? DocumentApp.ParagraphHeading.HEADING2 : DocumentApp.ParagraphHeading.HEADING3);
    } else if ((m = t.match(/^[-*]\s+(.*)$/))) {
      body.appendListItem(plain(m[1])).setGlyphType(DocumentApp.GlyphType.BULLET);
    } else if ((m = t.match(/^\d+\.\s+(.*)$/))) {
      body.appendListItem(plain(m[1])).setGlyphType(DocumentApp.GlyphType.NUMBER);
    } else {
      var p = body.appendParagraph(plain(t));
      if (/^\*\*.+\*\*$/.test(t)) p.setBold(true);
    }
  });
  doc.saveAndClose();
  return doc;
}

// =====================================================================
// ASKS: things AIGL needs from Paul (the reverse of Talk to us)
// Schema is shared with Jason's Command Center, so the column names above are fixed.
// =====================================================================

/** Open / In progress first (oldest first), then the 10 most recent Done. */
function asks_() {
  var all = rows_(TABS.asks).filter(function (r) { return r['Ask ID']; });
  var open = all.filter(function (r) { return r['Status'] !== 'Done'; });
  var done = all.filter(function (r) { return r['Status'] === 'Done'; })
    .sort(function (a, b) { return String(b['Completed']) > String(a['Completed']) ? 1 : -1; }).slice(0, 10);
  return open.concat(done);
}

/** Finds an Ask row. Returns { sh, row (1-based), h (headers), item } or null. */
function findAsk_(askId) {
  var sh = sh_(TABS.asks);
  if (!sh) return null;
  var v = sh.getDataRange().getValues(), h = v[0], idc = h.indexOf('Ask ID');
  for (var i = 1; i < v.length; i++) {
    if (String(v[i][idc]) === String(askId)) {
      var item = {}; h.forEach(function (k, j) { item[k] = v[i][j]; });
      return { sh: sh, row: i + 1, h: h, item: item };
    }
  }
  return null;
}
function setAsk_(a, col, val) { var c = a.h.indexOf(col) + 1; if (c) a.sh.getRange(a.row, c).setValue(val); a.item[col] = val; }

function askOut_(a) {
  var o = {};
  Object.keys(a.item).forEach(function (k) { var v = a.item[k]; o[k] = (v instanceof Date) ? v.toISOString() : v; });
  return o;
}

/**
 * After a photo tagged with an Ask ID: Uploaded count = photos tagged with it.
 * Open -> In progress on the first one; -> Done when the target is reached (Paul can keep adding).
 */
function countAskPhotos_(askId, user) {
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var a = findAsk_(askId);
    if (!a) return null;
    var n = rows_(TABS.photos).filter(function (r) { return String(r['Ask ID']) === askId; }).length;
    setAsk_(a, 'Uploaded count', n);
    var target = Number(a.item['Target count']) || 0, events = [];
    if (a.item['Status'] === 'Open') { setAsk_(a, 'Status', 'In progress'); events.push('in progress'); }
    if (target && n >= target && a.item['Status'] !== 'Done') {
      setAsk_(a, 'Status', 'Done'); setAsk_(a, 'Completed', new Date()); events.push('done');
    }
    lock.releaseLock();
    events.forEach(function (ev) { notifyAsk_(a.item, ev, '', '', null, user); });
    return askOut_(a);
  } finally {
    try { lock.releaseLock(); } catch (e) {}
  }
}

/** Paul's reply to an Ask, by voice or text. r = { askId, transcript, audioDataUrl, mimeType, seconds } */
function askReply(pin, r) {
  var user;
  try { user = auth_(pin); } catch (e) { return { error: e.message }; }
  try {
    var text = String(r && r.transcript || '').trim().slice(0, 5000);
    if (!text && !(r && r.audioDataUrl)) return { error: 'Say or type your answer first.' };
    var a = findAsk_(r.askId);
    if (!a) return { error: 'Could not find that ask. Tap refresh.' };
    var audioUrl = '', blob = null;
    if (r.audioDataUrl) {
      var file = decodeDataUrl_(r.audioDataUrl, r.mimeType || 'audio/webm');
      var type = String(file.type || '').split(';')[0];
      var ext = type.indexOf('mp4') > -1 ? 'm4a' : type.indexOf('ogg') > -1 ? 'ogg' : 'webm';
      blob = Utilities.newBlob(file.bytes, type, 'reply_' + a.item['Ask ID'] + '_' + stamp_() + '.' + ext);
      audioUrl = requestsFolder_().createFile(blob).getUrl();
    }
    var line = Utilities.formatDate(new Date(), TZ, 'M/d h:mm a') + ': ' + (text || '(voice note)') + (audioUrl ? ' [voice: ' + audioUrl + ']' : '');
    var prev = String(a.item["Paul's reply"] || '');
    setAsk_(a, "Paul's reply", prev ? prev + '\n' + line : line);
    notifyAsk_(a.item, 'reply', text, audioUrl, blob, user, Math.round(Number(r.seconds) || 0));
    return { ok: true, asks: asks_() };
  } catch (e) {
    return { error: 'Not sent: ' + e.message };
  }
}

/** Paul taps "I'm done". */
function askDone(pin, askId) {
  var user;
  try { user = auth_(pin); } catch (e) { return { error: e.message }; }
  var a = findAsk_(askId);
  if (!a) return { error: 'Could not find that ask. Tap refresh.' };
  if (a.item['Status'] !== 'Done') {
    setAsk_(a, 'Status', 'Done'); setAsk_(a, 'Completed', new Date());
    notifyAsk_(a.item, 'done', '', '', null, user);
  }
  return { ok: true, asks: asks_() };
}

function notifyAsk_(ask, ev, text, audioUrl, blob, user, seconds) {
  postChatAlert_('Ask progress', ask['Ask ID'] + ': ' + ask['Title'] + ' (' + ({ 'in progress': 'started', 'reply': 'Paul replied', 'done': 'done' }[ev] || ev) + ')',
    [['Status', ask['Status']]].concat(ask['Type'] === 'Photos' ? [['Photos', (ask['Uploaded count'] || 0) + ' of ' + (ask['Target count'] || '?')]] : [])
      .concat(ev === 'reply' ? [["Paul's reply", String(text || '(voice note)').slice(0, 500)]] : []),
    [audioUrl ? { text: 'Play his voice note', url: audioUrl } : null, appLink_('ask', ask['Ask ID'], 'Open in the app')]);
  if (!NOTIFY_EMAIL) return;
  var label = { 'in progress': 'started', 'reply': 'replied to', 'done': 'finished' }[ev] || ev;
  var subject = 'GRD: Paul ' + label + ' ' + ask['Ask ID'] + ': ' + ask['Title'];
  var lines = [
    'Ask: ' + ask['Ask ID'] + ' · ' + ask['Type'] + ' · ' + ask['Title'],
    'Status: ' + ask['Status'] + (ask['Type'] === 'Photos' ? ' · Photos: ' + (ask['Uploaded count'] || 0) + ' of ' + (ask['Target count'] || '?') : ''),
    'By: ' + user + ' at ' + Utilities.formatDate(new Date(), TZ, 'EEE M/d h:mm a')
  ];
  if (ev === 'reply') {
    lines.push('', "Paul's reply" + (audioUrl ? ' (live transcript, may be rough):' : ':'), text || '(voice note only)');
    if (audioUrl) lines.push('', 'Voice note (' + (seconds || 0) + ' sec): ' + audioUrl);
  }
  if (ask['Type'] === 'Photos') lines.push('', 'Photos are on the Photos tab with Ask ID = ' + ask['Ask ID'] + ', and in Drive under Job Photos.');
  lines.push('', tabUrl_(TABS.asks));
  var opts = { name: 'GRD Owner App' };
  if (blob && blob.getBytes().length < 8 * 1024 * 1024) opts.attachments = [blob];
  MailApp.sendEmail(NOTIFY_EMAIL, subject, lines.join('\n'), opts);
}

/** onEdit helper: Jason (or the Command Center) sets Status = Done by hand -> stamp Completed. */
function onAskEdit_(sh, range) {
  var h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  if (h[range.getColumn() - 1] !== 'Status' || range.getValue() !== 'Done') return;
  var c = sh.getRange(range.getRow(), h.indexOf('Completed') + 1);
  if (!c.getValue()) c.setValue(new Date());
}

/** One-time: the starter Asks. Safe to run again (skips any Ask ID already there). */
var SEED_ASKS = [
  { 'Ask ID': 'ASK-001', 'From': 'Jason (AIGL)', 'Title': 'Your 10 best jobs, before & after',
    'Details': 'Upload before AND after photos of your 10 best jobs, so 20+ photos. Pick a job name for each one, then tap Before or After. Kitchens especially. If any ramp jobs aren\'t DRR jobs, tell us in the reply and we can use them too. Please keep house numbers, street signs, license plates and people out of the shots (these go on the website).',
    'Type': 'Photos', 'Target count': 20, 'Uploaded count': 0, 'Status': 'Open' },
  { 'Ask ID': 'ASK-002', 'From': 'Jason (AIGL)', 'Title': 'Do you use QuickBooks?',
    'Details': 'Which do you use for estimates and invoices: QuickBooks Online, QuickBooks Desktop, something else, or nothing yet? If it\'s QuickBooks Online, we\'ll have you tap \'Connect QuickBooks\' in this app; we never need your password.',
    'Type': 'Info', 'Target count': '', 'Uploaded count': '', 'Status': 'Open' },
  { 'Ask ID': 'ASK-003', 'From': 'Jason (AIGL)', 'Title': 'Sign up for Acorn Finance (free)',
    'Details': 'Acorn Finance lets your customers check monthly-payment options for their project in about 60 seconds with no hit to their credit, and it\'s free for you (no dealer fees). Sign up as a contractor at acornfinance.com (about 10 minutes; have your EIN, Chilton County business license #26079 and proof of insurance handy). Ask them whether your county business license is enough since you don\'t hold the state Home Builders license. When you\'re approved, reply here with your personal Acorn link, and we\'ll put a \'Financing available\' button on your website and estimates.',
    'Type': 'Info', 'Target count': '', 'Uploaded count': '', 'Status': 'Open' }
];
function seedAsks() {
  editorOnly_();
  if (!sh_(TABS.asks)) setupOwnerApp();
  SEED_ASKS.forEach(function (a) {
    if (findAsk_(a['Ask ID'])) { Logger.log(a['Ask ID'] + ' already there.'); return; }
    var o = JSON.parse(JSON.stringify(a)); o['Created'] = new Date(); o["Paul's reply"] = ''; o['Completed'] = '';
    appendByHeader_(TABS.asks, o);
    Logger.log('Added ' + a['Ask ID'] + '.');
  });
}

// =====================================================================
// ESTIMATE APPOINTMENTS (site visits booked by Paula; from the GRD Scheduling project)
// Applied from scheduling/patches/owner-app-patch.md. Read-only here.
// =====================================================================

/** Estimate appointments for the Today card: anything needing Paul, then upcoming. Tokens never leave the server. */
function appointments_() {
  var NEEDS = ['Waiting on Paul', 'Paul suggested time', 'Conflict - needs new time', 'Callback needed', "Paul can't make it"];
  var now = new Date(), cut = new Date(now.getTime() - 12 * 3600000);
  return rows_(TABS.appointments)
    .filter(function (r) {
      if (!r['Appt ID'] || r['Status'] === 'Cancelled' || r['Status'] === 'Replaced') return false;
      return NEEDS.indexOf(r['Status']) > -1 || new Date(r['Start']) >= cut;
    })
    .map(function (r) {
      return {
        id: r['Appt ID'], status: r['Status'], needsPaul: NEEDS.indexOf(r['Status']) > -1,
        auto: r['Status'] === 'Confirmed (auto)', start: r['Start'], when: r['Slot label'],
        name: (String(r['First name']) + ' ' + String(r['Last name'] || '')).trim(), phone: r['Phone'],
        job: r['Job type'], where: r['Address / town'], notes: r['Notes from Paula'], channel: r['Channel'],
        link: r['Paul link']
      };
    })
    .sort(function (a, b) { return (b.needsPaul - a.needsPaul) || (new Date(a.start) - new Date(b.start)); })
    .slice(0, 12);
}
