/* Study Timer — web app (v1.0.9)
   One engine: the control panel drives a display-only screen.
   Countdown, stopwatch and alarm. State survives reloads and works offline. */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const STORE = 'st-v2';
  const pad = (n) => String(n).padStart(2, '0');

  /* ---------------- 7-segment ---------------- */
  const SEG = { 0:'abcdef',1:'bc',2:'abdeg',3:'abcdg',4:'bcfg',5:'acdfg',6:'acdefg',7:'abc',8:'abcdefg',9:'abcdfg' };
  const SEG_LINES = {
    a:[11,9,49,9], f:[9,11,9,49], b:[51,11,51,49],
    g:[11,55,49,55], e:[9,61,9,99], c:[51,61,51,99], d:[11,101,49,101]
  };
  const HORIZ = { a:1, g:1, d:1 };
  function segCharSVG(ch) {
    if (ch === ':') return '<svg class="seg colon" viewBox="0 0 26 110" aria-hidden="true"><circle class="dot" cx="13" cy="36" r="6.4"></circle><circle class="dot" cx="13" cy="74" r="6.4"></circle></svg>';
    if (ch === '.') return '<svg class="seg dotsep" viewBox="0 0 26 110" aria-hidden="true"><circle class="dot" cx="13" cy="96" r="6.4"></circle></svg>';
    if (!/[0-9]/.test(ch)) return '<svg class="seg" viewBox="0 0 60 110" aria-hidden="true"></svg>';
    // one segment = darker side face + silver face + a thin top light; unlit segments are not drawn at all
    const groups = Object.keys(SEG_LINES).map((k) => {
      const [x1, y1, x2, y2] = SEG_LINES[k];
      const ox = HORIZ[k] ? 0 : -2.1, oy = HORIZ[k] ? -2.1 : 0;
      return `<g class="sg" data-s="${k}">` +
        `<line class="sh" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"></line>` +
        `<line class="fc" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"></line>` +
        `<line class="hl" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" transform="translate(${ox},${oy})"></line>` +
        `</g>`;
    }).join('');
    return `<svg class="seg" viewBox="0 0 60 110" aria-hidden="true">${groups}</svg>`;
  }
  function renderSeg(el, text) {
    if (!el) return;
    const chars = String(text).split('');
    const key = chars.map((c) => (/[0-9]/.test(c) ? 'd' : c)).join('');
    if (el.dataset.key !== key) { el.innerHTML = chars.map(segCharSVG).join(''); el.dataset.key = key; el.dataset.text = String(text); }
    const nodes = el.children;
    for (let i = 0; i < chars.length; i++) {
      const c = chars[i], node = nodes[i];
      if (!node) continue;
      if (/[0-9]/.test(c)) {
        const on = SEG[c];
        node.querySelectorAll('.sg').forEach((g) => g.classList.toggle('on', on.includes(g.dataset.s)));
      } else {
        node.querySelectorAll('.dot').forEach((d) => d.classList.add('on'));
      }
    }
  }

  /* ---------------- state ---------------- */
  const defaults = () => ({
    mode: 'timer',
    timer: { total: 25 * 60 * 1000, remaining: 25 * 60 * 1000, endsAt: 0, running: false },
    sw: { elapsed: 0, startedAt: 0, running: false },
    alarms: [],
    inputs: { h: 0, m: 25, s: 0 }
  });
  let st = defaults();
  try { const raw = JSON.parse(localStorage.getItem(STORE) || 'null'); if (raw && raw.timer) st = Object.assign(defaults(), raw); } catch {}
  const save = () => { try { localStorage.setItem(STORE, JSON.stringify(st)); } catch {} };

  /* ---------------- formatting ---------------- */
  const fmtTimer = (ms) => {
    const t = Math.max(0, Math.ceil(ms / 1000));
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  };
  const fmtSW = (ms) => {
    const t = Math.max(0, Math.floor(ms));
    const h = Math.floor(t / 3600000), m = Math.floor((t % 3600000) / 60000),
          s = Math.floor((t % 60000) / 1000), cs = Math.floor((t % 1000) / 10);
    return (h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`) + '.' + pad(cs);
  };
  const clock = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

  /* ---------------- sound (loops until stopped) ---------------- */
  let ac = null, ringTimer = null, ringing = false;
  function ctx() {
    if (!ac) ac = new (window.AudioContext || window.webkitAudioContext)();
    if (ac.state === 'suspended') ac.resume();
    return ac;
  }
  function beep(at, freq, dur, peak) {
    const a = ctx(), t0 = a.currentTime + at;
    const o = a.createOscillator(), g = a.createGain();
    o.type = 'sine'; o.frequency.value = freq;
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(peak, t0 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0008, t0 + dur);
    o.connect(g); g.connect(a.destination);
    o.start(t0); o.stop(t0 + dur + 0.05);
  }
  function pattern() { beep(0, 880, 0.16, 0.28); beep(0.2, 1180, 0.16, 0.26); beep(0.4, 880, 0.2, 0.24); }
  function startRing() {
    if (ringing) return;
    ringing = true;
    try { pattern(); } catch {}
    ringTimer = setInterval(() => { try { pattern(); } catch {} }, 1400);
    $('stopBtn').hidden = false;
  }
  function stopRing() {
    ringing = false;
    if (ringTimer) { clearInterval(ringTimer); ringTimer = null; }
    $('stopBtn').hidden = true;
  }
  function notify(title, body) {
    try {
      if ('Notification' in window && Notification.permission === 'granted') {
        new Notification(title, { body, icon: 'icons/icon-192.png', tag: 'study-timer' });
      }
    } catch {}
  }

  /* ---------------- display ---------------- */
  const digits = $('digits'), screenEl = $('screen'), exitFs = $('exitFs');

  /* the number alone, fitted to the box with a clear margin on every side */
  let fitSig = '';
  function fit() {
    if (!digits || !screenEl) return;
    const w0 = screenEl.clientWidth, h0 = screenEl.clientHeight;
    const sig = w0 + '|' + h0 + '|' + (digits.dataset.text || '');
    if (sig === fitSig) return;
    fitSig = sig;
    digits.style.fontSize = '100px';
    const w = digits.scrollWidth || 1, h = digits.scrollHeight || 1;
    const availW = Math.max(60, w0 * 0.88);
    const availH = Math.max(60, h0 * 0.74);
    const scale = Math.min(availW / w, availH / h);
    if (!isFinite(scale) || scale <= 0) return;
    digits.style.fontSize = Math.max(14, Math.round(100 * scale * 10) / 10) + 'px';
  }

  function displayState() {
    if (st.mode === 'timer') {
      const rem = st.timer.running ? Math.max(0, st.timer.endsAt - Date.now()) : st.timer.remaining;
      const total = st.timer.total || 1;
      return { mode: 'timer', text: fmtTimer(rem), progress: Math.max(0, Math.min(1, rem / total)), paused: !st.timer.running };
    }
    if (st.mode === 'stopwatch') {
      const el = st.sw.running ? st.sw.elapsed + (Date.now() - st.sw.startedAt) : st.sw.elapsed;
      return { mode: 'stopwatch', text: fmtSW(el), paused: !st.sw.running };
    }
    return { mode: 'alarm', text: clock(), paused: true };
  }
  function renderDisplay() {
    const s = displayState();
    renderSeg(digits, s.text);
    fit();
    const idle = (s.mode === 'timer' && s.progress >= 1) || (s.mode === 'stopwatch' && /^00:00/.test(s.text));
    screenEl.classList.toggle('paused', !!s.paused && s.mode !== 'alarm' && !idle);
  }

  /* ---------------- render panel ---------------- */
  function renderTabs() {
    document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('is-on', b.dataset.mode === st.mode));
    $('pane-timer').hidden = st.mode !== 'timer';
    $('pane-stopwatch').hidden = st.mode !== 'stopwatch';
    $('pane-alarm').hidden = st.mode !== 'alarm';
  }
  function renderButtons() {
    $('tStart').textContent = st.timer.running ? 'Pause' : 'Start';
    $('sStart').textContent = st.sw.running ? 'Pause' : 'Start';
  }
  const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
  function renderAlarms() {
    $('alarmList').innerHTML = st.alarms.map((a) => `
      <li class="${a.on ? '' : 'off'}" data-id="${a.id}">
        <button class="sw ${a.on ? 'on' : ''}" data-act="toggle" aria-label="toggle"></button>
        <span class="t">${a.time}</span>
        <span class="n">${a.label ? escapeHtml(a.label) : ''}</span>
        <button class="del" data-act="del" aria-label="delete">✕</button>
      </li>`).join('');
    $('alarmEmpty').hidden = st.alarms.length > 0;
  }

  /* ---------------- timer ---------------- */
  const inputsToMs = () => {
    const h = Math.max(0, Math.min(23, parseInt($('tH').value, 10) || 0));
    const m = Math.max(0, Math.min(59, parseInt($('tM').value, 10) || 0));
    const s = Math.max(0, Math.min(59, parseInt($('tS').value, 10) || 0));
    return (h * 3600 + m * 60 + s) * 1000;
  };
  function applyInputs() {
    st.inputs = { h: parseInt($('tH').value, 10) || 0, m: parseInt($('tM').value, 10) || 0, s: parseInt($('tS').value, 10) || 0 };
    if (!st.timer.running) { st.timer.total = inputsToMs(); st.timer.remaining = st.timer.total; }
    save(); renderDisplay();
  }
  function timerToggle() {
    if (st.timer.running) {
      st.timer.remaining = Math.max(0, st.timer.endsAt - Date.now());
      st.timer.running = false; st.timer.endsAt = 0;
      stopRing();
    } else {
      const ms = st.timer.remaining > 0 ? st.timer.remaining : (inputsToMs() || st.timer.total);
      if (ms <= 0) return;
      if (!st.timer.total || st.timer.remaining === st.timer.total) st.timer.total = ms;
      st.timer.remaining = ms;
      st.timer.endsAt = Date.now() + ms;
      st.timer.running = true;
      st.mode = 'timer'; renderTabs();
      ctx();
    }
    save(); renderButtons(); renderDisplay();
  }
  function timerReset() {
    st.timer.running = false; st.timer.endsAt = 0;
    st.timer.total = inputsToMs(); st.timer.remaining = st.timer.total;
    stopRing(); save(); renderButtons(); renderDisplay();
  }

  /* ---------------- stopwatch ---------------- */
  function swToggle() {
    if (st.sw.running) { st.sw.elapsed += Date.now() - st.sw.startedAt; st.sw.running = false; st.sw.startedAt = 0; }
    else { st.sw.startedAt = Date.now(); st.sw.running = true; st.mode = 'stopwatch'; renderTabs(); }
    save(); renderButtons(); renderDisplay();
  }
  function swReset() { st.sw = { elapsed: 0, startedAt: 0, running: false }; save(); renderButtons(); renderDisplay(); }

  /* ---------------- alarms ---------------- */
  let lastFired = '';
  function addAlarm() {
    const h = Math.max(0, Math.min(23, parseInt($('aH').value, 10) || 0));
    const m = Math.max(0, Math.min(59, parseInt($('aM').value, 10) || 0));
    st.alarms.push({ id: String(Date.now()), time: `${pad(h)}:${pad(m)}`, on: true, label: '' });
    save(); renderAlarms();
  }
  function checkAlarms() {
    const now = new Date();
    const hhmm = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
    const day = now.toDateString();
    st.alarms.forEach((a) => {
      if (!a.on || a.time !== hhmm) return;
      const key = day + a.time + a.id;
      if (lastFired === key) return;
      lastFired = key;
      startRing();
      notify('Alarm', a.label || a.time);
    });
  }

  /* ---------------- fullscreen ---------------- */
  function setFs(on) {
    if (on) {
      document.body.classList.add('fs');
      exitFs.hidden = false;
      const req = screenEl.requestFullscreen || screenEl.webkitRequestFullscreen;
      if (req) { try { const p = req.call(screenEl); if (p && p.catch) p.catch(() => {}); } catch {} }
    } else {
      document.body.classList.remove('fs');
      exitFs.hidden = true;
      if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
    }
    setTimeout(renderDisplay, 60);
  }
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement) { document.body.classList.remove('fs'); exitFs.hidden = true; }
    setTimeout(() => { fit(); renderDisplay(); }, 80);
  });
  window.addEventListener('resize', () => { fit(); requestAnimationFrame(fit); });
  if (window.ResizeObserver) { try { new ResizeObserver(() => fit()).observe(screenEl); } catch (e) {} }
  exitFs.addEventListener('click', (e) => { e.stopPropagation(); setFs(false); });
  screenEl.addEventListener('dblclick', () => setFs(true));

  /* ---------------- tick ---------------- */
  function tick() {
    if (st.timer.running) {
      if (st.timer.endsAt - Date.now() <= 0) {
        st.timer.running = false; st.timer.remaining = 0; st.timer.endsAt = 0;
        save(); renderButtons();
        startRing();
        notify('Timer finished', 'Your timer is done.');
      }
    }
    checkAlarms();
    renderDisplay();
  }

  /* ---------------- wiring ---------------- */
  document.querySelectorAll('.tab').forEach((b) => b.addEventListener('click', () => {
    st.mode = b.dataset.mode; save(); renderTabs(); renderDisplay();
  }));
  ['tH','tM','tS'].forEach((id) => $(id).addEventListener('input', applyInputs));
  $('tStart').addEventListener('click', timerToggle);
  $('tReset').addEventListener('click', timerReset);
  $('sStart').addEventListener('click', swToggle);
  $('sReset').addEventListener('click', swReset);
  $('aAdd').addEventListener('click', addAlarm);
  $('alarmList').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]'); if (!btn) return;
    const id = btn.closest('li').dataset.id;
    const a = st.alarms.find((x) => x.id === id); if (!a) return;
    if (btn.dataset.act === 'toggle') a.on = !a.on;
    if (btn.dataset.act === 'del') st.alarms = st.alarms.filter((x) => x.id !== id);
    save(); renderAlarms();
  });
  $('stopBtn').addEventListener('click', stopRing);
  $('fsBtn').addEventListener('click', () => setFs(true));
  $('notifyBtn').addEventListener('click', () => {
    if (!('Notification' in window)) { $('notifyBtn').textContent = 'Not supported'; return; }
    Notification.requestPermission().then(() => {
      $('notifyBtn').textContent = Notification.permission === 'granted' ? 'Notifications on' : 'Notifications blocked';
    });
  });

  /* ---------------- download strip: stay in sync with the published build ---------------- */
  (function syncDownload() {
    const btn = $('dlBtn'), ver = $('dlVer'), sub = $('dlSub');
    if (!btn) return;
    fetch('updates/latest.yml?t=' + Date.now(), { cache: 'no-store' })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error('no manifest'))))
      .then((txt) => {
        const v = (txt.match(/^\s*version:\s*([\w.\-]+)/m) || [])[1];
        const size = parseInt((txt.match(/^\s*size:\s*(\d+)/m) || [])[1] || '0', 10);
        if (!v) return;
        const mb = size ? Math.round(size / 1048576) : null;
        const u = (txt.match(/url:\s*(\S+)/) || [])[1];
        btn.href = (u && /^https?:\/\//.test(u)) ? u : 'updates/Study-Timer-Setup-' + v + '.exe';
        btn.textContent = 'Download for Windows — v' + v + (mb ? ' (' + mb + ' MB)' : '');
        ver.textContent = 'Version ' + v;
        const wv = $('webVer'); if (wv) wv.textContent = 'v' + v;
        if (sub && mb) sub.textContent = 'Windows 10/11 · 64-bit · ' + mb + ' MB';
      })
      .catch(() => {});
  })();

  /* ---------------- install (PWA) ---------------- */
  let deferredPrompt = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); deferredPrompt = e; $('installBtn').hidden = false;
  });
  $('installBtn').addEventListener('click', async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    try { await deferredPrompt.userChoice; } catch {}
    deferredPrompt = null; $('installBtn').hidden = true;
  });

  /* ---------------- boot ---------------- */
  $('tH').value = st.inputs.h; $('tM').value = st.inputs.m; $('tS').value = st.inputs.s;
  if (!st.timer.running && !(st.timer.remaining > 0)) { st.timer.total = inputsToMs(); st.timer.remaining = st.timer.total; }
  renderTabs(); renderButtons(); renderAlarms(); renderDisplay();
  if ('Notification' in window && Notification.permission === 'granted') $('notifyBtn').textContent = 'Notifications on';
  setInterval(tick, 200);
  if ('serviceWorker' in navigator) window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
})();
