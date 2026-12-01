
// ---------------- Added Dec 1: article edits + Paula page (app.aigl.dev/grd-paula) ----------------

/** App: Paul edited an article and tapped Looks good. Saves his wording, then marks it Approved (emails Jason). */
function saveArticle(cred, id, text) {
  auth_(cred);
  text = String(text || '').trim().slice(0, 50000);
  var sh = sh_(TABS.approvals);
  if (!sh) return { error: 'The Approvals tab is missing.' };
  var v = sh.getDataRange().getValues(), h = v[0], ci = h.indexOf('ID'), ct = h.indexOf('Copy text'), changed = false;
  for (var i = 1; i < v.length; i++) {
    if (String(v[i][ci]) !== String(id)) continue;
    if (text && ct > -1 && String(v[i][ct]).trim() !== text) { sh.getRange(i + 1, ct + 1).setValue(text); changed = true; }
    break;
  }
  return decideApproval(cred, { id: id, decision: 'Approved', notes: changed ? 'Paul edited the wording in the Command Center.' : '' });
}

/** Paula's page posts here (it runs as its own page so the phone allows the microphone). Same device token as the app. */
function doPost(e) {
  var out = function (o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); };
  try {
    var b = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var cred = 'D:' + String(b.t || '');
    if (b.action === 'calAdd') return out(pcAdd(cred, b.o || {}));
    if (b.action === 'upcoming') return out({ events: pcUpcoming(cred) });
    if (b.action === 'note') return out(saveRequest(cred, { transcript: String(b.text || '').slice(0, 5000) }));
    if (b.action === 'ping') { auth_(cred); return out({ ok: true }); }
    return out({ error: 'Unknown action.' });
  } catch (err) {
    return out({ error: err.message });
  }
}
