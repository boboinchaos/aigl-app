/**
 * GRD Owner App - QuickBooks Online connection (built by Skin, the AIGL app agent). OPTIONAL.
 *
 * Paul connects QuickBooks himself through Intuit's "Connect to QuickBooks" screen (OAuth 2.0). We never see
 * or store his Intuit password. Works with QuickBooks ONLINE only (not QuickBooks Desktop).
 *
 * Needs the Apps Script OAuth2 library (Libraries > add script ID
 * 1B7FSrk5Zi6L1rSxxTDgDEUsPzlukDsi4KGuTMorsTQHhGBzBkMun4iDF, identifier OAuth2). See QuickBooks-Setup.md.
 *
 * Script properties (Project Settings > Script properties; never in code):
 *   QBO_CLIENT_ID, QBO_CLIENT_SECRET  from Jason's Intuit Developer app (Keys & credentials)
 *   QBO_ENV                           'production' (default) or 'sandbox' for testing with Intuit's sandbox company
 *   QBO_SEND_INVOICES                 'yes' = invoices go out by QuickBooks' email with its pay-online link
 * Set automatically: oauth2.QuickBooks (tokens), QBO_REALM_ID, QBO_ITEM_ID, QBO_COLLECTED, QBO_LAST_SYNC, QBO_LAST_ERROR.
 *
 * We never touch Paul's bank. Payments land in his bank through QuickBooks Payments, which he set up himself.
 */

var QBO = {
  authUrl: 'https://appcenter.intuit.com/connect/oauth2',
  tokenUrl: 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer',
  revokeUrl: 'https://developer.api.intuit.com/v2/oauth2/tokens/revoke',
  scope: 'com.intuit.quickbooks.accounting',
  minor: '75',
  defaultItemName: 'GRD Services'
};

function qprops_() { return PropertiesService.getScriptProperties(); }
function qboBase_() {
  return (qprops_().getProperty('QBO_ENV') === 'sandbox' ? 'https://sandbox-quickbooks.api.intuit.com' : 'https://quickbooks.api.intuit.com')
    + '/v3/company/' + qprops_().getProperty('QBO_REALM_ID');
}
function qboConfigured_() { return !!(qprops_().getProperty('QBO_CLIENT_ID') && qprops_().getProperty('QBO_CLIENT_SECRET')); }
function qboService_() {
  var p = qprops_(), id = p.getProperty('QBO_CLIENT_ID'), secret = p.getProperty('QBO_CLIENT_SECRET');
  return OAuth2.createService('QuickBooks')
    .setAuthorizationBaseUrl(QBO.authUrl)
    .setTokenUrl(QBO.tokenUrl)
    .setClientId(id)
    .setClientSecret(secret)
    .setScope(QBO.scope)
    .setCallbackFunction('qboAuthCallback')
    .setPropertyStore(p)
    .setLock(LockService.getScriptLock())
    .setTokenHeaders({ Authorization: 'Basic ' + Utilities.base64Encode(id + ':' + secret), Accept: 'application/json' });
}
function qboConnected_() {
  try { return qboConfigured_() && !!qprops_().getProperty('QBO_REALM_ID') && qboService_().hasAccess(); } catch (e) { return false; }
}
function qboSendInvoices_() { return qboConnected_() && qprops_().getProperty('QBO_SEND_INVOICES') === 'yes'; }
/** Small status object for the app (never includes tokens or keys). */
function qboBrief_() {
  var p = qprops_();
  return {
    configured: qboConfigured_(), connected: qboConnected_(), env: p.getProperty('QBO_ENV') || 'production',
    sendInvoices: p.getProperty('QBO_SEND_INVOICES') === 'yes', lastSync: p.getProperty('QBO_LAST_SYNC') || '',
    lastError: p.getProperty('QBO_LAST_ERROR') || '', company: p.getProperty('QBO_COMPANY_NAME') || ''
  };
}

// ---------------- called by the app (Settings screen) ----------------

