/**
 * WE-Forces — نسخة Google Sheets + Apps Script
 *
 * الشيت هو قاعدة البيانات، وهذه الدالة هي الخادم:
 *   doGet          يعرض الواجهة (Index.html)
 *   saveAttempt    يحفظ كل محاولة في «المحاولات» ويحدّث «الطلاب»
 *   saveHelp       يحفظ طلب المساعدة في «طلبات المساعدة»
 *   getData        يعيد آخر المحاولات وطلبات المساعدة والطلاب لصفحة السجل
 *   doPost         واجهة JSON لنسخة GitHub Pages (نفس الدوال أعلاه)
 *   الإعدادات      تبويب «الإعدادات»: رمز الفصل وسقوف الحفظ
 *   setup          ينشئ التبويبات والعناوين إن لم تكن موجودة (يعمل تلقائيًا)
 *
 * لا تُخزَّن بيانات طلاب حقيقية في النسخة التجريبية.
 */

var SHEET_ATTEMPTS = 'المحاولات';
var SHEET_HELP = 'طلبات المساعدة';
var SHEET_STUDENTS = 'الطلاب';
var SHEET_TASKS = 'المهام';
var SHEET_SETTINGS = 'الإعدادات';

var HEADERS = {};
HEADERS[SHEET_ATTEMPTS] = ['التاريخ والوقت', 'الطالب', 'المسار', 'العنصر', 'نجح', 'الإجمالي', 'المدة (ثانية)', 'مقتطف الكود', 'الحالة'];
HEADERS[SHEET_HELP] = ['التاريخ والوقت', 'الطالب', 'المسار', 'العنصر', 'ملاحظة'];
HEADERS[SHEET_STUDENTS] = ['الطالب', 'أول ظهور', 'آخر ظهور', 'عدد المحاولات', 'أفضل نتيجة'];
HEADERS[SHEET_TASKS] = ['المسار', 'الرقم', 'العنوان', 'الدقائق', 'عدد الاختبارات', 'مفعّل'];
HEADERS[SHEET_SETTINGS] = ['الإعداد', 'القيمة', 'الشرح'];

/** الإعدادات الافتراضية. تُنشأ في تبويب «الإعدادات» أول مرة، وتُعدَّل من الشيت مباشرة. */
var SETTINGS_DEFAULTS = [
  ['ClassCode', '', 'رمز الفصل. فارغ = الحفظ مفتوح كما هو. إن وُضع رمز، لا يُحفظ شيء إلا به.'],
  ['DeviceDailyCap', 600, 'أقصى عدد محاولات لكل جهاز في اليوم.'],
  ['DeviceHelpCap', 20, 'أقصى عدد طلبات مساعدة لكل جهاز في اليوم.'],
  ['GlobalDailyCap', 6000, 'السقف اليومي لكل الحفظ (محاولات + مساعدة) من كل الأجهزة.'],
  ['CppTasks', 3, 'عدد تحديات البرمجة المسموح بها.'],
  ['NetTasks', 2, 'عدد مهام الشبكات المسموح بها.']
];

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
  } else if ((HEADERS[name] || []).length) {
    /* عمود جديد يُضاف لورقة قديمة: نكتب عنوانه فقط إن كان رأس الجدول أقصر. */
    var full = HEADERS[name];
    var have = sh.getLastColumn();
    if (have < full.length) {
      var extra = sh.getRange(1, have + 1, 1, full.length - have);
      extra.setValues([full.slice(have)]);
      extra.setFontWeight('bold').setBackground('#1B1F3B').setFontColor('#FFFFFF');
      extra.setHorizontalAlignment('center').setVerticalAlignment('middle');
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
  sheet_(SHEET_SETTINGS);
  settings_();
}

function nowStamp_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
}

function clean_(value, max) {
  var text = String(value === undefined || value === null ? '' : value).substring(0, max || 120);
  /* نص يبدأ بـ = أو + أو - أو @ يقرؤه الشيت كمعادلة. نضع مسافة قبله فيبقى نصًا. */
  if (/^[=+\-@\t\r]/.test(text)) text = ' ' + text;
  return text;
}

/** الإعدادات من تبويب «الإعدادات»، مع القيم الافتراضية لأي صف ناقص. */
function settings_() {
  var out = {};
  SETTINGS_DEFAULTS.forEach(function (row) { out[row[0]] = row[1]; });
  var sh = sheet_(SHEET_SETTINGS);
  if (sh.getLastRow() < 2) {
    sh.getRange(2, 1, SETTINGS_DEFAULTS.length, 3).setValues(SETTINGS_DEFAULTS);
  }
  var last = sh.getLastRow();
  if (last >= 2) {
    sh.getRange(2, 1, last - 1, 2).getValues().forEach(function (row) {
      var key = String(row[0]).trim();
      if (key && Object.prototype.hasOwnProperty.call(out, key) && row[1] !== '' && row[1] !== null) out[key] = row[1];
    });
  }
  return out;
}

function intIn_(value, min, max) {
  var n = Number(value);
  if (!isFinite(n) || Math.floor(n) !== n || n < min || n > max) return null;
  return n;
}

