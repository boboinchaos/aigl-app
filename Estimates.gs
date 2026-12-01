/**
 * GRD Owner App - Estimates & Invoices (built by Skin, the AIGL app agent).
 *
 * Paul builds priced estimates and invoices on his phone, gets a branded PDF, and sends it from his own
 * Gmail (paul@grdrenovators.com) only after he taps Send on a preview. QuickBooks Online is optional
 * (QuickBooks.gs); everything here works without it.
 *
 * Not the same thing as "Estimate appointments" (site visits booked by Paula, Appointments tab).
 *
 * Tabs: Estimates, Estimate Lines (lines for both estimates and invoices, keyed by Doc ID), Invoices, Items.
 * Script properties used (never in code): TEST_SEND_TO (optional; while set, every customer email goes there
 * instead, subject marked [TEST]), EST_SEQ / INV_SEQ (numbering, set automatically).
 */

// ---- Business details on every PDF and email (Jason: check these with Paul) ----
var BIZ = {
  name: 'GRD Construction',
  owner: 'Paul Dopson',
  phone: '(205) 479-3661',
  email: 'paul@grdrenovators.com',
  web: 'grdrenovators.com',
  town: 'Clanton, Alabama',
  license: 'Chilton County business license #26079'
};
// Default terms. Paul edits per estimate. Jason: confirm wording and payment schedule with Paul before go-live.
var DEFAULT_EST_TERMS = 'Prices cover the work described above. Any change to the scope, or hidden conditions found once work starts, '
  + 'will be priced and approved by you before we do it. Payment schedule as agreed in writing before work begins.';
var DEFAULT_INV_TERMS = 'Payment due by the due date above. Thank you for choosing GRD Construction.';
var EST_VALID_DAYS = 30;
var INV_DUE_DAYS = 14;
var MONEY_FOLDER_NAME = 'Estimates & Invoices';
var MAX_PDF_PHOTOS = 8;

var EST_STATUSES = ['Draft', 'Sent', 'Accepted', 'Declined'];
var INV_STATUSES = ['Draft', 'Sent', 'Partially paid', 'Paid', 'Void'];   // same words as the Command Center (it works out Overdue from Due date)
var INV_KINDS = ['Full', 'Deposit', 'Progress', 'Final'];
var LINE_FIELDS = ['Section', 'Description', 'Qty', 'Unit', 'Rate', 'Amount', 'Item ID'];

