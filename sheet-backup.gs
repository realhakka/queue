/** @OnlyCurrentDoc  This script may only touch the Sheet it lives in. */
// Real Hakka queue: copies yesterday's guests into this Sheet every morning.
// Paste into Extensions > Apps Script, save, reload the Sheet, then use the menu "Queue backup > Set up".
const SERVER = 'https://queue.nrmfb.workers.dev/api/backup';
const KEEP_DAYS = 14;          // rows older than this are deleted
const TAB = 'Guests';
const HEAD = ['Date', 'Arrived', 'Name', 'Phone number', 'Pax', 'Table'];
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
    const res = UrlFetchApp.fetch(SERVER, { method: 'post', contentType: 'application/json', payload: '{}', headers: { Authorization: 'Bearer ' + key }, muteHttpExceptions: true });
    if (res.getResponseCode() === 401) throw new Error('The key is not valid. Create a new one on the staff page and set up again.');
    if (res.getResponseCode() !== 200) throw new Error('The queue server did not answer (' + res.getResponseCode() + '). It will try again tomorrow.');
    const last = props.getProperty('LAST') || '', days = JSON.parse(res.getContentText()).days.filter((d) => d.date > last);
    const rows = [].concat(...days.map((d) => d.rows.slice().sort((x, y) => x.arrived - y.arrived).map((r) => [
      d.date, Utilities.formatDate(new Date(r.arrived), ZONE, 'HH:mm'), text(r.name), phone(r.phone), String(r.pax), text(r.tables.join(' + ')),
    ])));
    const sheet = tab();
    if (rows.length) sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, HEAD.length).setNumberFormat('@').setValues(rows);
    SpreadsheetApp.flush();
    if (days.length) props.setProperty('LAST', days[days.length - 1].date);
    tidy(sheet);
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
  }
  return s;
}

function tidy(sheet) {
  const cut = Utilities.formatDate(new Date(Date.now() - KEEP_DAYS * 864e5), ZONE, 'yyyy-MM-dd'), n = sheet.getLastRow() - 1;
  if (n < 1) return;
  const dates = sheet.getRange(2, 1, n, 1).getDisplayValues();
  for (let i = n - 1; i >= 0; i--) if (/^\d{4}-\d\d-\d\d$/.test(dates[i][0]) && dates[i][0] < cut) sheet.deleteRow(i + 2);
}
