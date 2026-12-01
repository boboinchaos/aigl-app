/**
 * GRD Owner App - sign-in without Google accounts (built by Skin, the AIGL app agent). See Device-Sign-In.md.
 *
 * Why: with "Only myself" / domain access, phones signed into several Google accounts get Google's
 * "Sorry, unable to open this file at this time". So the web app is deployed as Execute as: Me (Paul),
 * Who has access: Anyone, and the app has its own gate:
 *   1. One-tap setup link  /exec?setup=<32-char code>  (24 hours, single use) registers a phone.
 *   2. The phone gets a long random DEVICE TOKEN (kept in the browser, and in the home-screen link /exec?d=<token>).
 *      Only a SHA-256 hash is stored here, in Script Properties, with the device name and dates.
 *      Good for 180 days, extended every time it's used.
 *   3. Fallback: a 6-digit PIN (stored hashed). 5 wrong tries = locked for 15 minutes. A correct PIN registers
 *      that browser as a new device.
 * Every server call checks the token first. Nothing loads, not even counts, without it.
 * Nothing secret is in this file: codes, tokens and the PIN exist only as hashes in Script Properties.
 */

var DEVICE_DAYS = 180;
var SETUP_HOURS = 24;
var PIN_TRIES = 5, PIN_LOCK_MIN = 15;

function hash_(s) {
  var salt = PropertiesService.getScriptProperties().getProperty('AUTH_SALT');
  if (!salt) { salt = Utilities.getUuid() + Utilities.getUuid(); PropertiesService.getScriptProperties().setProperty('AUTH_SALT', salt); }
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + '|' + s)
    .map(function (b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join('');
}
function randomCode_(n) { var s = ''; while (s.length < n) s += Utilities.getUuid().replace(/-/g, ''); return s.slice(0, n); }
function aprops_() { return PropertiesService.getScriptProperties(); }
function devKey_(token) { return 'DEV_' + hash_('dev:' + token); }

/** Throws unless called from the Apps Script editor or a trigger (not from the web app). */
function editorOnly_() {
  var a = '', e = '';
  try { a = Session.getActiveUser().getEmail(); e = Session.getEffectiveUser().getEmail(); } catch (x) {}
  if (!a || a !== e) throw new Error('Run this from the Apps Script editor.');
}

/** Checks a device token. Returns the device record (and slides its 180-day expiry) or null. */
function checkDevice_(token) {
  if (!/^[a-f0-9]{48,96}$/.test(String(token || ''))) return null;
  var k = devKey_(token), raw = aprops_().getProperty(k);
  if (!raw) return null;
  var d = JSON.parse(raw), now = Date.now();
  if (d.expires && now > d.expires) { aprops_().deleteProperty(k); return null; }
  if (!d.lastSeen || now - d.lastSeen > 6 * 3600000) {   // don't write on every call
    d.lastSeen = now; d.expires = now + DEVICE_DAYS * 86400000;
    aprops_().setProperty(k, JSON.stringify(d));
  }
  d.key = k;
  return d;
}
function newDevice_(name, how) {
  var token = randomCode_(64), now = Date.now();
  aprops_().setProperty(devKey_(token), JSON.stringify({ name: String(name || 'Phone').slice(0, 40), how: how, created: now, lastSeen: now, expires: now + DEVICE_DAYS * 86400000 }));
  return token;
}

/** The gate. cred = 'D:<device token>'. Returns a label for who is using the app, or throws. */
function deviceAuth_(cred) {
  var c = String(cred || '');
  if (c.indexOf('D:') === 0) {
    var d = checkDevice_(c.slice(2));
    if (d) return d.name;
  }
  throw new Error(aprops_().getProperty('PIN_HASH') ? 'DEVICE: Enter your PIN.' : 'DEVICE: This phone isn\'t set up yet. Ask Jason for a setup link.');
}

// ---------------- called by the app WITHOUT a token (the only two) ----------------

/** Redeems a one-time setup link. Returns the device token for this browser. */
function redeemSetup(code, deviceName) {
  if (!/^[a-f0-9]{32}$/.test(String(code || ''))) return { error: 'That setup link isn\'t valid.' };
  var lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    var k = 'SETUP_' + hash_('setup:' + code), raw = aprops_().getProperty(k);
    if (!raw) return { error: 'That setup link was already used or has expired. Ask for a new one.' };
    var s = JSON.parse(raw);
    aprops_().deleteProperty(k);                       // single use
    if (Date.now() > s.expires) return { error: 'That setup link has expired (24 hours). Ask for a new one.' };
    var name = s.name || deviceName || 'Phone';
    return { ok: true, token: newDevice_(name, 'setup link'), name: name, appUrl: appUrl_() };
  } finally { lock.releaseLock(); }
}