function moneyFolder_() { return folderFromProp_('MONEY_FOLDER_ID', rootFolder_, MONEY_FOLDER_NAME); }
function r2_(n) { return Math.round((Number(n) || 0) * 100) / 100; }
function fmtMoney_(n) { return '$' + r2_(n).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
function testSendTo_() { return String(PropertiesService.getScriptProperties().getProperty('TEST_SEND_TO') || '').trim(); }

function docTab_(kind) { return kind === 'invoice' ? TABS.invoices : TABS.estimates; }
function docKey_(kind) { return kind === 'invoice' ? 'Invoice ID' : 'Estimate ID'; }

/** Finds a row by key. Returns { sh, row, h, item } or null. */
function findRow_(tab, key, id) {
  var sh = sh_(tab);
  if (!sh || sh.getLastRow() < 2) return null;
  var v = sh.getDataRange().getValues(), h = v[0], c = h.indexOf(key);
  for (var i = 1; i < v.length; i++) {
    if (String(v[i][c]) === String(id)) {
      var item = {}; h.forEach(function (k, j) { item[k] = v[i][j]; });
      return { sh: sh, row: i + 1, h: h, item: item };
    }
  }
  return null;
}
function writeRow_(f, obj) {
  Object.keys(obj).forEach(function (k) {
    var c = f.h.indexOf(k);
    if (c > -1) { f.sh.getRange(f.row, c + 1).setValue(obj[k]); f.item[k] = obj[k]; }
  });
}
function plain_(item) {
  var o = {};
  Object.keys(item).forEach(function (k) { var v = item[k]; o[k] = (v instanceof Date) ? v.toISOString() : v; });
  return o;
}
function nextId_(prefix, prop) {
  var p = PropertiesService.getScriptProperties();
  var n = Number(p.getProperty(prop) || 1000) + 1;
  p.setProperty(prop, String(n));
  return prefix + n;
}

/** Lines for one estimate or invoice, in order. */
function linesFor_(docId) {
  return rows_(TABS.estimateLines)
    .filter(function (r) { return String(r['Doc ID']) === String(docId); })
    .sort(function (a, b) { return (Number(a['Line #']) || 0) - (Number(b['Line #']) || 0); });
}
/** Replaces all lines of a doc. */
function writeLines_(docId, lines) {
  var sh = sh_(TABS.estimateLines);
  var v = sh.getDataRange().getValues(), h = v[0], c = h.indexOf('Doc ID');
  for (var i = v.length - 1; i >= 1; i--) { if (String(v[i][c]) === String(docId)) sh.deleteRow(i + 1); }
  lines.forEach(function (l, n) {
    var o = { 'Doc ID': docId, 'Line #': n + 1 };
    LINE_FIELDS.forEach(function (k) { o[k] = l[k] == null ? '' : l[k]; });
    appendByHeader_(TABS.estimateLines, o);
  });
}

/** Cleans lines from the phone and works out amounts. Paul sets every price; nothing is guessed here. */
function cleanLines_(lines) {
  return (lines || []).map(function (l) {
    var qty = l.qty === '' || l.qty == null ? 1 : Number(l.qty);
    var rate = Number(l.rate) || 0;
    return {
      'Section': String(l.section || '').slice(0, 40), 'Description': String(l.description || '').slice(0, 1000),
      'Qty': isNaN(qty) ? 1 : qty, 'Unit': String(l.unit || '').slice(0, 20), 'Rate': r2_(rate),
      'Amount': r2_((isNaN(qty) ? 1 : qty) * rate), 'Item ID': String(l.itemId || '')
    };
  }).filter(function (l) { return l['Description'] || l['Amount']; });
}
function totals_(lines, discount, taxRate) {
  var sub = r2_(lines.reduce(function (a, l) { return a + Number(l['Amount'] || 0); }, 0));
  var disc = Math.min(sub, Math.max(0, r2_(discount)));
  var tax = r2_((sub - disc) * Math.max(0, Number(taxRate) || 0) / 100);
  return { sub: sub, disc: disc, tax: tax, total: r2_(sub - disc + tax) };
}

// =====================================================================
// CALLED BY THE APP
// =====================================================================

/** Summary lists for the Money screen and the Today card (no lines; those load per doc). */
function money_() {
  var est = rows_(TABS.estimates).reverse().slice(0, 60);
  var inv = rows_(TABS.invoices).reverse().slice(0, 60);
  var items = rows_(TABS.items).filter(function (r) { return r['Name'] && String(r['Active']).toLowerCase() !== 'no'; });
  return { estimates: est, invoices: inv, items: items, summary: moneySummary_(), test: testSendTo_(), qbo: qboBrief_() };
}

/** "This month: $X collected · Y unpaid ($Z)" and jobs won this month. */
function moneySummary_() {
  var now = new Date(), month = Utilities.formatDate(now, TZ, 'yyyy-MM');
  var inMonth = function (v) { return v && Utilities.formatDate(new Date(v), TZ, 'yyyy-MM') === month; };
  var inv = rows_(TABS.invoices), est = rows_(TABS.estimates);
  var collected = 0, source = 'app';
  var q = JSON.parse(PropertiesService.getScriptProperties().getProperty('QBO_COLLECTED') || 'null');
  if (q && q.month === month && qboConnected_()) { collected = Number(q.amount) || 0; source = 'QuickBooks'; }
  else inv.forEach(function (r) { if (inMonth(r['Paid date'])) collected += Number(r['Amount paid']) || 0; });
  var unpaid = inv.filter(function (r) { return (r['Status'] === 'Sent' || r['Status'] === 'Partially paid') && Number(r['Balance']) > 0; });
  var won = est.filter(function (r) { return r['Status'] === 'Accepted' && inMonth(r['Accepted date']); });
  return {
    collected: r2_(collected), collectedSource: source,
    unpaidCount: unpaid.length, unpaidAmount: r2_(unpaid.reduce(function (a, r) { return a + (Number(r['Balance']) || 0); }, 0)),
    wonCount: won.length, wonAmount: r2_(won.reduce(function (a, r) { return a + (Number(r['Total']) || 0); }, 0))
  };
}

/** One estimate or invoice with its lines. */
function getDoc(pin, kind, id) {
  try { auth_(pin); } catch (e) { return { error: e.message }; }
  var f = findRow_(docTab_(kind), docKey_(kind), id);
  if (!f) return { error: 'Not found. Tap refresh.' };
  return { ok: true, kind: kind, doc: plain_(f.item), lines: linesFor_(id) };
}

/**
 * Saves a draft estimate or invoice (new or existing). d = {
 *   kind: 'estimate'|'invoice', id, leadId, customer, phone, email, address, jobType, scope, exclusions, notes, terms,
 *   validUntil / dueDate, taxRate, discount, photoIds: [], lines: [{section, description, qty, unit, rate, itemId}],
 *   invoiceKind, estimateId }
 * Sent documents can't be edited (make a new one), so what the customer got always matches the sheet.
 */
function saveDoc(pin, d) {
  try { auth_(pin); } catch (e) { return { error: e.message }; }
  var kind = d && d.kind === 'invoice' ? 'invoice' : 'estimate';
  if (!String(d.customer || '').trim()) return { error: 'Add the customer name first.' };
  var lines = cleanLines_(d.lines);
  if (!lines.length) return { error: 'Add at least one line.' };
  var t = totals_(lines, d.discount, d.taxRate);
  var lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    var id = d.id, f = id ? findRow_(docTab_(kind), docKey_(kind), id) : null;
    if (f && f.item['Status'] !== 'Draft') return { error: 'This one was already sent, so it can\'t be changed. Make a new one instead.' };
    var now = new Date();
    var common = {
      'Lead ID': d.leadId || '', 'Lead source': leadSource_(d.leadId), 'Customer': String(d.customer).trim(), 'Phone': d.phone || '', 'Email': String(d.email || '').trim(),
      'Address': d.address || '', 'Job type': d.jobType || '', 'Notes': d.notes || '', 'Terms': d.terms || '',
      'Subtotal': t.sub, 'Discount': t.disc, 'Tax rate %': Number(d.taxRate) || 0, 'Tax': t.tax, 'Total': t.total,
      'Photo IDs': (d.photoIds || []).slice(0, MAX_PDF_PHOTOS).join(','), 'Updated': now
    };
    if (kind === 'estimate') {
      common['Scope'] = d.scope || ''; common['Exclusions'] = d.exclusions || '';
      common['Valid until'] = d.validUntil ? new Date(d.validUntil + 'T12:00:00') : new Date(now.getTime() + EST_VALID_DAYS * 86400000);
    } else {
      common['Due date'] = d.dueDate ? new Date(d.dueDate + 'T12:00:00') : new Date(now.getTime() + INV_DUE_DAYS * 86400000);
      common['Kind'] = INV_KINDS.indexOf(d.invoiceKind) > -1 ? d.invoiceKind : 'Full';
      common['Estimate ID'] = d.estimateId || '';
      common['Balance'] = t.total; common['Amount paid'] = 0;
    }
    if (!f) {
      id = kind === 'invoice' ? nextId_('INV-', 'INV_SEQ') : nextId_('EST-', 'EST_SEQ');
      common[docKey_(kind)] = id; common['Created'] = now; common['Status'] = 'Draft';
      appendByHeader_(docTab_(kind), common);
    } else {
      writeRow_(f, common);
    }
    writeLines_(id, lines);
    lock.releaseLock();
    return { ok: true, id: id, kind: kind, money: money_() };
  } finally { try { lock.releaseLock(); } catch (x) {} }
}