function qboStatus(pin) { try { auth_(pin); } catch (e) { return { error: e.message }; } return { ok: true, qbo: qboBrief_() }; }

/** Returns Intuit's sign-in link. Paul opens it, signs in to Intuit himself and picks his company. */
function qboConnectUrl(pin) {
  try { auth_(pin); } catch (e) { return { error: e.message }; }
  if (!qboConfigured_()) return { error: 'QuickBooks isn\'t set up yet. Jason needs to add the Intuit app keys first.' };
  return { ok: true, url: qboService_().getAuthorizationUrl() };
}

/** Intuit sends Paul back here after he approves. Stores the company ID (realmId); tokens go to Script properties. */
function qboAuthCallback(request) {
  var svc = qboService_();
  var ok = svc.handleCallback(request);
  if (ok) {
    qprops_().setProperty('QBO_REALM_ID', request.parameter.realmId);
    try {
      var info = qboFetch_('GET', '/companyinfo/' + request.parameter.realmId);
      qprops_().setProperty('QBO_COMPANY_NAME', info.CompanyInfo.CompanyName);
    } catch (e) {}
    qprops_().deleteProperty('QBO_LAST_ERROR');
  }
  try { qboStatusTab_(); } catch (e) {}
  return HtmlService.createHtmlOutput('<div style="font:20px Arial;padding:30px;text-align:center">'
    + (ok ? '<b>QuickBooks is connected.</b><br><br>You can close this tab and go back to the GRD app.' : '<b>QuickBooks was not connected.</b><br><br>Close this tab and try again from the GRD app.') + '</div>');
}

function qboDisconnect(pin) {
  try { auth_(pin); } catch (e) { return { error: e.message }; }
  try {
    var svc = qboService_(), tok = svc.getToken();
    if (tok && tok.refresh_token) {
      UrlFetchApp.fetch(QBO.revokeUrl, {
        method: 'post', contentType: 'application/json', muteHttpExceptions: true,
        headers: { Authorization: 'Basic ' + Utilities.base64Encode(qprops_().getProperty('QBO_CLIENT_ID') + ':' + qprops_().getProperty('QBO_CLIENT_SECRET')), Accept: 'application/json' },
        payload: JSON.stringify({ token: tok.refresh_token })
      });
    }
    svc.reset();
  } catch (e) {}
  ['QBO_REALM_ID', 'QBO_ITEM_ID', 'QBO_COMPANY_NAME', 'QBO_COLLECTED', 'QBO_LAST_ERROR'].forEach(function (k) { qprops_().deleteProperty(k); });
  qboStatusTab_();
  return { ok: true, qbo: qboBrief_() };
}

function qboSetSendInvoices(pin, on) {
  try { auth_(pin); } catch (e) { return { error: e.message }; }
  qprops_().setProperty('QBO_SEND_INVOICES', on ? 'yes' : 'no');
  return { ok: true, qbo: qboBrief_() };
}

function qboSyncNow(pin) {
  try { auth_(pin); } catch (e) { return { error: e.message }; }
  var problems = qboDailySync_();
  return { ok: !problems.length, error: problems.join(' | '), qbo: qboBrief_(), money: money_() };
}

// ---------------- API ----------------

