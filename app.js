/* مؤقت المذاكرة — app logic
   Timer / Stopwatch / Alarm with a 7-segment display and a Picture-in-Picture mini widget.
   All state is timestamp based, so it survives reloads and offline use. */

(() => {
  'use strict';

  const STORE = 'mt-state-v1';
  const C = 2 * Math.PI * 108; // ring circumference
  const $ = (id) => document.getElementById(id);

  const isMiniOnly = new URLSearchParams(location.search).has('mini');

  /* ---------------- 7-segment display ---------------- */
  const SEG = {
    0: 'abcdef', 1: 'bc', 2: 'abdeg', 3: 'abcdg', 4: 'bcfg',
    5: 'acdfg', 6: 'acdefg', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg'
  };
  const SEG_LINES = {
    a: '11,9 49,9', f: '9,11 9,49', b: '51,11 51,49',
    g: '11,55 49,55', e: '9,61 9,99', c: '51,61 51,99', d: '11,101 49,101'
  };

  function segCharSVG(ch) {
    if (ch === ':') {
      return '<svg class="seg colon" viewBox="0 0 26 110" aria-hidden="true">' +
        '<circle class="dot" cx="13" cy="36" r="6.2"></circle>' +
        '<circle class="dot" cx="13" cy="74" r="6.2"></circle></svg>';
    }
    if (ch === '.') {
      return '<svg class="seg dotsep" viewBox="0 0 26 110" aria-hidden="true">' +
        '<circle class="dot" cx="13" cy="96" r="6.2"></circle></svg>';
    }
    if (!/[0-9]/.test(ch)) return '<svg class="seg" viewBox="0 0 60 110" aria-hidden="true"></svg>';
    const lines = Object.keys(SEG_LINES).map((k) => {
      const [x1, y1, x2, y2] = SEG_LINES[k].split(/[ ,]+/);
      return `<line class="sg" data-s="${k}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"></line>`;
    }).join('');
    return `<svg class="seg" viewBox="0 0 60 110" aria-hidden="true">${lines}</svg>`;
  }

  function renderSeg(el, text) {
    if (!el) return;
    const chars = String(text).split('');
    const key = chars.map((c) => (/[0-9]/.test(c) ? 'd' : c)).join('');
    if (el.dataset.key !== key) {
      el.innerHTML = chars.map(segCharSVG).join('');
      el.dataset.key = key;
    }
    const nodes = el.children;
    for (let i = 0; i < chars.length; i++) {
      const c = chars[i], node = nodes[i];
      if (!node) continue;
      if (/[0-9]/.test(c)) {
        const on = SEG[c];
        node.querySelectorAll('.sg').forEach((l) => l.classList.toggle('on', on.includes(l.dataset.s)));
      } else {
        node.querySelectorAll('.dot').forEach((d) => d.classList.add('on'));
      }
    }
  }

  /* ---------------- state ---------------- */
  const defaults = {
    tab: 'timer',
    timer: { duration: 25 * 60 * 1000, remaining: 25 * 60 * 1000, endsAt: 0, running: false },
    sw: { elapsed: 0, startedAt: 0, running: false, laps: [] },
    alarms: []
  };

  let state = load();

  function load() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORE) || 'null');
      if (!raw) return structuredClone(defaults);
      return Object.assign(structuredClone(defaults), raw);
    } catch { return structuredClone(defaults); }
  }
  function save() {
    try { localStorage.setItem(STORE, JSON.stringify(state)); } catch {}
  }

  /* ---------------- helpers ---------------- */
  const pad = (n) => String(n).padStart(2, '0');

  function fmtTimer(ms) {
    const t = Math.max(0, Math.ceil(ms / 1000));
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  }
  function fmtSW(ms) {
    const t = Math.max(0, Math.floor(ms));
    const h = Math.floor(t / 3600000), m = Math.floor((t % 3600000) / 60000),
          s = Math.floor((t % 60000) / 1000), cs = Math.floor((t % 1000) / 10);
    const main = h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
    return { main, cs: '.' + pad(cs) };
  }

  /* ---------------- audio ---------------- */
  let ac = null;
  function ctx() {
    if (!ac) ac = new (window.AudioContext || window.webkitAudioContext)();
    if (ac.state === 'suspended') ac.resume();
    return ac;
  }
  function tone(freq, at, dur, gainPeak = 0.22, type = 'sine') {
    const a = ctx(), t0 = a.currentTime + at;
    const osc = a.createOscillator(), g = a.createGain();
    osc.type = type; osc.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(gainPeak, t0 + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(a.destination);
    osc.start(t0); osc.stop(t0 + dur + 0.05);
  }
  function chimeSoft() {
    [880, 1108.7, 1318.5].forEach((f, i) => {
      tone(f, i * 0.16, 1.4, 0.18, 'sine');
      tone(f * 2, i * 0.16, 0.6, 0.05, 'sine');
    });
    setTimeout(() => { [880, 1108.7, 1318.5].forEach((f, i) => tone(f, i * 0.16, 1.4, 0.18, 'sine')); }, 1600);
  }
  function chimeAlarm() {
    for (let r = 0; r < 4; r++) {
      const base = r * 1.0;
      [784, 988].forEach((f, i) => tone(f, base + i * 0.22, 0.5, 0.26, 'triangle'));
    }
  }

  /* ---------------- notifications ---------------- */
  function notify(title, body) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    try {
      const n = new Notification(title, { body, icon: 'icons/icon-192.png', tag: 'mt', renotify: true });
      n.onclick = () => { window.focus(); n.close(); };
    } catch {}
  }
  function refreshNotifyBtn() {
    const b = $('notifyBtn'); if (!b) return;
    if (!('Notification' in window)) { b.textContent = 'الإشعارات غير مدعومة'; b.disabled = true; return; }
    if (Notification.permission === 'granted') { b.textContent = 'الإشعارات شغالة ✓'; b.disabled = true; }
    else if (Notification.permission === 'denied') { b.textContent = 'الإشعارات مقفولة من إعدادات المتصفح'; b.disabled = true; }
    else { b.textContent = 'تشغيل الإشعارات'; b.disabled = false; }
  }

  /* ---------------- timer ---------------- */
  function timerRemaining() {
    const t = state.timer;
    return t.running ? Math.max(0, t.endsAt - Date.now()) : t.remaining;
  }

  function renderTimer() {
    const rem = timerRemaining();
    const total = state.timer.duration || 1;
    const ratio = Math.max(0, Math.min(1, rem / total));

    const d = $('timerDigits');
    if (d) {
      renderSeg(d, fmtTimer(rem));
      d.classList.toggle('is-paused', !state.timer.running && rem > 0 && rem < total);
      d.classList.toggle('is-done', rem === 0);
    }
    const ring = $('ringFill');
    if (ring) {
      ring.style.strokeDasharray = C.toFixed(2);
      ring.style.strokeDashoffset = (C * (1 - ratio)).toFixed(2);
      ring.classList.toggle('is-paused', !state.timer.running && rem > 0 && rem < total);
    }
    const startBtn = $('timerStart');
    if (startBtn) startBtn.textContent = state.timer.running ? 'إيقاف مؤقت' : (rem > 0 && rem < total ? 'استكمال' : 'ابدأ');

    document.querySelectorAll('#presets .chip').forEach((c) => {
      c.classList.toggle('is-active', Number(c.dataset.min) * 60000 === state.timer.duration);
    });
  }

  function syncTimeInputs() {
    const total = Math.round(state.timer.duration / 1000);
    const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
    const set = (el, v) => { if (el && document.activeElement !== el) el.value = String(v); };
    set($('inH'), h); set($('inM'), m); set($('inS'), s);
  }

  function startTimer() {
    const t = state.timer;
    if (t.running) {
      t.remaining = timerRemaining();
      t.running = false; t.endsAt = 0;
      setStatus('متوقف مؤقتًا');
    } else {
      if (t.remaining <= 0) t.remaining = t.duration;
      t.endsAt = Date.now() + t.remaining;
      t.running = true;
      ctx();
      setStatus('شغال…');
    }
    save(); renderAll();
  }

  function resetTimer() {
    const t = state.timer;
    t.running = false; t.endsAt = 0; t.remaining = t.duration;
    save(); renderAll(); syncTimeInputs(); setStatus('جاهز');
  }

  const MAX_MS = (23 * 3600 + 59 * 60 + 59) * 1000; // 23:59:59

  function setDuration(ms, opts = {}) {
    const t = state.timer;
    t.duration = Math.max(1000, Math.min(MAX_MS, Math.round(ms / 1000) * 1000));
    if (!opts.keepRunning) {
      t.remaining = t.duration;
      t.running = false; t.endsAt = 0;
    }
    save(); renderAll(); syncTimeInputs();
  }

  function readTimeInputs() {
    const h = Math.max(0, Math.min(23, parseInt($('inH').value, 10) || 0));
    const m = Math.max(0, Math.min(59, parseInt($('inM').value, 10) || 0));
    const s = Math.max(0, Math.min(59, parseInt($('inS').value, 10) || 0));
    return ((h * 3600) + (m * 60) + s) * 1000;
  }

  function finishTimer() {
    const t = state.timer;
    t.running = false; t.endsAt = 0; t.remaining = 0;
    save(); renderAll();
    chimeSoft();
    showBanner(`خلص الوقت — ${fmtTimer(t.duration)} كملت. خد بريك قصير.`);
    notify('خلص الوقت ⏳', `انتهى مؤقت ${fmtTimer(t.duration)}. خد بريك قصير وارجع.`);
    setStatus('خلص الوقت ✓');
    flashTitle('انتهى الوقت');
  }

  /* ---------------- stopwatch ---------------- */
  function swElapsed() {
    const s = state.sw;
    return s.running ? s.elapsed + (Date.now() - s.startedAt) : s.elapsed;
  }

  function renderSW() {
    const { main, cs } = fmtSW(swElapsed());
    renderSeg($('swDigits'), main);
    renderSeg($('swCs'), cs);
    const b = $('swStart');
    if (b) b.textContent = state.sw.running ? 'إيقاف مؤقت' : (state.sw.elapsed > 0 ? 'استكمال' : 'ابدأ');
    const lap = $('swLap');
    if (lap) lap.disabled = !state.sw.running;
  }

  function swToggle() {
    const s = state.sw;
    if (s.running) { s.elapsed = swElapsed(); s.running = false; }
    else { s.startedAt = Date.now(); s.running = true; ctx(); }
    save(); renderAll();
  }
  function swReset() {
    state.sw = { elapsed: 0, startedAt: 0, running: false, laps: [] };
    save(); renderAll();
  }
  function swLap() {
    if (!state.sw.running) return;
    const total = swElapsed();
    const prev = state.sw.laps.length ? state.sw.laps[0].total : 0;
    state.sw.laps.unshift({ n: state.sw.laps.length + 1, total, split: total - prev });
    save(); renderSW(); renderLaps();
  }
  function renderLaps() {
    const ul = $('laps'); if (!ul) return;
    ul.innerHTML = state.sw.laps.map((l) =>
      `<li><span>لفة ${l.n}</span><span>${fmtSW(l.split).main}${fmtSW(l.split).cs}</span><span>${fmtSW(l.total).main}${fmtSW(l.total).cs}</span></li>`
    ).join('');
  }

  /* ---------------- alarms ---------------- */
  function renderAlarms() {
    const ul = $('alarmList'); if (!ul) return;
    ul.innerHTML = state.alarms.map((a) => `
      <li class="alarm-item ${a.on ? '' : 'off'}" data-id="${a.id}">
        <button class="switch ${a.on ? 'on' : ''}" data-act="toggle" aria-label="تشغيل/إيقاف"></button>
        <span class="alarm-time" data-time="${a.time}"></span>
        <span class="alarm-name">${a.label ? escapeHtml(a.label) : ''}</span>
        <button class="alarm-del" data-act="del" aria-label="حذف">✕</button>
      </li>`).join('');
    ul.querySelectorAll('.alarm-time').forEach((el) => renderSeg(el, el.dataset.time));
    const empty = $('alarmEmpty');
    if (empty) empty.hidden = state.alarms.length > 0;
  }
  function escapeHtml(s) {
    return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function alarmFields() {
    const h = Math.max(0, Math.min(23, parseInt($('alarmH').value, 10) || 0));
    const m = Math.max(0, Math.min(59, parseInt($('alarmM').value, 10) || 0));
    return { h, m, time: `${pad(h)}:${pad(m)}` };
  }

  function addAlarm() {
    const time = alarmFields().time;
    const label = ($('alarmLabel').value || '').trim();
    if (state.alarms.some((a) => a.time === time)) { setStatus(`في منبه على ${time} بالفعل`); return; }
    state.alarms.push({ id: Date.now().toString(36), time, label, on: true, lastFired: '' });
    state.alarms.sort((a, b) => a.time.localeCompare(b.time));
    $('alarmLabel').value = '';
    save(); renderAlarms(); setStatus(`اتضاف منبه ${time}`);
    if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().then(refreshNotifyBtn);
  }

  function checkAlarms() {
    const now = new Date();
    const hhmm = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
    const today = now.toDateString();
    let fired = false;
    state.alarms.forEach((a) => {
      if (!a.on || a.time !== hhmm || a.lastFired === today) return;
      a.lastFired = today; fired = true;
      chimeAlarm();
      showBanner(`المنبه ${a.time}${a.label ? ' — ' + a.label : ''}`, true);
      notify('منبه ⏰', a.label ? `${a.label} — ${a.time}` : `الوقت ${a.time}`);
      setStatus(`المنبه ${a.time} دقّ`);
      flashTitle('منبه!');
    });
    if (fired) save();
  }

  function renderAlarmClock() {
    const now = new Date();
    renderSeg($('alarmClock'), `${pad(now.getHours())}:${pad(now.getMinutes())}`);
  }

  /* ---------------- mini widget ---------------- */
  let pipWindow = null;
  let bc = null;
  try { bc = new BroadcastChannel('mt-mini'); } catch {}

  function miniData() {
    if (state.tab === 'stopwatch') {
      const { main, cs } = fmtSW(swElapsed());
      return { label: 'ساعة إيقاف', digits: main + cs, running: state.sw.running, tab: 'stopwatch' };
    }
    if (state.tab === 'alarm') {
      const now = new Date();
      const next = state.alarms.filter((a) => a.on).sort((a, b) => a.time.localeCompare(b.time))[0];
      return { label: next ? `المنبه ${next.time}` : 'منبه', digits: `${pad(now.getHours())}:${pad(now.getMinutes())}`, running: false, tab: 'alarm' };
    }
    const pct = state.timer.duration ? Math.max(0, Math.min(100, (timerRemaining() / state.timer.duration) * 100)).toFixed(1) : '100';
    return { label: 'مؤقت', digits: fmtTimer(timerRemaining()), running: state.timer.running, tab: 'timer', pct };
  }

  function renderMini() {
    const d = miniData();
    const root = $('miniRoot');
    if (!root) return;
    $('miniLabel').textContent = d.label;
    const digits = $('miniDigits');
    renderSeg(digits, d.digits);
    digits.classList.toggle('is-paused', !d.running && d.tab === 'timer' && timerRemaining() > 0 && timerRemaining() < state.timer.duration);
    const toggle = $('miniToggle');
    toggle.innerHTML = d.running
      ? '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="5" width="4" height="14" rx="1"></rect><rect x="14" y="5" width="4" height="14" rx="1"></rect></svg>'
      : '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"></path></svg>';
    toggle.classList.toggle('primary', !d.running);
    const bar = $('miniBar');
    if (bar) {
      const pct = d.tab === 'timer' && state.timer.duration
        ? Math.max(0, Math.min(100, (timerRemaining() / state.timer.duration) * 100))
        : 100;
      bar.style.width = pct.toFixed(1) + '%';
    }
    if (bc) bc.postMessage({ type: 'state', ...d });
  }

  async function openMini() {
    const root = $('miniRoot');
    root.hidden = false;
    renderMini();

    if ('documentPictureInPicture' in window) {
      try {
        pipWindow = await documentPictureInPicture.requestWindow({ width: 320, height: 190, disallowReturnToOpener: false });
        const doc = pipWindow.document;
        doc.documentElement.lang = 'ar'; doc.documentElement.dir = 'rtl';
        doc.body.classList.add('pip');
        const link = doc.createElement('link');
        link.rel = 'stylesheet'; link.href = new URL('styles.css', location.href).href;
        doc.head.append(link);
        doc.title = 'مؤقت';
        doc.body.append(root);
        root.hidden = false;
        pipWindow.addEventListener('pagehide', () => { pipWindow = null; root.hidden = true; document.body.append(root); renderMini(); });
        setStatus('الودجت شغال — دائمًا فوق باقي النوافذ');
        return;
      } catch (e) { /* fall through to popup */ }
    }
    const w = window.open('?mini=1', 'mtMini', 'width=340,height=210,menubar=no,toolbar=no,location=no,status=no');
    if (!w) { setStatus('المتصفح منع فتح النافذة الصغيرة'); root.hidden = true; return; }
    setStatus('الودجت في نافذة صغيرة');
    root.hidden = true;
  }

  function miniToggle() {
    if (state.tab === 'stopwatch') swToggle(); else startTimer();
  }
  function miniReset() {
    if (state.tab === 'stopwatch') swReset(); else resetTimer();
  }

  /* ---------------- mini-only window ---------------- */
  if (isMiniOnly) {
    document.body.classList.add('mini-only');
    const root = $('miniRoot');
    root.hidden = false;
    const apply = (d) => {
      $('miniLabel').textContent = d.label;
      renderSeg($('miniDigits'), d.digits);
      const bar2 = $('miniBar');
      if (bar2) bar2.style.width = (d.pct != null ? d.pct : 100) + '%';
      $('miniToggle').classList.toggle('primary', !d.running);
      $('miniToggle').innerHTML = d.running
        ? '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="5" width="4" height="14" rx="1"></rect><rect x="14" y="5" width="4" height="14" rx="1"></rect></svg>'
        : '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"></path></svg>';
    };
    apply({ label: 'مؤقت', digits: '25:00', running: false });
    if (bc) bc.onmessage = (e) => { if (e.data && e.data.type === 'state') apply(e.data); };
    $('miniToggle').onclick = () => bc && bc.postMessage({ type: 'cmd', cmd: 'toggle' });
    $('miniReset').onclick = () => bc && bc.postMessage({ type: 'cmd', cmd: 'reset' });
    $('miniClose').onclick = () => window.close();
    return; // nothing else runs in this window
  }

  /* ---------------- tab switching ---------------- */
  function switchTab(tab) {
    state.tab = tab; save();
    document.querySelectorAll('.tab').forEach((b) => {
      const on = b.dataset.tab === tab;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', String(on));
    });
    ['timer', 'stopwatch', 'alarm'].forEach((t) => {
      const p = $('panel-' + t);
      p.classList.toggle('is-active', t === tab);
      p.hidden = t !== tab;
    });
    if (tab === 'alarm') renderAlarmClock();
    renderMini();
  }

  /* ---------------- status + title ---------------- */
  let statusTimer = null;
  function showBanner(text, warn) {
    const b = $('banner'); if (!b) return;
    $('bannerText').textContent = text;
    b.classList.toggle('warn', !!warn);
    b.hidden = false;
    clearTimeout(showBanner._t);
    showBanner._t = setTimeout(hideBanner, 60000);
  }
  function hideBanner() { const b = $('banner'); if (b) b.hidden = true; }

  function setStatus(txt) {
    const el = $('statusText'); if (!el) return;
    el.textContent = txt;
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => { el.textContent = 'جاهز'; }, 6000);
  }
  let titleTimer = null;
  function flashTitle(word) {
    let on = false;
    clearInterval(titleTimer);
    titleTimer = setInterval(() => { document.title = on ? 'مؤقت — تايمر المذاكرة' : `${word} — مؤقت`; on = !on; }, 900);
    setTimeout(() => { clearInterval(titleTimer); document.title = 'مؤقت — تايمر المذاكرة'; }, 30000);
  }
  function renderTitle() {
    if (titleTimer) return;
    if (state.tab === 'timer' && state.timer.running) document.title = `${fmtTimer(timerRemaining())} — مؤقت`;
    else if (state.tab === 'stopwatch' && state.sw.running) document.title = `${fmtSW(swElapsed()).main} — ساعة إيقاف`;
    else document.title = 'مؤقت — تايمر المذاكرة';
  }

  /* ---------------- render ---------------- */
  function renderAll() { renderTimer(); renderSW(); renderLaps(); renderAlarms(); renderMini(); renderTitle(); }

  /* ---------------- loop ---------------- */
  function tick() {
    if (state.timer.running) {
      if (timerRemaining() <= 0) finishTimer();
      renderTimer();
    }
    if (state.sw.running) renderSW();
    checkAlarms();
    if (state.tab === 'alarm') { renderAlarmClock(); renderMini(); }
    renderTitle();
  }

  /* ---------------- wiring ---------------- */
  function init() {
    document.querySelectorAll('.tab').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));
    const urlTab = new URLSearchParams(location.search).get('tab');
    if (urlTab && ['timer', 'stopwatch', 'alarm'].includes(urlTab)) state.tab = urlTab;
    switchTab(state.tab || 'timer');

    // timer controls
    $('timerStart').addEventListener('click', () => { hideBanner(); startTimer(); });
    $('timerReset').addEventListener('click', resetTimer);
    $('bannerOk').addEventListener('click', hideBanner);

    document.querySelectorAll('#presets .chip').forEach((c) =>
      c.addEventListener('click', () => { setDuration(Number(c.dataset.min) * 60000); ctx(); }));

    // custom time entry
    let editTimer = null;
    ['inH', 'inM', 'inS'].forEach((id) => {
      const el = $(id);
      el.addEventListener('input', () => {
        clearTimeout(editTimer);
        editTimer = setTimeout(() => { setDuration(readTimeInputs()); }, 400);
      });
      el.addEventListener('change', () => { clearTimeout(editTimer); setDuration(readTimeInputs()); });
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); clearTimeout(editTimer); setDuration(readTimeInputs()); el.blur(); }
        if (e.key === 'ArrowUp') { e.preventDefault(); el.value = String(Math.min(Number(el.max), (parseInt(el.value, 10) || 0) + 1)); setDuration(readTimeInputs()); }
        if (e.key === 'ArrowDown') { e.preventDefault(); el.value = String(Math.max(0, (parseInt(el.value, 10) || 0) - 1)); setDuration(readTimeInputs()); }
      });
    });
    $('stepUp').addEventListener('click', () => setDuration(state.timer.duration + 60000));
    $('stepDown').addEventListener('click', () => setDuration(state.timer.duration - 60000));

    // stopwatch
    $('swStart').addEventListener('click', swToggle);
    $('swReset').addEventListener('click', swReset);
    $('swLap').addEventListener('click', swLap);

    // alarms
    $('alarmAdd').addEventListener('click', addAlarm);
    document.querySelectorAll('.quick .chip').forEach((c) => c.addEventListener('click', () => {
      const d = new Date(Date.now() + Number(c.dataset.quick) * 60000);
      $('alarmH').value = String(d.getHours());
      $('alarmM').value = String(d.getMinutes());
      setStatus(`الوقت اتحدد على ${pad(d.getHours())}:${pad(d.getMinutes())}`);
    }));
    ['alarmH', 'alarmM'].forEach((id) => $(id).addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); addAlarm(); }
    }));
    $('alarmList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const id = btn.closest('.alarm-item').dataset.id;
      const a = state.alarms.find((x) => x.id === id);
      if (!a) return;
      if (btn.dataset.act === 'toggle') a.on = !a.on;
      if (btn.dataset.act === 'del') state.alarms = state.alarms.filter((x) => x.id !== id);
      save(); renderAlarms();
    });

    // mini
    $('miniBtn').addEventListener('click', openMini);
    $('miniToggle').addEventListener('click', miniToggle);
    $('miniReset').addEventListener('click', miniReset);
    $('miniClose').addEventListener('click', () => { if (pipWindow) pipWindow.close(); });

    // notifications
    $('notifyBtn').addEventListener('click', () => {
      if (!('Notification' in window)) return;
      Notification.requestPermission().then(() => { refreshNotifyBtn(); ctx(); });
    });
    refreshNotifyBtn();

    // keyboard
    document.addEventListener('keydown', (e) => {
      if (['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return;
      if (e.code === 'Space') { e.preventDefault(); state.tab === 'stopwatch' ? swToggle() : startTimer(); }
      if (e.key === 'r' || e.key === 'R') { state.tab === 'stopwatch' ? swReset() : resetTimer(); }
    });

    // mini window commands
    if (bc) bc.onmessage = (e) => {
      if (e.data && e.data.type === 'cmd') {
        if (e.data.cmd === 'toggle') miniToggle();
        if (e.data.cmd === 'reset') miniReset();
      }
    };

    document.addEventListener('visibilitychange', () => { if (!document.hidden) renderAll(); });
    window.addEventListener('focus', renderAll);

    renderAll();
    syncTimeInputs();
    setInterval(tick, 200);

    // PWA
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
    }
    let deferred = null;
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault(); deferred = e;
      const b = $('installBtn'); b.hidden = false;
      b.onclick = async () => { b.hidden = true; deferred.prompt(); await deferred.userChoice; deferred = null; };
    });
    window.addEventListener('appinstalled', () => { $('installBtn').hidden = true; setStatus('اتثبت على الجهاز ✓'); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

/* ---------- Windows download: keep the label in sync with the published build ---------- */
(function syncDownload(){
  const bar = document.getElementById('dlBar');
  const btn = document.getElementById('dlBtn');
  const ver = document.getElementById('dlVer');
  const sub = document.getElementById('dlSub');
  if (!bar || !btn) return;
  fetch('updates/latest.yml?t=' + Date.now(), { cache: 'no-store' })
    .then((r) => (r.ok ? r.text() : Promise.reject(new Error('no manifest'))))
    .then((txt) => {
      const v = (txt.match(/^\s*version:\s*([\w.\-]+)/m) || [])[1];
      const size = parseInt((txt.match(/^\s*size:\s*(\d+)/m) || [])[1] || '0', 10);
      if (!v) return;
      const mb = size ? Math.round(size / 1048576) : null;
      // the manifest carries the real download URL (GitHub release asset or a local file)
      const u = (txt.match(/url:\s*(\S+)/) || [])[1];
      const file = (u && /^https?:\/\//.test(u)) ? u : 'updates/Study-Timer-Setup-' + v + '.exe';
      btn.href = file;
      btn.textContent = 'Download for Windows — v' + v + (mb ? ' (' + mb + ' MB)' : '');
      ver.textContent = 'Version ' + v;
      if (sub && mb) sub.textContent = 'Windows 10/11 · 64-bit · ' + mb + ' MB';
    })
    .catch(() => { /* offline: keep the baked-in label */ });
})();
