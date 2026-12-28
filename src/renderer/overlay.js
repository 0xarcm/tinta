'use strict';

(function () {
  const wrap = document.getElementById('wrap');
  const pill = document.getElementById('pill');
  const stateIcon = document.getElementById('stateIcon');
  const timerEl = document.getElementById('timer');
  const lbl = document.getElementById('lbl');
  const sugFrom = document.getElementById('sugFrom');
  const sugTo = document.getElementById('sugTo');
  const sugSave = document.getElementById('sugSave');
  const sugSkip = document.getElementById('sugSkip');
  const bars = [...document.querySelectorAll('#bars i')];
  const weights = [0.38, 0.62, 0.84, 0.96, 1, 0.94, 0.8, 0.58, 0.36];
  const smoothed = new Array(bars.length).fill(0);
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  const ICONS = {
    done: '<path d="M3.5 8.5 6.6 11.6 12.5 4.8"/>',
    error: '<circle cx="8" cy="8" r="6"/><path d="M8 5v3.6M8 11.2h.01"/>',
  };

  let currentPhase = 'idle';
  let activeCand = null;
  let liveLevel = 0;
  let rafId = null;
  let lastDrawTs = 0;
  let isVisible = false;
  let recStartTs = 0;
  let lastSecShown = -1;

  function formatElapsed(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const mins = Math.floor(total / 60);
    const secs = total % 60;
    return `${mins}:${String(secs).padStart(2, '0')}`;
  }

  function renderBarsStatic() {
    bars.forEach((el, idx) => {
      const sy = currentPhase === 'rec' ? (0.18 + weights[idx] * 0.34) : 0.18;
      el.style.transform = `scaleY(${sy.toFixed(3)})`;
    });
  }

  function updateTimer(nowMs) {
    if (!timerEl || currentPhase !== 'rec') return;
    const base = recStartTs > 0 ? recStartTs : nowMs;
    const sec = Math.max(0, Math.floor((nowMs - base) / 1000));
    if (sec !== lastSecShown) {
      lastSecShown = sec;
      timerEl.textContent = formatElapsed(nowMs - base);
    }
  }

  function stopLoop() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    lastDrawTs = 0;
  }

  function tick(ts) {
    rafId = null;
    if (!isVisible || currentPhase !== 'rec' || reducedMotion.matches) {
      renderBarsStatic();
      return;
    }
    // Cap animation updates to ~30 fps and use GPU-composited scaleY to avoid layout reflows.
    if (lastDrawTs > 0 && ts - lastDrawTs < 30) {
      rafId = requestAnimationFrame(tick);
      return;
    }
    lastDrawTs = ts;
    updateTimer(Date.now());

    const floor = 0.14 + 0.08 * Math.sin(ts / 260);
    const targetPeak = Math.max(floor, liveLevel);

    for (let i = 0; i < bars.length; i++) {
      const wave = 0.8 + 0.2 * Math.sin(ts / 140 + i * 0.72);
      const goal = Math.min(1, targetPeak * weights[i] * wave);
      const rate = goal > smoothed[i] ? 0.55 : 0.28;
      smoothed[i] += (goal - smoothed[i]) * rate;
      const sy = 0.17 + smoothed[i] * 0.83;
      bars[i].style.transform = `scaleY(${sy.toFixed(3)})`;
    }
    liveLevel *= 0.78;
    rafId = requestAnimationFrame(tick);
  }

  function ensureLoop() {
    if (isVisible && currentPhase === 'rec' && !reducedMotion.matches) {
      if (rafId === null) rafId = requestAnimationFrame(tick);
    } else {
      stopLoop();
      liveLevel = 0;
      smoothed.fill(0);
      renderBarsStatic();
    }
  }

  function applyPosition(pos) {
    if (!wrap) return;
    const isTop = String(pos || '').startsWith('top');
    wrap.className = 'wrap ' + (isTop ? 'align-top' : 'align-bottom');
  }

  function shortenLabel(kind, raw) {
    const s = String(raw || '').trim();
    if (kind === 'busy') return s || 'Puliendo';
    if (kind === 'done') return s && s.length <= 14 ? s : 'Pegado';
    if (kind === 'error') return (s || 'Error').slice(0, 26);
    return s;
  }

  function applyOverlayState(data) {
    if (!data) return;
    document.body.classList.toggle('dark', data.theme === 'dark');
    applyPosition(data.pos);
    isVisible = typeof data.visible === 'boolean' ? data.visible : true;
    const prevPhase = currentPhase;
    currentPhase = data.phase || 'idle';

    const visualKind = currentPhase === 'suggest'
      ? 'suggest'
      : currentPhase === 'error'
        ? 'error'
        : (data.flash && currentPhase === 'idle')
          ? 'done'
          : currentPhase === 'idle'
            ? 'done'
            : currentPhase;

    if (visualKind === 'suggest' && data.cand && data.cand.from && data.cand.to) {
      activeCand = { from: data.cand.from, to: data.cand.to };
      if (sugFrom) sugFrom.textContent = activeCand.from;
      if (sugTo) sugTo.textContent = activeCand.to;
      pill.style.setProperty('--sug-dur', `${data.duration || 7000}ms`);
    } else if (visualKind !== 'suggest') {
      activeCand = null;
    }

    if (currentPhase === 'rec') {
      if (data.recStartTs && data.recStartTs > 0) recStartTs = data.recStartTs;
      else if (prevPhase !== 'rec') recStartTs = Date.now();
      lastSecShown = -1;
      updateTimer(Date.now());
    } else {
      recStartTs = 0;
      lastSecShown = -1;
    }

    pill.classList.remove('is-counting');
    pill.className = `pill ${visualKind}${isVisible ? '' : ' hidden'}`;
    if (visualKind === 'suggest' && isVisible) {
      void pill.offsetWidth;
      pill.classList.add('is-counting');
    }
    if (stateIcon) stateIcon.innerHTML = ICONS[visualKind] || '';
    lbl.textContent = shortenLabel(visualKind, data.label);
    ensureLoop();
  }

  if (sugSave) {
    sugSave.onclick = async () => {
      if (!activeCand || !window.tinta) return;
      const cand = activeCand;
      activeCand = null;
      await window.tinta.applyDictSuggestion(cand);
    };
  }
  if (sugSkip) {
    sugSkip.onclick = async () => {
      activeCand = null;
      if (window.tinta) await window.tinta.dismissDictSuggestion();
    };
  }

  const unsubs = [];
  if (window.tinta) {
    unsubs.push(window.tinta.onLevel((lv) => {
      const n = Math.max(0, Math.min(1, Number(lv) || 0));
      if (n > liveLevel) liveLevel = n;
    }));
    unsubs.push(window.tinta.onOverlayUpdate(applyOverlayState));
  }
  reducedMotion.addEventListener?.('change', ensureLoop);
  window.addEventListener('pagehide', () => {
    stopLoop();
    unsubs.forEach((fn) => { if (typeof fn === 'function') fn(); });
    reducedMotion.removeEventListener?.('change', ensureLoop);
  }, { once: true });
})();
