/**
 * PaulCalendar.gs - GRD Command Center: Paul adds jobs, estimates and personal blocks to his calendar
 * from the app, and sees what's coming up. Everything goes on the SAME Google Calendar Paula checks
 * before she books (schCal_ in Booking.gs), so anything Paul adds here blocks that time for Paula.
 * Built by AIGL (Dec 1 2026). No secrets in this file.
 */

var PC_TYPES = {
  'Estimate visit': { color: 'GREEN', min: 60 },
  'Job / work day': { color: 'BLUE', min: 480 },
  'Personal / blocked': { color: 'GRAY', min: 120 },
  'Other': { color: 'YELLOW', min: 60 }
};

/** Settings tab: lead sources (A) and statuses (B) for the Leads screen dropdowns. Safe to run again. */
function pcSetupSettings() {
  var ss = ss_(), sh = ss.getSheetByName('Settings');
  if (!sh) sh = ss.insertSheet('Settings');
  if (sh.getLastRow() < 2) {
    var src = ['Website form', 'Website chat', 'Phone-Paula', 'Phone (Paul)', 'Referral', 'Facebook', 'Google', 'Repeat customer', 'Other'];
    var st = ['New', 'Called back', 'Estimate scheduled', 'Estimate sent', 'Won', 'Lost', 'Not a fit'];
    var n = Math.max(src.length, st.length), rows = [['Lead sources', 'Lead statuses']];
    for (var i = 0; i < n; i++) rows.push([src[i] || '', st[i] || '']);
    sh.getRange(1, 1, rows.length, 2).setValues(rows);
    sh.getRange(1, 1, 1, 2).setFontWeight('bold').setBackground('#0F2A44').setFontColor('#ffffff');
  }
  if (!ss.getSheetByName(SCH_TAB_APPTS)) {
    var ap = ss.insertSheet(SCH_TAB_APPTS);
    ap.getRange(1, 1, 1, SCH_APPT_HEADERS.length).setValues([SCH_APPT_HEADERS]).setFontWeight('bold').setBackground('#0F2A44').setFontColor('#ffffff');
    ap.setFrozenRows(1);
  }
  Logger.log('Settings and Appointments tabs ready.');
}

/** App: next 14 days on Paul's calendar (Paula's bookings + anything Paul or Google Calendar added). */
function pcUpcoming(cred) {
  auth_(cred);
  var now = new Date(), end = new Date(now.getTime() + 14 * 86400000);
  var evs = schCal_().getEvents(new Date(now.getTime() - 3 * 3600000), end);
  return evs.slice(0, 40).map(function (ev) {
    var all = ev.isAllDayEvent();
    var s = all ? ev.getAllDayStartDate() : ev.getStartTime(), e = all ? ev.getAllDayEndDate() : ev.getEndTime();
    return {
      id: ev.getId(), title: ev.getTitle(), allDay: all, start: s.toISOString(), end: e.toISOString(),
      when: all ? Utilities.formatDate(s, TZ, 'EEE MMM d') + ' (all day)'
        : Utilities.formatDate(s, TZ, 'EEE MMM d, h:mm a') + ' - ' + Utilities.formatDate(e, TZ, 'h:mm a'),
      where: ev.getLocation() || '', mine: ev.getTag('grdApp') === '1'
    };
  });
}

/**
 * App: add something to Paul's calendar.
 * o = { type, title, name, phone, place, date:'yyyy-MM-dd', time:'HH:mm', minutes, notes, force }
 * Returns { ok, when } or { conflict: [titles] } when it overlaps something and force isn't set.
 */
function pcAdd(cred, o) {
  var user = auth_(cred);
  o = o || {};
  var type = PC_TYPES[o.type] ? o.type : 'Other', cfg = PC_TYPES[type];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(o.date || ''))) throw new Error('Pick a date.');
  if (!/^\d{2}:\d{2}$/.test(String(o.time || ''))) throw new Error('Pick a start time.');
  var mins = Math.max(15, Math.min(24 * 60, Number(o.minutes) || cfg.min));
  var start = Utilities.parseDate(o.date + ' ' + o.time, TZ, 'yyyy-MM-dd HH:mm');
  var end = new Date(start.getTime() + mins * 60000);
  if (end.getTime() < Date.now() - 3600000) throw new Error('That time has already passed.');

  var clip = function (v, n) { return String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n); };
  var name = clip(o.name, 80), phone = clip(o.phone, 30), place = clip(o.place, 120), notes = clip(o.notes, 800);
  var title = clip(o.title, 80) || (type === 'Estimate visit' ? 'Estimate' : type === 'Job / work day' ? 'Job' : type);
  if (name && title.indexOf(name) < 0) title += ' - ' + name;

  if (!o.force) {
    var clash = schBusy_(start, end).length ? schCal_().getEvents(start, end).filter(function (ev) { return !ev.isAllDayEvent() || /\b(off|out|vacation|closed|busy|holiday)\b/i.test(ev.getTitle()); })
      .map(function (ev) { return ev.getTitle(); }) : [];
    if (clash.length) return { conflict: clash.slice(0, 3) };
  }

  var desc = [type, name ? 'Customer: ' + name : '', phone ? 'Phone: ' + phone : '', place ? 'Where: ' + place : '',
    notes ? 'Notes: ' + notes : '', 'Added by Paul in the GRD Command Center.'].filter(String).join('\n');
  var ev = schCal_().createEvent(title, start, end, { description: desc, location: place });
  try { ev.setColor(CalendarApp.EventColor[cfg.color]); } catch (e) {}
  try { ev.setTag('grdApp', '1'); ev.removeAllReminders(); ev.addPopupReminder(60); if (type !== 'Personal / blocked') ev.addPopupReminder(24 * 60); } catch (e) {}

  // Estimate visits also go on the Appointments tab so they show in "Estimate appointments" like Paula's.
  if (type === 'Estimate visit') {
    try {
      var parts = name.split(' ');
      schAppendAppt_({ 'Appt ID': 'P-' + stamp_(), 'Created': new Date(), 'Status': 'Confirmed', 'Channel': 'Paul (app)',
        'First name': parts.shift() || '', 'Last name': parts.join(' '), 'Phone': phone, 'Address / town': place,
        'Job type': clip(o.title, 80) || 'Estimate', 'Notes from Paula': notes, 'Start': start, 'End': end,
        'Slot label': Utilities.formatDate(start, TZ, 'EEE MMM d, h:mm a'), 'Event ID': ev.getId(), 'Updated': new Date(),
        'Log': Utilities.formatDate(new Date(), TZ, 'M/d h:mm a') + ' added by ' + user + ' in the app' });
    } catch (e) { Logger.log('Appointments tab: ' + e.message); }
  }
  return { ok: true, when: Utilities.formatDate(start, TZ, 'EEE MMM d, h:mm a') };
}

/** App: remove something Paul added from the app (only events the app created). */
function pcRemove(cred, id) {
  auth_(cred);
  var ev = schCal_().getEventById(String(id || ''));
  if (!ev) return { ok: true };
  if (ev.getTag('grdApp') !== '1') throw new Error('That one wasn\'t added from the app. Change it in Google Calendar.');
  ev.deleteEvent();
  return { ok: true };
}
