/**
 * WE-Forces — نسخة Google Sheets + Apps Script
 *
 * الشيت هو قاعدة البيانات، وهذه الدالة هي الخادم:
 *   doGet          يعرض الواجهة (Index.html)
 *   saveAttempt    يحفظ كل محاولة في «المحاولات» ويحدّث «الطلاب»
 *   saveHelp       يحفظ طلب المساعدة في «طلبات المساعدة»
 *   getData        يعيد آخر المحاولات وطلبات المساعدة والطلاب لصفحة السجل
 *   doPost         واجهة JSON لنسخة GitHub Pages (نفس الدوال أعلاه)
 *   setup          ينشئ التبويبات والعناوين إن لم تكن موجودة (يعمل تلقائيًا)
 *
 * لا تُخزَّن بيانات طلاب حقيقية في النسخة التجريبية.
 */

var SHEET_ATTEMPTS = 'المحاولات';
var SHEET_HELP = 'طلبات المساعدة';
var SHEET_STUDENTS = 'الطلاب';
var SHEET_TASKS = 'المهام';

var HEADERS = {};
HEADERS[SHEET_ATTEMPTS] = ['التاريخ والوقت', 'الطالب', 'المسار', 'العنصر', 'نجح', 'الإجمالي', 'المدة (ثانية)', 'مقتطف الكود'];
HEADERS[SHEET_HELP] = ['التاريخ والوقت', 'الطالب', 'المسار', 'العنصر', 'ملاحظة'];
HEADERS[SHEET_STUDENTS] = ['الطالب', 'أول ظهور', 'آخر ظهور', 'عدد المحاولات', 'أفضل نتيجة'];
HEADERS[SHEET_TASKS] = ['المسار', 'الرقم', 'العنوان', 'الدقائق', 'عدد الاختبارات', 'مفعّل'];

/** يستدعى بدون معامل: يعرض الواجهة. وبمعامل action: يعيد JSON لواجهة مستضافة خارج Apps Script. */
function doGet(e) {
  var action = e && e.parameter ? e.parameter.action : '';
  if (action) {
    var payload = {};
    try {
      payload = JSON.parse((e.parameter.payload) || '{}');
    } catch (err) {
      payload = {};
    }
    payload.key = e.parameter.key || payload.key;
    return json_(route_(action, payload));
  }
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('WE-Forces — محكّم التحديات')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/**
 * واجهة JSON لنسخة GitHub Pages.
 * تُنادى بـ POST، والجسم: {"action":"saveAttempt","payload":{...}}
 * نوع المحتوى text/plain حتى لا يطلب المتصفح موافقة CORS مسبقة.
 */
function doPost(e) {
  var body = {};
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    body = {};
  }
  var action = body.action || (e && e.parameter ? e.parameter.action : '');
  var payload = body.payload || {};
  try {
    return json_(route_(action, payload));
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/** مفتاح المعلم: خصائص المشروع ← TEACHER_KEY. إن لم يوجد، يبقى السجل مفتوحًا كما هو الآن. */
function teacherKey_() {
  try {
    return PropertiesService.getScriptProperties().getProperty('TEACHER_KEY') || '';
  } catch (err) {
    return '';
  }
}

function route_(action, payload) {
  payload = payload || {};
  if (action === 'saveAttempt') return saveAttempt(payload);
  if (action === 'saveHelp') return saveHelp(payload);
  if (action === 'getData') return getData(payload);
  return { ok: false, error: 'unknown action' };
}

/** يعيد التبويب، وينشئه مع العناوين إن لم يوجد. */
function sheet_(name) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    var headers = HEADERS[name] || [];
    if (headers.length) {
      var head = sh.getRange(1, 1, 1, headers.length);
      head.setValues([headers]);
      head.setFontWeight('bold').setBackground('#1B1F3B').setFontColor('#FFFFFF');
      head.setHorizontalAlignment('center').setVerticalAlignment('middle');
      sh.setFrozenRows(1);
    }
  }
  try { sh.setRightToLeft(true); } catch (e) { /* بعض النسخ لا تدعم الخاصية */ }
  return sh;
}

