/** @OnlyCurrentDoc  This script may only touch the Sheet it lives in. */
// Real Hakka queue: copies yesterday's guests into this Sheet every morning.
// This script only ever adds rows and never deletes any; only the app erases guests, after 14 days.
// Paste into Extensions > Apps Script, save, reload the Sheet, then use the menu "Queue backup > Set up".
const SERVER = 'https://queue.nrmfb.workers.dev/api/backup';
const TAB = 'Guests';
const HEAD = ['Date', 'Arrived', 'Name', 'Phone number', 'Pax', 'Table', 'Status'];
const STATUS = { arrived: 'Arrived', cancelled: 'Cancelled', noshow: 'No-show' };
const ZONE = 'Asia/Jakarta';

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Queue backup').addItem('Set up', 'setUp').addItem('Back up now', 'backUpNow').addToUi();
}

function setUp() {
  const ui = SpreadsheetApp.getUi();
  const a = ui.prompt('Queue backup', 'Paste the key from the staff page (Settings > Google Sheet backup):', ui.ButtonSet.OK_CANCEL);
  if (a.getSelectedButton() !== ui.Button.OK) return;
  const props = PropertiesService.getScriptProperties(), old = props.getProperty('KEY');
  props.setProperty('KEY', a.getResponseText().trim());
  let n;
  try { n = backUp(); } catch (e) {
    if (old) props.setProperty('KEY', old); else props.deleteProperty('KEY');
    return ui.alert(e.message);
  }
  ScriptApp.getProjectTriggers().forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('backUp').timeBased().everyDays(1).atHour(5).inTimezone(ZONE).create();
  ui.alert('Done. ' + n + ' guests copied. From now on this runs every morning between 05:00 and 06:00.');
}

function backUpNow() { SpreadsheetApp.getUi().alert(backUp() + ' new guests copied.'); }

function backUp() {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const props = PropertiesService.getScriptProperties(), key = props.getProperty('KEY');
    if (!key) throw new Error('Use the menu "Queue backup > Set up" first.');
    const res = UrlFetchApp.fetch(SERVER, { method: 'post', contentType: 'application/json', payload: '{"status":true}', headers: { Authorization: 'Bearer ' + key }, muteHttpExceptions: true });
    if (res.getResponseCode() === 401) throw new Error('The key is not valid. Create a new one on the staff page and set up again.');
    if (res.getResponseCode() !== 200) throw new Error('The queue server did not answer (' + res.getResponseCode() + '). It will try again tomorrow.');
    const last = props.getProperty('LAST') || '', days = JSON.parse(res.getContentText()).days.filter((d) => d.date > last);
    const rows = [].concat(...days.map((d) => d.rows.slice().sort((x, y) => (x.time || x.arrived) - (y.time || y.arrived)).map((r) => [
      d.date, r.arrived ? Utilities.formatDate(new Date(r.arrived), ZONE, 'HH:mm') : '', text(r.name), phone(r.phone), String(r.pax), text(r.tables.join(' + ')), STATUS[r.status] || 'Arrived',
    ])));
    const sheet = tab();
    if (rows.length) sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, HEAD.length).setNumberFormat('@').setValues(rows);
    SpreadsheetApp.flush();
    if (days.length) props.setProperty('LAST', days[days.length - 1].date);
    return rows.length;
  } finally { lock.releaseLock(); }
}

const text = (v) => String(v).replace(/^[=+\-@']/, "'$&");          // never let a name become a formula
const phone = (p) => (!p ? '' : p.startsWith('62') ? '0' + p.slice(2) : "'+" + p);

function tab() {
  const book = SpreadsheetApp.getActive();
  let s = book.getSheetByName(TAB);
  if (!s) {
    s = book.insertSheet(TAB, 0);
    s.getRange(1, 1, 1, HEAD.length).setValues([HEAD]).setFontWeight('bold');
    s.setFrozenRows(1); s.setColumnWidth(3, 180); s.setColumnWidth(4, 150);
  } else if (s.getRange(1, 7, 1, 1).getDisplayValues()[0][0] !== 'Status') {   // a Sheet from before the Status column: only arrived guests were copied then
    if (s.getRange(1, 7, 1, 1).getDisplayValues()[0][0]) s.insertColumnAfter(6);
    const n = s.getLastRow();
    s.getRange(1, 7, n, 1).setValues(Array.from({ length: n }, (_, i) => [i ? 'Arrived' : 'Status']));
    s.getRange(1, 7, 1, 1).setFontWeight('bold');
  }
  return s;
}