function leadSource_(id) {
  if (!id) return '';
  var L = findRow_(TABS.leads, 'Lead ID', id);
  return L ? String(L.item['Source'] || '') : '';
}

/** Saves a line to Paul's reusable items (Items tab). */
function saveItem(pin, it) {
  try { auth_(pin); } catch (e) { return { error: e.message }; }
  var name = String(it && it.name || '').trim().slice(0, 80);
  if (!name) return { error: 'Give the item a name.' };
  var existing = rows_(TABS.items).filter(function (r) { return String(r['Name']).toLowerCase() === name.toLowerCase(); })[0];
  var o = { 'Name': name, 'Description': it.description || name, 'Unit': it.unit || '', 'Rate': r2_(it.rate), 'Section': it.section || '', 'Type': it.type || 'Service', 'Active': 'Yes' };
  if (existing) writeRow_(findRow_(TABS.items, 'Item ID', existing['Item ID']), o);
  else { o['Item ID'] = nextId_('ITEM-', 'ITEM_SEQ'); appendByHeader_(TABS.items, o); }
  return { ok: true, money: money_() };
}

/** Makes (or remakes) the PDF and returns its Drive link. Called by the preview screen before Send. */
function previewDoc(pin, kind, id) {
  try { auth_(pin); } catch (e) { return { error: e.message }; }
  try {
    var f = findRow_(docTab_(kind), docKey_(kind), id);
    if (!f) return { error: 'Not found.' };
    var pdf = buildPdf_(kind, f);
    var to = testSendTo_() || String(f.item['Email'] || '');
    var first = String(f.item['Customer']).split(' ')[0];
    var label = kind === 'invoice' ? 'invoice' : 'estimate';
    var msg = kind === 'invoice'
      ? 'Hi ' + first + ',\n\nAttached is your invoice ' + id + ' from GRD Construction for ' + (f.item['Job type'] || 'your project') + '. Amount due: ' + fmtMoney_(f.item['Balance'] || f.item['Total']) + ', due ' + Utilities.formatDate(new Date(f.item['Due date']), TZ, 'MMM d, yyyy') + '.\n\nQuestions? Call or text me at ' + BIZ.phone + '.\n\nThanks,\nPaul\nGRD Construction'
      : 'Hi ' + first + ',\n\nThanks for having me out. Attached is your estimate ' + id + ' for ' + (f.item['Job type'] || 'your project') + '. Total: ' + fmtMoney_(f.item['Total']) + '. It\'s good until ' + Utilities.formatDate(new Date(f.item['Valid until']), TZ, 'MMM d, yyyy') + '.\n\nIf it looks good, just reply to this email or call me at ' + BIZ.phone + ' and we\'ll get you on the schedule.\n\nThanks,\nPaul\nGRD Construction';
    return {
      ok: true, pdfUrl: pdf.url, to: to, realTo: f.item['Email'] || '', test: testSendTo_(),
      subject: 'GRD Construction ' + label + ' ' + id + (f.item['Job type'] ? ' - ' + f.item['Job type'] : ''),
      message: msg, viaQbo: kind === 'invoice' && qboSendInvoices_(), total: f.item['Total'], doc: plain_(f.item)
    };
  } catch (e) { return { error: 'Could not make the PDF: ' + e.message }; }
}

