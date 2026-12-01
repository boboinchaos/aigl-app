/**
 * GRD Owner App - Messages (Google Chat inside the app) and Chat alerts. Built by Skin, the AIGL app agent.
 *
 * Shared with the AIGL Command Center (see 05-Website/AIGL-Command-Center/Google-Chat-Setup.md):
 *  - one Chat space per client: "GRD Leads & Updates" (Paul + Jason)
 *  - Script property CHAT_WEBHOOK_URL: the space's incoming webhook ("GRD alerts"). Never in code.
 *  - Script property CHAT_SPACE: the space ID, "spaces/AAAA..." (or paste the whole chat.google.com link).
 *  - postChatAlert_(title, subtitle, rows, button): same card format as Chat-alert-snippet.gs.
 *  - Fallback "Sheet thread": a Messages tab (Time | From | Text | Kind | Title) when there's no Chat space.
 *
 * Reading and sending use the Google Chat API as the signed-in user (the app runs as Paul), through the
 * Advanced Chat service (identifier "Chat", v1). The phone buzz comes from the Google Chat mobile app.
 */

var CHAT_PAGE = 50;

function chatSpace_() {
  var raw = String(PropertiesService.getScriptProperties().getProperty('CHAT_SPACE') || '').trim();
  if (!raw) return '';
  var m = raw.match(/spaces\/([\w-]+)/) || raw.match(/\/room\/([\w-]+)/) || raw.match(/^([\w-]+)$/);
  return m ? 'spaces/' + m[1] : '';
}
function chatReady_() { return !!chatSpace_() && typeof Chat !== 'undefined'; }

/** The signed-in user's Chat member name (users/123...). Cached after the first lookup. */
function chatMe_() {
  var p = PropertiesService.getScriptProperties(), me = p.getProperty('CHAT_ME');
  if (me) return me;
  try {
    var mem = Chat.Spaces.Members.get(chatSpace_() + '/members/' + Session.getEffectiveUser().getEmail());
    me = mem && mem.member && mem.member.name;
    if (me) p.setProperty('CHAT_ME', me);
  } catch (e) {}
  return me || '';
}

/** Turns a Chat API message into what the app draws. Webhook cards keep their title, rows and button. */
function chatMsg_(m, me) {
  var card = null, c = (m.cardsV2 && m.cardsV2[0] && m.cardsV2[0].card) || null;
  if (c) {
    var rows = [], btn = null, btns = [];
    (c.sections || []).forEach(function (s) {
      (s.widgets || []).forEach(function (w) {
        if (w.decoratedText) rows.push([w.decoratedText.topLabel || '', w.decoratedText.text || '']);
        else if (w.textParagraph) rows.push(['', w.textParagraph.text || '']);
        else if (w.buttonList && w.buttonList.buttons) {
          w.buttonList.buttons.forEach(function (b) { if (b.onClick && b.onClick.openLink) btns.push({ text: b.text || 'Open', url: b.onClick.openLink.url }); });
          btn = btns[0] || null;
        }
      });
    });
    card = { title: (c.header && c.header.title) || '', subtitle: (c.header && c.header.subtitle) || '', rows: rows, button: btn, buttons: btns };
  }
  var s = m.sender || {}, bot = s.type === 'BOT';
  return {
    id: m.name, time: m.createTime, text: card ? '' : (m.text || m.formattedText || ''), card: card,
    mine: !!me && s.name === me, kind: bot ? 'alert' : 'message',
    from: bot ? (s.displayName || 'GRD alerts') : (s.name === me ? 'You' : (s.displayName || 'Jason (AIGL)'))
  };
}

/** Latest messages, oldest first. Called on open and every ~25 s while the Messages screen is open. */
function chatList(pin) {
  try { auth_(pin); } catch (e) { return { error: e.message }; }
  if (!chatSpace_()) return { ok: true, mode: 'sheet', messages: sheetThread_() };
  if (typeof Chat === 'undefined') return { ok: true, mode: 'off', error: 'The Google Chat service isn\'t turned on in this script yet (see the deploy guide).', messages: sheetThread_() };
  try {
    var me = chatMe_();
    var res = Chat.Spaces.Messages.list(chatSpace_(), { pageSize: CHAT_PAGE, orderBy: 'createTime desc' });
    var msgs = (res.messages || []).map(function (m) { return chatMsg_(m, me); }).reverse();
    return { ok: true, mode: 'chat', messages: msgs };
  } catch (e) {
    return { ok: true, mode: 'off', error: 'Google Chat: ' + String(e.message).slice(0, 200), messages: sheetThread_() };
  }
}

