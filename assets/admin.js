/* =====================================================================
   WE-Forces — لوحة الإدارة (للقراءة فقط)
   صفحة مستقلة تقرأ getData بمفتاح المعلم من نفس نقطة /exec المنشورة.
   لا تحتاج أي تعديل في Code.gs ولا إعادة نشر للخادم.
   لا تكتب شيئًا في الشيت: كل الطلبات من نوع getData.
   ===================================================================== */
(function () {
  'use strict';

  var API_URL = (typeof window !== 'undefined' && window.__WF_API_URL__) || '';
  var KEY_STORE = 'wf-admin-key';
  var TEACHER_STORE = 'wf-teacher-key';
  var THEME_STORE = 'wf-theme';
  var REFRESH_MS = 120000;
  var MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

  var KEY = '';
  var DATA = null;
  var MODEL = null;
  var STATE = 'gate'; /* gate | loading | ready | error */
  var ERR = '';
  var QUERY = '';
  var SORT = 'last';
  var LOADED_AT = 0;
  var BUSY = false;
  var THEME = 'light';
  var TIMER = null;

  /* ---------- small helpers ---------- */
  function read(key) {
    try { return window.localStorage.getItem(key) || ''; } catch (e) { return ''; }
  }
  function write(key, value) {
    try { window.localStorage.setItem(key, value); } catch (e) { /* private mode */ }
  }
  function drop(key) {
    try { window.localStorage.removeItem(key); } catch (e) { /* ignore */ }
  }
  function esc(text) {
    return String(text === undefined || text === null ? '' : text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
  function num(value) {
    var n = Number(value);
    return isFinite(n) ? n : 0;
  }
  function pad2(value) {
    return (value < 10 ? '0' : '') + value;
  }
  function pct(ratio) {
    if (!isFinite(ratio) || ratio <= 0) return '0%';
    var value = Math.round(ratio * 100);
    return (value > 0 && value < 1 ? 'أقل من 1' : String(value)) + '%';
  }

  /* "2026-12-07 8:06:25" -> { date, day, time, label, full } */
  function parseStamp(value) {
    var m = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(String(value || ''));
    if (!m) return null;
    var y = +m[1], mo = +m[2], d = +m[3], h = +m[4], mi = +m[5], s = +(m[6] || 0);
    return {
      date: new Date(y, mo - 1, d, h, mi, s),
      day: y + '-' + pad2(mo) + '-' + pad2(d),
      time: pad2(h) + ':' + pad2(mi),
      label: d + ' ' + (MONTHS[mo - 1] || ''),
      full: y + '-' + pad2(mo) + '-' + pad2(d) + ' ' + pad2(h) + ':' + pad2(mi)
    };
  }
  function todayKey() {
    var now = new Date();
    return now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());
  }
  function yesterdayKey() {
    var now = new Date();
    now.setDate(now.getDate() - 1);
    return now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());
  }
  function dayLabel(day) {
    if (!day) return '—';
    if (day === todayKey()) return 'اليوم';
    if (day === yesterdayKey()) return 'أمس';
    var st = parseStamp(day + ' 00:00');
    return st ? st.label : day;
  }
  function stampLabel(stamp) {
    if (!stamp) return '—';
    return dayLabel(stamp.day) + ' · ' + stamp.time;
  }

  /* ---------- model: everything the page shows ---------- */
  function buildModel(data) {
    var rawAttempts = (data && data.attempts) || [];
    var rawHelp = (data && data.help) || [];
    var attempts = [];
    var help = [];

    rawAttempts.forEach(function (row) {
      if (!row || !row.length) return;
      var total = num(row[5]);
      var passed = num(row[4]);
      attempts.push({
        stamp: parseStamp(row[0]),
        student: String(row[1] === undefined || row[1] === null || row[1] === '' ? 'بدون اسم' : row[1]).trim(),
        path: String(row[2] || ''),
        item: String(row[3] || ''),
        passed: passed,
        total: total,
        ratio: total > 0 ? Math.min(1, Math.max(0, passed / total)) : 0,
        pass: total > 0 && passed >= total,
        seconds: num(row[6]),
        code: String(row[7] || '')
      });
    });
    rawHelp.forEach(function (row) {
      if (!row || !row.length) return;
      help.push({
        stamp: parseStamp(row[0]),
        student: String(row[1] || 'بدون اسم').trim(),
        path: String(row[2] || ''),
        item: String(row[3] || ''),
        note: String(row[4] || '')
      });
    });

    var students = {};
    function bucket(name) {
      var key = name || 'بدون اسم';
      if (!students[key]) {
        students[key] = {
          name: key, attempts: 0, passes: 0, ratioSum: 0, best: 0,
          bestLabel: '—', first: 0, last: 0, seconds: 0, help: 0
        };
      }
      return students[key];
    }
    function touch(student, stamp) {
      if (!stamp) return;
      var t = stamp.date.getTime();
      if (!student.first || t < student.first) student.first = t;
      if (!student.last || t > student.last) student.last = t;
    }

    attempts.forEach(function (a) {
      var s = bucket(a.student);
      s.attempts += 1;
      if (a.pass) s.passes += 1;
      s.ratioSum += a.ratio;
      s.seconds += a.seconds;
      if (a.ratio > s.best) {
        s.best = a.ratio;
        s.bestLabel = a.passed + '/' + a.total;
      }
      touch(s, a.stamp);
    });
    help.forEach(function (h) {
      var s = bucket(h.student);
      s.help += 1;
      touch(s, h.stamp);
    });

    var list = Object.keys(students).map(function (key) {
      var s = students[key];
      s.rate = s.attempts ? s.passes / s.attempts : 0;
      s.avg = s.attempts ? s.ratioSum / s.attempts : 0;
      s.avgSeconds = s.attempts ? Math.round(s.seconds / s.attempts) : 0;
      return s;
    });

    /* per task */
    var tasks = {};
    attempts.forEach(function (a) {
      var key = a.path + '\u0000' + a.item;
      if (!tasks[key]) {
        tasks[key] = { path: a.path, item: a.item, attempts: 0, passes: 0, ratioSum: 0, students: {}, seconds: 0, last: 0 };
      }
      var t = tasks[key];
      t.attempts += 1;
      if (a.pass) t.passes += 1;
      t.ratioSum += a.ratio;
      t.seconds += a.seconds;
      t.students[a.student] = true;
      var time = a.stamp ? a.stamp.date.getTime() : 0;
      if (time > t.last) t.last = time;
    });
    var taskList = Object.keys(tasks).map(function (key) {
      var t = tasks[key];
      return {
        path: t.path, item: t.item, attempts: t.attempts, passes: t.passes,
        rate: t.attempts ? t.passes / t.attempts : 0,
        avg: t.attempts ? t.ratioSum / t.attempts : 0,
        avgSeconds: t.attempts ? Math.round(t.seconds / t.attempts) : 0,
        studentCount: Object.keys(t.students).length,
        last: t.last
      };
    }).sort(function (a, b) {
      if (a.path !== b.path) return a.path < b.path ? -1 : 1;
      return a.item < b.item ? -1 : 1;
    });

    /* per day */
    var days = {};
    attempts.forEach(function (a) {
      if (!a.stamp) return;
      var key = a.stamp.day;
      if (!days[key]) days[key] = { day: key, attempts: 0, passes: 0, students: {}, help: 0 };
      days[key].attempts += 1;
      if (a.pass) days[key].passes += 1;
      days[key].students[a.student] = true;
    });
    help.forEach(function (h) {
      if (!h.stamp) return;
      var key = h.stamp.day;
      if (!days[key]) days[key] = { day: key, attempts: 0, passes: 0, students: {}, help: 0 };
      days[key].help += 1;
    });
    var dayList = Object.keys(days).sort().map(function (key) {
      var d = days[key];
      return {
        day: d.day, attempts: d.attempts, passes: d.passes, help: d.help,
        studentCount: Object.keys(d.students).length,
        rate: d.attempts ? d.passes / d.attempts : 0
      };
    });

    /* recent feed */
    var feed = attempts.map(function (a) {
      return { kind: 'attempt', stamp: a.stamp, student: a.student, path: a.path, item: a.item, attempt: a };
    }).concat(help.map(function (h) {
      return { kind: 'help', stamp: h.stamp, student: h.student, path: h.path, item: h.item, note: h.note };
    })).sort(function (a, b) {
      var ta = a.stamp ? a.stamp.date.getTime() : 0;
      var tb = b.stamp ? b.stamp.date.getTime() : 0;
      return tb - ta;
    });

    var passes = attempts.filter(function (a) { return a.pass; }).length;
    var ratioSum = attempts.reduce(function (sum, a) { return sum + a.ratio; }, 0);

    return {
      attempts: attempts,
      help: help,
      students: list,
      tasks: taskList,
      days: dayList,
      feed: feed,
      totals: {
        attempts: attempts.length,
        passes: passes,
        rate: attempts.length ? passes / attempts.length : 0,
        avg: attempts.length ? ratioSum / attempts.length : 0,
        students: list.filter(function (s) { return s.attempts > 0; }).length,
        help: help.length,
        seconds: attempts.reduce(function (sum, a) { return sum + a.seconds; }, 0)
      }
    };
  }

  /* ---------- CSV ---------- */
  function csvCell(value) {
    var text = String(value === undefined || value === null ? '' : value);
    /* لا تبدأ خلية بصيغة، حتى لا يفسّرها Excel كمعادلة */
    if (/^[=+\-@\t\r]/.test(text)) text = ' ' + text;
    return '"' + text.replace(/"/g, '""') + '"';
  }
  function csvText(rows) {
    return '\uFEFF' + rows.map(function (row) {
      return row.map(csvCell).join(',');
    }).join('\r\n') + '\r\n';
  }
  function attemptsCsv(model) {
    var rows = [['التاريخ والوقت', 'الطالب', 'المسار', 'المهمة', 'نجح', 'الإجمالي', 'النسبة', 'النتيجة', 'المدة (ثانية)', 'مقتطف الكود']];
    model.attempts.forEach(function (a) {
      rows.push([
        a.stamp ? a.stamp.full : '', a.student, a.path, a.item,
        a.passed, a.total, Math.round(a.ratio * 100) + '%',
        a.pass ? 'ناجح' : 'راسب', a.seconds, a.code
      ]);
    });
    return csvText(rows);
  }
  function studentsCsv(model) {
    var rows = [['الطالب', 'عدد المحاولات', 'المحاولات الناجحة', 'نسبة النجاح', 'أفضل نتيجة', 'متوسط الدرجة', 'طلبات المساعدة', 'أول ظهور', 'آخر ظهور']];
    model.students.slice().sort(function (a, b) { return b.attempts - a.attempts; }).forEach(function (s) {
      rows.push([
        s.name, s.attempts, s.passes, Math.round(s.rate * 100) + '%', s.bestLabel,
        Math.round(s.avg * 100) + '%', s.help,
        s.first ? stampFull(s.first) : '', s.last ? stampFull(s.last) : ''
      ]);
    });
    return csvText(rows);
  }
  function stampFull(time) {
    var d = new Date(time);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
      ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function download(name, text) {
    try {
      var blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var link = document.createElement('a');
      link.href = url;
      link.download = name;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    } catch (e) { /* ignore */ }
  }
  function fileStamp() {
    var d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  /* ---------- server ---------- */
  function callGetData(key) {
    var body = { action: 'getData', payload: { key: key } };
    function viaGet() {
      return fetch(API_URL + '?action=getData&key=' + encodeURIComponent(key) +
        '&payload=' + encodeURIComponent(JSON.stringify({ key: key })), { method: 'GET' })
        .then(function (res) { return res.json(); });
    }
    return fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body)
    }).then(function (res) {
      if (!res.ok) throw new Error('http ' + res.status);
      return res.json();
    }).catch(viaGet);
  }

  function load(force) {
    if (BUSY) return;
    if (!API_URL) {
      STATE = 'error';
      ERR = 'لم يُضبط رابط الخادم في assets/config.js.';
      render();
      return;
    }
    if (!KEY) {
      STATE = 'gate';
      render();
      return;
    }
    BUSY = true;
    if (!DATA) {
      STATE = 'loading';
      render();
    }
    callGetData(KEY).then(function (data) {
      BUSY = false;
      if (data && data.error === 'auth') {
        KEY = '';
        drop(KEY_STORE);
        DATA = null;
        MODEL = null;
        STATE = 'gate';
        ERR = 'المفتاح غير صحيح. اكتبه مرة أخرى.';
        render();
        return;
      }
      if (!data || !data.attempts) {
        STATE = 'error';
        ERR = 'لم يصل رد صالح من الخادم.';
        render();
        return;
      }
      DATA = data;
      MODEL = buildModel(data);
      STATE = 'ready';
      ERR = '';
      LOADED_AT = Date.now();
      render();
    }).catch(function () {
      BUSY = false;
      if (!DATA) {
        STATE = 'error';
        ERR = 'تعذّر الاتصال بالخادم. تحقّق من الإنترنت ثم أعد المحاولة.';
        render();
      } else {
        ERR = 'تعذّر التحديث الأخير، والمعروض بيانات التحديث السابق.';
        render();
      }
    });
  }

  /* ---------- view ---------- */
  function icon(path) {
    return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + path + '</svg>';
  }

  function header() {
    var ready = STATE === 'ready';
    var right = [
      (ready ? '<button type="button" class="wf-btn wf-btn-ghost wf-btn-sm" data-act="refresh">' +
        icon('<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 5v6h-6"/>') + ' تحديث</button>' : ''),
      (ready ? '<button type="button" class="wf-btn wf-btn-primary wf-btn-sm" data-act="csv-attempts">' +
        icon('<path d="M12 3v12"/><path d="M7 10l5 5 5-5"/><path d="M4 20h16"/>') + ' تصدير CSV</button>' : ''),
      '<button type="button" class="wf-btn wf-btn-ghost wf-btn-sm" data-act="theme" aria-label="الوضع الليلي" title="الوضع الليلي">' +
        (THEME === 'dark' ? icon('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M19 5l-1.5 1.5M6.5 17.5L5 19"/>')
          : icon('<path d="M21 12.8A8.5 8.5 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>')) + '</button>',
      (KEY ? '<button type="button" class="wf-btn wf-btn-ghost wf-btn-sm" data-act="logout" title="نسيان المفتاح من هذا المتصفح">خروج</button>' : '')
    ];
    return '<header class="ad-top"><div class="ad-top-in">' +
      '<a class="ad-brand" href="index.html">' +
        '<span class="ad-logo" aria-hidden="true">' + icon('<path d="M4 7h16M4 12h10M4 17h7"/>') + '</span>' +
        '<span class="ad-brand-text"><strong>WE-Forces</strong><span>لوحة الإدارة</span></span>' +
      '</a>' +
      '<div class="ad-actions">' + right.join('') + '</div>' +
      '</div></header>';
  }

  function gate() {
    return '<div class="ad-gate"><div class="ad-gate-card">' +
      '<span class="wf-eyebrow">لوحة الإدارة</span>' +
      '<h1>متابعة الطلاب والمحاولات</h1>' +
      '<p>هذه صفحة للقراءة فقط، تقرأ سجل المحاولات من Google Sheet بمفتاح المعلم. ' +
        'اكتب المفتاح مرة واحدة، ويُحفظ في هذا المتصفح فقط.</p>' +
      (ERR ? '<p class="ad-gate-err">' + esc(ERR) + '</p>' : '') +
      '<form id="ad-key-form" autocomplete="off">' +
        '<label class="wf-input-field">' +
          icon('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>') +
          '<input id="ad-key" type="password" name="key" placeholder="مفتاح المعلم" aria-label="مفتاح المعلم" required>' +
        '</label>' +
        '<button type="submit" class="wf-btn wf-btn-primary">دخول</button>' +
      '</form>' +
      '<p class="ad-gate-note">المفتاح هو قيمة <code>TEACHER_KEY</code> في خصائص مشروع Apps Script. ' +
        'بدونه لا تُقرأ البيانات، ولو عرف أحد الرابط.</p>' +
      '</div></div>';
  }

  function kpis(model) {
    var t = model.totals;
    var items = [
      { label: 'الطلاب', value: String(t.students), sub: t.students ? 'حاولوا مرة على الأقل' : 'لا محاولات بعد' },
      { label: 'إجمالي المحاولات', value: String(t.attempts), sub: t.passes + ' ناجحة' },
      { label: 'نسبة النجاح', value: pct(t.rate), sub: 'من كل المحاولات' },
      { label: 'متوسط الدرجة', value: pct(t.avg), sub: 'معدّل الإجابات الصحيحة' },
      { label: 'طلبات المساعدة', value: String(t.help), sub: t.help ? 'تحتاج متابعة' : 'لا طلبات' }
    ];
    return '<div class="ad-kpis">' + items.map(function (item) {
      return '<div class="ad-kpi"><span class="ad-kpi-label">' + esc(item.label) + '</span>' +
        '<strong class="ad-kpi-value">' + esc(item.value) + '</strong>' +
        '<span class="ad-kpi-sub">' + esc(item.sub) + '</span></div>';
    }).join('') + '</div>';
  }

  function panel(title, subtitle, body, actions) {
    return '<section class="ad-panel">' +
      '<div class="ad-panel-head"><div><h2>' + esc(title) + '</h2>' +
      (subtitle ? '<p>' + esc(subtitle) + '</p>' : '') + '</div>' +
      (actions ? '<div class="ad-panel-actions">' + actions + '</div>' : '') +
      '</div>' + body + '</section>';
  }

  function topStudents(model) {
    var list = model.students.filter(function (s) { return s.attempts > 0; })
      .sort(function (a, b) {
        if (b.best !== a.best) return b.best - a.best;
        if (b.attempts !== a.attempts) return b.attempts - a.attempts;
        return a.name < b.name ? -1 : 1;
      }).slice(0, 5);
    if (!list.length) return '<p class="ad-empty">لا محاولات بعد.</p>';
    return '<div class="ad-bars">' + list.map(function (s) {
      return '<div class="ad-bar-row">' +
        '<span class="ad-bar-name" title="' + esc(s.name) + '">' + esc(s.name) + '</span>' +
        '<span class="ad-bar-track"><span class="ad-bar-fill' + (s.best >= 1 ? ' is-full' : '') + '" style="width:' + Math.round(s.best * 100) + '%"></span></span>' +
        '<span class="ad-bar-value" dir="ltr">' + esc(s.bestLabel) + '</span>' +
        '</div>';
    }).join('') + '</div>';
  }

  function daysChart(model) {
    if (!model.days.length) return '<p class="ad-empty">لا نشاط بعد.</p>';
    var max = Math.max.apply(null, model.days.map(function (d) { return d.attempts; }).concat([1]));
    return '<div class="ad-days">' + model.days.slice(-10).map(function (d) {
      return '<div class="ad-day">' +
        '<div class="ad-day-top"><span class="ad-day-label">' + esc(dayLabel(d.day)) + '</span>' +
        '<span class="ad-day-count">' + d.attempts + '</span></div>' +
        '<div class="ad-day-track">' + (d.attempts ? '<span class="ad-day-fill" style="width:' + Math.round(d.attempts / max * 100) + '%"></span>' : '') + '</div>' +
        '<div class="ad-day-meta">' + d.studentCount + ' طالب · ' + pct(d.rate) + ' نجاح' +
        (d.help ? ' · ' + d.help + ' مساعدة' : '') + '</div>' +
        '</div>';
    }).join('') + '</div>';
  }

  function sortStudents(list) {
    return list.slice().sort(function (a, b) {
      if (SORT === 'name') return a.name < b.name ? -1 : 1;
      if (SORT === 'attempts') return b.attempts - a.attempts || b.last - a.last;
      if (SORT === 'best') return b.best - a.best || b.attempts - a.attempts;
      if (SORT === 'rate') return b.rate - a.rate || b.attempts - a.attempts;
      return b.last - a.last;
    });
  }

  function studentsTable(model) {
    var query = QUERY.trim().toLowerCase();
    var list = model.students.filter(function (s) {
      return !query || s.name.toLowerCase().indexOf(query) > -1;
    });
    list = sortStudents(list);
    if (!list.length) {
      return '<p class="ad-empty">' + (query ? 'لا طالب بهذا الاسم.' : 'لا محاولات بعد.') + '</p>';
    }
    var head = '<div class="ad-tr ad-tr-head ad-cols-students">' +
      '<span>الطالب</span><span>المحاولات</span><span>نسبة النجاح</span><span>أفضل نتيجة</span>' +
      '<span>طلبات مساعدة</span><span>آخر ظهور</span></div>';
    var body = list.map(function (s) {
      return '<div class="ad-tr ad-cols-students">' +
        '<span class="ad-name" data-label="الطالب">' + esc(s.name) + '</span>' +
        '<span data-label="المحاولات">' + s.attempts + '</span>' +
        '<span data-label="نسبة النجاح">' + (s.attempts ? pct(s.rate) : '—') + '</span>' +
        '<span data-label="أفضل نتيجة" dir="ltr">' + esc(s.bestLabel) + '</span>' +
        '<span data-label="طلبات مساعدة">' + (s.help || 0) + '</span>' +
        '<span data-label="آخر ظهور" class="ad-time"><bdi dir="ltr">' + esc(s.last ? stampFull(s.last) : '—') + '</bdi></span>' +
        '</div>';
    }).join('');
    return '<div class="ad-table">' + head + body + '</div>';
  }

  function tasksTable(model) {
    if (!model.tasks.length) return '<p class="ad-empty">لا نتائج بعد.</p>';
    var head = '<div class="ad-tr ad-tr-head ad-cols-tasks">' +
      '<span>المهمة</span><span>المسار</span><span>المحاولات</span><span>طلاب</span>' +
      '<span>نسبة النجاح</span><span>متوسط الدرجة</span><span>متوسط المدة</span></div>';
    var body = model.tasks.map(function (t) {
      return '<div class="ad-tr ad-cols-tasks">' +
        '<span class="ad-name" data-label="المهمة">' + esc(t.item || '—') + '</span>' +
        '<span data-label="المسار">' + esc(t.path || '—') + '</span>' +
        '<span data-label="المحاولات">' + t.attempts + '</span>' +
        '<span data-label="طلاب">' + t.studentCount + '</span>' +
        '<span data-label="نسبة النجاح">' + pct(t.rate) + '</span>' +
        '<span data-label="متوسط الدرجة">' + pct(t.avg) + '</span>' +
        '<span data-label="متوسط المدة">' + (t.avgSeconds ? t.avgSeconds + ' ث' : '—') + '</span>' +
        '</div>';
    }).join('');
    return '<div class="ad-table">' + head + body + '</div>';
  }

  function helpList(model) {
    if (!model.help.length) return '<p class="ad-empty">لا طلبات مساعدة.</p>';
    var list = model.help.slice().sort(function (a, b) {
      var ta = a.stamp ? a.stamp.date.getTime() : 0;
      var tb = b.stamp ? b.stamp.date.getTime() : 0;
      return tb - ta;
    }).slice(0, 12);
    return '<div class="ad-help">' + list.map(function (h) {
      return '<div class="ad-help-item">' +
        '<div class="ad-help-top"><strong>' + esc(h.student) + '</strong>' +
        '<span class="ad-time">' + esc(stampLabel(h.stamp)) + '</span></div>' +
        '<div class="ad-help-item-line">' + esc(h.item || '—') + (h.path ? ' · ' + esc(h.path) : '') + '</div>' +
        (h.note ? '<p class="ad-help-note">' + esc(h.note) + '</p>' : '') +
        '</div>';
    }).join('') + '</div>';
  }

  function feed(model) {
    if (!model.feed.length) return '<p class="ad-empty">لا نشاط بعد.</p>';
    return '<div class="ad-feed">' + model.feed.slice(0, 8).map(function (ev) {
      var pill = ev.kind === 'help'
        ? '<span class="ad-pill is-help">مساعدة</span>'
        : '<span class="ad-pill ' + (ev.attempt.pass ? 'is-pass' : 'is-fail') + '" dir="ltr">' +
          ev.attempt.passed + '/' + ev.attempt.total + '</span>';
      return '<div class="ad-feed-item">' +
        '<div class="ad-feed-main"><strong>' + esc(ev.student) + '</strong>' +
        '<span class="ad-feed-item-line">' + esc(ev.item || '—') + '</span></div>' +
        '<div class="ad-feed-side">' + pill +
        '<span class="ad-time">' + esc(stampLabel(ev.stamp)) + '</span></div>' +
        '</div>';
    }).join('') + '</div>';
  }

  function page() {
    var model = MODEL;
    var updated = LOADED_AT ? stampLabel(parseStamp(stampFull(LOADED_AT))) : '—';
    var actions = '<label class="ad-sort">ترتيب: <select id="ad-sort" aria-label="ترتيب الطلاب">' +
      '<option value="last"' + (SORT === 'last' ? ' selected' : '') + '>آخر ظهور</option>' +
      '<option value="attempts"' + (SORT === 'attempts' ? ' selected' : '') + '>عدد المحاولات</option>' +
      '<option value="rate"' + (SORT === 'rate' ? ' selected' : '') + '>نسبة النجاح</option>' +
      '<option value="best"' + (SORT === 'best' ? ' selected' : '') + '>أفضل نتيجة</option>' +
      '<option value="name"' + (SORT === 'name' ? ' selected' : '') + '>الاسم</option>' +
      '</select></label>';
    var exportStudents = '<button type="button" class="wf-btn wf-btn-ghost wf-btn-sm" data-act="csv-students">تصدير ملخص الطلاب</button>';
    var search = '<label class="wf-search"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="11" cy="11" r="6.4"/><path d="M16 16l4.4 4.4"/></svg>' +
      '<input id="ad-search" type="search" value="' + esc(QUERY) + '" placeholder="ابحث باسم الطالب" aria-label="ابحث باسم الطالب"></label>';

    return '<div class="ad-wrap">' +
      '<div class="ad-head"><div>' +
        '<span class="wf-eyebrow">WE Qena · متابعة</span>' +
        '<h1>متابعة الطلاب والمحاولات</h1>' +
        '<p>كل ما يحدث على المنصة، من الشيت مباشرة. الصفحة للقراءة فقط، وتُحدَّث تلقائيًا كل دقيقتين.</p>' +
      '</div>' +
      '<div class="ad-updated">آخر تحديث<br><strong>' + esc(updated) + '</strong></div>' +
      '</div>' +
      (ERR ? '<p class="ad-warn">' + esc(ERR) + '</p>' : '') +
      kpis(model) +
      '<div class="ad-grid">' +
        panel('أفضل الطلاب', 'بأفضل نتيجة وصلها كل طالب', topStudents(model)) +
        panel('النشاط يومًا بيوم', 'عدد المحاولات في كل يوم', daysChart(model)) +
      '</div>' +
      panel('الطلاب', 'الاسم، عدد المحاولات، النسبة، وآخر ظهور',
        '<div id="ad-students-body">' + studentsTable(model) + '</div>', search + actions + exportStudents) +
      panel('نتائج كل مهمة', 'أين يتعثّر الطلاب: نسبة النجاح ومتوسط الدرجة لكل مهمة', tasksTable(model)) +
      '<div class="ad-grid">' +
        panel('طلبات المساعدة', 'ما كتبه الطلاب حين طلبوا المساعدة', helpList(model)) +
        panel('آخر ما حدث', 'أحدث المحاولات وطلبات المساعدة', feed(model)) +
      '</div>' +
      '<p class="ad-note">المصدر: تبويب «المحاولات» في الشيت. الخادم يرسل آخر ٣٠٠ محاولة وآخر ١٠٠ طلب مساعدة، ' +
        'وكل الأرقام هنا محسوبة منها. «آخر ظهور» هو آخر محاولة أو طلب مساعدة محفوظ للطالب؛ ' +
        'المنصة لا تسجّل فتح الصفحة بلا محاولة.</p>' +
      '<footer class="ad-foot"><span>WE-Forces · لوحة الإدارة</span>' +
        '<a class="wf-link" href="index.html">الموقع</a></footer>' +
      '</div>';
  }

  function loadingPage() {
    return '<div class="ad-wrap"><div class="ad-head"><div>' +
      '<span class="wf-eyebrow">WE Qena · متابعة</span><h1>متابعة الطلاب والمحاولات</h1>' +
      '<p>جارٍ قراءة السجل من الشيت…</p></div></div>' +
      '<div class="wf-skeleton"><div class="wf-skeleton-row"></div><div class="wf-skeleton-row"></div>' +
      '<div class="wf-skeleton-row"></div><div class="wf-skeleton-row"></div></div></div>';
  }

  function errorPage() {
    return '<div class="ad-gate"><div class="ad-gate-card">' +
      '<span class="wf-eyebrow">لوحة الإدارة</span>' +
      '<h1>تعذّر تحميل البيانات</h1>' +
      '<p>' + esc(ERR || 'حدث خطأ غير متوقع.') + '</p>' +
      '<div class="ad-gate-actions">' +
        '<button type="button" class="wf-btn wf-btn-primary" data-act="refresh">إعادة المحاولة</button>' +
        '<button type="button" class="wf-btn wf-btn-ghost" data-act="logout">تغيير المفتاح</button>' +
      '</div></div></div>';
  }

  function render() {
    var root = document.getElementById('ad-root');
    if (!root) return;
    document.documentElement.setAttribute('data-theme', THEME);
    var body;
    if (STATE === 'gate') body = gate();
    else if (STATE === 'loading') body = loadingPage();
    else if (STATE === 'error') body = errorPage();
    else body = page();
    root.innerHTML = header() + '<main class="ad-main">' + body + '</main>';
  }

  /* بحث وترتيب: تحديث جدول الطلاب وحده حتى لا يفقد الحقل التركيز */
  function refreshStudents() {
    var body = document.getElementById('ad-students-body');
    if (body && MODEL) body.innerHTML = studentsTable(MODEL);
  }

  /* ---------- events ---------- */
  function bind() {
    var root = document.getElementById('ad-root');
    if (!root) return;
    root.addEventListener('submit', function (e) {
      if (!e.target || e.target.id !== 'ad-key-form') return;
      e.preventDefault();
      var input = document.getElementById('ad-key');
      var typed = input ? String(input.value || '').trim() : '';
      if (!typed) return;
      KEY = typed;
      write(KEY_STORE, typed);
      ERR = '';
      load(true);
    });
    root.addEventListener('click', function (e) {
      var button = e.target && e.target.closest ? e.target.closest('[data-act]') : null;
      if (!button) return;
      var act = button.getAttribute('data-act');
      if (act === 'refresh') { load(true); return; }
      if (act === 'logout') {
        KEY = '';
        drop(KEY_STORE);
        drop(TEACHER_STORE);
        DATA = null;
        MODEL = null;
        STATE = 'gate';
        ERR = '';
        render();
        return;
      }
      if (act === 'theme') {
        THEME = THEME === 'dark' ? 'light' : 'dark';
        write(THEME_STORE, THEME);
        document.documentElement.setAttribute('data-theme', THEME);
        render();
        return;
      }
      if (act === 'csv-attempts' && MODEL) {
        download('we-forces-attempts-' + fileStamp() + '.csv', attemptsCsv(MODEL));
        return;
      }
      if (act === 'csv-students' && MODEL) {
        download('we-forces-students-' + fileStamp() + '.csv', studentsCsv(MODEL));
      }
    });
    root.addEventListener('input', function (e) {
      if (e.target && e.target.id === 'ad-search') {
        QUERY = String(e.target.value || '');
        refreshStudents();
      }
    });
    root.addEventListener('change', function (e) {
      if (e.target && e.target.id === 'ad-sort') {
        SORT = String(e.target.value || 'last');
        refreshStudents();
      }
    });
  }

  function startAutoRefresh() {
    if (TIMER) window.clearInterval(TIMER);
    TIMER = window.setInterval(function () {
      if (STATE === 'ready' && KEY && document.visibilityState === 'visible' && !BUSY) load(true);
    }, REFRESH_MS);
  }

  function keyFromUrl() {
    var hash = window.location.hash || '';
    var search = window.location.search || '';
    var m = /[#&?](?:key|teacher)=([^&]+)/.exec(hash + search);
    return m ? decodeURIComponent(m[1]).trim() : '';
  }

  function init() {
    THEME = read(THEME_STORE) ||
      (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    var fromUrl = keyFromUrl();
    if (fromUrl) {
      KEY = fromUrl;
      write(KEY_STORE, fromUrl);
      try { history.replaceState(null, '', window.location.pathname); } catch (e) { /* ignore */ }
    } else {
      KEY = read(KEY_STORE) || read(TEACHER_STORE) || '';
    }
    bind();
    startAutoRefresh();
    if (!API_URL) {
      STATE = 'error';
      ERR = 'لم يُضبط رابط الخادم في assets/config.js.';
      render();
      return;
    }
    if (KEY) load(true);
    else { STATE = 'gate'; render(); }
  }

  window.WFAdmin = {
    refresh: function () { load(true); },
    buildModel: buildModel,
    attemptsCsv: attemptsCsv,
    studentsCsv: studentsCsv,
    parseStamp: parseStamp,
    csvCell: csvCell
  };

  if (typeof document !== 'undefined' && document.getElementById('ad-root')) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }
})();