/**
 * Sends after Paul taps Send on the preview. s = { kind, id, to, subject, message, confirm: true }
 * Estimates: Gmail from Paul with the PDF. Invoices: QuickBooks' own email (pay-online link) when connected and
 * "Send invoices through QuickBooks" is on; otherwise Gmail with the PDF.
 */
function sendDoc(pin, s) {
  var user;
  try { user = auth_(pin); } catch (e) { return { error: e.message }; }
  if (!s || s.confirm !== true) return { error: 'Tap Send on the preview to send.' };
  var kind = s.kind === 'invoice' ? 'invoice' : 'estimate';
  var f = findRow_(docTab_(kind), docKey_(kind), s.id);
  if (!f) return { error: 'Not found.' };
  if (kind === 'invoice' && f.item['Status'] === 'Void') return { error: 'This invoice is void.' };
  var test = testSendTo_();
  var to = test || String(s.to || '').trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) return { error: 'Add a valid email address for the customer.' };
  var subject = (test ? '[TEST] ' : '') + String(s.subject || '').slice(0, 200);
  var via = 'Gmail';
  try {
    if (qboConnected_()) {
      try { qboPush_(kind, f); }
      catch (e) { writeRow_(f, { 'QBO sync status': 'Error: ' + e.message.slice(0, 200) }); if (kind === 'invoice' && qboSendInvoices_()) throw e; }
    }
    if (kind === 'invoice' && qboSendInvoices_() && f.item['QBO invoice ID']) {
      qboSendInvoice_(f, to);
      via = 'QuickBooks';
    } else {
      var pdf = buildPdf_(kind, f);
      var body = String(s.message || '');
      GmailApp.sendEmail(to, subject, body, {
        attachments: [DriveApp.getFileById(pdf.id).getBlob()],
        name: 'Paul Dopson - GRD Construction',
        htmlBody: esc_(body).replace(/\n/g, '<br>')
      });
    }
    var upd = { 'Status': (kind === 'invoice' && f.item['Status'] === 'Partially paid') ? 'Partially paid' : (f.item['Status'] === 'Draft' ? 'Sent' : f.item['Status']), 'Sent date': new Date(), 'Sent to': to + (test ? ' (TEST)' : ''), 'Updated': new Date() };
    if (kind === 'invoice') upd['Sent via'] = via;
    if (f.item['Status'] === 'Accepted') upd['Status'] = 'Accepted';
    writeRow_(f, upd);
    return { ok: true, via: via, to: to, money: money_() };
  } catch (e) {
    return { error: 'Not sent: ' + e.message };
  }
}
function esc_(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

/** Paul marks an estimate Accepted or Declined. Accepted -> lead Won with the amount. */
function setEstimateStatus(pin, id, status) {
  try { auth_(pin); } catch (e) { return { error: e.message }; }
  if (['Accepted', 'Declined'].indexOf(status) < 0) return { error: 'Unknown status.' };
  var f = findRow_(TABS.estimates, 'Estimate ID', id);
  if (!f) return { error: 'Not found.' };
  acceptEstimate_(f, status);
  // Shared Chat space: job type, town-level area and amount only. Never the customer's name or contact info.
  if (status === 'Accepted') postChatAlert_('Customer said YES', (f.item['Job type'] || 'Job') + ' · ' + area_(f.item['Address']) + ' · ' + fmtMoney_(f.item['Total']), [['Estimate', f.item['Estimate ID']], ['Lead source', f.item['Lead source'] || 'Unknown']], appLink_('estimate', f.item['Estimate ID']));
  return { ok: true, money: money_(), leads: rows_(TABS.leads) };
}
function acceptEstimate_(f, status) {
  var upd = { 'Status': status, 'Updated': new Date() };
  upd[status + ' date'] = new Date();
  writeRow_(f, upd);
  var leadId = f.item['Lead ID'];
  if (leadId && status === 'Accepted') {
    var L = findRow_(TABS.leads, 'Lead ID', leadId);
    if (L) {
      var note = String(L.item['Notes'] || '');
      writeRow_(L, { 'Status': 'Won', 'Job ($)': f.item['Total'],
        'Notes': (note ? note + ' | ' : '') + Utilities.formatDate(new Date(), TZ, 'M/d h:mm a') + ' estimate ' + f.item['Estimate ID'] + ' accepted ' + fmtMoney_(f.item['Total']) });
    }
  }
}

/**
 * One tap from an accepted estimate. c = { estimateId, kind: 'Full'|'Deposit'|'Progress'|'Final', percent, amount }
 * Full = every estimate line. Deposit/Progress = one line for a % or $ of the estimate. Final = every line, less
 * whatever was already invoiced from this estimate. Creates a Draft; Paul previews and sends it.
 */
function convertToInvoice(pin, c) {
  try { auth_(pin); } catch (e) { return { error: e.message }; }
  var f = findRow_(TABS.estimates, 'Estimate ID', c && c.estimateId);
  if (!f) return { error: 'Estimate not found.' };
  var e = f.item, total = Number(e['Total']) || 0, kind = INV_KINDS.indexOf(c.kind) > -1 ? c.kind : 'Full';
  var prior = rows_(TABS.invoices).filter(function (r) { return r['Estimate ID'] === e['Estimate ID'] && r['Status'] !== 'Void'; });
  var billed = r2_(prior.reduce(function (a, r) { return a + (Number(r['Total']) || 0); }, 0));
  var est = linesFor_(e['Estimate ID']).map(function (l) {
    return { section: l['Section'], description: l['Description'], qty: l['Qty'], unit: l['Unit'], rate: l['Rate'], itemId: l['Item ID'] };
  });
  var lines, discount = 0, taxRate = 0;
  if (kind === 'Deposit' || kind === 'Progress') {
    var amt = c.amount ? r2_(c.amount) : r2_(total * (Number(c.percent) || 0) / 100);
    if (!(amt > 0)) return { error: 'Enter a percent or an amount.' };
    if (amt > r2_(total - billed)) return { error: 'That is more than what is left on the estimate (' + fmtMoney_(total - billed) + ').' };
    lines = [{ description: kind + (c.percent && !c.amount ? ' (' + Number(c.percent) + '%)' : '') + ' for estimate ' + e['Estimate ID'] + (e['Job type'] ? ': ' + e['Job type'] : ''), qty: 1, unit: 'lot', rate: amt }];
  } else {
    lines = est; discount = Number(e['Discount']) || 0; taxRate = Number(e['Tax rate %']) || 0;
    if (kind === 'Final' && billed > 0) lines = lines.concat([{ description: 'Less previously invoiced (' + prior.map(function (r) { return r['Invoice ID']; }).join(', ') + ')', qty: 1, unit: '', rate: -billed }]);
    if (kind === 'Full' && billed > 0) kind = 'Final';
    if (kind === 'Final' && billed > 0 && billed >= total) return { error: 'This estimate is already fully invoiced.' };
  }
  var r = saveDoc(pin, {
    kind: 'invoice', invoiceKind: kind, estimateId: e['Estimate ID'], leadId: e['Lead ID'], customer: e['Customer'], phone: e['Phone'],
    email: e['Email'], address: e['Address'], jobType: e['Job type'], notes: e['Notes'], terms: DEFAULT_INV_TERMS,
    discount: discount, taxRate: taxRate, photoIds: [], lines: lines
  });
  if (r.ok) {
    var ids = String(e['Invoice IDs'] || '');
    writeRow_(f, { 'Invoice IDs': (ids ? ids + ',' : '') + r.id, 'Updated': new Date() });
  }
  return r;
}

/** Without QuickBooks: Paul records a payment by hand. */
function markInvoicePaid(pin, id, amount) {
  try { auth_(pin); } catch (e) { return { error: e.message }; }
  var f = findRow_(TABS.invoices, 'Invoice ID', id);
  if (!f) return { error: 'Not found.' };
  if (f.item['QBO invoice ID'] && qboConnected_()) return { error: 'This one is in QuickBooks. Record the payment there; the app picks it up overnight (or tap Sync now in Settings).' };
  var total = Number(f.item['Total']) || 0, paid = r2_((Number(f.item['Amount paid']) || 0) + (amount ? Number(amount) : (Number(f.item['Balance']) || total)));
  paid = Math.min(paid, total);
  writeRow_(f, { 'Amount paid': paid, 'Balance': r2_(total - paid), 'Status': paid >= total ? 'Paid' : 'Partially paid', 'Paid date': new Date(), 'Updated': new Date() });
  postChatAlert_('Payment recorded', f.item['Invoice ID'] + ' · ' + (f.item['Job type'] || 'Job'), [['Paid so far', fmtMoney_(paid)], ['Balance', fmtMoney_(total - paid)]], appLink_('invoice', f.item['Invoice ID']));
  return { ok: true, money: money_() };
}

function voidInvoice(pin, id) {
  try { auth_(pin); } catch (e) { return { error: e.message }; }
  var f = findRow_(TABS.invoices, 'Invoice ID', id);
  if (!f) return { error: 'Not found.' };
  if (Number(f.item['Amount paid']) > 0) return { error: 'This invoice has a payment on it. Handle it in QuickBooks or ask Jason.' };
  writeRow_(f, { 'Status': 'Void', 'Balance': 0, 'Updated': new Date() });
  return { ok: true, money: money_() };
}

// =====================================================================
// PDF
// =====================================================================

/** Builds the branded PDF into Drive (GRD Construction / Estimates & Invoices) and stores its link. */
function buildPdf_(kind, f) {
  var id = f.item[docKey_(kind)];
  var t = HtmlService.createTemplateFromFile('EstimatePdf');
  t.kind = kind; t.d = plain_(f.item); t.lines = linesFor_(id); t.biz = BIZ;
  t.photos = pdfPhotos_(String(f.item['Photo IDs'] || '').split(',').filter(String));
  t.fmt = fmtMoney_;
  t.date = function (v) { return v ? Utilities.formatDate(new Date(v), TZ, 'MMM d, yyyy') : ''; };
  var html = t.evaluate().getContent();
  var name = 'GRD ' + (kind === 'invoice' ? 'Invoice ' : 'Estimate ') + id + ' - ' + f.item['Customer'] + '.pdf';
  var blob = Utilities.newBlob(html, 'text/html', 'doc.html').getAs('application/pdf').setName(name);
  var old = String(f.item['PDF link'] || '').match(/\/d\/([\w-]+)/);
  if (old) { try { DriveApp.getFileById(old[1]).setTrashed(true); } catch (e) {} }
  var file = moneyFolder_().createFile(blob);
  writeRow_(f, { 'PDF link': file.getUrl() });
  return { id: file.getId(), url: file.getUrl() };
}

/** Job photos for the "Project photos" page, as data URIs (the PDF converter can't load Drive links). */
function pdfPhotos_(ids) {
  var out = [], token = ScriptApp.getOAuthToken();
  ids.slice(0, MAX_PDF_PHOTOS).forEach(function (fid) {
    try {
      var blob;
      try {
        var r = UrlFetchApp.fetch('https://drive.google.com/thumbnail?id=' + encodeURIComponent(fid) + '&sz=w1000', { headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true });
        if (r.getResponseCode() === 200 && String(r.getHeaders()['Content-Type'] || '').indexOf('image/') === 0) blob = r.getBlob();
      } catch (e) {}
      var file = DriveApp.getFileById(fid);
      if (!blob) blob = file.getBlob();
      out.push({ src: 'data:' + (blob.getContentType() || 'image/jpeg') + ';base64,' + Utilities.base64Encode(blob.getBytes()), caption: file.getName().replace(/_\d{8}-\d{6}_\d+\.\w+$/, '').replace(/[-_]/g, ' ') });
    } catch (e) {}
  });
  return out;
}

// =====================================================================
// SETUP
// =====================================================================

/** Common items with NO prices: Paul fills in his own rates (in the app or on the Items tab). */
function seedItems_() {
  if (rows_(TABS.items).length) return;
  [['Labor', 'hr', ''], ['Demolition & haul-off', 'lot', 'Demo'], ['Dumpster', 'ea', 'Demo'], ['Framing', 'hr', 'Framing'],
   ['Drywall hang & finish', 'sq ft', 'Drywall'], ['Tile install', 'sq ft', 'Finish'], ['Paint', 'room', 'Finish'],
   ['Materials', 'lot', ''], ['Permit & fees', 'lot', ''], ['Final cleanup', 'lot', 'Finish'],
   ['Walk-in shower conversion', 'job', ''], ['Grab bar install', 'ea', 'Finish'], ['Deck, pressure treated', 'sq ft', 'Framing']]
    .forEach(function (x) {
      appendByHeader_(TABS.items, { 'Item ID': nextId_('ITEM-', 'ITEM_SEQ'), 'Name': x[0], 'Description': x[0], 'Unit': x[1], 'Rate': '', 'Section': x[2], 'Type': 'Service', 'Taxable': 'No', 'Active': 'Yes' });
    });
}