/** PIN fallback: 5 tries, then locked 15 minutes. A correct PIN registers this browser as a device. */
function pinLogin(pin, deviceName) {
  var cache = CacheService.getScriptCache();
  if (cache.get('PIN_LOCK')) return { error: 'Too many wrong PINs. Try again in ' + PIN_LOCK_MIN + ' minutes.' };
  var h = aprops_().getProperty('PIN_HASH');
  if (!h) return { error: 'No PIN is set. Ask Jason for a setup link.' };
  if (!/^\d{6}$/.test(String(pin || '')) || hash_('pin:' + pin) !== h) {
    var n = Number(cache.get('PIN_FAILS') || 0) + 1;
    if (n >= PIN_TRIES) { cache.put('PIN_LOCK', '1', PIN_LOCK_MIN * 60); cache.remove('PIN_FAILS'); return { error: 'Too many wrong PINs. Locked for ' + PIN_LOCK_MIN + ' minutes.' }; }
    cache.put('PIN_FAILS', String(n), PIN_LOCK_MIN * 60);
    return { error: 'Wrong PIN. ' + (PIN_TRIES - n) + ' tr' + (PIN_TRIES - n === 1 ? 'y' : 'ies') + ' left.' };
  }
  cache.remove('PIN_FAILS');
  var name = String(deviceName || 'Phone').slice(0, 30) + ' (PIN)';
  return { ok: true, token: newDevice_(name, 'PIN'), name: name, appUrl: appUrl_() };
}

// ---------------- Settings > Devices (token required) ----------------

function listDevices_(currentKey) {
  var all = aprops_().getProperties(), out = [];
  Object.keys(all).forEach(function (k) {
    if (k.indexOf('DEV_') !== 0) return;
    try { var d = JSON.parse(all[k]); out.push({ id: k.slice(4, 16), name: d.name, how: d.how, created: new Date(d.created).toISOString(), lastSeen: new Date(d.lastSeen).toISOString(), current: k === currentKey }); } catch (e) {}
  });
  return out.sort(function (a, b) { return a.lastSeen < b.lastSeen ? 1 : -1; });
}
function myKey_(cred) { var d = checkDevice_(String(cred || '').slice(2)); return d ? d.key : ''; }

function listDevices(cred) {
  try { auth_(cred); } catch (e) { return { error: e.message }; }
  return { ok: true, devices: listDevices_(myKey_(cred)), pinSet: !!aprops_().getProperty('PIN_HASH') };
}
function removeDevice(cred, id) {
  try { auth_(cred); } catch (e) { return { error: e.message }; }
  if (!/^[a-f0-9]{12}$/.test(String(id || ''))) return { error: 'Unknown device.' };
  var all = aprops_().getProperties();
  Object.keys(all).forEach(function (k) { if (k.indexOf('DEV_' + id) === 0) aprops_().deleteProperty(k); });
  return { ok: true, devices: listDevices_(myKey_(cred)) };
}
/** "Add a device": a one-time setup link for a new phone (24 hours, single use). */
function newSetupLink(cred, name) {
  try { auth_(cred); } catch (e) { return { error: e.message }; }
  return makeSetupLink_(name);
}
function setPin(cred, pin) {
  try { auth_(cred); } catch (e) { return { error: e.message }; }
  if (!/^\d{6}$/.test(String(pin || ''))) return { error: 'The PIN must be exactly 6 digits.' };
  aprops_().setProperty('PIN_HASH', hash_('pin:' + pin));
  return { ok: true };
}

function appUrl_() {
  var u = aprops_().getProperty('APP_URL') || '';
  if (!u) { try { u = ScriptApp.getService().getUrl() || ''; } catch (e) {} }
  return u;
}
function makeSetupLink_(name) {
  var code = randomCode_(32), exp = Date.now() + SETUP_HOURS * 3600000;
  aprops_().setProperty('SETUP_' + hash_('setup:' + code), JSON.stringify({ name: String(name || 'Paul\'s phone').slice(0, 40), expires: exp }));
  // clean out expired setup codes
  var all = aprops_().getProperties();
  Object.keys(all).forEach(function (k) { if (k.indexOf('SETUP_') === 0) { try { if (JSON.parse(all[k]).expires < Date.now()) aprops_().deleteProperty(k); } catch (e) {} } });
  var base = appUrl_();
  return { ok: true, url: (base || '<web app URL>') + '?setup=' + code, expires: new Date(exp).toISOString(), name: name || 'Paul\'s phone' };
}

// ---------------- run these from the Apps Script editor ----------------

/** Makes a setup link for Paul's phone and prints it in the Execution log. Text or show it to Paul. */
function makeSetupLinkForPaul() {
  editorOnly_();
  var r = makeSetupLink_('Paul\'s phone');
  Logger.log('Setup link (works once, for 24 hours): ' + r.url);
  if (r.url.indexOf('<') === 0) Logger.log('Deploy the web app first, or set Script property APP_URL to the /exec URL.');
}
/**
 * Sets the 6-digit PIN without putting it in code: add Script property NEW_PIN = 123456, run this,
 * and it stores only a hash and deletes NEW_PIN. (Paul can also change it in Settings > Devices.)
 */
function applyPinFromProperty() {
  editorOnly_();
  var pin = aprops_().getProperty('NEW_PIN');
  aprops_().deleteProperty('NEW_PIN');
  if (!/^\d{6}$/.test(String(pin || ''))) throw new Error('Add Script property NEW_PIN with exactly 6 digits first.');
  aprops_().setProperty('PIN_HASH', hash_('pin:' + pin));
  Logger.log('PIN set (stored hashed). NEW_PIN was deleted.');
}
/** Emergency: signs out every device (e.g. a lost phone and you don't know which). */
function removeAllDevices() {
  editorOnly_();
  var all = aprops_().getProperties(), n = 0;
  Object.keys(all).forEach(function (k) { if (k.indexOf('DEV_') === 0) { aprops_().deleteProperty(k); n++; } });
  Logger.log('Removed ' + n + ' devices. Make a new setup link with makeSetupLinkForPaul.');
}
