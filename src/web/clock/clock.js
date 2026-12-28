/* ==========================================================================
   Hương Việt — Employee Time Clock Kiosk Logic (clock.js)
   PIN-verified self-service punches · Server-aligned timestamps
   ========================================================================== */
(function () {
  'use strict';

  const HV = window.HVClient;
  const esc = HV.escapeHtml;

  const ACTION_META = Object.freeze({
    clock_in: { label: 'Đã vào ca', badgeCls: 'is-in', verb: 'Vào ca' },
    break_start: { label: 'Bắt đầu nghỉ giữa ca', badgeCls: 'is-break', verb: 'Nghỉ giữa ca' },
    break_end: { label: 'Đã quay lại ca', badgeCls: 'is-in', verb: 'Quay lại ca' },
    clock_out: { label: 'Đã tan ca', badgeCls: 'is-out', verb: 'Tan ca' },
  });

  const state = {
    authMode: 'qr', // 'qr' | 'pin'
    qrToken: '',
    qrStagedTimer: null,
    pin: '',
    busy: false,
    lockUntil: 0,
    lockTimer: null,
    serverOffsetMs: 0,
  };

  const dom = {
    liveTime: document.getElementById('clock-live-time'),
    liveDate: document.getElementById('clock-live-date'),
    workingCount: document.getElementById('clock-working-count'),
    breakCount: document.getElementById('clock-break-count'),
    activeWrap: document.getElementById('clock-active-list-wrap'),
    activeList: document.getElementById('clock-active-list'),
    modeBtns: Array.from(document.querySelectorAll('[data-clock-mode]')),
    qrBox: document.getElementById('clock-qr-box'),
    pinForm: document.getElementById('clock-pin-form'),
    qrGuide: document.getElementById('clock-qr-guide'),
    scanQrBtn: document.getElementById('clock-scan-qr-btn'),
    qrInput: document.getElementById('clock-qr-input'),
    qrStaged: document.getElementById('clock-qr-staged'),
    qrStagedText: document.getElementById('clock-qr-staged-text'),
    qrClearBtn: document.getElementById('clock-qr-clear'),
    codeInput: document.getElementById('clock-code'),
    pinDots: document.getElementById('clock-pin-dots'),
    noteInput: document.getElementById('clock-note'),
    msg: document.getElementById('clock-msg'),
    keypad: document.getElementById('clock-keypad'),
    demoBox: document.getElementById('clock-demo-box'),
    demoChips: document.getElementById('clock-demo-chips'),
    dlgReceipt: document.getElementById('dlg-clock-receipt'),
    rcpBody: document.getElementById('clock-rcp-body'),
    rcpDone: document.getElementById('clock-rcp-done'),
    rcpCloseX: document.getElementById('clock-rcp-close-x'),
  };

  function extractQrToken(scanned) {
    if (!scanned) return '';
    const raw = typeof scanned === 'string' ? scanned : (scanned.token || scanned.raw || '');
    return String(raw).replace(/^\uFEFF/, '').replace(/^[ \r\n\t]+/, '').replace(/[\r\n\t]+$/, '');
  }

  function clearStagedQr() {
    state.qrToken = '';
    if (state.qrStagedTimer) {
      clearTimeout(state.qrStagedTimer);
      state.qrStagedTimer = null;
    }
    if (dom.qrStaged) dom.qrStaged.hidden = true;
  }

  function stageQrToken(raw) {
    const tok = extractQrToken(raw);
    if (!tok) {
      clearStagedQr();
      return '';
    }
    state.qrToken = tok;
    if (dom.qrInput) dom.qrInput.value = tok;
    if (dom.qrStagedText) {
      dom.qrStagedText.textContent = 'Đã quét thẻ QR — chọn Vào ca / Nghỉ / Tan ca ngay';
    }
    if (dom.qrStaged) dom.qrStaged.hidden = false;
    if (state.qrStagedTimer) clearTimeout(state.qrStagedTimer);
    state.qrStagedTimer = setTimeout(() => {
      clearStagedQr();
      if (dom.qrInput) dom.qrInput.value = '';
    }, 60000);
    setMsg('');
    return tok;
  }

  function setAuthMode(mode) {
    state.authMode = mode === 'pin' ? 'pin' : 'qr';
    const isQr = state.authMode === 'qr';
    dom.modeBtns.forEach((b) => {
      const on = b.getAttribute('data-clock-mode') === state.authMode;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', String(on));
      b.setAttribute('aria-pressed', String(on));
    });
    if (dom.qrBox) dom.qrBox.hidden = !isQr;
    if (dom.qrGuide) dom.qrGuide.hidden = !isQr;
    if (dom.pinForm) dom.pinForm.hidden = isQr;
    if (dom.keypad) dom.keypad.hidden = isQr;
    setMsg('');
  }

  async function openClockQrScanner(promptTitle) {
    if (!window.HVQrScanner || typeof window.HVQrScanner.open !== 'function') {
      setMsg('Trình quét camera chưa sẵn sàng — hãy dán mã thẻ QR vào ô bên trái hoặc dùng Mã NV + PIN.', 'warn');
      if (dom.qrInput) dom.qrInput.focus();
      return null;
    }
    const scanned = await window.HVQrScanner.open({
      purpose: 'employee',
      title: promptTitle || 'Quét thẻ nhân viên chấm công',
      subtitle: 'Đưa thẻ QR nhân viên (RSA + AES-256) vào khung quét hoặc quét bằng đầu đọc USB',
    });
    const tok = extractQrToken(scanned);
    return tok || null;
  }

  function syncOffset(serverTimeIso) {
    if (!serverTimeIso) return;
    const ms = Date.parse(serverTimeIso);
    if (Number.isFinite(ms)) {
      state.serverOffsetMs = ms - Date.now();
      HV.syncServerTime(serverTimeIso);
    }
  }

  function renderClockTick() {
    const now = new Date(Date.now() + state.serverOffsetMs);
    try {
      const timeStr = new Intl.DateTimeFormat('vi-VN', {
        timeZone: 'Asia/Ho_Chi_Minh',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }).format(now);
      const dateStr = new Intl.DateTimeFormat('vi-VN', {
        timeZone: 'Asia/Ho_Chi_Minh',
        weekday: 'long',
        day: '2-digit',
        month: 'long',
        year: 'numeric',
      }).format(now);
      if (dom.liveTime) dom.liveTime.textContent = timeStr;
      if (dom.liveDate) dom.liveDate.textContent = dateStr;
    } catch (_) {
      if (dom.liveTime) dom.liveTime.textContent = now.toTimeString().slice(0, 8);
      if (dom.liveDate) dom.liveDate.textContent = now.toLocaleDateString('vi-VN');
    }
  }

  function updatePinDots(shake = false) {
    const len = state.pin.length;
    const total = Math.max(6, Math.min(8, len));
    let html = '';
    for (let i = 0; i < total; i++) {
      html += `<span class="hv-pin-dot${i < len ? ' is-filled' : ''}"></span>`;
    }
    dom.pinDots.innerHTML = html;
    dom.pinDots.setAttribute('aria-label', `Đã nhập ${len} chữ số`);
    if (shake) {
      dom.pinDots.classList.remove('is-error');
      void dom.pinDots.offsetWidth;
      dom.pinDots.classList.add('is-error');
      setTimeout(() => dom.pinDots.classList.remove('is-error'), 420);
    }
  }

  function setMsg(text, kind = 'error') {
    if (!text) {
      dom.msg.hidden = true;
      dom.msg.textContent = '';
      return;
    }
    dom.msg.className = `hv-auth-msg is-${kind}`;
    dom.msg.textContent = text;
    dom.msg.hidden = false;
  }

  function setControlsDisabled(disabled) {
    document.querySelectorAll('[data-punch]').forEach((b) => { b.disabled = disabled; });
    dom.keypad?.querySelectorAll('button').forEach((b) => { b.disabled = disabled; });
    if (dom.scanQrBtn) dom.scanQrBtn.disabled = disabled;
  }

  function stopLockTimer() {
    if (state.lockTimer) {
      clearInterval(state.lockTimer);
      state.lockTimer = null;
    }
  }

  function startLockCountdown(seconds) {
    stopLockTimer();
    const sec = Math.max(1, Math.ceil(Number(seconds) || 60));
    state.lockUntil = Date.now() + sec * 1000;
    setControlsDisabled(true);
    const tick = () => {
      const left = Math.max(0, Math.ceil((state.lockUntil - Date.now()) / 1000));
      if (left <= 0) {
        stopLockTimer();
        setControlsDisabled(false);
        setMsg('Bạn có thể tiếp tục chấm công.', 'info');
        return;
      }
      setMsg(`Tạm khoá do nhập sai PIN nhiều lần. Thử lại sau ${left}s.`, 'warn');
    };
    tick();
    state.lockTimer = setInterval(tick, 1000);
  }

  function formatMinutes(mins) {
    const m = Math.max(0, Math.round(Number(mins) || 0));
    const h = Math.floor(m / 60);
    const r = m % 60;
    if (h === 0) return `${r} phút`;
    if (r === 0) return `${h} giờ`;
    return `${h} giờ ${r} phút`;
  }

  function formatServerTimestamp(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    try {
      const parts = new Intl.DateTimeFormat('vi-VN', {
        timeZone: 'Asia/Ho_Chi_Minh',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }).formatToParts(d);
      const m = {};
      for (const p of parts) m[p.type] = p.value;
      return `${m.hour}:${m.minute}:${m.second} · ${m.day}/${m.month}/${m.year}`;
    } catch (_) {
      return HV.formatDateTime(iso);
    }
  }

  async function loadStatus() {
    try {
      const res = await HV.get('/api/clock/status');
      if (res && res.serverTime) syncOffset(res.serverTime);
      if (dom.workingCount) dom.workingCount.textContent = String(Number(res && res.workingCount) || 0);
      if (dom.breakCount) dom.breakCount.textContent = String(Number(res && res.onBreakCount) || 0);

      if (res && Array.isArray(res.activeStaff) && res.activeStaff.length > 0) {
        dom.activeWrap.hidden = false;
        dom.activeList.innerHTML = res.activeStaff
          .map((s) => {
            const isBreak = s.status === 'on_break';
            return `<span class="clock-active-chip${isBreak ? ' is-break' : ''}">
              <strong>${esc(s.staff_code || '')}</strong> · ${esc(s.staff_name || s.name || '')}
              ${isBreak ? '(Nghỉ)' : ''}
            </span>`;
          })
          .join('');
      } else {
        dom.activeWrap.hidden = true;
        dom.activeList.innerHTML = '';
      }
    } catch (_) {
      // Keep calm offline status display without breaking kiosk
    }
  }

  async function loadDemoHints() {
    try {
      const res = await HV.get('/api/auth/demo-hints');
      if (!res || !res.enabled || !Array.isArray(res.accounts) || !res.accounts.length) return;
      dom.demoBox.hidden = false;
      dom.demoChips.innerHTML = res.accounts
        .map(
          (acc) => `
          <button type="button" class="hv-demo-chip" data-demo-code="${esc(acc.staff_code)}" data-demo-pin="${esc(acc.demo_pin || '')}">
            <span class="hv-demo-chip-code">${esc(acc.staff_code)}</span>
            <span>${esc(HV.auth.roleLabel(acc.role))}</span>
            ${acc.demo_pin ? `<span class="hv-demo-chip-pin">· ${esc(acc.demo_pin)}</span>` : ''}
          </button>`
        )
        .join('');
      dom.demoChips.addEventListener('click', (e) => {
        const chip = e.target.closest('[data-demo-code]');
        if (!chip || state.busy || Date.now() < state.lockUntil) return;
        dom.codeInput.value = chip.getAttribute('data-demo-code') || '';
        const dPin = chip.getAttribute('data-demo-pin') || '';
        if (dPin) {
          state.pin = dPin.replace(/\D/g, '').slice(0, 8);
          updatePinDots(false);
          setMsg(`Đã điền tài khoản demo ${dom.codeInput.value} — chọn hành động chấm công.`, 'info');
        } else {
          state.pin = '';
          updatePinDots(false);
          setMsg(`Đã chọn ${dom.codeInput.value}. Vui lòng nhập mã PIN.`, 'info');
        }
      });
    } catch (_) {}
  }

  function showReceipt(action, res) {
    const meta = ACTION_META[action] || { label: 'Chấm công thành công', badgeCls: 'is-in', verb: action };
    const rec = (res && res.record) || {};
    const st = (res && res.staff) || {};
    const serverTs =
      action === 'clock_in'
        ? rec.clock_in
        : action === 'break_start'
        ? rec.break_start
        : action === 'break_end'
        ? rec.break_end
        : rec.clock_out || rec.updated_at || res.serverTime;

    const worked = Number(rec.worked_minutes) || 0;
    const overtime = Number(rec.overtime_minutes) || 0;

    dom.rcpBody.innerHTML = `
      <div class="clock-rcp-head">
        <span class="clock-rcp-badge ${esc(meta.badgeCls)}">${esc(meta.label)}</span>
        <div class="clock-rcp-staff">${esc(st.staff_code || rec.staff_code || '')} · ${esc(st.name || rec.staff_name || '')}</div>
        <span class="hv-muted" style="font-size:0.78rem;">${esc(HV.auth.roleLabel(st.role || rec.role || ''))}</span>
      </div>
      <div class="clock-rcp-rows">
        <div class="clock-rcp-row">
          <span>Giờ chấm (máy chủ)</span>
          <strong>${esc(formatServerTimestamp(serverTs || new Date(Date.now() + state.serverOffsetMs).toISOString()))}</strong>
        </div>
        ${rec.clock_in ? `<div class="clock-rcp-row"><span>Vào ca</span><strong>${esc(HV.formatTime(rec.clock_in))}</strong></div>` : ''}
        ${rec.break_start ? `<div class="clock-rcp-row"><span>Nghỉ giữa ca</span><strong>${esc(HV.formatTime(rec.break_start))}</strong></div>` : ''}
        ${rec.break_end ? `<div class="clock-rcp-row"><span>Quay lại ca</span><strong>${esc(HV.formatTime(rec.break_end))}</strong></div>` : ''}
        ${rec.clock_out ? `<div class="clock-rcp-row"><span>Tan ca</span><strong>${esc(HV.formatTime(rec.clock_out))}</strong></div>` : ''}
        ${(action === 'clock_out' || worked > 0) ? `<div class="clock-rcp-row"><span>Tổng giờ làm</span><strong>${esc(formatMinutes(worked))}</strong></div>` : ''}
        ${overtime > 0 ? `<div class="clock-rcp-row"><span>Tăng ca</span><strong style="color:#b45309;">${esc(formatMinutes(overtime))}</strong></div>` : ''}
        ${rec.note ? `<div class="clock-rcp-row"><span>Ghi chú</span><strong>${esc(rec.note)}</strong></div>` : ''}
      </div>
      ${res && res.message ? `<div class="clock-rcp-msg">${esc(res.message)}</div>` : ''}
    `;

    if (typeof dom.dlgReceipt.showModal === 'function') {
      if (!dom.dlgReceipt.open) dom.dlgReceipt.showModal();
    } else {
      dom.dlgReceipt.setAttribute('open', '');
    }
  }

  function closeReceipt() {
    if (typeof dom.dlgReceipt.close === 'function' && dom.dlgReceipt.open) {
      dom.dlgReceipt.close();
    } else {
      dom.dlgReceipt.removeAttribute('open');
    }
    try {
      if (state.authMode === 'pin' && dom.codeInput) dom.codeInput.focus();
    } catch (_) {}
  }

  async function doPunch(action) {
    if (state.busy || Date.now() < state.lockUntil) return;
    const note = String(dom.noteInput?.value || '').trim();

    if (state.authMode === 'qr') {
      let qrTok = state.qrToken || extractQrToken(dom.qrInput ? dom.qrInput.value : '');
      if (!qrTok) {
        qrTok = await openClockQrScanner(`Quét thẻ QR để ${ACTION_META[action]?.verb || 'chấm công'}`);
        if (!qrTok) return;
      }

      state.busy = true;
      setControlsDisabled(true);
      setMsg('Đang xác thực thẻ QR chấm công…', 'info');

      try {
        const payload = { qr_token: qrTok, action };
        if (note) payload.note = note;
        const res = await HV.post('/api/clock/punch', payload, { skipAuthIntercept: true });
        if (res && res.serverTime) syncOffset(res.serverTime);

        clearStagedQr();
        if (dom.qrInput) dom.qrInput.value = '';
        if (dom.noteInput) dom.noteInput.value = '';
        setMsg('');
        HV.playChime('ready');
        showReceipt(action, res);
        loadStatus();
      } catch (err) {
        clearStagedQr();
        if (dom.qrInput) dom.qrInput.value = '';
        if (err && (err.status === 423 || err.status === 429)) {
          const retrySec = Number(err.data && (err.data.retryAfterSec || err.data.retry_after_sec)) || 60;
          startLockCountdown(retrySec);
        } else {
          setMsg((err && err.message) || 'Thẻ QR không hợp lệ hoặc không thể chấm công', 'error');
        }
      } finally {
        state.busy = false;
        if (Date.now() >= state.lockUntil) setControlsDisabled(false);
      }
      return;
    }

    const code = String(dom.codeInput.value || '').trim().toUpperCase();
    if (!code) {
      setMsg('Vui lòng nhập mã nhân viên (VD: NV02).', 'error');
      dom.codeInput.focus();
      return;
    }
    if (state.pin.length < 4) {
      setMsg('Vui lòng nhập mã PIN cá nhân (4–8 chữ số).', 'error');
      updatePinDots(true);
      return;
    }

    state.busy = true;
    setControlsDisabled(true);
    setMsg('Đang xác thực chấm công…', 'info');

    try {
      const payload = { staff_code: code, pin: state.pin, action };
      if (note) payload.note = note;
      const res = await HV.post('/api/clock/punch', payload, { skipAuthIntercept: true });
      if (res && res.serverTime) syncOffset(res.serverTime);

      state.pin = '';
      dom.noteInput.value = '';
      updatePinDots(false);
      setMsg('');
      HV.playChime('ready');
      showReceipt(action, res);
      loadStatus();
    } catch (err) {
      state.pin = '';
      updatePinDots(true);
      if (err && (err.status === 423 || err.status === 429)) {
        const retrySec = Number(err.data && (err.data.retryAfterSec || err.data.retry_after_sec)) || 60;
        startLockCountdown(retrySec);
      } else if (err && err.status === 401) {
        const left = err.data && err.data.attemptsLeft;
        const extra = typeof left === 'number' ? ` (còn ${left} lần thử)` : '';
        setMsg((err.message || 'Sai mã nhân viên hoặc mã PIN') + extra, 'error');
      } else {
        setMsg((err && err.message) || 'Không thể chấm công, vui lòng kiểm tra lại', 'warn');
      }
    } finally {
      state.busy = false;
      if (Date.now() >= state.lockUntil) setControlsDisabled(false);
    }
  }

  /* ---------------- Event Wiring ---------------- */
  dom.modeBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      setAuthMode(btn.getAttribute('data-clock-mode'));
    });
  });

  dom.scanQrBtn?.addEventListener('click', async () => {
    if (state.busy || Date.now() < state.lockUntil) return;
    const tok = await openClockQrScanner('Quét thẻ QR Nhân viên chấm công');
    if (tok) {
      stageQrToken(tok);
    }
  });

  dom.qrClearBtn?.addEventListener('click', () => {
    clearStagedQr();
    if (dom.qrInput) dom.qrInput.value = '';
  });

  dom.qrInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const tok = stageQrToken(dom.qrInput.value);
      if (tok) setMsg('Đã nhận mã thẻ QR — chọn Vào ca / Nghỉ / Tan ca bên phải.', 'info');
    }
  });

  dom.keypad?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-key]');
    if (!btn || state.busy || Date.now() < state.lockUntil) return;
    const k = btn.getAttribute('data-key');
    if (k === 'clear') {
      state.pin = '';
      setMsg('');
      updatePinDots(false);
    } else if (k === 'back') {
      state.pin = state.pin.slice(0, -1);
      updatePinDots(false);
    } else if (/^\d$/.test(k) && state.pin.length < 8) {
      state.pin += k;
      setMsg('');
      updatePinDots(false);
    }
  });

  document.querySelectorAll('[data-punch]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const action = btn.getAttribute('data-punch');
      if (action) doPunch(action);
    });
  });

  dom.rcpDone?.addEventListener('click', closeReceipt);
  dom.rcpCloseX?.addEventListener('click', closeReceipt);

  const onKeydown = (e) => {
    if (HV.auth && typeof HV.auth.isAuthModalOpen === 'function' && HV.auth.isAuthModalOpen()) {
      return;
    }
    if (dom.dlgReceipt.open) {
      if (e.key === 'Escape' || e.key === 'Enter') {
        e.preventDefault();
        closeReceipt();
      }
      return;
    }
    if (state.authMode !== 'pin') return;
    const tag = e.target && e.target.tagName ? e.target.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (/^\d$/.test(e.key) && state.pin.length < 8 && Date.now() >= state.lockUntil) {
      e.preventDefault();
      state.pin += e.key;
      setMsg('');
      updatePinDots(false);
    } else if (e.key === 'Backspace') {
      e.preventDefault();
      state.pin = state.pin.slice(0, -1);
      updatePinDots(false);
    } else if (e.key === 'Escape') {
      state.pin = '';
      updatePinDots(false);
    }
  };
  document.addEventListener('keydown', onKeydown);

  /* ---------------- Boot ---------------- */
  setAuthMode('qr');
  renderClockTick();
  HV.startTicker(renderClockTick, 1000);
  HV.auth.me(true).then(() => loadStatus());
  loadDemoHints();

  HV.connectWS({
    screen: 'clock',
    autoBadge: false,
    onReconnect: loadStatus,
    handlers: {
      'attendance:updated': loadStatus,
    },
  });

  const statusPoll = setInterval(loadStatus, 30000);
  if (typeof window.__HV_REGISTER_DISPOSE__ === 'function') {
    window.__HV_REGISTER_DISPOSE__(() => {
      stopLockTimer();
      clearStagedQr();
      clearInterval(statusPoll);
      document.removeEventListener('keydown', onKeydown);
    });
  }
})();