function setup() {
  sheet_(SHEET_ATTEMPTS);
  sheet_(SHEET_HELP);
  sheet_(SHEET_STUDENTS);
  sheet_(SHEET_TASKS);
}

function nowStamp_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
}

function clean_(value, max) {
  return String(value === undefined || value === null ? '' : value).substring(0, max || 120);
}

/** يحفظ محاولة واحدة ويعيد رقم الصف. */
function saveAttempt(data) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    var student = clean_(data.student, 80) || 'بدون اسم';
    var path = clean_(data.path, 40);
    var item = clean_(data.item, 120);
    var passed = Number(data.passed) || 0;
    var total = Number(data.total) || 0;
    var seconds = Number(data.seconds) || 0;
    var stamp = nowStamp_();

    var sh = sheet_(SHEET_ATTEMPTS);
    sh.appendRow([stamp, student, path, item, passed, total, seconds, clean_(data.code, 300)]);
    touchStudent_(student, stamp, passed, total);
    return { ok: true, stamp: stamp, row: sh.getLastRow() };
  } catch (err) {
    return { ok: false, error: String(err) };
  } finally {
    try { lock.releaseLock(); } catch (e) {}
  }
}

/** يحفظ طلب مساعدة. */
function saveHelp(data) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    var sh = sheet_(SHEET_HELP);
    sh.appendRow([
      nowStamp_(),
      clean_(data.student, 80) || 'بدون اسم',
      clean_(data.path, 40),
      clean_(data.item, 120),
      clean_(data.note, 200),
    ]);
    return { ok: true, row: sh.getLastRow() };
  } catch (err) {
    return { ok: false, error: String(err) };
  } finally {
    try { lock.releaseLock(); } catch (e) {}
  }
}

/** يحدّث صف الطالب في تبويب «الطلاب». */
function touchStudent_(student, stamp, passed, total) {
  var sh = sheet_(SHEET_STUDENTS);
  var last = sh.getLastRow();
  var score = total > 0 ? passed + '/' + total : '—';
  if (last >= 2) {
    var names = sh.getRange(2, 1, last - 1, 1).getValues();
    for (var i = 0; i < names.length; i++) {
      if (String(names[i][0]).trim() === student) {
        var row = i + 2;
        var count = Number(sh.getRange(row, 4).getValue()) || 0;
        var best = String(sh.getRange(row, 5).getValue() || '');
        var bestValue = best.indexOf('/') > -1 ? Number(best.split('/')[0]) : -1;
        var newValue = total > 0 ? passed : -1;
        sh.getRange(row, 3).setValue(stamp);
        sh.getRange(row, 4).setValue(count + 1);
        if (newValue > bestValue) sh.getRange(row, 5).setValue(score);
        return;
      }
    }
  }
  sh.appendRow([student, stamp, stamp, 1, score]);
}

/** يقرأ صفوف تبويب: أقدم أولًا، مع تحويل التواريخ إلى نص. */
function rows_(name, limit) {
  var sh = sheet_(name);
  var last = sh.getLastRow();
  if (last < 2) return [];
  var width = Math.max(sh.getLastColumn(), 1);
  var values = sh.getRange(2, 1, last - 1, width).getValues();
  var tz = Session.getScriptTimeZone();
  var rows = values.map(function (row) {
    return row.map(function (cell) {
      return cell instanceof Date ? Utilities.formatDate(cell, tz, 'yyyy-MM-dd HH:mm:ss') : cell;
    });
  });
  return rows.slice(Math.max(0, rows.length - (limit || 300)));
}

/** كل ما تحتاجه صفحة السجل. لا يعيد شيئًا إن لم يحمل المفتاح الصحيح. */
function getData(payload) {
  var key = teacherKey_();
  if (key && String((payload && payload.key) || '') !== key) {
    return { ok: false, error: 'auth' };
  }
  setup();
  return {
    attempts: rows_(SHEET_ATTEMPTS, 300).reverse(),
    help: rows_(SHEET_HELP, 100).reverse(),
    students: rows_(SHEET_STUDENTS, 300),
    stamp: nowStamp_(),
  };
}