/** اسم الطالب: 2 إلى 40 حرفًا، يبدأ بحرف أو رقم، حروف وأرقام ومسافة ونقطة وشرطة وشرطة سفلية فقط. */
function validName_(raw) {
  var name = String(raw === undefined || raw === null ? '' : raw).replace(/\s+/g, ' ').trim();
  if (name.length < 2 || name.length > 40) return '';
  if (!/^[\u0600-\u06FFA-Za-z0-9][\u0600-\u06FFA-Za-z0-9 ._\-]*$/.test(name)) return '';
  return name;
}

/** رمز الجهاز: 8 إلى 64 حرفًا من الحروف والأرقام والشرطة. */
function validDevice_(raw) {
  var id = String(raw === undefined || raw === null ? '' : raw);
  return /^[A-Za-z0-9\-]{8,64}$/.test(id) ? id : '';
}

/** عدّاد يومي في خصائص المشروع (يبقى بين الاستدعاءات). يستدعى داخل القفل فقط. */
function counterDay_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyyMMdd');
}

function counterGet_(props, key) {
  return Number(props.getProperty(key)) || 0;
}

/** يمسح عدّادات الأيام السابقة. */
function counterSweep_(props, day) {
  var keys = props.getKeys();
  for (var i = 0; i < keys.length; i++) {
    if (keys[i].indexOf('rl|') === 0 && keys[i].indexOf('rl|' + day + '|') !== 0) props.deleteProperty(keys[i]);
  }
}

/**
 * يفحص الرمز والسقوف. يعيد {ok:true,commit:fn} أو {ok:false,error}.
 * kind: 'attempt' أو 'help'. لا يزيد العدّاد إلا عند استدعاء commit بعد نجاح الحفظ.
 */
function gate_(data, kind) {
  var cfg = settings_();
  var props = PropertiesService.getScriptProperties();
  var day = counterDay_();
  var device = validDevice_(data.device);
  if (!device) return { ok: false, error: 'device' };

  var failKey = 'rl|' + day + '|f|' + device;
  var code = String(cfg.ClassCode === undefined || cfg.ClassCode === null ? '' : cfg.ClassCode).trim();
  if (code) {
    if (counterGet_(props, failKey) >= 30) return { ok: false, error: 'busy' };
    if (String(data.cls === undefined || data.cls === null ? '' : data.cls).trim() !== code) {
      props.setProperty(failKey, String(counterGet_(props, failKey) + 1));
      return { ok: false, error: 'class' };
    }
  }

  var gKey = 'rl|' + day + '|g';
  var dKey = 'rl|' + day + '|' + kind + '|' + device;
  var gCap = Number(cfg.GlobalDailyCap) || 6000;
  var dCap = Number(kind === 'help' ? cfg.DeviceHelpCap : cfg.DeviceDailyCap) || (kind === 'help' ? 20 : 600);
  if (counterGet_(props, gKey) >= gCap) return { ok: false, error: 'busy' };
  if (counterGet_(props, dKey) >= dCap) return { ok: false, error: 'rate' };
  return {
    ok: true,
    cfg: cfg,
    commit: function () {
      counterSweep_(props, day);
      props.setProperty(gKey, String(counterGet_(props, gKey) + 1));
      props.setProperty(dKey, String(counterGet_(props, dKey) + 1));
    }
  };
}

/** يتحقق من المسار ورقم المهمة. يعيد الرقم أو null. */
function validTask_(cfg, data) {
  if (data.track === 'cpp') return intIn_(data.task, 1, Number(cfg.CppTasks) || 3);
  if (data.track === 'net') return intIn_(data.task, 1, Number(cfg.NetTasks) || 2);
  return null;
}

/** يحفظ محاولة واحدة ويعيد رقم الصف. يرفض البيانات غير المنطقية. */
function saveAttempt(data) {
  data = data || {};
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    var student = validName_(data.student);
    if (!student) return { ok: false, error: 'name' };
    var gate = gate_(data, 'attempt');
    if (!gate.ok) return gate;
    if (validTask_(gate.cfg, data) === null) return { ok: false, error: 'task' };
    var total = intIn_(data.total, 1, 20);
    var passed = total === null ? null : intIn_(data.passed, 0, total);
    var seconds = intIn_(data.seconds, 0, 7200);
    if (total === null || passed === null || seconds === null) return { ok: false, error: 'range' };
    var path = clean_(data.path, 40);
    var item = clean_(data.item, 120);
    var stamp = nowStamp_();

    var sh = sheet_(SHEET_ATTEMPTS);
    sh.appendRow([stamp, student, path, item, passed, total, seconds, clean_(data.code, 300), clean_(data.status, 20)]);
    touchStudent_(student, stamp, passed, total);
    gate.commit();
    return { ok: true, stamp: stamp, row: sh.getLastRow() };
  } catch (err) {
    return { ok: false, error: String(err) };
  } finally {
    try { lock.releaseLock(); } catch (e) {}
  }
}

/** يحفظ طلب مساعدة. */
function saveHelp(data) {
  data = data || {};
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    var student = validName_(data.student);
    if (!student) return { ok: false, error: 'name' };
    var gate = gate_(data, 'help');
    if (!gate.ok) return gate;
    if (validTask_(gate.cfg, data) === null) return { ok: false, error: 'task' };
    var sh = sheet_(SHEET_HELP);
    sh.appendRow([
      nowStamp_(),
      student,
      clean_(data.path, 40),
      clean_(data.item, 120),
      clean_(data.note, 200),
    ]);
    gate.commit();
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
