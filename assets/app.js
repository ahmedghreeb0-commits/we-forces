/*
 * WE-Forces interface. The Python judge lives in assets/pyjudge.js as window.WFPy.
 */
(function () {
  'use strict';

  var STR = window.__DATA__.STR;
  var CH = window.__DATA__.CHALLENGES;
  var NET = window.__DATA__.NET_TASKS;

  var LANG = window.__WF_LANG__ || (readStore('wf-lang') === 'en' ? 'en' : 'ar');
  var THEME = window.__WF_THEME__ || readStore('wf-theme') || (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  var VIEW = window.__WF_VIEW__ || 'home';
  var STUDENT = window.__WF_STUDENT__ || readStore('wf-student') || '';
  var CH_INDEX = 0;
  var CODE = CH[0].starter;
  var OUTCOMES = null;
  var HELP_SENT = false;
  var LEFT = CH[0].minutes * 60;
  var TIMER = null;
  var NET_INDEX = 0;
  var NETVALS = null;
  var NETRESULT = null;
  var LOG = { attempts: [], help: [], students: [], source: 'local' };
  var LOG_STATE = 'idle';
  var LOG_FILTER = 'all';
  var LOG_QUERY = '';
  var LOCAL = [];
  var TIMED_OUT = {};
  var SHOW_HINT = false;

  var DEMO_MODE = (function () {
    var requested = false;
    try { requested = new URLSearchParams(window.location.search).get('demo') === '1'; } catch (e) {}
    try {
      if (requested) window.sessionStorage.setItem('wf-demo', '1');
      return requested || window.sessionStorage.getItem('wf-demo') === '1';
    } catch (e) { return requested; }
  })();

  /* ---------- storage ---------- */
  function readStore(key) {
    try { return window.localStorage.getItem(key); } catch (e) { return null; }
  }
  function writeStore(key, value) {
    try { window.localStorage.setItem(key, value); } catch (e) { /* private mode */ }
  }

  /* ---------- text ---------- */
  function T(key) { return (STR[LANG] && STR[LANG][key]) || key; }
  function esc(text) {
    return String(text === undefined || text === null ? '' : text)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function clock(seconds) {
    var safe = Math.max(0, seconds);
    var m = Math.floor(safe / 60), s = safe % 60;
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }
  function el(id) { return document.getElementById(id); }
  function shortStamp(text) {
    var parts = String(text || '').split(' ');
    if (parts.length < 2) return String(text || '');
    var day = parts[0].slice(5);
    var time = parts[1].slice(0, 5);
    return day + ' · ' + time;
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function todayKey(date) {
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
  }

  /* ---------- network arithmetic ---------- */
  function parseIpv4(text) {
    var raw = String(text || '').trim();
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(raw)) return { ok: false, value: 0 };
    var p = raw.split('.').map(Number);
    if (p.some(function (n) { return n > 255; })) return { ok: false, value: 0 };
    return { ok: true, value: ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0 };
  }
  function ipText(v) {
    v = v >>> 0;
    return [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255].join('.');
  }
  function parseMask(text) {
    var parsed = parseIpv4(text);
    if (!parsed.ok) return { ok: false, prefix: 0, contiguous: false, value: 0 };
    var inv = (~parsed.value) >>> 0;
    var prefix = 0;
    for (var i = 31; i >= 0; i--) { if ((parsed.value >>> i) & 1) prefix++; else break; }
    return { ok: true, prefix: prefix, contiguous: (inv & (inv + 1)) === 0, value: parsed.value };
  }
  function netOf(ip, mask) { return (ip & mask) >>> 0; }
  function checkNetwork(ipA, maskA, ipB, maskB, lockIps, origA, origB) {
    var a = parseIpv4(ipA), b = parseIpv4(ipB), ma = parseMask(maskA), mb = parseMask(maskB);
    var rules = [];
    var addrOk = a.ok && b.ok;
    rules.push({ id: 'address', ok: addrOk });
    var masksOk = ma.ok && mb.ok && ma.contiguous && mb.contiguous;
    rules.push({ id: 'mask', ok: masksOk });
    rules.push({ id: 'unique', ok: addrOk && a.value !== b.value });
    var same = addrOk && masksOk &&
      netOf(b.value, ma.value) === netOf(a.value, ma.value) &&
      netOf(a.value, mb.value) === netOf(b.value, mb.value);
    rules.push({ id: 'subnet', ok: same });
    if (lockIps) {
      rules.push({
        id: 'unchanged',
        ok: addrOk && a.value === parseIpv4(origA).value && b.value === parseIpv4(origB).value
      });
    }
    var ok = rules.every(function (r) { return r.ok; });
    return {
      ok: ok,
      rules: rules,
      networkA: addrOk && ma.ok ? ipText(netOf(a.value, ma.value)) + '/' + ma.prefix : '—',
      networkB: addrOk && mb.ok ? ipText(netOf(b.value, mb.value)) + '/' + mb.prefix : '—'
    };
  }

  /* ---------- server bridge ----------
     One code path, two hosts:
       · Apps Script HTML service -> google.script.run
       · static host (GitHub Pages) -> JSON POST to the same script's /exec URL,
         set in assets/config.js as window.__WF_API_URL__
     The teacher key unlocks reading the log; it is never in the public files,
     it travels in the teacher's own link (#teacher=...) and is kept in the browser. */
  (function readTeacherKey() {
    var match = /(?:^|[#&])teacher=([^&]+)/.exec(window.location.hash || '');
    if (match) writeStore('wf-teacher-key', decodeURIComponent(match[1]));
  })();

  var API_URL = window.__WF_API_URL__ || '';
  var TEACHER_KEY = readStore('wf-teacher-key') || '';
  /* Anonymous device id (random, stays in this browser) so the server can rate-limit per device.
     The class code is typed once by the student and remembered. */
  var DEVICE_ID = readStore('wf-device') || '';
  if (!/^[A-Za-z0-9\-]{8,64}$/.test(DEVICE_ID)) {
    DEVICE_ID = 'd-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
    writeStore('wf-device', DEVICE_ID);
  }
  var CLASS_CODE = readStore('wf-class') || '';
  function askClassCode() {
    var text = LANG === 'en' ? 'Enter the class code your teacher gave you:' : 'اكتب رمز الفصل الذي أعطاه لك المعلم:';
    var typed = '';
    try { typed = window.prompt(text, '') || ''; } catch (e) { typed = ''; }
    typed = String(typed).trim();
    if (typed) { CLASS_CODE = typed; writeStore('wf-class', typed); }
    return !!typed;
  }
  function saveErrorText(code) {
    var en = LANG === 'en';
    if (code === 'name') return en ? 'Write your name first (2 to 40 letters).' : 'اكتب اسمك أولًا (من حرفين إلى 40 حرفًا).';
    if (code === 'class') return en ? 'Class code is wrong.' : 'رمز الفصل غير صحيح.';
    if (code === 'rate' || code === 'busy') return en ? 'Too many saves today. Tell your teacher.' : 'تجاوزت حد الحفظ اليوم. أخبر معلمك.';
    return T('saveFailed');
  }

  function hasServer() { return !!(API_URL || (window.google && google.script && google.script.run)); }

  function serverCall(name, payload, onOk, onFail, retried) {
    var body = payload || {};
    body.device = DEVICE_ID;
    body.cls = CLASS_CODE;
    /* Server said the class code is missing or wrong: ask once, then repeat the same save. */
    var needsCode = function (data) {
      if (!(data && data.ok === false && data.error === 'class') || retried) return false;
      CLASS_CODE = '';
      writeStore('wf-class', '');
      if (!askClassCode()) return false;
      serverCall(name, payload, onOk, onFail, true);
      return true;
    };
    if (API_URL) {
      body.key = TEACHER_KEY;
      var handle = function (data) {
        if (data && data.error === 'auth') {
          TEACHER_KEY = '';
          writeStore('wf-teacher-key', '');
          if (onFail) onFail(data);
          return;
        }
        if (needsCode(data)) return;
        if (data && data.ok === false) { if (onFail) onFail(data); return; }
        if (onOk) onOk(data || {});
      };
      /* POST first (no CORS preflight), then a GET retry if the browser refuses it. */
      fetch(API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: name, payload: body })
      }).then(function (res) { return res.json(); }).then(handle)['catch'](function () {
        fetch(API_URL + '?action=' + encodeURIComponent(name) +
              '&key=' + encodeURIComponent(TEACHER_KEY) +
              '&payload=' + encodeURIComponent(JSON.stringify(body)), { method: 'GET' })
          .then(function (res) { return res.json(); }).then(handle)
          ['catch'](function () { if (onFail) onFail(); });
      });
      return;
    }
    if (window.google && google.script && google.script.run) {
      google.script.run
        .withSuccessHandler(function (data) {
          if (needsCode(data)) return;
          if (data && data.ok === false) { if (onFail) onFail(data); return; }
          if (onOk) onOk(data || {});
        })
        .withFailureHandler(function () { if (onFail) onFail(); })[name](body);
      return;
    }
    if (onFail) onFail();
  }

  function saveAttempt(payload) {
    if (!hasServer()) {
      LOCAL.unshift({ stamp: new Date().toISOString().slice(0, 19).replace('T', ' '), payload: payload });
      return;
    }
    serverCall('saveAttempt', payload, null, function (err) { flash(saveErrorText(err && err.error)); });
  }
  function timeUp() {
    if (TIMED_OUT[CH_INDEX]) return;
    var ch = CH[CH_INDEX];
    TIMED_OUT[CH_INDEX] = true;
    OUTCOMES = null;
    SHOW_HINT = false;
    saveAttempt({
      student: STUDENT,
      track: 'cpp',
      task: ch.index,
      path: T('navCpp'),
      item: ch.index + '. ' + ch.title[LANG],
      passed: 0,
      total: ch.tests.length,
      seconds: ch.minutes * 60,
      status: 'timeout',
      code: CODE.replace(/\s+/g, ' ').slice(0, 280)
    });
    render();
    flash(T('timeoutSaved'));
  }

  function saveHelp(payload) {
    if (!hasServer()) return;
    serverCall('saveHelp', payload, null, function (err) { flash(saveErrorText(err && err.error)); });
  }
  function flash(text) {
    var box = el('wf-flash');
    if (!box) return;
    box.textContent = text;
    box.className = 'wf-flash is-on';
    window.setTimeout(function () { box.className = 'wf-flash'; }, 3400);
  }
  function loadLog() {
    if (!hasServer()) {
      LOG = { attempts: [], help: [], students: [], source: 'local' };
      LOG_STATE = 'error';
      if (VIEW === 'log' || VIEW === 'progress' || VIEW === 'home') render();
      return;
    }
    LOG_STATE = 'loading';
    if (VIEW === 'log') render();
    serverCall('getData', { key: TEACHER_KEY }, function (data) {
      LOG = { attempts: data.attempts || [], help: data.help || [], students: data.students || [], source: 'sheet' };
      LOG_STATE = 'ok';
      render();
    }, function (err) {
      LOG_STATE = err && err.error === 'auth' ? 'auth' : 'error';
      render();
    });
  }

  /* ---------- timer ---------- */
  function startTimer() {
    if (TIMER) window.clearInterval(TIMER);
    TIMER = window.setInterval(function () {
      if (VIEW !== 'cpp') return;
      if (LEFT > 0) LEFT--;
      var text = el('wf-timer-text');
      var ring = el('wf-ring');
      var total = CH[CH_INDEX].minutes * 60;
      if (text) text.textContent = clock(LEFT);
      if (ring) ring.setAttribute('stroke-dashoffset', String(107 * (1 - LEFT / total)));
      if (LEFT === 0) {
        var up = el('wf-timeup');
        if (up) up.textContent = T('timeUp');
        timeUp();
      }
    }, 1000);
  }

  /* ---------- shared markup ---------- */
  function mark(size) {
    return '<span class="wf-mark" aria-hidden="true"><svg viewBox="0 0 32 32" width="' + (size || 20) + '" height="' + (size || 20) + '" fill="none"><path d="M4 8h4l3 12 3-9 3 9 3-12h4l-5 16h-4l-2-6-2 6H9L4 8Z" fill="currentColor"/></svg></span>';
  }
  function globeIcon() {
    return '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 3 2.5 15 0 18M12 3c-2.5 3-2.5 15 0 18"/></svg>';
  }
  function themeIcon() {
    return THEME === 'dark'
      ? '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.2 5.2l1.6 1.6M17.2 17.2l1.6 1.6M18.8 5.2l-1.6 1.6M6.8 17.2l-1.6 1.6"/></svg>'
      : '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M20 14.4A8.2 8.2 0 1 1 9.6 4a6.6 6.6 0 0 0 10.4 10.4Z"/></svg>';
  }

  function header() {
    var tabs = [['home', T('navHome')], ['cpp', T('navCpp')], ['net', T('navNet')], ['progress', T('navProgress')], ['log', T('navLog')]];
    var nav = tabs.map(function (tab) {
      var active = VIEW === tab[0];
      return '<button type="button" class="wf-nav-item' + (active ? ' is-active' : '') + '"' +
        (active ? ' aria-current="page"' : '') +
        ' onclick="wfGo(\'' + tab[0] + '\')">' + esc(tab[1]) + '</button>';
    }).join('');
    return '<div class="wf-brandbar"><div class="wf-shell wf-brandbar-in">' +
        '<img class="wf-banner" src="assets/banner.jpg" alt="' + esc(T('bannerAlt')) + '" width="1000" height="198" decoding="async">' +
      '</div></div>' +
      '<header class="wf-topbar">' +
      '<div class="wf-topbar-in">' +
        '<button type="button" class="wf-brand" onclick="wfGo(\'home\')" aria-label="' + esc(T('brand')) + '">' +
          mark(20) +
          '<span class="wf-brand-text"><span class="wf-brand-name">' + esc(T('brand')) + '</span>' +
          '<span class="wf-brand-sub">' + esc(T('brandSub')) + '</span></span>' +
        '</button>' +
        '<nav class="wf-nav" aria-label="' + esc(T('ariaNav')) + '">' + nav + '</nav>' +
        '<div class="wf-actions">' +
          '<button type="button" class="wf-icon-btn" onclick="wfTheme()" aria-label="' + esc(T('themeToggle')) + '" title="' + esc(T('themeToggle')) + '">' + themeIcon() + '</button>' +
          '<button type="button" class="wf-lang" onclick="wfLang()" aria-label="' + esc(T('langLabel')) + '">' + globeIcon() + esc(T('langButton')) + '</button>' +
        '</div>' +
      '</div>' +
      '</header>';
  }

  function footer() {
    var links = [['home', T('navHome')], ['progress', T('navProgress')], ['log', T('navLog')]];
    return '<footer class="wf-footer"><div class="wf-shell">' +
      '<div class="wf-footer-grid">' +
        '<div><div class="wf-footer-brand">' + mark(18) +
          '<span class="wf-brand-text"><span class="wf-brand-name">' + esc(T('brand')) + '</span>' +
          '<span class="wf-brand-sub">' + esc(T('brandSub')) + '</span></span></div>' +
          '<p>' + esc(T('footerNote')) + '</p></div>' +
        '<div><h4>' + esc(T('footerLinks')) + '</h4><div class="wf-footer-links">' +
          links.map(function (link) {
            return '<button type="button" class="wf-footer-link" onclick="wfGo(\'' + link[0] + '\')">' + esc(link[1]) + '</button>';
          }).join('') + '</div></div>' +
        '<div><h4>' + esc(T('footerPaths')) + '</h4><div class="wf-footer-links">' +
          '<button type="button" class="wf-footer-link" onclick="wfGo(\'cpp\')">' + esc(T('navCpp')) + '</button>' +
          '<button type="button" class="wf-footer-link" onclick="wfGo(\'net\')">' + esc(T('navNet')) + '</button>' +
          '</div></div>' +
      '</div>' +
      '<div class="wf-footer-bottom"><span>' + esc(T('brand')) + ' · ' + esc(T('footerRights')) + '</span>' +
      '<span>' + esc(T('footerOrg')) + '</span></div>' +
      '</div></footer>';
  }

  /* ---------- progress data ---------- */
  function rowsFor(name) {
    var key = String(name || '').trim().toLowerCase();
    if (!key) return { attempts: [], help: [] };
    var attempts = (LOG.attempts || []).filter(function (row) {
      return String(row[1] || '').trim().toLowerCase() === key;
    });
    var help = (LOG.help || []).filter(function (row) {
      return String(row[1] || '').trim().toLowerCase() === key;
    });
    return { attempts: attempts, help: help };
  }

  function ratio(row) {
    var passed = Number(row[4]) || 0;
    var total = Number(row[5]) || 0;
    return total > 0 ? passed / total : 0;
  }

  function streakOf(rows) {
    var days = {};
    rows.forEach(function (row) {
      var stamp = String(row[0] || '').slice(0, 10);
      if (stamp) days[stamp] = true;
    });
    var list = Object.keys(days).sort().reverse();
    if (!list.length) return 0;
    var count = 1;
    var cursor = new Date(list[0] + 'T00:00:00');
    for (var i = 1; i < list.length; i++) {
      var prev = new Date(cursor.getTime() - 86400000);
      if (todayKey(prev) === list[i]) { count++; cursor = prev; } else break;
    }
    return count;
  }

  function progressOf(name) {
    var pack = rowsFor(name);
    var rows = pack.attempts;
    var items = {};
    var bestRatio = 0;
    var bestLabel = '—';
    rows.forEach(function (row) {
      var item = String(row[3] || '');
      var r = ratio(row);
      if (!items[item] || r > items[item].ratio) {
        items[item] = { name: item, passed: Number(row[4]) || 0, total: Number(row[5]) || 0, ratio: r };
      }
      if (r > bestRatio) { bestRatio = r; bestLabel = (Number(row[4]) || 0) + '/' + (Number(row[5]) || 0); }
    });
    var bars = Object.keys(items).map(function (k) { return items[k]; })
      .sort(function (a, b) { return b.ratio - a.ratio; });
    return {
      attempts: rows.length,
      help: pack.help.length,
      best: bestLabel,
      bestRatio: bestRatio,
      streak: streakOf(rows),
      items: bars,
      recent: rows.slice(0, 6)
    };
  }

  function tiles(list) {
    return '<div class="wf-tiles">' + list.map(function (tile) {
      return '<div class="wf-tile' + (tile.tone ? ' wf-tile-' + tile.tone : '') + '">' +
        '<span class="wf-tile-label">' + esc(tile.label) + '</span>' +
        '<span class="wf-tile-value" dir="ltr">' + esc(tile.value) + '</span>' +
        (tile.sub ? '<span class="wf-tile-sub">' + esc(tile.sub) + '</span>' : '') +
        '</div>';
    }).join('') + '</div>';
  }

  function barsHtml(items) {
    if (!items.length) return '';
    return '<div class="wf-bars">' + items.map(function (item) {
      var pct = Math.round(item.ratio * 100);
      return '<div class="wf-bar-row">' +
        '<span class="wf-bar-name">' + esc(item.name) + '</span>' +
        '<span class="wf-bar-track"><span class="wf-bar-fill' + (pct >= 100 ? ' is-full' : '') + '" style="width:' + Math.max(4, pct) + '%"></span></span>' +
        '<span class="wf-bar-value" dir="ltr">' + esc(item.passed + '/' + item.total) + '</span>' +
        '</div>';
    }).join('') + '</div>';
  }

  function stateHtml(kind, title, text, action) {
    var icon = kind === 'error' ? '!' : kind === 'empty' ? '·' : '…';
    return '<div class="wf-state wf-state-' + kind + '">' +
      '<span class="wf-state-icon">' + icon + '</span>' +
      (title ? '<strong>' + esc(title) + '</strong>' : '') +
      (text ? '<p>' + esc(text) + '</p>' : '') +
      (action || '') + '</div>';
  }
  /* ---------- home ---------- */
  var SAMPLE = [
    '<span class="c-cm"># sum-two.py</span>',
    '<span class="c-nm">numbers</span> = input().split()',
    '<span class="c-nm">a</span> = int(numbers[0])',
    '<span class="c-nm">b</span> = int(numbers[1])',
    '',
    'print(<span class="c-nm">a</span> + <span class="c-nm">b</span>)'
  ].join('\n');

  function heroCard() {
    var chips = ['1', '2', '3', '4'].map(function (n) {
      return '<span class="wf-testchip is-pass">✓ ' + esc(T('test')) + ' ' + n + '</span>';
    }).join('');
    return '<div class="wf-hero-art">' +
      '<span class="wf-orb wf-orb-a"></span><span class="wf-orb wf-orb-b"></span>' +
      '<div class="wf-codecard">' +
        '<div class="wf-codecard-bar"><span class="wf-dots"><i></i><i></i><i></i></span>' +
        '<span class="wf-codecard-title">' + esc(T('heroCardFile')) + '</span>' +
        '<span class="wf-pill is-pass" style="margin-inline-start:auto">4/4</span></div>' +
        '<pre class="wf-codecard-body">' + SAMPLE + '</pre>' +
        '<div class="wf-codecard-foot">' + chips + '</div>' +
      '</div></div>';
  }

  function pathCard(id, title, lead, bullets, meta) {
    var icon = id === 'cpp'
      ? '<path d="M9 7l-5 5 5 5M15 7l5 5-5 5"/>'
      : '<rect x="3" y="4" width="7" height="6" rx="1.5"/><rect x="14" y="14" width="7" height="6" rx="1.5"/><path d="M6.5 10v4h11v-4"/><circle cx="6.5" cy="17" r="1.6"/>';
    var num = id === 'cpp' ? '01' : '02';
    return '<article class="wf-path-card wf-path-' + id + '">' +
      '<span class="wf-path-num" aria-hidden="true">' + num + '</span>' +
      '<div class="wf-path-icon"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + icon + '</svg></div>' +
      '<h3>' + esc(title) + '</h3><p>' + esc(lead) + '</p>' +
      '<ul class="wf-ticks">' + bullets.map(function (b) {
        return '<li><svg class="wf-tick" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>' + esc(b) + '</li>';
      }).join('') + '</ul>' +
      '<div class="wf-path-foot"><span class="wf-path-meta">' + esc(meta) + '</span>' +
      '<button type="button" class="wf-btn wf-btn-ghost wf-btn-sm" onclick="wfGo(\'' + id + '\')">' + esc(T('open')) + '</button></div>' +
      '</article>';
  }

  function progressPanel() {
    var head = '<div class="wf-panel-head"><div><h2 class="wf-h2">' + esc(T('progressTitle')) + '</h2>' +
      '<p>' + esc(T('progressLead')) + '</p></div>' +
      '<button type="button" class="wf-btn wf-btn-ghost wf-btn-sm" onclick="wfGo(\'progress\')">' + esc(T('progDetails')) + '</button></div>';
    var body;
    if (!STUDENT) {
      body = stateHtml('empty', '', T('progNoName'),
        '<button type="button" class="wf-btn wf-btn-primary wf-btn-sm" onclick="wfGo(\'home\')">' + esc(T('progStart')) + '</button>');
    } else if (LOG_STATE === 'loading' || LOG_STATE === 'idle') {
      body = '<div class="wf-skeleton"><div class="wf-skeleton-row"></div><div class="wf-skeleton-row"></div></div>';
    } else {
      var prog = progressOf(STUDENT);
      if (!prog.attempts) {
        body = stateHtml('empty', esc(STUDENT), T('progEmpty'),
          '<button type="button" class="wf-btn wf-btn-primary wf-btn-sm" onclick="wfGo(\'cpp\')">' + esc(T('progStart')) + '</button>');
      } else {
        body = tiles([
          { label: T('progAttempts'), value: String(prog.attempts), tone: 'brand' },
          { label: T('progBest'), value: prog.best, tone: 'ok' },
          { label: T('progHelp'), value: String(prog.help), tone: prog.help ? 'warn' : '' },
          { label: T('progStreak'), value: String(prog.streak), sub: T('progDay') }
        ]) + barsHtml(prog.items);
      }
    }
    return '<div class="wf-panel">' + head + body + '</div>';
  }

  function viewHome() {
    var attempts = (LOG.attempts || []).length;
    return '<section class="wf-hero"><div class="wf-shell wf-hero-grid">' +
        '<div class="wf-hero-copy">' +
          '<span class="wf-eyebrow">' + esc(T('heroEyebrow')) + '</span>' +
          '<h1 class="wf-display" style="margin-top:16px">' + esc(T('heroTitle')) + '</h1>' +
          '<p class="wf-lead">' + esc(T('heroLead')) + '</p>' +
          '<div class="wf-hero-form">' +
            '<label class="wf-input-field"><span class="wf-input-icon"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="12" cy="8" r="3.4"/><path d="M4.8 20c.9-3.4 3.7-5.2 7.2-5.2s6.3 1.8 7.2 5.2"/></svg></span>' +
            '<input type="text" id="wf-name" value="' + esc(STUDENT) + '" placeholder="' + esc(T('namePlaceholder')) + '" aria-label="' + esc(T('nameLabel')) + '" oninput="wfName(this.value)"></label>' +
            '<button type="button" class="wf-btn wf-btn-primary" onclick="wfGo(\'cpp\')">' + esc(T('heroCta')) + '</button>' +
          '</div>' +
          '<p class="wf-hintline">' + esc(T('nameHint')) + '</p>' +
          '<div class="wf-hero-stats">' +
            '<div class="wf-hero-stat"><strong>' + CH.length + '</strong><span>' + esc(T('statCpp')) + '</span></div>' +
            '<div class="wf-hero-stat"><strong>' + NET.length + '</strong><span>' + esc(T('statNet')) + '</span></div>' +
            '<div class="wf-hero-stat"><strong>' + attempts + '</strong><span>' + esc(T('statLive')) + '</span></div>' +
          '</div>' +
        '</div>' + heroCard() +
      '</div></section>' +
      '<section class="wf-section"><div class="wf-shell">' +
        '<div class="wf-section-head"><h2 class="wf-h2">' + esc(T('pathsTitle')) + '</h2><p>' + esc(T('pathsLead')) + '</p></div>' +
        '<div class="wf-path-grid">' +
          pathCard('cpp', T('pathCppTitle'), T('pathCppLead'), [T('bulletsCpp1'), T('bulletsCpp2'), T('bulletsCpp3')], CH.length + ' · 5–8 ' + T('minutes')) +
          pathCard('net', T('pathNetTitle'), T('pathNetLead'), [T('bulletsNet1'), T('bulletsNet2'), T('bulletsNet3')], NET.length + ' · 4–6 ' + T('minutes')) +
        '</div>' +
      '</div></section>' +
      '<section class="wf-section wf-section-tint"><div class="wf-shell">' + progressPanel() + '</div></section>' +
      '<section class="wf-section"><div class="wf-shell">' +
        '<div class="wf-honesty">' +
          '<div class="wf-honesty-head"><h2 class="wf-h2">' + esc(T('honestyTitle')) + '</h2><p>' + esc(T('honestyBody')) + '</p></div>' +
          '<div class="wf-honesty-grid">' +
            '<div class="wf-honesty-col wf-honesty-yes"><span class="wf-honesty-label"><span class="wf-dot"></span>' + esc(T('honestySupported')) + '</span><p>' + esc(T('supportedList')) + '</p></div>' +
            '<div class="wf-honesty-col wf-honesty-no"><span class="wf-honesty-label"><span class="wf-dot"></span>' + esc(T('honestyMissing')) + '</span><p>' + esc(T('missingList')) + '</p></div>' +
          '</div>' +
        '</div>' +
      '</div></section>' +
      '<section class="wf-section"><div class="wf-shell">' +
        '<div class="wf-section-head"><h2 class="wf-h2">' + esc(T('howTitle')) + '</h2></div>' +
        '<ol class="wf-steps">' +
          '<li><span class="wf-step-num">1</span><p>' + esc(T('how1')) + '</p></li>' +
          '<li><span class="wf-step-num">2</span><p>' + esc(T('how2')) + '</p></li>' +
          '<li><span class="wf-step-num">3</span><p>' + esc(T('how3')) + '</p></li>' +
        '</ol>' +
      '</div></section>';
  }

  /* ---------- cpp path ---------- */
  function hintHtml(ch) {
    return '<div class="wf-hintbox"><div class="wf-hintbox-head"><span class="wf-hintbox-title">' + esc(T('hintTitle')) + '</span>' +
      '<span class="wf-hintbox-note">' + esc(T('hintNote')) + '</span></div>' +
      '<code class="wf-hintbox-code" dir="ltr">' + esc(ch.marker) + '</code>' +
      '<p class="wf-hintbox-text">' + esc(ch.hint[LANG]) + '</p></div>';
  }

  function answerHtml(ch) {
    return '<div class="wf-answer"><div class="wf-answer-head"><span class="wf-answer-title">' + esc(T('correctAnswer')) + '</span>' +
      '<span class="wf-pill is-help">' + esc(T('logTimeout')) + '</span></div>' +
      '<pre class="wf-answer-code" dir="ltr">' + esc(ch.solution) + '</pre>' +
      '<div class="wf-answer-foot"><button type="button" class="wf-btn wf-btn-solid" onclick="wfNewAttempt()">' + esc(T('newAttempt')) + '</button>' +
      '<span class="wf-answer-note">' + esc(T('newAttemptNote')) + '</span></div></div>';
  }

  function viewCpp() {
    var ch = CH[CH_INDEX];
    var chips = CH.map(function (item, i) {
      return '<button type="button" class="wf-chip' + (i === CH_INDEX ? ' is-active' : '') + '" onclick="wfChallenge(' + i + ')"' +
        (i === CH_INDEX ? ' aria-current="true"' : '') + '>' +
        '<span class="wf-chip-num">' + item.index + '</span>' +
        '<span class="wf-chip-body"><span class="wf-chip-title">' + esc(item.title[LANG]) + '</span>' +
        '<span class="wf-chip-meta">' + item.minutes + ' ' + esc(T('minutes')) + ' · ' + item.tests.length + ' ' + esc(T('testsCount')) + '</span></span></button>';
    }).join('');
    var lines = CODE.split('\n').length;
    var gutter = '';
    for (var i = 1; i <= lines; i++) gutter += '<span>' + i + '</span>';
    var total = ch.minutes * 60;
    var timedOut = !!TIMED_OUT[CH_INDEX];
    return '<div class="wf-screen"><div class="wf-shell">' +
      '<header class="wf-screen-head"><div><span class="wf-eyebrow">' + esc(T('eyebrowCpp')) + '</span>' +
      '<h1>' + esc(T('cppTitle')) + '</h1><p>' + esc(T('cppLead')) + '</p></div></header>' +
      '<div class="wf-chips">' + chips + '</div>' +
      '<div class="wf-workbench">' +
        '<aside class="wf-brief"><span class="wf-chip-label">' + esc(T('challenge')) + ' ' + ch.index + '</span>' +
          '<h2>' + esc(ch.title[LANG]) + '</h2><p class="wf-brief-text">' + esc(ch.brief[LANG]) + '</p>' +
          '<div class="wf-example">' +
            '<div class="wf-example-row"><span>' + esc(T('input')) + '</span><code dir="ltr">' + esc(ch.example.input) + '</code></div>' +
            '<div class="wf-example-row"><span>' + esc(T('output')) + '</span><code dir="ltr">' + esc(ch.example.output) + '</code></div>' +
            '<p class="wf-example-note">' + esc(ch.example.note[LANG]) + '</p></div>' +
          '<p class="wf-hint"><span class="wf-hint-label">?</span>' + esc(ch.hint[LANG]) + '</p></aside>' +
        '<section class="wf-editor-panel">' +
          '<div class="wf-editor-bar"><span class="wf-editor-title"><span class="wf-editor-dots"><i></i><i></i><i></i></span>' + esc(T('editor')) + '</span>' +
            '<span class="wf-timer" aria-label="' + esc(T('timeLeft')) + '"><svg width="40" height="40" viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="17" fill="none" stroke="rgba(255,255,255,0.16)" stroke-width="3"/>' +
            '<circle id="wf-ring" cx="20" cy="20" r="17" fill="none" stroke="url(#wf-grad)" stroke-width="3" stroke-linecap="round" stroke-dasharray="107" stroke-dashoffset="' + (107 * (1 - LEFT / total)) + '" transform="rotate(-90 20 20)"/>' +
            '<defs><linearGradient id="wf-grad" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#86efac"/><stop offset="100%" stop-color="#16a34a"/></linearGradient></defs></svg>' +
            '<span class="wf-timer-text" id="wf-timer-text" dir="ltr">' + clock(LEFT) + '</span></span></div>' +
          '<div class="wf-code"><div class="wf-gutter" id="wf-gutter">' + gutter + '</div>' +
            '<textarea class="wf-code-area" id="wf-code" dir="ltr" spellcheck="false" aria-label="' + esc(T('editor')) + '"' + (timedOut ? ' readonly' : '') + ' oninput="wfCode(this.value)" onscroll="wfSyncScroll(this)">' + esc(CODE) + '</textarea></div>' +
          '<div class="wf-run-row">' +
            '<button type="button" class="wf-btn wf-btn-run" onclick="wfRun()"' + (timedOut ? ' disabled' : '') + '>' + esc(T('run')) + '</button>' +
            '<button type="button" class="wf-btn wf-btn-ghost" onclick="wfHelp()">' + esc(T('askHelp')) + '</button>' +
            '<button type="button" class="wf-btn wf-btn-quiet" onclick="wfReset()">' + esc(T('reset')) + '</button>' +
            (DEMO_MODE ? '<button type="button" class="wf-btn wf-btn-quiet" onclick="wfSolution()">' + esc(T('solution')) + '</button>' : '') +
          '</div>' +
          (HELP_SENT ? '<p class="wf-toast">' + esc(T('helpSent')) + '</p>' : '') +
          '<p class="wf-timeup" id="wf-timeup">' + (timedOut ? esc(T('timeUp')) : '') + '</p>' +
          '<div id="wf-hint-slot">' + (SHOW_HINT && !timedOut ? hintHtml(ch) : '') + '</div>' +
          (timedOut ? answerHtml(ch) : '') +
        '</section>' +
      '</div>' +
      '<section class="wf-results"><div class="wf-results-head"><h2>' + esc(T('results')) + '</h2><span class="wf-engine">' + esc(T('judgeEngine')) + '</span></div>' +
      '<div id="wf-results">' + resultsHtml() + '</div></section>' +
      '</div></div>';
  }

  var JUDGE_AR = {
    'no code': 'لا يوجد كود',
    'unterminated string literal': 'نص غير مغلق',
    'unexpected indent': 'إزاحة غير متوقعة في أول السطر',
    'this line is indented to a level no block opened': 'إزاحة هذا السطر لا تطابق أي كتلة مفتوحة',
    'expected a new line after ":"': 'بعد النقطتين يجب أن يبدأ سطر جديد',
    'expected an indented block': 'بعد النقطتين يجب أن تكون الكتلة مُزاحة',
    'def is outside the supported subset; keep the program at the top level': 'تعريف الدوال (def) خارج الجزء المدعوم؛ اكتب البرنامج في المستوى الأول',
    'class is outside the supported subset': 'الكلاسات خارج الجزء المدعوم',
    'import is outside the supported subset': 'الاستيراد (import) خارج الجزء المدعوم',
    'lambda is outside the supported subset': 'lambda خارج الجزء المدعوم',
    'try/except is outside the supported subset': 'try/except خارج الجزء المدعوم',
    'with is outside the supported subset': 'with خارج الجزء المدعوم',
    'return is outside the supported subset; keep the program at the top level': 'return خارج الجزء المدعوم؛ اكتب البرنامج في المستوى الأول',
    'tuples are outside the supported subset': 'الصفوف (tuples) خارج الجزء المدعوم',
    'dicts and sets are outside the supported subset': 'القواميس والمجموعات خارج الجزء المدعوم',
    'keyword arguments are outside the supported subset': 'المعاملات المسماة (name=value) خارج الجزء المدعوم',
    'chained comparisons are outside the supported subset': 'المقارنات المتسلسلة خارج الجزء المدعوم',
    'member access is outside the supported subset; only method calls such as .split() are allowed': 'الوصول إلى الأعضاء خارج الجزء المدعوم؛ يُسمح فقط باستدعاء دوال مثل split()',
    'the program asked for more input than the test provides': 'البرنامج طلب مدخلات أكثر مما يوفره الاختبار',
    'the program ran too long and was stopped': 'البرنامج تجاوز الحد الزمني فأُوقف',
    'break outside a loop': 'break خارج حلقة',
    'continue outside a loop': 'continue خارج حلقة',
    'division by zero': 'قسمة على صفر',
    'cannot assign to this expression': 'لا يمكن الإسناد إلى هذا التعبير',
    'unsupported expression': 'تعبير غير مدعوم',
    'unsupported statement': 'جملة غير مدعومة'
  };

  function judgeText(message) {
    var text = String(message || '').trim();
    if (LANG !== 'ar') return text;
    if (JUDGE_AR[text]) return JUDGE_AR[text];
    var m = /^name "(.+)" is not defined$/.exec(text);
    if (m) return 'الاسم ' + m[1] + ' غير معرّف؛ عرّفه قبل استخدامه';
    m = /^(.+)\(\) is not a supported function$/.exec(text);
    if (m) return 'الدالة ' + m[1] + '() غير مدعومة هنا';
    m = /^index (.+) is outside the (list|text)$/.exec(text);
    if (m) return 'الفهرس ' + m[1] + ' خارج حدود ' + (m[2] === 'list' ? 'القائمة' : 'النص');
    m = /^int\(\) cannot read "(.+)" as a whole number$/.exec(text);
    if (m) return 'الدالة int() لا تقرأ "' + m[1] + '" كعدد صحيح';
    m = /^a for loop needs (.+), not (.+)$/.exec(text);
    if (m) return 'الحلقة for تحتاج range() أو قائمة أو نصًا';
    return text;
  }

  function resultsHtml() {
    if (!OUTCOMES) {
      if (TIMED_OUT[CH_INDEX]) {
        return '<div class="wf-callout"><strong>' + esc(T('timeUpTitle')) + '</strong><p>' + esc(T('timeUpNoScore')) + '</p></div>';
      }
      return '<div class="wf-results-empty"><span class="wf-results-empty-icon">▶</span><p>' + esc(T('notRun')) + '</p></div>';
    }
    var passed = OUTCOMES.filter(function (o) { return o.pass; }).length;
    var allPassed = passed === OUTCOMES.length;
    var blocked = null;
    for (var i = 0; i < OUTCOMES.length; i++) { if (OUTCOMES[i].status !== 'ok') { blocked = OUTCOMES[i]; break; } }
    var html = '<div class="wf-summary ' + (allPassed ? 'is-pass' : 'is-fail') + '"><span class="wf-summary-count" dir="ltr">' + passed + '/' + OUTCOMES.length + '</span><span>' + esc(allPassed ? T('summaryPass') : T('summaryFail')) + '</span></div>';
    if (blocked) {
      var kind = blocked.status === 'timeout' ? T('judgeTimeout') : blocked.status === 'runtime' ? T('judgeRuntime') : T('judgeUnsupported');
      html += '<div class="wf-callout"><strong>' + esc(kind) + '</strong><p>' + esc(judgeText(blocked.message)) + (blocked.line ? ' · ' + esc(T('judgeLine')) + ' ' + blocked.line : '') + '</p>' +
        '<p class="wf-callout-hint">' + esc(T('judgeHint')) + '</p>' +
        '<a class="wf-link" href="https://www.onlinegdb.com/online_python_compiler" target="_blank" rel="noreferrer noopener">' + esc(T('runInCompiler')) + '</a>' +
        '<span class="wf-callout-note">' + esc(T('runInCompilerHint')) + '</span></div>';
    }
    html += '<ul class="wf-test-list">' + OUTCOMES.map(function (item, index) {
      return '<li class="wf-test ' + (item.pass ? 'is-pass' : 'is-fail') + '">' +
        '<div class="wf-test-head"><span class="wf-test-num">' + esc(T('test')) + ' ' + (index + 1) + '</span>' +
        '<span class="wf-pill ' + (item.pass ? 'is-pass' : 'is-fail') + '">' + esc(item.pass ? T('passed') : T('failed')) + '</span></div>' +
        '<div class="wf-test-grid">' +
          '<div><span class="wf-test-label">' + esc(T('input')) + '</span><code dir="ltr">' + esc(item.input.replace(/\n/g, ' ⏎ ')) + '</code></div>' +
          '<div><span class="wf-test-label">' + esc(T('expected')) + '</span><code dir="ltr">' + esc(item.expected) + '</code></div>' +
          '<div><span class="wf-test-label">' + esc(T('actual')) + '</span><code dir="ltr">' + esc(item.actual === '' ? '—' : item.actual) + '</code></div>' +
        '</div></li>';
    }).join('') + '</ul>';
    return html;
  }

  /* ---------- networks path ---------- */
  function viewNet() {
    var task = NET[NET_INDEX];
    if (!NETVALS) NETVALS = defaults(NET_INDEX);
    var live = checkNetwork(NETVALS.A.ip, NETVALS.A.mask, NETVALS.B.ip, NETVALS.B.mask, task.lockIps, task.devices[0].ip, task.devices[1].ip);
    var link = NETRESULT ? NETRESULT.ok : null;
    var chips = NET.map(function (item, i) {
      return '<button type="button" class="wf-chip' + (i === NET_INDEX ? ' is-active' : '') + '" onclick="wfNetTask(' + i + ')"' +
        (i === NET_INDEX ? ' aria-current="true"' : '') + '>' +
        '<span class="wf-chip-num">' + (i + 1) + '</span><span class="wf-chip-body"><span class="wf-chip-title">' + esc(item.title[LANG].replace(/^.*?—\s*/, '')) + '</span>' +
        '<span class="wf-chip-meta">' + esc(T('devicesPair')) + '</span></span></button>';
    }).join('');
    var switchSvg = '<div class="wf-switch' + (link === true ? ' is-ok' : link === false ? ' is-bad' : '') + '"><svg viewBox="0 0 180 110" class="wf-switch-svg" aria-hidden="true">' +
      '<line x1="0" y1="55" x2="52" y2="55" class="wf-cable"/><line x1="128" y1="55" x2="180" y2="55" class="wf-cable"/>' +
      '<rect x="52" y="28" width="76" height="54" rx="10" class="wf-switch-body"/>' +
      '<rect x="64" y="44" width="12" height="9" rx="2" class="wf-port"/><rect x="84" y="44" width="12" height="9" rx="2" class="wf-port"/><rect x="104" y="44" width="12" height="9" rx="2" class="wf-port"/>' +
      '<text x="90" y="72" text-anchor="middle" class="wf-switch-label">SW</text>' +
      (link ? '<circle r="3.2" class="wf-packet"><animateMotion dur="1.8s" repeatCount="indefinite" path="M0,55 H180"/></circle>' : '') +
      '</svg></div>';
    var cards = task.devices.map(function (device, i) {
      var state = link === true ? T('connected') : link === false ? T('disconnected') : T('notChecked');
      var stateClass = link === true ? ' is-ok' : link === false ? ' is-bad' : '';
      return (i === 1 ? switchSvg : '') +
        '<div class="wf-device' + stateClass + '">' +
          '<div class="wf-device-head"><span class="wf-device-badge">' + device.id + '</span><span class="wf-device-name">' + esc(device.name[LANG]) + '</span>' +
          '<span class="wf-device-state' + stateClass + '">' + esc(state) + '</span></div>' +
          '<label class="wf-field"><span>' + esc(T('ipLabel')) + '</span><input dir="ltr" value="' + esc(NETVALS[device.id].ip) + '" ' + (task.lockIps ? 'disabled' : '') + ' oninput="wfNetField(\'' + device.id + '\',\'ip\',this.value)"></label>' +
          '<label class="wf-field"><span>' + esc(T('maskLabel')) + '</span><input dir="ltr" value="' + esc(NETVALS[device.id].mask) + '" oninput="wfNetField(\'' + device.id + '\',\'mask\',this.value)"></label>' +
          '<div class="wf-device-net"><span>' + esc(T('networkOf')) + '</span><code dir="ltr">' + esc(device.id === 'A' ? live.networkA : live.networkB) + '</code></div>' +
        '</div>';
    }).join('');
    return '<div class="wf-screen"><div class="wf-shell">' +
      '<header class="wf-screen-head"><div><span class="wf-eyebrow">' + esc(T('eyebrowNet')) + '</span>' +
      '<h1>' + esc(T('netTitle')) + '</h1><p>' + esc(T('netLead')) + '</p></div></header>' +
      '<div class="wf-chips">' + chips + '</div>' +
      '<section class="wf-net-task"><h2>' + esc(task.title[LANG]) + '</h2><p>' + esc(task.lead[LANG]) + '</p>' +
        '<div class="wf-net-board">' + cards + '</div>' +
        '<div class="wf-net-actions"><button type="button" class="wf-btn wf-btn-solid" onclick="wfNetCheck()">' + esc(T('checkConn')) + '</button>' +
        '<button type="button" class="wf-btn wf-btn-quiet" onclick="wfNetReset()">' + esc(T('resetTask')) + '</button>' +
        '<span class="wf-net-hint">' + esc(T('netHint')) + '</span></div>' +
        '<div id="wf-net-result">' + netResultHtml() + '</div>' +
      '</section></div></div>';
  }

  function netResultHtml() {
    if (!NETRESULT) return '';
    var r = NETRESULT;
    var html = '<div class="wf-ping ' + (r.ok ? 'is-ok' : 'is-bad') + '"><span class="wf-ping-icon">' + (r.ok ? '✓' : '✕') + '</span><div>' +
      '<strong>' + esc(r.ok ? T('pingOk') : T('pingFail')) + '</strong><span>' + esc(r.ok ? T('ping') + ' A ↔ B' : T('netSummaryFail')) + '</span></div>' +
      '<span class="wf-pill ' + (r.ok ? 'is-pass' : 'is-fail') + '" style="margin-inline-start:auto" dir="ltr">' +
      r.rules.filter(function (x) { return x.ok; }).length + '/' + r.rules.length + '</span></div>';
    html += '<ul class="wf-rules">' + r.rules.map(function (rule) {
      var name = T('rule' + rule.id.charAt(0).toUpperCase() + rule.id.slice(1));
      var fail = T('rule' + rule.id.charAt(0).toUpperCase() + rule.id.slice(1) + 'Fail');
      return '<li class="' + (rule.ok ? 'is-ok' : 'is-bad') + '"><span class="wf-rule-icon">' + (rule.ok ? '✓' : '✕') + '</span>' +
        '<div><span class="wf-rule-name">' + esc(name) + '</span>' + (rule.ok ? '' : '<span class="wf-rule-detail">' + esc(fail) + '</span>') + '</div>' +
        '<span class="wf-pill ' + (rule.ok ? 'is-pass' : 'is-fail') + '">' + esc(rule.ok ? T('rulePass') : T('ruleFail')) + '</span></li>';
    }).join('') + '</ul>';
    return html;
  }

  function defaults(index) {
    var task = NET[index];
    return {
      A: { ip: task.devices[0].ip, mask: task.devices[0].mask },
      B: { ip: task.devices[1].ip, mask: task.devices[1].mask }
    };
  }
  /* ---------- log (teacher) ---------- */
  function studentCards() {
    var map = {};
    (LOG.attempts || []).forEach(function (row) {
      var name = String(row[1] || '').trim() || T('anonymous');
      if (!map[name]) map[name] = { name: name, count: 0, best: 0, bestLabel: '—', last: '' };
      var entry = map[name];
      entry.count++;
      var r = ratio(row);
      if (r > entry.best) { entry.best = r; entry.bestLabel = (Number(row[4]) || 0) + '/' + (Number(row[5]) || 0); }
      if (String(row[0]) > entry.last) entry.last = String(row[0]);
    });
    var list = Object.keys(map).map(function (k) { return map[k]; })
      .sort(function (a, b) { return a.last < b.last ? 1 : -1; })
      .slice(0, 8);
    if (!list.length) return '';
    return '<h2 class="wf-h3" style="margin:0 0 12px">' + esc(T('logStudentsTitle')) + '</h2>' +
      '<div class="wf-students">' + list.map(function (s) {
        return '<button type="button" class="wf-student-card" onclick="wfStudent(' + JSON.stringify(s.name).replace(/"/g, '&quot;') + ')">' +
          '<strong>' + esc(s.name) + '</strong>' +
          '<span class="wf-student-meta"><span>' + esc(T('logAttemptsTotal')) + ' <b>' + s.count + '</b></span>' +
          '<span>' + esc(T('logBestOf')) + ' <b dir="ltr">' + esc(s.bestLabel) + '</b></span></span></button>';
      }).join('') + '</div>';
  }

  function filteredRows() {
    var query = LOG_QUERY.trim().toLowerCase();
    var rows = [];
    (LOG.attempts || []).forEach(function (row) { rows.push({ kind: 'attempt', row: row }); });
    (LOG.help || []).forEach(function (row) { rows.push({ kind: 'help', row: row }); });
    rows.sort(function (a, b) { return String(a.row[0]) < String(b.row[0]) ? 1 : -1; });
    return rows.filter(function (item) {
      if (LOG_FILTER === 'help' && item.kind !== 'help') return false;
      if (LOG_FILTER === 'pass' && !(item.kind === 'attempt' && ratio(item.row) >= 1)) return false;
      if (LOG_FILTER === 'fail' && !(item.kind === 'attempt' && ratio(item.row) < 1)) return false;
      if (query && String(item.row[1] || '').toLowerCase().indexOf(query) === -1) return false;
      return true;
    });
  }

  function logTableHtml() {
    if (LOG_STATE === 'loading') {
      return '<div class="wf-skeleton"><div class="wf-skeleton-row"></div><div class="wf-skeleton-row"></div><div class="wf-skeleton-row"></div></div>';
    }
    if (LOG_STATE === 'auth') {
      return stateHtml('empty', T('logAuthTitle'), T('logAuthNote'),
        '<button type="button" class="wf-btn wf-btn-ghost wf-btn-sm" onclick="wfRefresh()">' + esc(T('logRetry')) + '</button>');
    }
    if (LOG_STATE === 'error') {
      return stateHtml('error', T('logError'), T('logErrorHint'),
        '<button type="button" class="wf-btn wf-btn-ghost wf-btn-sm" onclick="wfRefresh()">' + esc(T('logRetry')) + '</button>');
    }
    var rows = filteredRows();
    if (!rows.length) {
      var emptyText = (LOG.attempts || []).length || (LOG.help || []).length ? T('logEmptyFilter') : T('logEmpty');
      return stateHtml('empty', '', emptyText,
        '<button type="button" class="wf-btn wf-btn-primary wf-btn-sm" onclick="wfGo(\'home\')">' + esc(T('backHome')) + '</button>');
    }
    var head = '<div class="wf-row wf-row-head"><span>' + esc(T('logStudent')) + '</span><span>' + esc(T('logPath')) + '</span>' +
      '<span>' + esc(T('logItem')) + '</span><span>' + esc(T('logTime')) + '</span><span>' + esc(T('logResult')) + '</span></div>';
    var body = rows.map(function (item) {
      var row = item.row;
      var time = String(row[0] || '');
      var pill = item.kind === 'help'
        ? '<span class="wf-pill is-help">' + esc(T('logHelp')) + '</span>'
        : String(row[8] || '') === 'timeout'
        ? '<span class="wf-pill is-help">' + esc(T('logTimeout')) + '</span>'
        : '<span class="wf-pill ' + (ratio(row) >= 1 ? 'is-pass' : 'is-fail') + '" dir="ltr">' + esc((Number(row[4]) || 0) + '/' + (Number(row[5]) || 0)) + '</span>';
      return '<div class="wf-row' + (item.kind === 'help' ? ' is-help' : '') + '">' +
        '<span class="wf-log-student" data-label="' + esc(T('logStudent')) + '">' + esc(row[1] || T('anonymous')) + '</span>' +
        '<span data-label="' + esc(T('logPath')) + '">' + esc(row[2] || '') + '</span>' +
        '<span class="wf-log-item" data-label="' + esc(T('logItem')) + '">' + esc(row[3] || '') + '</span>' +
        '<span class="wf-log-time" data-label="' + esc(T('logTime')) + '" dir="ltr">' + esc(shortStamp(time)) + '</span>' +
        '<span data-label="' + esc(T('logResult')) + '">' + pill + '</span></div>';
    }).join('');
    return '<div class="wf-table">' + head + body + '</div>';
  }

  function viewLog() {
    var attempts = (LOG.attempts || []).length;
    var passed = (LOG.attempts || []).filter(function (row) { return ratio(row) >= 1; }).length;
    var help = (LOG.help || []).length;
    var names = {};
    (LOG.attempts || []).forEach(function (row) { names[String(row[1] || '').trim()] = true; });
    var filters = [['all', T('logFilterAll')], ['pass', T('logFilterPass')], ['fail', T('logFilterFail')], ['help', T('logFilterHelp')]];
    return '<div class="wf-screen"><div class="wf-shell">' +
      '<div class="wf-screen-head"><div><span class="wf-eyebrow">' + esc(T('eyebrowLog')) + '</span>' +
        '<h1>' + esc(T('logTitle')) + '</h1><p>' + esc(T('logLead')) + '</p></div>' +
        '<button type="button" class="wf-btn wf-btn-ghost" onclick="wfRefresh()">' + esc(T('logRefresh')) + '</button></div>' +
      tiles([
        { label: T('logAttemptsTotal'), value: String(attempts), tone: 'brand' },
        { label: T('logPassedTotal'), value: String(passed), tone: 'ok' },
        { label: T('logHelpTotal'), value: String(help), tone: help ? 'warn' : '' },
        { label: T('logStudentsTotal'), value: String(Object.keys(names).length) }
      ]) +
      '<div style="margin-top:22px">' + (LOG_STATE === 'ok' ? studentCards() : '') + '</div>' +
      '<div class="wf-toolbar">' +
        '<div class="wf-segmented" role="tablist">' + filters.map(function (f) {
          return '<button type="button" class="wf-seg' + (LOG_FILTER === f[0] ? ' is-active' : '') + '" data-filter="' + f[0] + '" onclick="wfFilter(\'' + f[0] + '\')">' + esc(f[1]) + '</button>';
        }).join('') + '</div>' +
        '<label class="wf-search"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="11" cy="11" r="6.4"/><path d="M16 16l4.4 4.4"/></svg>' +
        '<input type="search" id="wf-search" value="' + esc(LOG_QUERY) + '" placeholder="' + esc(T('logSearchPlaceholder')) + '" aria-label="' + esc(T('logSearchPlaceholder')) + '" oninput="wfSearch(this.value)"></label>' +
      '</div>' +
      '<div id="wf-log-body">' + logTableHtml() + '</div>' +
      '<p class="wf-log-note">' + esc(LOG.source === 'sheet' ? T('logSheetNote') : T('logSessionNote')) + '</p>' +
      '</div></div>';
  }

  /* ---------- progress ---------- */
  function viewProgress() {
    var body;
    if (!STUDENT) {
      body = stateHtml('empty', T('progressTitle'), T('progNoName'),
        '<button type="button" class="wf-btn wf-btn-primary wf-btn-sm" onclick="wfGo(\'home\')">' + esc(T('progStart')) + '</button>');
    } else if (LOG_STATE === 'loading' || LOG_STATE === 'idle') {
      body = '<div class="wf-skeleton"><div class="wf-skeleton-row"></div><div class="wf-skeleton-row"></div></div>';
    } else {
      var prog = progressOf(STUDENT);
      if (!prog.attempts) {
        body = stateHtml('empty', esc(STUDENT), T('progEmpty'),
          '<button type="button" class="wf-btn wf-btn-primary wf-btn-sm" onclick="wfGo(\'cpp\')">' + esc(T('progStart')) + '</button>');
      } else {
        body = tiles([
          { label: T('progAttempts'), value: String(prog.attempts), tone: 'brand' },
          { label: T('progBest'), value: prog.best, tone: 'ok' },
          { label: T('progHelp'), value: String(prog.help), tone: prog.help ? 'warn' : '' },
          { label: T('progStreak'), value: String(prog.streak), sub: T('progDay') }
        ]) +
        '<h3 class="wf-h3" style="margin:24px 0 10px">' + esc(T('progItems')) + '</h3>' + barsHtml(prog.items) +
        '<h3 class="wf-h3" style="margin:24px 0 10px">' + esc(T('progRecent')) + '</h3>' +
        '<div class="wf-table">' +
          '<div class="wf-row wf-row-head"><span>' + esc(T('logItem')) + '</span><span>' + esc(T('logPath')) + '</span>' +
          '<span>' + esc(T('logTime')) + '</span><span>' + esc(T('logResult')) + '</span><span></span></div>' +
          prog.recent.map(function (row) {
            return '<div class="wf-row"><span data-label="' + esc(T('logItem')) + '">' + esc(row[3] || '') + '</span>' +
              '<span data-label="' + esc(T('logPath')) + '">' + esc(row[2] || '') + '</span>' +
              '<span class="wf-log-time" data-label="' + esc(T('logTime')) + '" dir="ltr">' + esc(shortStamp(row[0])) + '</span>' +
              '<span data-label="' + esc(T('logResult')) + '"><span class="wf-pill ' + (ratio(row) >= 1 ? 'is-pass' : 'is-fail') + '" dir="ltr">' + esc((Number(row[4]) || 0) + '/' + (Number(row[5]) || 0)) + '</span></span>' +
              '<span></span></div>';
          }).join('') +
        '</div>';
      }
    }
    return '<div class="wf-screen"><div class="wf-shell">' +
      '<div class="wf-screen-head"><div><span class="wf-eyebrow">' + esc(T('navProgress')) + '</span>' +
      '<h1>' + esc(T('progressTitle')) + '</h1><p>' + esc(T('progressLead')) + '</p></div>' +
      '<button type="button" class="wf-btn wf-btn-ghost" onclick="wfRefresh()">' + esc(T('logRefresh')) + '</button></div>' +
      '<div class="wf-panel">' + body + '</div></div></div>';
  }

  /* ---------- render ---------- */
  function render() {
    var dir = LANG === 'ar' ? 'rtl' : 'ltr';
    document.documentElement.setAttribute('dir', dir);
    document.documentElement.setAttribute('lang', LANG);
    document.documentElement.setAttribute('data-theme', THEME);
    var main = VIEW === 'home' ? viewHome()
      : VIEW === 'cpp' ? viewCpp()
      : VIEW === 'net' ? viewNet()
      : VIEW === 'progress' ? viewProgress()
      : viewLog();
    el('app').innerHTML = '<div class="wf-app">' +
      '<a class="wf-skip" href="#wf-main">' + esc(T('skipLink')) + '</a>' +
      header() + '<main id="wf-main">' + main + '</main>' + footer() +
      '</div><div id="wf-flash" class="wf-flash" role="status" aria-live="polite"></div>';
  }

  /* ---------- actions ---------- */
  window.wfGo = function (view) {
    VIEW = view;
    if (view === 'cpp') { LEFT = CH[CH_INDEX].minutes * 60; startTimer(); }
    if (view === 'net' && !NETVALS) NETVALS = defaults(NET_INDEX);
    render();
    if (view === 'log' || (view === 'progress' && LOG_STATE !== 'ok')) loadLog();
    window.scrollTo(0, 0);
  };
  window.wfLang = function () {
    LANG = LANG === 'ar' ? 'en' : 'ar';
    writeStore('wf-lang', LANG);
    render();
  };
  window.wfTheme = function () {
    THEME = THEME === 'dark' ? 'light' : 'dark';
    writeStore('wf-theme', THEME);
    render();
  };
  window.wfName = function (value) { STUDENT = value; writeStore('wf-student', value); };
  window.wfNameCommit = function () { if (VIEW === 'home' || VIEW === 'progress') render(); };
  window.wfChallenge = function (index) {
    CH_INDEX = index;
    CODE = TIMED_OUT[index] ? CH[index].solution : CH[index].starter;
    OUTCOMES = null;
    HELP_SENT = false;
    SHOW_HINT = false;
    LEFT = TIMED_OUT[index] ? 0 : CH[index].minutes * 60;
    render();
    startTimer();
  };
  window.wfCode = function (value) {
    CODE = value;
    var gutter = el('wf-gutter');
    if (gutter) {
      var count = value.split('\n').length;
      var html = '';
      for (var i = 1; i <= count; i++) html += '<span>' + i + '</span>';
      gutter.innerHTML = html;
    }
  };
  window.wfSyncScroll = function (area) {
    var gutter = el('wf-gutter');
    if (gutter) gutter.scrollTop = area.scrollTop;
  };
  window.wfNewAttempt = function () {
    TIMED_OUT[CH_INDEX] = false;
    CODE = CH[CH_INDEX].starter;
    OUTCOMES = null;
    SHOW_HINT = false;
    LEFT = CH[CH_INDEX].minutes * 60;
    render();
    startTimer();
  };
  window.wfReset = function () { CODE = TIMED_OUT[CH_INDEX] ? CH[CH_INDEX].solution : CH[CH_INDEX].starter; OUTCOMES = null; SHOW_HINT = false; render(); };
  window.wfSolution = function () { CODE = CH[CH_INDEX].solution; OUTCOMES = null; SHOW_HINT = false; render(); };
  window.wfRun = function () {
    var ch = CH[CH_INDEX];
    if (TIMED_OUT[CH_INDEX]) return;
    OUTCOMES = ch.tests.map(function (test) {
      var result = WFPy.run(CODE, test.input);
      var actual = WFPy.normalize(result.output);
      return {
        input: test.input,
        expected: test.expected,
        actual: actual,
        status: result.status,
        pass: result.status === 'ok' && actual === WFPy.normalize(test.expected),
        line: result.line,
        message: result.message
      };
    });
    var passed = OUTCOMES.filter(function (o) { return o.pass; }).length;
    SHOW_HINT = passed < ch.tests.length;
    var slot = el('wf-hint-slot');
    if (slot) slot.innerHTML = SHOW_HINT ? hintHtml(ch) : '';
    var box = el('wf-results');
    if (box) box.innerHTML = resultsHtml();
    saveAttempt({
      student: STUDENT,
      track: 'cpp',
      task: ch.index,
      path: T('navCpp'),
      item: ch.index + '. ' + ch.title[LANG],
      passed: passed,
      total: ch.tests.length,
      seconds: Math.min(ch.minutes * 60, Math.max(1, ch.minutes * 60 - LEFT)),
      code: CODE.replace(/\s+/g, ' ').slice(0, 280)
    });
    flash(T('savedAttempt'));
  };
  window.wfHelp = function () {
    var ch = CH[CH_INDEX];
    HELP_SENT = true;
    saveHelp({
      student: STUDENT,
      track: 'cpp',
      task: ch.index,
      path: T('navCpp'),
      item: ch.index + '. ' + ch.title[LANG],
      note: T('helpNote')
    });
    render();
    flash(T('helpSent'));
  };
  window.wfNetTask = function (index) { NET_INDEX = index; NETVALS = defaults(index); NETRESULT = null; render(); };
  window.wfNetField = function (device, field, value) {
    NETVALS[device][field] = value;
    var task = NET[NET_INDEX];
    var live = checkNetwork(NETVALS.A.ip, NETVALS.A.mask, NETVALS.B.ip, NETVALS.B.mask, task.lockIps, task.devices[0].ip, task.devices[1].ip);
    var codes = document.querySelectorAll('.wf-device-net code');
    if (codes.length === 2) { codes[0].textContent = live.networkA; codes[1].textContent = live.networkB; }
  };
  window.wfNetReset = function () { NETVALS = defaults(NET_INDEX); NETRESULT = null; render(); };
  window.wfNetCheck = function () {
    var task = NET[NET_INDEX];
    NETRESULT = checkNetwork(NETVALS.A.ip, NETVALS.A.mask, NETVALS.B.ip, NETVALS.B.mask, task.lockIps, task.devices[0].ip, task.devices[1].ip);
    saveAttempt({
      student: STUDENT,
      track: 'net',
      task: NET_INDEX + 1,
      path: T('navNet'),
      item: task.title[LANG],
      passed: NETRESULT.rules.filter(function (r) { return r.ok; }).length,
      total: NETRESULT.rules.length,
      seconds: 0,
      code: NETVALS.A.ip + ' / ' + NETVALS.A.mask + ' — ' + NETVALS.B.ip + ' / ' + NETVALS.B.mask
    });
    render();
    flash(T('savedAttempt'));
  };
  window.wfRefresh = function () { loadLog(); };
  window.wfSearch = function (value) {
    LOG_QUERY = value;
    var body = el('wf-log-body');
    if (body) body.innerHTML = logTableHtml();
  };
  window.wfFilter = function (value) {
    LOG_FILTER = value;
    var buttons = document.querySelectorAll('.wf-seg');
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].className = 'wf-seg' + (buttons[i].getAttribute('data-filter') === value ? ' is-active' : '');
    }
    var body = el('wf-log-body');
    if (body) body.innerHTML = logTableHtml();
  };
  window.wfStudent = function (name) {
    LOG_QUERY = name;
    render();
  };

  function prefetch() {
    if (!hasServer()) { LOG_STATE = 'error'; return; }
    LOG_STATE = 'loading';
    serverCall('getData', { key: TEACHER_KEY }, function (data) {
      LOG = { attempts: data.attempts || [], help: data.help || [], students: data.students || [], source: 'sheet' };
      LOG_STATE = 'ok';
      render();
    }, function (err) {
      LOG_STATE = err && err.error === 'auth' ? 'auth' : 'error';
      render();
    });
  }

  render();
  startTimer();
  prefetch();
})();