/** Paul sends a message (as himself) into the space, or into the Sheet thread when there's no space. */
function chatSend(pin, text) {
  var user;
  try { user = auth_(pin); } catch (e) { return { error: e.message }; }
  text = String(text || '').trim().slice(0, 4000);
  if (!text) return { error: 'Type a message first.' };
  if (!chatReady_()) {
    appendThread_('Paul', text, 'Message', '');
    return chatList(pin);
  }
  try {
    var m = Chat.Spaces.Messages.create({ text: text }, chatSpace_());
    if (m && m.sender && m.sender.name) PropertiesService.getScriptProperties().setProperty('CHAT_ME', m.sender.name);
    return chatList(pin);
  } catch (e) {
    return { error: 'Not sent: ' + String(e.message).slice(0, 200) };
  }
}

// ---------------- Sheet thread fallback (Messages tab) ----------------
function threadSheet_() {
  var ss = bookFor_(TABS.messages), sh = ss.getSheetByName(TABS.messages);
  if (!sh) {
    sh = ss.insertSheet(TABS.messages);
    sh.getRange(1, 1, 1, 5).setValues([['Time', 'From', 'Text', 'Kind', 'Title']]).setFontWeight('bold').setBackground('#0E0E10').setFontColor('#FFFFFF');
    sh.setFrozenRows(1);
  }
  return sh;
}
function appendThread_(from, text, kind, title) {
  threadSheet_();
  appendByHeader_(TABS.messages, { 'Time': new Date(), 'From': from, 'Text': text, 'Kind': kind || 'Message', 'Title': title || '' });
}
function sheetThread_() {
  if (!sh_(TABS.messages)) return [];
  return rows_(TABS.messages).slice(-CHAT_PAGE).map(function (r, i) {
    var alert = String(r['Kind']).toLowerCase() === 'alert';
    var from = String(r['From'] || '');
    return {
      id: 'row' + i, time: r['Time'], text: alert ? '' : r['Text'], mine: /^paul/i.test(from), kind: alert ? 'alert' : 'message', from: /^paul/i.test(from) ? 'You' : from,
      card: alert ? { title: r['Title'] || 'Alert', subtitle: '', rows: [['', r['Text']]], button: null } : null
    };
  });
}

// ---------------- Alerts (same as Chat-alert-snippet.gs) ----------------
/**
 * Posts a formatted card into the GRD Chat space through the incoming webhook (CHAT_WEBHOOK_URL).
 * With no webhook, the alert goes to the Sheet thread instead. Never throws: alerts must not break the app.
 * Kinds used by AIGL: New lead, Estimate booked, Auto-confirmed, Ask progress, Approval decision.
 * button: one {text, url} or a list of them (nulls are skipped). Use appLink_(view, id) to deep-link into the app.
 * PRIVACY: the space includes AIGL. Never put a customer's name, phone, email or street address in an alert.
 */
function postChatAlert_(title, subtitle, rows, button) {
  try {
    var url = PropertiesService.getScriptProperties().getProperty('CHAT_WEBHOOK_URL');
    if (!url) {
      appendThread_('GRD alerts', [subtitle].concat((rows || []).map(function (r) { return r[0] + ': ' + r[1]; })).filter(String).join('\n'), 'Alert', title);
      return false;
    }
    var widgets = (rows || []).map(function (r) {
      return { decoratedText: { topLabel: String(r[0]), text: String(r[1] == null ? '' : r[1]), wrapText: true } };
    });
    var btns = (Array.isArray(button) ? button : [button]).filter(function (b) { return b && b.url; });
    if (btns.length) widgets.push({ buttonList: { buttons: btns.map(function (b) { return { text: b.text || 'Open', onClick: { openLink: { url: b.url } } }; }) } });
    var body = {
      text: title + (subtitle ? ': ' + subtitle : ''),
      cardsV2: [{ cardId: 'aigl-' + Date.now(), card: { header: { title: title, subtitle: subtitle || '' }, sections: [{ widgets: widgets }] } }]
    };
    var res = UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json; charset=UTF-8', payload: JSON.stringify(body), muteHttpExceptions: true });
    if (res.getResponseCode() >= 300) console.warn('Chat alert failed ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 300));
    return res.getResponseCode() < 300;
  } catch (e) { console.warn('Chat alert error: ' + e.message); return false; }
}

/** Run once from the editor after setting CHAT_SPACE / CHAT_WEBHOOK_URL: posts a test card and lists the last messages. */
function testChat() {
  editorOnly_();
  Logger.log('Space: ' + (chatSpace_() || '(none: Sheet thread mode)'));
  Logger.log('Webhook test: ' + postChatAlert_('Test from the GRD Owner App', 'If you can read this, alerts work', [['Sent by', currentUser_()]]));
  if (chatReady_()) {
    var r = Chat.Spaces.Messages.list(chatSpace_(), { pageSize: 5, orderBy: 'createTime desc' });
    Logger.log('Read ' + ((r.messages || []).length) + ' messages. Me = ' + chatMe_());
  }
}