function qboFetch_(method, path, body) {
  var svc = qboService_();
  if (!svc.hasAccess()) throw new Error('QuickBooks is not connected.');
  var url = qboBase_() + path + (path.indexOf('?') > -1 ? '&' : '?') + 'minorversion=' + QBO.minor;
  var opt = { method: method.toLowerCase(), muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + svc.getAccessToken(), Accept: 'application/json' } };
  if (body !== undefined) { opt.contentType = body === null ? 'application/octet-stream' : 'application/json'; if (body !== null) opt.payload = JSON.stringify(body); }
  var r = UrlFetchApp.fetch(url, opt), code = r.getResponseCode(), txt = r.getContentText();
  if (code >= 300) {
    var msg = txt;
    try { var j = JSON.parse(txt); var f = (j.Fault || j.fault || {}).Error || (j.Fault || {}).error || []; msg = (f[0] && (f[0].Detail || f[0].Message || f[0].message)) || txt; } catch (e) {}
    throw new Error('QuickBooks ' + code + ': ' + String(msg).slice(0, 300));
  }
  return JSON.parse(txt);
}
function qboQuery_(q) { return (qboFetch_('GET', '/query?query=' + encodeURIComponent(q)).QueryResponse) || {}; }
function qq_(s) { return String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'"); }

/** Finds the customer by name (or creates them). Stores the QBO Customer ID on the row. */
function qboCustomer_(f) {
  if (f.item['QBO customer ID']) return String(f.item['QBO customer ID']);
  var name = String(f.item['Customer']).trim().slice(0, 100);
  var found = (qboQuery_("select Id, DisplayName from Customer where DisplayName = '" + qq_(name) + "'").Customer || [])[0];
  var id;
  if (found) id = found.Id;
  else {
    var c = { DisplayName: name };
    if (f.item['Phone']) c.PrimaryPhone = { FreeFormNumber: String(f.item['Phone']) };
    if (f.item['Email']) c.PrimaryEmailAddr = { Address: String(f.item['Email']) };
    if (f.item['Address']) c.BillAddr = { Line1: String(f.item['Address']).slice(0, 500) };
    id = qboFetch_('POST', '/customer', c).Customer.Id;
  }
  writeRow_(f, { 'QBO customer ID': id });
  return id;
}

/** One generic service item ("GRD Services") for lines without a QuickBooks item. Created once if missing. */
function qboDefaultItem_() {
  var p = qprops_(), id = p.getProperty('QBO_ITEM_ID');
  if (id) return id;
  var it = (qboQuery_("select Id from Item where Name = '" + QBO.defaultItemName + "'").Item || [])[0];
  if (!it) {
    var acct = (qboQuery_("select Id from Account where AccountType = 'Income' maxresults 1").Account || [])[0];
    if (!acct) throw new Error('No income account found in QuickBooks.');
    it = qboFetch_('POST', '/item', { Name: QBO.defaultItemName, Type: 'Service', IncomeAccountRef: { value: acct.Id } }).Item;
  }
  p.setProperty('QBO_ITEM_ID', it.Id);
  return it.Id;
}

/** Sheet lines -> QuickBooks lines. Tax is not pushed (see QuickBooks-Setup.md); a note is added instead. */
function qboLines_(docId, discount) {
  var itemIds = {};
  rows_(TABS.items).forEach(function (r) { if (r['QBO item ID']) itemIds[r['Item ID']] = String(r['QBO item ID']); });
  var def = qboDefaultItem_();
  var out = linesFor_(docId).map(function (l) {
    var desc = (l['Section'] ? l['Section'] + ': ' : '') + l['Description'] + (l['Unit'] ? ' (' + l['Unit'] + ')' : '');
    return { DetailType: 'SalesItemLineDetail', Amount: r2_(l['Amount']), Description: desc.slice(0, 4000),
      SalesItemLineDetail: { ItemRef: { value: itemIds[l['Item ID']] || def }, Qty: Number(l['Qty']) || 1, UnitPrice: r2_(l['Rate']) } };
  });
  if (Number(discount) > 0) out.push({ DetailType: 'DiscountLineDetail', Amount: r2_(discount), DiscountLineDetail: { PercentBased: false } });
  return out;
}

/** Creates (or, while still a draft, replaces) the Estimate or Invoice in QuickBooks. Stores the QBO ID. */
function qboPush_(kind, f) {
  var isInv = kind === 'invoice', idCol = isInv ? 'QBO invoice ID' : 'QBO estimate ID', ent = isInv ? 'Invoice' : 'Estimate';
  var key = isInv ? 'Invoice ID' : 'Estimate ID', d = f.item;
  var body = {
    CustomerRef: { value: qboCustomer_(f) },
    DocNumber: String(d[key]).slice(0, 21),
    TxnDate: Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'),
    Line: qboLines_(d[key], d['Discount']),
    CustomerMemo: { value: String(d['Notes'] || '').slice(0, 1000) },
    PrivateNote: ('From GRD Owner App ' + d[key] + (Number(d['Tax']) > 0 ? '. App showed sales tax ' + fmtMoney_(d['Tax']) + ' (' + d['Tax rate %'] + '%); set tax in QuickBooks.' : '')).slice(0, 4000)
  };
  if (d['Email']) body.BillEmail = { Address: String(d['Email']) };
  if (isInv) {
    body.DueDate = Utilities.formatDate(new Date(d['Due date']), TZ, 'yyyy-MM-dd');
    body.AllowOnlineCreditCardPayment = true; body.AllowOnlineACHPayment = true;
    if (d['Estimate ID']) {
      var e = findRow_(TABS.estimates, 'Estimate ID', d['Estimate ID']);
      if (e && e.item['QBO estimate ID']) body.LinkedTxn = [{ TxnId: String(e.item['QBO estimate ID']), TxnType: 'Estimate' }];
    }
  } else {
    body.ExpirationDate = Utilities.formatDate(new Date(d['Valid until']), TZ, 'yyyy-MM-dd');
  }
  var path = '/' + ent.toLowerCase(), res;
  if (d[idCol]) {
    if (d['Status'] !== 'Draft') return String(d[idCol]);   // already sent: leave QuickBooks alone
    var cur = qboFetch_('GET', path + '/' + d[idCol])[ent];
    body.Id = cur.Id; body.SyncToken = cur.SyncToken;
  }
  res = qboFetch_('POST', path, body)[ent];
  var upd = { 'QBO sync status': 'Synced ' + Utilities.formatDate(new Date(), TZ, 'M/d h:mm a') }; upd[idCol] = res.Id;
  writeRow_(f, upd);
  return res.Id;
}

/** QuickBooks emails the invoice with its pay-online link (when QuickBooks Payments is on for Paul's company). */
function qboSendInvoice_(f, to) {
  var id = f.item['QBO invoice ID'];
  qboFetch_('POST', '/invoice/' + id + '/send?sendTo=' + encodeURIComponent(to), null);
  try {
    var inv = qboFetch_('GET', '/invoice/' + id + '?include=invoiceLink').Invoice;
    if (inv.InvoiceLink) writeRow_(f, { 'QBO pay link': inv.InvoiceLink });
  } catch (e) {}
}

/**
 * Daily (from dailyCheck at 7 AM) and from "Sync now": pulls invoice balances and paid status, estimate
 * status, and payments received this month. Returns a list of problems for the morning email.
 */
function qboDailySync_() {
  if (!qboConnected_()) return [];
  var problems = [], now = new Date();
  try {
    rows_(TABS.invoices).forEach(function (r) {
      if (!r['QBO invoice ID'] || r['Status'] === 'Paid' || r['Status'] === 'Void' || r['Status'] === 'Draft') return;
      try {
        var inv = qboFetch_('GET', '/invoice/' + r['QBO invoice ID'] + '?include=invoiceLink').Invoice;
        var total = Number(inv.TotalAmt) || 0, bal = Number(inv.Balance) || 0, f = findRow_(TABS.invoices, 'Invoice ID', r['Invoice ID']);
        var upd = { 'Balance': r2_(bal), 'Amount paid': r2_(total - bal), 'Updated': now };
        if (bal <= 0 && total > 0) { upd['Status'] = 'Paid'; upd['Paid date'] = r['Paid date'] || now; if (r['Status'] !== 'Paid') { postChatAlert_('Invoice paid (QuickBooks)', r['Invoice ID'] + ' · ' + (r['Job type'] || 'Job'), [['Amount', fmtMoney_(total)]], appLink_('invoice', r['Invoice ID'])); notifyPaul_('GRD: ' + r['Customer'] + ' paid invoice ' + r['Invoice ID'], r['Customer'] + ' paid ' + fmtMoney_(total) + ' on invoice ' + r['Invoice ID'] + ' (recorded in QuickBooks).'); } }
        else if (bal < total) { upd['Status'] = 'Partially paid'; upd['Paid date'] = now; }
        if (inv.InvoiceLink) upd['QBO pay link'] = inv.InvoiceLink;
        if (Number(r['Amount paid']) !== upd['Amount paid'] || r['Status'] !== (upd['Status'] || r['Status']) || inv.InvoiceLink) writeRow_(f, upd);
      } catch (e) { problems.push(r['Invoice ID'] + ': ' + e.message); try { writeRow_(findRow_(TABS.invoices, 'Invoice ID', r['Invoice ID']), { 'QBO sync status': 'Error: ' + e.message.slice(0, 200) }); } catch (x) {} }
    });
    rows_(TABS.estimates).forEach(function (r) {
      if (!r['QBO estimate ID'] || r['Status'] !== 'Sent') return;
      try {
        var est = qboFetch_('GET', '/estimate/' + r['QBO estimate ID']).Estimate;
        var f = findRow_(TABS.estimates, 'Estimate ID', r['Estimate ID']);
        writeRow_(f, { 'QBO sync status': 'Synced ' + Utilities.formatDate(now, TZ, 'M/d h:mm a') + (est.TxnStatus ? ' (QuickBooks: ' + est.TxnStatus + ')' : '') });
        if (est.TxnStatus === 'Accepted' || est.TxnStatus === 'Closed') acceptEstimate_(f, 'Accepted');
        if (est.TxnStatus === 'Rejected') acceptEstimate_(f, 'Declined');
      } catch (e) { problems.push(r['Estimate ID'] + ': ' + e.message); try { writeRow_(findRow_(TABS.estimates, 'Estimate ID', r['Estimate ID']), { 'QBO sync status': 'Error: ' + e.message.slice(0, 200) }); } catch (x) {} }
    });
    var month = Utilities.formatDate(now, TZ, 'yyyy-MM');
    var pays = qboQuery_("select TotalAmt from Payment where TxnDate >= '" + month + "-01' maxresults 1000").Payment || [];
    qprops_().setProperty('QBO_COLLECTED', JSON.stringify({ month: month, amount: r2_(pays.reduce(function (a, p) { return a + (Number(p.TotalAmt) || 0); }, 0)) }));
    qprops_().setProperty('QBO_LAST_SYNC', now.toISOString());
  } catch (e) { problems.push(e.message); }
  if (problems.length) qprops_().setProperty('QBO_LAST_ERROR', problems.join(' | ').slice(0, 500)); else qprops_().deleteProperty('QBO_LAST_ERROR');
  qboStatusTab_();
  return problems.map(function (p) { return 'QuickBooks: ' + p; });
}

/**
 * Writes the QuickBooks tab (Key | Value) that the AIGL Command Center reads:
 * Status = Connected / Not connected / Error, Last sync, Error, Company, Environment. No tokens, ever.
 */
function qboStatusTab_() {
  var ss = ss_(), sh = ss.getSheetByName(TABS.quickbooks);
  if (!sh) { sh = ss.insertSheet(TABS.quickbooks); }
  var b = qboBrief_();
  var status = b.lastError ? 'Error' : (b.connected ? 'Connected' : 'Not connected');
  var rows = [['Key', 'Value'], ['Status', status], ['Last sync', b.lastSync ? new Date(b.lastSync) : ''], ['Error', b.lastError || ''],
    ['Company', b.company || ''], ['Environment', b.configured ? b.env : ''], ['Send invoices through QuickBooks', b.sendInvoices ? 'Yes' : 'No']];
  sh.clearContents();
  sh.getRange(1, 1, rows.length, 2).setValues(rows);
  sh.getRange(1, 1, 1, 2).setFontWeight('bold').setBackground('#0E0E10').setFontColor('#FFFFFF');
}
