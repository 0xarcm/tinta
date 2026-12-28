'use strict';

(function () {
  const api = window.tinta;
  const core = window.TintaCore;
  const nlp = window.TintaNLP;
  const km = window.TintaKeymap;
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let state = null;
  let caps = null;
  let presets = core.CLEANUP_PRESETS;
  let hotkeyStatus = { backend: 'none', status: '' };
  let mics = [];
  let logs = [];
  let phase = 'idle';
  let lastError = null;
  let lastOutput = '';
  let editingEntryTs = null;
  let pendingSuggestion = null;
  let locked = false;
  let recStartTs = 0;
  let timerId = null;
  let saveTimerId = null;
  let micTesting = false;
  let overlayPreviewOn = false;
  let dataDir = '';
  let webAudioSession = null;
  let audioCueCtx = null;
  let lastTriggerEl = null;
  let mobileTriggerEl = null;
  let shortcutsTriggerEl = null;

  const VIEW_TITLES = {
    home: '#homeTitle',
    styles: '#stylesTitle',
    history: '#histTitle',
    settings: '#setTitle',
  };

  function showToast(message, opts = {}) {
    const box = $('#toasts');
    const el = document.createElement('div');
    el.className = 'toast';
    const span = document.createElement('span');
    span.textContent = message;
    el.appendChild(span);
    if (opts.actionLabel && typeof opts.onAction === 'function') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toast-action';
      btn.textContent = opts.actionLabel;
      btn.onclick = () => {
        el.remove();
        opts.onAction();
      };
      el.appendChild(btn);
    }
    box.appendChild(el);
    setTimeout(() => el.remove(), opts.duration || (opts.actionLabel ? 6500 : 3400));
  }

  function flashSaved(ok, message) {
    const el = $('#saveIndicator');
    if (!el) return;
    clearTimeout(saveTimerId);
    el.classList.toggle('err', !ok);
    el.textContent = message || (ok ? 'Guardado' : 'Error al guardar');
    saveTimerId = setTimeout(() => {
      el.textContent = '';
      el.classList.remove('err');
    }, ok ? 1800 : 4000);
  }

  function playCue(kind) {
    try {
      if (!audioCueCtx) audioCueCtx = new AudioContext();
      const ctx = audioCueCtx;
      if (ctx.state === 'suspended') ctx.resume();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      const now = ctx.currentTime;
      osc.frequency.setValueAtTime(kind === 'start' ? 520 : 660, now);
      osc.frequency.exponentialRampToValueAtTime(kind === 'start' ? 760 : 420, now + 0.09);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(0.05, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.14);
    } catch {}
  }

  const MOON_ICON = '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/>';
  const SUN_ICON = '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>';

  function applyTheme(val) {
    const eff = val === 'system'
      ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
      : (val === 'dark' ? 'dark' : 'light');
    document.documentElement.setAttribute('data-theme', eff);
    const btn = $('#btnTheme');
    const icon = $('#themeIcon');
    if (icon) icon.innerHTML = eff === 'dark' ? SUN_ICON : MOON_ICON;
    if (btn) {
      btn.setAttribute('aria-label', eff === 'dark' ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro');
      btn.setAttribute('title', eff === 'dark' ? 'Tema claro' : 'Tema oscuro');
    }
  }

  function applyPlatformFiltering() {
    const isWin = Boolean(caps && caps.session && caps.session.type === 'windows');
    const isLinux = Boolean(caps && caps.session && caps.session.type === 'linux');
    document.body.classList.toggle('platform-win', isWin);
    document.body.classList.toggle('platform-linux', isLinux);
    $$('[data-os]').forEach((el) => {
      const target = el.dataset.os;
      if (target === 'win') el.hidden = !isWin;
      else if (target === 'linux') el.hidden = !isLinux;
    });
    const keyStatus = $('#groqKeyStatus');
    if (keyStatus && !keyStatus.className) {
      keyStatus.textContent = isLinux
        ? 'Gratis en console.groq.com/keys. Se guarda con permiso 0600.'
        : 'Gratis en console.groq.com/keys. Se guarda solo en tu equipo.';
    }
    const obKeyMsg = $('#obKeyMsg');
    if (obKeyMsg && /Se guarda/i.test(obKeyMsg.textContent)) {
      obKeyMsg.textContent = isLinux
        ? 'Se guarda solo en tu equipo con permisos 0600.'
        : 'Se guarda solo en tu equipo.';
    }
    const dirLbl = $('#dirLbl');
    if (dirLbl) {
      dirLbl.textContent = isLinux
        ? `Carpeta de datos (permisos 0600): ${dataDir}`
        : `Carpeta de datos: ${dataDir}`;
    }
  }

  async function savePartial(partial) {
    try {
      state = await api.saveState(partial);
      renderAll();
      flashSaved(true);
    } catch (err) {
      flashSaved(false, 'Error al guardar');
      showToast(`No se pudo guardar: ${err.message}`);
    }
  }

  let activeView = 'home';

  function goView(id, opts = {}) {
    if (!VIEW_TITLES[id]) return;
    activeView = id;
    $$('[data-v]').forEach((b) => {
      if (b.dataset.v === id) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
    $$('.view').forEach((v) => {
      const active = v.id === 'v-' + id;
      v.classList.toggle('on', active);
      v.classList.remove('entering');
      if (active) {
        void v.offsetWidth;
        v.classList.add('entering');
      }
    });
    $('#mobileDrawer').classList.remove('on');
    $('#btnMobileMenu').setAttribute('aria-expanded', 'false');
    window.scrollTo({ top: 0, behavior: 'instant' });
    if (id === 'history') renderHistory();
    if (id === 'styles') runTester();
    renderStatus();
    if (opts.focusTarget) {
      const target = $(opts.focusTarget);
      if (target) target.focus();
    } else if (opts.moveFocus !== false) {
      const heading = $(VIEW_TITLES[id]);
      if (heading) heading.focus({ preventScroll: true });
    }
  }

  document.addEventListener('click', (e) => {
    const navBtn = e.target.closest('button[data-v]');
    if (navBtn) goView(navBtn.dataset.v, { moveFocus: e.detail === 0 });
  });
  $('#brandLink').onclick = (e) => { e.preventDefault(); goView('home', { moveFocus: e.detail === 0 }); };
  $('#goHistory').onclick = () => goView('history');
  $('#btnGoStyles').onclick = () => goView('styles');

  function trapFocus(container, e) {
    if (e.key !== 'Tab') return;
    const focusables = [...container.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])')]
      .filter((el) => el.offsetParent !== null);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  function openMobileDrawer() {
    mobileTriggerEl = document.activeElement;
    $('#mobileDrawer').classList.add('on');
    $('#btnMobileMenu').setAttribute('aria-expanded', 'true');
    $('#btnCloseMobile').focus();
  }
  function closeMobileDrawer() {
    $('#mobileDrawer').classList.remove('on');
    $('#btnMobileMenu').setAttribute('aria-expanded', 'false');
    if (mobileTriggerEl && typeof mobileTriggerEl.focus === 'function') mobileTriggerEl.focus();
    mobileTriggerEl = null;
  }

  function openShortcutsDialog() {
    const dlg = $('#shortcutsDialog');
    if (!dlg || dlg.open) return;
    renderGlobalKeyLabels();
    shortcutsTriggerEl = document.activeElement;
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', '');
    $('#btnCloseShortcuts').focus();
  }
  function closeShortcutsDialog() {
    const dlg = $('#shortcutsDialog');
    if (!dlg || !dlg.open) return;
    if (typeof dlg.close === 'function') dlg.close();
    else dlg.removeAttribute('open');
  }

  $('#btnMobileMenu').onclick = openMobileDrawer;
  $('#btnCloseMobile').onclick = closeMobileDrawer;
  $('#btnShortcuts').onclick = openShortcutsDialog;
  $('#btnMobileShortcuts').onclick = () => {
    closeMobileDrawer();
    openShortcutsDialog();
  };
  $('#btnCloseShortcuts').onclick = closeShortcutsDialog;
  $('#shortcutsDialog').addEventListener('close', () => {
    if (shortcutsTriggerEl && typeof shortcutsTriggerEl.focus === 'function') shortcutsTriggerEl.focus();
    shortcutsTriggerEl = null;
  });
  $('#shortcutsDialog').addEventListener('click', (e) => {
    if (e.target === $('#shortcutsDialog')) closeShortcutsDialog();
  });

  function renderKeycaps(container, codes) {
    if (!container) return;
    const list = Array.isArray(codes) && codes.length ? codes : ['ControlLeft', 'AltLeft'];
    container.innerHTML = list
      .map((c) => `<kbd>${esc(km.keyLabel(c))}</kbd>`)
      .join('<span class="kbd-plus" aria-hidden="true">+</span>');
  }

  function renderGlobalKeyLabels() {
    if (!state) return;
    const codes = Array.isArray(state.cfg.holdKeys) && state.cfg.holdKeys.length
      ? state.cfg.holdKeys
      : ['ControlLeft', 'AltLeft'];
    renderKeycaps($('#homeKeyBtn'), codes);
    const dlgKey = $('#dlgGlobalKey');
    if (dlgKey) {
      dlgKey.innerHTML = codes
        .map((c) => `<kbd>${esc(km.keyLabel(c))}</kbd>`)
        .join('<span>+</span>');
    }
  }

  function startKeyCapture(visualBox, btnLabelEl) {
    if (!visualBox) return;
    const pressed = new Set();
    visualBox.classList.add('capturing');
    visualBox.innerHTML = '<span class="capture-msg">Pulsa la tecla o combinación (Esc cancela)</span>';
    if (btnLabelEl) btnLabelEl.textContent = 'Escuchando...';
    let done = false;

    const finish = async (ok) => {
      if (done) return;
      done = true;
      visualBox.classList.remove('capturing');
      window.removeEventListener('keydown', onD, true);
      window.removeEventListener('keyup', onU, true);
      if (ok) {
        const valid = [...pressed].filter((c) => km.isValidKeyCode(c)).slice(0, 3);
        if (valid.length) {
          if (btnLabelEl) btnLabelEl.textContent = 'Cambiar tecla';
          await savePartial({ cfg: { holdKeys: valid } });
          showToast(`Atajo global asignado: ${km.formatCombo(valid)}`);
          return;
        }
        showToast('Tecla no compatible. Prueba otra.');
      }
      if (btnLabelEl) btnLabelEl.textContent = 'Cambiar tecla';
      renderAll();
    };

    const onD = (e) => {
      e.preventDefault(); e.stopPropagation();
      if (e.repeat) return;
      if (e.code === 'Escape') { pressed.clear(); return finish(false); }
      pressed.add(e.code);
      renderKeycaps(visualBox, [...pressed]);
      if (!km.isModifierCode(e.code)) setTimeout(() => finish(true), 140);
    };
    const onU = (e) => {
      e.preventDefault(); e.stopPropagation();
      if (pressed.size > 0 && [...pressed].every((c) => km.isModifierCode(c))) finish(true);
    };
    window.addEventListener('keydown', onD, true);
    window.addEventListener('keyup', onU, true);
  }

  $('#homeKeyBtn').onclick = () => startKeyCapture($('#homeKeyBtn'), null);
  $('#keyCap').onclick = () => startKeyCapture($('#keyCap'), null);
  $('#btnUseCtrlSpace').onclick = async () => {
    await savePartial({ cfg: { holdKeys: ['ControlLeft', 'Space'] } });
    showToast('Atajo cambiado a Ctrl + Espacio.');
  };
  $('#btnCopyInputCmd').onclick = async () => {
    await api.copyText(await api.getUdevHelp());
    showToast('Comandos de permiso copiados al portapapeles.');
  };

  function renderCleanupSelects() {
    const opts = presets.map((p) => `<option value="${esc(p.id)}">${esc(p.label)}</option>`).join('');
    for (const id of ['homeCleanup', 'cleanupPreset']) {
      const sel = $('#' + id);
      if (!sel) continue;
      sel.innerHTML = opts;
      const cur = state.cfg.cleanupPreset || (state.cfg.aiClean === false ? 'none' : 'groq-fast');
      sel.value = presets.some((p) => p.id === cur) ? cur : 'groq-fast';
    }
  }

  async function onCleanupChange(presetId) {
    const nextAi = presetId !== 'none';
    const nextProv = presetId === 'ollama' ? 'ollama' : presetId === 'custom' ? 'openai' : presetId === 'none' ? 'none' : 'groq';
    await savePartial({ cfg: { cleanupPreset: presetId, aiClean: nextAi, llmProvider: nextProv } });
    const p = presets.find((x) => x.id === presetId);
    if (p) showToast(`Modelo de limpieza: ${p.label}`);
  }
  $('#homeCleanup').onchange = (e) => onCleanupChange(e.target.value);
  $('#cleanupPreset').onchange = (e) => onCleanupChange(e.target.value);

  function renderOverlayPicker() {
    const cur = core.normalizeOverlayPos(state.cfg.overlayPos);
    $$('#overlayPicker .pos-cell').forEach((btn) => {
      btn.setAttribute('aria-pressed', btn.dataset.pos === cur ? 'true' : 'false');
    });
  }
  $('#overlayPicker').addEventListener('click', async (e) => {
    const cell = e.target.closest('button[data-pos]');
    if (!cell) return;
    await savePartial({ cfg: { overlayPos: core.normalizeOverlayPos(cell.dataset.pos) } });
    await api.flashOverlayTest();
    showToast(`Posición de la píldora: ${cell.textContent.trim()}`);
  });
  $('#btnTestPillSet').onclick = () => api.flashOverlayTest();
  $('#btnOverlayPrev').onclick = async () => {
    overlayPreviewOn = !overlayPreviewOn;
    await api.setOverlayPreview(overlayPreviewOn);
    $('#btnOverlayPrev').textContent = overlayPreviewOn ? 'Ocultar vista previa' : 'Fijar vista previa';
  };

  function modeLabel(id) {
    if (id === 'command') return 'Comando IA';
    const m = nlp.MODES.find((x) => x.id === id);
    return m ? m.name : id;
  }

  function renderModes() {
    $('#homeChips').innerHTML = nlp.MODES.map((m) =>
      `<button type="button" class="chip" data-mode="${m.id}" aria-pressed="${state.cfg.mode === m.id}">${esc(m.name)}</button>`
    ).join('');
    $('#modesGrid').innerHTML = nlp.MODES.map((m) => `
      <button type="button" class="style-card" data-mode="${m.id}" aria-pressed="${state.cfg.mode === m.id}">
        <span class="style-card-title">${esc(m.name)}${state.cfg.mode === m.id ? '<span class="style-card-active">Activo</span>' : ''}</span>
        <p>${esc(m.desc)}</p>
        <span class="style-card-ex">
          <span class="style-card-io"><strong>Dices:</strong> ${esc(m.sampleIn)}</span>
          <span class="style-card-io"><strong>Resultado:</strong> ${esc(m.sampleOut)}</span>
        </span>
      </button>
    `).join('');
  }

  document.addEventListener('click', async (e) => {
    const mBtn = e.target.closest('[data-mode]');
    if (mBtn) await savePartial({ cfg: { mode: mBtn.dataset.mode } });
  });

  function renderDictAndSnips() {
    $('#dictRows').innerHTML = state.dict.length
      ? state.dict.map((d, i) => `
        <div class="pair-row">
          <input type="text" value="${esc(d.from)}" data-d="${i}" data-k="from" aria-label="Oído como">
          <input type="text" value="${esc(d.to)}" data-d="${i}" data-k="to" aria-label="Escribir como">
          <button type="button" class="chip" data-dc="${i}" aria-pressed="${d.caseSensitive ? 'true' : 'false'}" aria-label="Sensible a mayúsculas" title="Sensible a mayúsculas">Aa</button>
          <button type="button" class="btn btn-outline btn-sm" data-dx="${i}">Quitar</button>
        </div>`).join('')
      : '<div class="empty-state"><p>No hay palabras en el diccionario. Añade nombres propios o siglas para que Tinta los escriba siempre igual.</p><button type="button" class="btn btn-secondary btn-sm" id="btnFocusDict">Añadir primera palabra</button></div>';

    $('#snipRows').innerHTML = state.snips.length
      ? state.snips.map((s, i) => `
        <div class="pair-row snip">
          <input type="text" value="${esc(s.trigger)}" data-s="${i}" data-k="trigger" aria-label="Frase activadora">
          <input type="text" value="${esc(s.text)}" data-s="${i}" data-k="text" aria-label="Expansión">
          <button type="button" class="btn btn-outline btn-sm" data-sx="${i}">Quitar</button>
        </div>`).join('')
      : '<div class="empty-state"><p>No hay atajos de texto. Crea uno para insertar enlaces, fechas o firmas con una frase corta.</p><button type="button" class="btn btn-secondary btn-sm" id="btnFocusSnip">Crear primer atajo</button></div>';

    const fd = $('#btnFocusDict');
    if (fd) fd.onclick = () => $('#dFrom').focus();
    const fs = $('#btnFocusSnip');
    if (fs) fs.onclick = () => $('#sTrig').focus();
  }

  $('#dictForm').onsubmit = async (e) => {
    e.preventDefault();
    const from = $('#dFrom').value.trim();
    const to = $('#dTo').value.trim();
    if (!from || !to) return;
    $('#dFrom').value = ''; $('#dTo').value = '';
    await savePartial({ dict: [{ from, to, caseSensitive: false }, ...state.dict] });
    $('#dFrom').focus();
  };
  $('#snipForm').onsubmit = async (e) => {
    e.preventDefault();
    const trigger = $('#sTrig').value.trim();
    const text = $('#sText').value;
    if (!trigger || !text) return;
    $('#sTrig').value = ''; $('#sText').value = '';
    await savePartial({ snips: [{ trigger, text }, ...state.snips] });
    $('#sTrig').focus();
  };
  $('#importDict').onclick = async () => {
    const r = await api.importDictionary();
    if (r.canceled) return;
    showToast(r.ok ? `Se importaron ${r.added} palabras.` : (r.error || 'No se pudo importar.'));
  };

  document.addEventListener('change', async (e) => {
    const t = e.target;
    if (t.dataset.d !== undefined) {
      const next = [...state.dict];
      next[Number(t.dataset.d)] = { ...next[Number(t.dataset.d)], [t.dataset.k]: t.value };
      try {
        state = await api.saveState({ dict: next });
        runTester();
        flashSaved(true);
      } catch {
        flashSaved(false);
      }
    }
    if (t.dataset.s !== undefined) {
      const next = [...state.snips];
      next[Number(t.dataset.s)] = { ...next[Number(t.dataset.s)], [t.dataset.k]: t.value };
      try {
        state = await api.saveState({ snips: next });
        runTester();
        flashSaved(true);
      } catch {
        flashSaved(false);
      }
    }
  });
  document.addEventListener('click', async (e) => {
    const dx = e.target.closest('[data-dx]');
    const dc = e.target.closest('[data-dc]');
    const sx = e.target.closest('[data-sx]');
    if (dx) {
      await savePartial({ dict: state.dict.filter((_, i) => i !== Number(dx.dataset.dx)) });
      $('#dFrom').focus();
    }
    if (dc) {
      const idx = Number(dc.dataset.dc);
      const next = [...state.dict];
      next[idx] = { ...next[idx], caseSensitive: !next[idx].caseSensitive };
      await savePartial({ dict: next });
    }
    if (sx) {
      await savePartial({ snips: state.snips.filter((_, i) => i !== Number(sx.dataset.sx)) });
      $('#sTrig').focus();
    }
  });

  function fmtWhen(t) {
    const d = new Date(t);
    return d.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' }) + ', ' +
      d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
  }

  function renderSuggestionBanner() {
    const host = $('#suggestionBanner');
    if (!host) return;
    if (!pendingSuggestion) {
      host.innerHTML = '';
      return;
    }
    const { from, to } = pendingSuggestion;
    host.innerHTML = `
      <div class="suggestion-band">
        <p>¿Guardar en el diccionario? <strong>«${esc(from)}»</strong> &rarr; <strong>«${esc(to)}»</strong></p>
        <div class="dict-acts">
          <button type="button" class="btn btn-primary btn-sm" id="btnAcceptSug">Guardar</button>
          <button type="button" class="btn btn-outline btn-sm" id="btnDismissSug">Ignorar</button>
        </div>
      </div>`;
    $('#btnAcceptSug').onclick = async () => {
      const cand = pendingSuggestion;
      pendingSuggestion = null;
      renderSuggestionBanner();
      const r = await api.applyDictSuggestion(cand);
      if (r && r.ok) {
        showToast(`Guardado en el diccionario: ${cand.from} -> ${cand.to}`, {
          actionLabel: 'Deshacer',
          onAction: async () => {
            await api.undoHistoryEdit(r.undoToken);
            showToast('Cambio deshecho.');
          },
        });
      }
    };
    $('#btnDismissSug').onclick = async () => {
      pendingSuggestion = null;
      renderSuggestionBanner();
      await api.dismissDictSuggestion();
    };
  }

  async function saveInlineEdit(ts, newText) {
    const r = await api.editHistoryItem(ts, newText);
    editingEntryTs = null;
    if (!r || !r.ok) {
      renderRecentAndQuota();
      renderHistory();
      showToast((r && r.error) || 'No se pudo guardar la edición.');
      return;
    }
    if (r.unchanged) {
      renderRecentAndQuota();
      renderHistory();
      return;
    }
    if (r.item) lastOutput = r.item.out;
    const learnedMsg = r.learned && r.learned.length
      ? ` · Diccionario: ${r.learned.map((x) => `${x.from} -> ${x.to}`).join(', ')}`
      : '';
    showToast(`Corregido y copiado${learnedMsg}`, {
      actionLabel: 'Deshacer',
      onAction: async () => {
        const u = await api.undoHistoryEdit(r.undoToken);
        if (u && u.ok && u.item) lastOutput = u.item.out;
        showToast('Edición deshecha.');
      },
    });
  }

  function inlineEditMarkup(h) {
    return `
      <div class="inline-edit-box" data-edit-box="${h.t}">
        <textarea rows="3" data-edit-input="${h.t}" aria-label="Editar texto dictado">${esc(h.out)}</textarea>
        <div class="inline-edit-acts">
          <button type="button" class="btn btn-primary btn-sm" data-edit-save="${h.t}">Guardar y copiar</button>
          <button type="button" class="btn btn-outline btn-sm" data-edit-cancel="${h.t}">Cancelar</button>
          <span class="caption">Enter guarda · Shift+Enter salto · Esc cancela</span>
        </div>
      </div>`;
  }

  function entryHtml(h, compact) {
    const showDiff = h.raw && h.raw.trim() && h.raw.trim() !== h.out.trim();
    const isEditing = editingEntryTs === h.t;
    const reproc = compact
      ? ''
      : `<select class="reproc-select" data-reproc="${h.t}" aria-label="Reprocesar con otro estilo">
          <option value="">Reprocesar...</option>
          ${nlp.MODES.map((m) => `<option value="${m.id}">${esc(m.name)}</option>`).join('')}
        </select>`;
    return `
      <article class="dict-entry">
        <div class="dict-entry-top">
          ${isEditing ? inlineEditMarkup(h) : `<p class="dict-text">${esc(h.out)}</p>`}
          ${isEditing ? '' : `<div class="dict-acts">
            ${reproc}
            <button type="button" class="btn btn-secondary btn-sm" data-copy="${h.t}">Copiar</button>
            <button type="button" class="btn btn-outline btn-sm" data-edit="${h.t}">Editar</button>
            <button type="button" class="btn btn-outline btn-sm" data-repaste="${h.t}">Pegar</button>
            ${compact ? '' : `<button type="button" class="btn btn-outline btn-sm" data-del="${h.t}" aria-label="Eliminar dictado">Eliminar</button>`}
          </div>`}
        </div>
        ${showDiff && !isEditing && !compact ? `<p class="dict-raw" hidden data-raw="${h.t}">Original: ${esc(h.raw)}</p>` : ''}
        <div class="dict-meta">
          <span>${esc(modeLabel(h.mode))}</span>
          <span>${esc(fmtWhen(h.t))}</span>
          <span>${h.words} palabras</span>
          <span>${Number(h.secs || 0).toFixed(1)} s</span>
          ${showDiff && !isEditing && !compact ? `<button type="button" class="btn btn-secondary btn-sm diff-btn" data-togglediff="${h.t}">Ver original</button>` : ''}
        </div>
      </article>`;
  }

  function renderRecentAndQuota() {
    const hist = state.hist || [];
    const latest = hist[0];
    const latestHost = $('#latestCard');

    if (latest) {
      const showDiff = latest.raw && latest.raw.trim() && latest.raw.trim() !== latest.out.trim();
      const isEditing = editingEntryTs === latest.t;
      latestHost.innerHTML = `
        <article class="latest-card">
          ${isEditing ? inlineEditMarkup(latest) : `<p class="latest-text">${esc(latest.out)}</p>`}
          ${showDiff && !isEditing ? `<p class="dict-raw" hidden data-raw="${latest.t}">Original: ${esc(latest.raw)}</p>` : ''}
          <div class="latest-foot">
            <div class="dict-meta">
              <span>${esc(modeLabel(latest.mode))}</span>
              <span>${esc(fmtWhen(latest.t))}</span>
              <span>${latest.words} palabras</span>
              <span>${Number(latest.secs || 0).toFixed(1)} s</span>
            </div>
            ${isEditing ? '' : `<div class="dict-acts">
              <button type="button" class="btn btn-secondary btn-sm" data-copy="${latest.t}">Copiar</button>
              <button type="button" class="btn btn-outline btn-sm" data-edit="${latest.t}">Editar</button>
              <button type="button" class="btn btn-outline btn-sm" data-repaste="${latest.t}">Pegar</button>
              ${showDiff ? `<button type="button" class="btn btn-outline btn-sm" data-togglediff="${latest.t}">Ver original</button>` : ''}
            </div>`}
          </div>
        </article>`;
    } else {
      const combo = km.formatCombo(state.cfg.holdKeys);
      latestHost.innerHTML = `<div class="empty-state">
        <p>Todavía no has dictado nada. Mantén <strong>${esc(combo)}</strong> o pulsa el botón principal para ver aquí tu primer texto.</p>
        <button type="button" class="btn btn-secondary btn-sm" id="btnFirstDict">${core.isEngineReady(state.cfg) ? 'Empezar primer dictado' : 'Configurar clave'}</button>
      </div>`;
      const firstBtn = $('#btnFirstDict');
      if (firstBtn) {
        firstBtn.onclick = () => {
          if (core.isEngineReady(state.cfg)) api.toggleDictation();
          else goView('settings', { focusTarget: '#groqKey' });
        };
      }
    }

    const older = hist.slice(1, 3);
    $('#recentSection').hidden = older.length === 0;
    $('#recentList').innerHTML = older.map((h) => entryHtml(h, true)).join('');

    const isGroq = state.cfg.engine === 'groq';
    const quota = core.computeQuotaSummary(state.use);
    const gl = state.groqLimits || {};
    const sttSnap = gl.stt;
    const llmSnap = gl.llm;

    const fmtReq = (s, tag) => {
      if (!s || s.remainingRequests === null || s.limitRequests === null) return '';
      return `${tag} ${s.remainingRequests}/${s.limitRequests} req`;
    };
    const fmtTok = (s) => {
      if (!s || s.remainingTokens === null || s.limitTokens === null) return '';
      return `${s.remainingTokens}/${s.limitTokens} tok`;
    };
    const fmtAudio = (s) => {
      if (!s || s.remainingAudioSeconds === null || s.limitAudioSeconds === null) return '';
      return `${Math.round(s.remainingAudioSeconds)}/${Math.round(s.limitAudioSeconds)} s`;
    };
    const limitParts = [fmtReq(sttSnap, 'Voz'), fmtAudio(sttSnap), fmtReq(llmSnap, 'IA'), fmtTok(llmSnap)].filter(Boolean);
    const hasLimits = limitParts.length > 0;

    const showQuota = isGroq && (quota.hasUsage || hasLimits);
    $('#quotaBlock').hidden = !showQuota;
    if (showQuota) {
      if (hasLimits) {
        const primary = llmSnap && llmSnap.limitRequests ? llmSnap : sttSnap;
        const usedPct = primary && primary.limitRequests
          ? Math.min(100, Math.max(0, ((primary.limitRequests - primary.remainingRequests) / primary.limitRequests) * 100))
          : quota.hourPct;
        $('#uhBar').style.width = `${usedPct}%`;
        $('#uhTxt').textContent = limitParts.join(' · ');
        const resetTxt = (sttSnap && sttSnap.resetRequests) || (llmSnap && llmSnap.resetRequests) || '';
        $('#udTxt').textContent = resetTxt
          ? `Reset ${resetTxt} · ${Math.round(quota.daySecs)} s hoy`
          : `${Math.round(quota.daySecs)} s dictados hoy`;
      } else {
        $('#uhBar').style.width = `${quota.hourPct}%`;
        $('#uhTxt').textContent = `${Math.round(quota.hourSecs)} s / 120 min esta hora`;
        $('#udTxt').textContent = `${Math.round(quota.daySecs)} s / 480 min hoy`;
      }
    }

    const setPanel = $('#settingsGroqLimits');
    const setTxt = $('#settingsGroqLimitsTxt');
    if (setPanel && setTxt) {
      if (!isGroq) {
        setPanel.hidden = true;
      } else if (hasLimits || quota.hasUsage) {
        const details = [...limitParts];
        if (llmSnap && llmSnap.resetTokens) details.push(`reset tok ${llmSnap.resetTokens}`);
        if (sttSnap && sttSnap.resetRequests) details.push(`reset voz ${sttSnap.resetRequests}`);
        details.push(`${Math.round(quota.daySecs)} s dictados hoy`);
        setTxt.textContent = `Uso real Groq: ${details.join(' · ')}`;
        setPanel.hidden = false;
      } else {
        setTxt.textContent = 'Sin datos aún: se actualizará tras tu primer dictado con Groq.';
        setPanel.hidden = false;
      }
    }

    if (editingEntryTs !== null) {
      const ta = $(`[data-edit-input="${editingEntryTs}"]`);
      if (ta && document.activeElement !== ta) {
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
      }
    }
  }

  function populateHistoryFilter() {
    const sel = $('#histFilter');
    const cur = sel.value || 'all';
    sel.innerHTML =
      '<option value="all">Todos los estilos</option>' +
      '<option value="command">Modo Comandos</option>' +
      nlp.MODES.map((m) => `<option value="${m.id}">${esc(m.name)}</option>`).join('');
    sel.value = cur;
  }

  function renderHistory() {
    const rawQuery = $('#histQuery').value;
    const flt = $('#histFilter').value;
    $('#btnClearHistSearch').hidden = !rawQuery.trim();
    const rows = core.filterHistoryEntries(state.hist, rawQuery, flt, nlp.normalizeSearch);

    if (rows.length) {
      $('#histList').innerHTML = rows.map((h) => entryHtml(h, false)).join('');
      if (editingEntryTs !== null) {
        const ta = $(`[data-edit-input="${editingEntryTs}"]`);
        if (ta && document.activeElement !== ta) {
          ta.focus();
          ta.setSelectionRange(ta.value.length, ta.value.length);
        }
      }
      return;
    }

    if (rawQuery.trim() || flt !== 'all') {
      $('#histList').innerHTML = `<div class="empty-state">
        <p>No hay dictados que coincidan con tu búsqueda o filtro actual.</p>
        <button type="button" class="btn btn-secondary btn-sm" id="btnResetHistFilters">Limpiar filtros</button>
      </div>`;
      $('#btnResetHistFilters').onclick = () => {
        $('#histQuery').value = '';
        $('#histFilter').value = 'all';
        renderHistory();
        $('#histQuery').focus();
      };
    } else {
      $('#histList').innerHTML = `<div class="empty-state">
        <p>El historial está vacío. Los dictados que realices se guardan solo en tu equipo.</p>
        <button type="button" class="btn btn-primary btn-sm" id="btnHistStartDict">Ir a dictar</button>
      </div>`;
      $('#btnHistStartDict').onclick = () => goView('home', { focusTarget: '#talkBtn' });
    }
  }

  $('#histQuery').oninput = renderHistory;
  $('#histFilter').onchange = renderHistory;
  $('#btnClearHistSearch').onclick = () => {
    $('#histQuery').value = '';
    renderHistory();
    $('#histQuery').focus();
  };

  function filterSettings() {
    const q = nlp.normalizeSearch($('#settingsQuery').value.trim());
    $('#btnClearSettingsSearch').hidden = !q;
    let visible = 0;
    $$('.settings-card').forEach((card) => {
      const hay = nlp.normalizeSearch((card.dataset.search || '') + ' ' + card.textContent);
      const show = !q || hay.includes(q);
      card.hidden = !show;
      if (show) visible++;
    });
    $('#settingsEmpty').hidden = visible > 0;
  }

  $('#settingsQuery').oninput = filterSettings;
  $('#btnClearSettingsSearch').onclick = () => {
    $('#settingsQuery').value = '';
    filterSettings();
    $('#settingsQuery').focus();
  };
  $('#btnResetSettingsSearch').onclick = () => {
    $('#settingsQuery').value = '';
    filterSettings();
    $('#settingsQuery').focus();
  };

  async function copyLatestDictation() {
    const text = lastOutput || (state && state.hist && state.hist[0] ? state.hist[0].out : '');
    if (!text) return showToast('Todavía no hay ningún dictado para copiar.');
    await api.copyText(text);
    showToast('Último dictado copiado.');
  }

  document.addEventListener('click', async (e) => {
    const copyB = e.target.closest('[data-copy]');
    const editB = e.target.closest('[data-edit]');
    const saveEditB = e.target.closest('[data-edit-save]');
    const cancelEditB = e.target.closest('[data-edit-cancel]');
    const pasteB = e.target.closest('[data-repaste]');
    const delB = e.target.closest('[data-del]');
    const diffB = e.target.closest('[data-togglediff]');
    if (copyB) {
      const h = state.hist.find((x) => String(x.t) === copyB.dataset.copy);
      if (h) {
        await api.copyText(h.out);
        copyB.textContent = 'Copiado';
        setTimeout(() => (copyB.textContent = 'Copiar'), 1400);
      }
    }
    if (editB) {
      editingEntryTs = Number(editB.dataset.edit);
      renderRecentAndQuota();
      renderHistory();
    }
    if (saveEditB) {
      const ts = Number(saveEditB.dataset.editSave);
      const ta = $(`[data-edit-input="${ts}"]`);
      if (ta) await saveInlineEdit(ts, ta.value);
    }
    if (cancelEditB) {
      editingEntryTs = null;
      renderRecentAndQuota();
      renderHistory();
    }
    if (pasteB) {
      const h = state.hist.find((x) => String(x.t) === pasteB.dataset.repaste);
      if (h) {
        showToast('Coloca el cursor en la app destino (2 s)...');
        setTimeout(async () => {
          const r = await api.pasteText(h.out);
          showToast(r.ok ? 'Texto pegado.' : 'Copiado al portapapeles.');
        }, 2000);
      }
    }
    if (delB) {
      if (editingEntryTs === Number(delB.dataset.del)) editingEntryTs = null;
      await api.deleteHistoryItem(Number(delB.dataset.del));
    }
    if (diffB) {
      const box = document.querySelector(`[data-raw="${diffB.dataset.togglediff}"]`);
      if (box) {
        box.hidden = !box.hidden;
        diffB.textContent = box.hidden ? 'Ver original' : 'Ocultar original';
      }
    }
  });

  document.addEventListener('keydown', async (e) => {
    const ta = e.target.closest('textarea[data-edit-input]');
    if (!ta) return;
    const ts = Number(ta.dataset.editInput);
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      await saveInlineEdit(ts, ta.value);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      editingEntryTs = null;
      renderRecentAndQuota();
      renderHistory();
    }
  });

  document.addEventListener('change', async (e) => {
    const sel = e.target.closest('[data-reproc]');
    if (!sel || !sel.value) return;
    const t = Number(sel.dataset.reproc);
    const mode = sel.value;
    sel.value = '';
    showToast(`Reprocesando como ${modeLabel(mode)}...`);
    const r = await api.reprocessHistoryItem(t, mode);
    showToast(r.ok ? 'Dictado actualizado.' : (r.error || 'No se pudo reprocesar.'));
  });

  $('#expJson').onclick = async () => { const r = await api.exportData('json'); if (r.ok) showToast('Exportado como JSON.'); };
  $('#expCsv').onclick = async () => { const r = await api.exportData('csv'); if (r.ok) showToast('Exportado como CSV.'); };
  $('#expTxt').onclick = async () => { const r = await api.exportData('txt'); if (r.ok) showToast('Exportado como TXT.'); };
  $('#clearHist').onclick = async () => {
    if (!state.hist.length) return;
    editingEntryTs = null;
    await api.resetHistory();
    lastOutput = '';
    renderRecentAndQuota();
    showToast('Historial vaciado.');
  };

  function runTester() {
    if (!state) return;
    const raw = $('#testIn').value;
    const cmd = nlp.extractCommand(raw, state.cfg.wake);
    if (cmd) { $('#testOut').value = `Modo Comandos detectado: «${cmd.instruction}»`; return; }
    const res = nlp.processOffline(raw, state.cfg, state.dict, state.snips, { clipboard: '(portapapeles)' });
    $('#testOut').value = res.cancel ? 'Dictado cancelado por voz.' : res.text + (res.enter ? '\n[+ pulsar Enter]' : '');
  }
  $('#testIn').oninput = runTester;

  const TEXT_FIELDS = [
    'engine', 'groqKey', 'groqModel', 'openaiBaseUrl', 'openaiKey', 'openaiModel',
    'lang', 'variant', 'treatment', 'quotes', 'wake',
    'custom', 'llmBaseUrl', 'llmModel', 'hotkeyMode', 'pasteShortcut', 'mic',
  ];
  const CHECK_FIELDS = [
    'aiClean', 'openingMarks', 'removeSpanishFillers', 'voiceCommands', 'decimalComma', 'autoDictLearn',
    'overlay', 'soundCue', 'hands', 'autoPaste', 'restoreClipboard', 'notify', 'minimizeToTray', 'autostart',
  ];
  const ID_MAP = { custom: 'customTxt', mic: 'micSel' };

  function syncInputs() {
    const c = state.cfg;
    for (const k of TEXT_FIELDS) {
      const el = $('#' + (ID_MAP[k] || k));
      if (el && document.activeElement !== el) el.value = c[k] ?? '';
    }
    for (const k of CHECK_FIELDS) {
      const el = $('#' + k);
      if (el) el.checked = Boolean(c[k]);
    }
    const wakeName = c.wake || core.APP_BRAND.wakeDefault;
    $('#wakePreview').textContent = wakeName;
    const wp2 = $('#wakePreview2');
    if (wp2) wp2.textContent = wakeName;
    $('#keyCap').textContent = km.formatCombo(c.holdKeys);
    applyPlatformFiltering();
  }

  function bindSettings() {
    for (const k of TEXT_FIELDS) {
      const el = $('#' + (ID_MAP[k] || k));
      if (!el) continue;
      el.addEventListener('change', () => savePartial({ cfg: { [k]: k === 'custom' ? el.value : el.value.trim() } }));
    }
    for (const k of CHECK_FIELDS) {
      const el = $('#' + k);
      if (!el) continue;
      el.addEventListener('change', () => savePartial({ cfg: { [k]: el.checked } }));
    }
  }

  function renderMics() {
    const sel = $('#micSel');
    const cur = state.cfg.mic || '';
    sel.innerHTML = '<option value="">Predeterminado del sistema</option>' +
      mics.map((m) => `<option value="${esc(m.id)}">${esc(m.label)}</option>`).join('') +
      (cur && !mics.some((m) => m.id === cur) ? `<option value="${esc(cur)}">${esc(cur)} (no conectado)</option>` : '');
    sel.value = cur;
  }

  function renderHotkeyInfo() {
    const hint = $('#homeKeyHint');
    const acts = $('#homeKeyActions');
    if (hint) {
      if (hotkeyStatus && hotkeyStatus.backend && hotkeyStatus.backend !== 'none' && !hotkeyStatus.needsInputOrKey) {
        hint.textContent = 'Doble toque para manos libres · Esc cancela';
      } else if (hotkeyStatus && hotkeyStatus.status) {
        hint.textContent = hotkeyStatus.status;
      } else {
        hint.textContent = 'Doble toque para manos libres · Esc cancela';
      }
    }
    if (acts) {
      const showFix = Boolean(hotkeyStatus && (hotkeyStatus.needsInputOrKey || hotkeyStatus.backend === 'none'));
      acts.hidden = !showFix;
      const copyBtn = $('#btnCopyInputCmd');
      if (copyBtn) copyBtn.hidden = !(hotkeyStatus && hotkeyStatus.needsInputOrKey);
    }
  }

  function renderProbeBadges() {
    if (!caps) return;
    const tags = [
      `${caps.session.type} (${caps.session.desktop})`,
      `Audio: ${caps.audioBackend}`,
      `Pegado: ${caps.injector}`,
      `Atajo: ${hotkeyStatus.backend || 'ninguno'}`,
      caps.session.type === 'windows' ? 'Hook Win32 listo' : (caps.uinputOk ? 'uinput listo' : 'uinput sin permiso'),
    ];
    $('#probeBadges').innerHTML = tags.map((t) => `<span class="info-tag">${esc(t)}</span>`).join('');
    renderHotkeyInfo();
  }

  function renderStatus() {
    const c = state.cfg;
    const ready = core.isEngineReady(c);
    const top = $('#topStatus');
    const lbl = $('#engLbl');

    // Silent when idle: only show live status while recording, processing, or on real error.
    if (phase === 'rec') {
      top.hidden = false;
      top.dataset.phase = 'rec';
      lbl.textContent = locked ? 'Manos libres' : 'Grabando';
    } else if (phase === 'busy') {
      top.hidden = false;
      top.dataset.phase = 'busy';
      lbl.textContent = 'Puliendo';
    } else if (phase === 'error') {
      top.hidden = false;
      top.dataset.phase = 'error';
      lbl.textContent = 'Error';
    } else {
      top.hidden = true;
      top.dataset.phase = 'idle';
      lbl.textContent = '';
    }

    let b = '';
    if (!ready && phase !== 'error' && activeView !== 'settings') {
      b = `<div class="notice-band"><p>${esc(core.getMissingSetupReason(c))}</p><button type="button" class="btn btn-primary btn-sm" id="bSetup">Configurar clave</button></div>`;
    }
    $('#banner').innerHTML = b;
    const bs = $('#bSetup');
    if (bs) bs.onclick = () => goView('settings', { focusTarget: c.engine === 'groq' ? '#groqKey' : '#engine' });
  }

  function renderPhase(label) {
    const talk = $('#talkBtn');
    const talkLbl = $('#talkLbl');
    const talkSpin = $('#talkSpinner');
    const heroCard = $('#heroCard');
    const badge = $('#phaseBadge');
    const badgeTxt = $('#phaseLabelText');
    const cancelBtn = $('#btnCancelRec');
    const errBox = $('#homeError');

    heroCard.dataset.phase = phase;
    badge.dataset.phase = phase;

    if (phase === 'rec') {
      talkLbl.textContent = 'Detener';
      talk.disabled = false;
      talkSpin.hidden = true;
      badge.hidden = false;
      badgeTxt.textContent = locked ? 'Manos libres' : 'Grabando';
      cancelBtn.hidden = false;
      errBox.hidden = true;
    } else if (phase === 'busy') {
      talkLbl.textContent = 'Puliendo...';
      talk.disabled = true;
      talkSpin.hidden = false;
      badge.hidden = false;
      badgeTxt.textContent = label && /transcrib|prepara|pegand/i.test(label) ? 'Puliendo...' : (label || 'Puliendo...');
      cancelBtn.hidden = true;
      errBox.hidden = true;
    } else if (phase === 'error') {
      talkLbl.textContent = 'Reintentar';
      talk.disabled = false;
      talkSpin.hidden = true;
      badge.hidden = true;
      cancelBtn.hidden = true;
      $('#homeErrorTitle').textContent = (lastError && lastError.title) || 'No se pudo completar el dictado';
      $('#homeErrorDetail').textContent = (lastError && lastError.detail) || 'Revisa la conexión o los ajustes e inténtalo de nuevo.';
      const actionBtn = $('#btnErrAction');
      if (lastError && lastError.action === 'settings') {
        actionBtn.textContent = 'Abrir ajustes';
        actionBtn.onclick = () => goView('settings', { focusTarget: '#groqKey' });
      } else {
        actionBtn.textContent = 'Reintentar';
        actionBtn.onclick = () => api.toggleDictation();
      }
      errBox.hidden = false;
    } else {
      talkLbl.textContent = 'Dictar';
      talk.disabled = false;
      talkSpin.hidden = true;
      badge.hidden = true;
      badgeTxt.textContent = '';
      cancelBtn.hidden = true;
      errBox.hidden = true;
    }

    clearInterval(timerId);
    if (phase === 'rec') {
      const update = () => {
        const total = Math.max(0, Math.floor((Date.now() - (recStartTs || Date.now())) / 1000));
        $('#recTimer').textContent = `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
      };
      update();
      timerId = setInterval(update, 500);
    } else {
      $('#recTimer').textContent = '';
    }

    renderStatus();
  }

  function renderLogs() {
    $('#dbgBox').textContent = logs.length ? logs.join('\n') : 'Sin eventos todavía.';
  }

  function renderAll() {
    if (!state) return;
    applyTheme(state.cfg.theme || 'light');
    renderGlobalKeyLabels();
    renderKeycaps($('#obKeyBox'), state.cfg.holdKeys);
    renderCleanupSelects();
    renderOverlayPicker();
    renderModes();
    renderDictAndSnips();
    renderSuggestionBanner();
    renderRecentAndQuota();
    renderHistory();
    syncInputs();
    renderMics();
    renderProbeBadges();
    renderStatus();
    renderLogs();
  }

  $('#talkBtn').onclick = () => api.toggleDictation();
  $('#btnCancelRec').onclick = () => api.cancelDictation();
  $('#btnErrDismiss').onclick = async () => {
    lastError = null;
    phase = 'idle';
    if (api.dismissError) await api.dismissError();
    renderPhase();
  };
  $('#btnTheme').onclick = async () => {
    const cur = document.documentElement.getAttribute('data-theme');
    const next = cur === 'dark' ? 'light' : 'dark';
    state.cfg.theme = next;
    applyTheme(next);
    await api.setTheme(next);
    syncInputs();
  };

  function openOnboarding() {
    lastTriggerEl = document.activeElement;
    $('#obGroqKey').value = state.cfg.groqKey || '';
    $('#obModal').classList.add('on');
    $('#obGroqKey').focus();
  }
  function closeOnboarding() {
    $('#obModal').classList.remove('on');
    if (lastTriggerEl && typeof lastTriggerEl.focus === 'function') lastTriggerEl.focus();
  }
  $('#btnOnboarding').onclick = openOnboarding;
  $('#obSkip').onclick = async () => { closeOnboarding(); await savePartial({ cfg: { onboardingDone: true } }); };
  $('#obDone').onclick = async () => {
    const k = $('#obGroqKey').value.trim();
    closeOnboarding();
    await savePartial({ cfg: { onboardingDone: true, ...(k ? { groqKey: k } : {}) } });
  };
  $('#obGetKey').onclick = () => api.openExternal('https://console.groq.com/keys');
  $('#obTestKey').onclick = async () => {
    const btn = $('#obTestKey');
    const msg = $('#obKeyMsg');
    btn.disabled = true;
    btn.textContent = 'Probando...';
    msg.textContent = 'Probando conexión con Groq...';
    try {
      const r = await api.testGroqKey($('#obGroqKey').value.trim());
      msg.textContent = r.ok ? `Conexión correcta (${r.ms} ms).` : `Error: ${r.error}`;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Probar';
    }
  };

  $('#testGroqBtn').onclick = async () => {
    const btn = $('#testGroqBtn');
    const st = $('#groqKeyStatus');
    btn.disabled = true;
    btn.textContent = 'Probando...';
    st.className = '';
    st.textContent = 'Probando conexión con Groq...';
    try {
      const key = $('#groqKey').value.trim();
      const r = await api.testGroqKey(key);
      st.className = r.ok ? 'ok' : 'err';
      st.textContent = r.ok ? `Conexión correcta (${r.ms} ms).` : `Error: ${r.error || 'No se pudo conectar.'}`;
      if (r.ok && key && key !== String(state.cfg.groqKey || '').trim()) {
        await savePartial({ cfg: { groqKey: key } });
      }
      showToast(r.ok ? `Groq conectado (${r.ms} ms).` : (r.error || 'Error de conexión.'));
    } finally {
      btn.disabled = false;
      btn.textContent = 'Probar';
    }
  };
  $('#btnReprobe').onclick = async () => { caps = await api.probePlatform(); renderProbeBadges(); showToast('Sistema reanalizado.'); };
  $('#btnTestPaste').onclick = () => api.testPasteCountdown();
  $('#btnCopyUdev').onclick = async () => { await api.copyText(await api.getUdevHelp()); showToast('Comandos udev copiados.'); };
  async function enumerateWebAudioMics(requestPermission) {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== 'function') {
      return [];
    }
    let list = await navigator.mediaDevices.enumerateDevices();
    let inputs = list.filter((d) => d.kind === 'audioinput');
    const missingLabels = !inputs.length || inputs.every((d) => !String(d.label || '').trim());
    if (requestPermission && missingLabels && typeof navigator.mediaDevices.getUserMedia === 'function') {
      try {
        const tmpStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        tmpStream.getTracks().forEach((t) => t.stop());
        list = await navigator.mediaDevices.enumerateDevices();
        inputs = list.filter((d) => d.kind === 'audioinput');
      } catch (e) {
        showToast(`No se pudo pedir permiso de micrófono: ${e.message}`);
      }
    }
    const seen = new Set();
    const out = [];
    for (const d of inputs) {
      if (d.deviceId === 'default' || d.deviceId === 'communications') continue;
      const key = d.deviceId || d.label;
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push({
        id: d.deviceId || d.label,
        label: String(d.label || '').trim() || `Micrófono ${out.length + 1}`,
        backend: 'webaudio',
      });
    }
    return out;
  }

  async function refreshMicrophones(requestPermission) {
    const isWin = Boolean(caps && caps.session && caps.session.type === 'windows');
    if (isWin) {
      const webMics = await enumerateWebAudioMics(requestPermission).catch(() => []);
      if (webMics.length) {
        mics = webMics;
      } else {
        mics = await api.listMics().catch(() => []);
      }
      renderMics();
      return mics;
    }
    mics = await api.listMics().catch(() => []);
    renderMics();
    return mics;
  }

  $('#btnMicRef').onclick = async () => {
    const found = await refreshMicrophones(true);
    showToast(`${found.length} micrófonos detectados.`);
  };
  $('#btnMicTest').onclick = async () => {
    const isWin = Boolean(caps && caps.session && caps.session.type === 'windows');
    if (!micTesting) {
      if (isWin) {
        try {
          await startWebAudio(state.cfg.mic || '', true);
          micTesting = true;
          $('#btnMicTest').textContent = 'Detener prueba';
        } catch (e) {
          showToast(`No se pudo probar el micrófono: ${e.message}`);
        }
        return;
      }
      const r = await api.startMicTest();
      if (!r.ok) return showToast(r.error || 'No se pudo probar el micrófono.');
      micTesting = true;
      $('#btnMicTest').textContent = 'Detener prueba';
    } else {
      if (isWin) {
        await stopWebAudio(true);
      } else {
        await api.stopMicTest();
      }
      micTesting = false;
      $('#btnMicTest').textContent = 'Probar micrófono';
      $('#micMeter').style.width = '0%';
    }
  };
  $('#btnOpenDir').onclick = () => api.openDataDir();
  $('#btnCopyLogs').onclick = async () => { await api.copyText(logs.join('\n')); showToast('Registro copiado.'); };
  $('#btnClearLogs').onclick = async () => { await api.clearLogs(); logs = []; renderLogs(); };

  function isEditableTarget(el) {
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  }

  window.addEventListener('keydown', (e) => {
    if ($('#obModal').classList.contains('on')) {
      trapFocus($('#obModal'), e);
      if (e.key === 'Escape') closeOnboarding();
      return;
    }
    if ($('#mobileDrawer').classList.contains('on')) {
      trapFocus($('#mobileDrawer'), e);
      if (e.key === 'Escape') closeMobileDrawer();
      return;
    }
    if ($('#shortcutsDialog').open) {
      return;
    }
    if (e.key === 'Escape') {
      if (phase === 'rec') {
        api.cancelDictation();
      } else if (document.activeElement === $('#histQuery') && $('#histQuery').value) {
        $('#histQuery').value = '';
        renderHistory();
      } else if (document.activeElement === $('#settingsQuery') && $('#settingsQuery').value) {
        $('#settingsQuery').value = '';
        filterSettings();
      }
      return;
    }

    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.shiftKey && !e.altKey) {
      if (e.key === '1') { e.preventDefault(); goView('home'); }
      else if (e.key === '2') { e.preventDefault(); goView('styles'); }
      else if (e.key === '3') { e.preventDefault(); goView('history'); }
      else if (e.key === '4') { e.preventDefault(); goView('settings'); }
      else if (e.key.toLowerCase() === 'k') { e.preventDefault(); goView('history', { focusTarget: '#histQuery' }); }
    } else if (mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'c') {
      if (!window.getSelection()?.toString()) {
        e.preventDefault();
        copyLatestDictation();
      }
    } else if (!mod && !e.altKey && e.key === '?' && !isEditableTarget(document.activeElement)) {
      e.preventDefault();
      openShortcutsDialog();
    }
  });

  function encodeWav(chunks, rate) {
    const len = chunks.reduce((a, c) => a + c.length, 0);
    const all = new Float32Array(len);
    let o = 0;
    for (const c of chunks) { all.set(c, o); o += c.length; }
    const ratio = rate / 16000;
    const n = Math.floor(len / ratio);
    const pcm = new Int16Array(n);
    for (let i = 0; i < n; i++) {
      const a = Math.floor(i * ratio);
      const z = Math.min(len, Math.floor((i + 1) * ratio));
      let s = 0;
      for (let j = a; j < z; j++) s += all[j];
      pcm[i] = Math.max(-1, Math.min(1, s / Math.max(1, z - a))) * 0x7fff;
    }
    const buf = new ArrayBuffer(44 + n * 2);
    const v = new DataView(buf);
    const w = (p, str) => { for (let i = 0; i < str.length; i++) v.setUint8(p + i, str.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE');
    w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    w(36, 'data'); v.setUint32(40, n * 2, true);
    new Uint8Array(buf, 44).set(new Uint8Array(pcm.buffer));
    return { buf, secs: n / 16000 };
  }

  async function buildAudioConstraints(micId) {
    const base = { channelCount: 1, echoCancellation: true, noiseSuppression: true };
    const chosen = String(micId || '').trim();
    if (!chosen) return base;
    // Match either exact WebAudio deviceId or a WinMM label when migrating settings.
    if (navigator.mediaDevices && typeof navigator.mediaDevices.enumerateDevices === 'function') {
      try {
        const list = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
        const byId = list.find((d) => d.deviceId === chosen);
        if (byId) return { ...base, deviceId: { exact: byId.deviceId } };
        const norm = chosen.toLowerCase();
        const byLabel = list.find((d) => String(d.label || '').toLowerCase().includes(norm));
        if (byLabel && byLabel.deviceId) return { ...base, deviceId: { exact: byLabel.deviceId } };
      } catch {}
    }
    return { ...base, deviceId: { ideal: chosen } };
  }

  async function startWebAudio(micId, isTest = false) {
    if (webAudioSession) await stopWebAudio(true);
    let stream;
    const constraints = await buildAudioConstraints(micId);
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: constraints });
    } catch (e) {
      if (constraints.deviceId) {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
      } else {
        throw e;
      }
    }
    let ac;
    try {
      ac = new AudioContext();
    } catch (e) {
      stream.getTracks().forEach((t) => t.stop());
      throw e;
    }
    const src = ac.createMediaStreamSource(stream);
    const proc = ac.createScriptProcessor(4096, 1, 1);
    const chunks = [];
    let lastMeterPct = -1;
    let lastEmit = 0;
    proc.onaudioprocess = (ev) => {
      const ch = ev.inputBuffer.getChannelData(0);
      if (!isTest) chunks.push(new Float32Array(ch));
      let sumSq = 0;
      let peak = 0;
      for (let i = 0; i < ch.length; i += 2) {
        const v = Math.abs(ch[i]);
        if (v > peak) peak = v;
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / Math.max(1, ch.length / 2));
      const lv = Math.min(1, Math.sqrt(Math.max(peak * 0.7, rms * 1.8)) * 1.35);
      const now = Date.now();
      if (now - lastEmit >= 33) {
        lastEmit = now;
        if (isTest) {
          const pct = Math.round(Math.min(100, lv * 100));
          if (pct !== lastMeterPct) {
            lastMeterPct = pct;
            const meter = $('#micMeter');
            if (meter) meter.style.width = `${pct}%`;
          }
        } else if (api.emitLevel) {
          api.emitLevel(lv);
        }
      }
    };
    src.connect(proc);
    proc.connect(ac.destination);
    webAudioSession = { stream, ac, src, proc, chunks, isTest };
  }

  async function stopWebAudio(cancel) {
    const s = webAudioSession;
    webAudioSession = null;
    if (!s) {
      if (!cancel) await api.reportWebAudioError('No se pudo inicializar la captura de audio.');
      return;
    }
    try {
      s.stream.getTracks().forEach((t) => t.stop());
      s.proc.disconnect();
      s.src.disconnect();
      const rate = s.ac.sampleRate;
      await s.ac.close();
      if (!cancel) {
        const { buf, secs } = encodeWav(s.chunks, rate);
        await api.submitWebAudioWav(buf, secs);
      }
    } catch (e) {
      if (!cancel) await api.reportWebAudioError(e.message || 'Error cerrando el micrófono.');
    }
  }

  let lastExternalMeterPct = -1;
  const unsubs = [];
  unsubs.push(api.onState((next) => { state = next; renderAll(); }));
  unsubs.push(api.onStatus((st) => {
    phase = st.phase || 'idle';
    lastError = st.error || (phase === 'error' ? lastError : null);
    locked = Boolean(st.locked);
    recStartTs = st.recStartTs || recStartTs;
    if (st.caps) caps = st.caps;
    if (st.hotkeyStatus) hotkeyStatus = st.hotkeyStatus;
    if (st.lastOutput) lastOutput = st.lastOutput;
    renderProbeBadges();
    renderPhase(st.label);
    renderRecentAndQuota();
  }));
  unsubs.push(api.onLevel((lv) => {
    if (!micTesting) return;
    const pct = Math.round(Math.min(100, lv * 100));
    if (pct === lastExternalMeterPct) return;
    lastExternalMeterPct = pct;
    const meter = $('#micMeter');
    if (meter) meter.style.width = `${pct}%`;
  }));
  unsubs.push(api.onLog((entry) => { logs.unshift(entry); if (logs.length > 120) logs.length = 120; renderLogs(); }));
  unsubs.push(api.onToast(({ message }) => showToast(message)));
  unsubs.push(api.onDictSuggestion((cand) => {
    if (!cand || !cand.from || !cand.to) return;
    pendingSuggestion = cand;
    renderSuggestionBanner();
  }));
  unsubs.push(api.onWebAudioCmd(async (cmd) => {
    if (cmd.action === 'cue') return playCue(cmd.kind);
    if (cmd.action === 'start') {
      try { await startWebAudio(cmd.mic || state.cfg.mic || '', false); } catch (e) { showToast(`Micrófono no disponible: ${e.message}`); await api.reportWebAudioError(`Micrófono no disponible: ${e.message}`); }
    } else if (cmd.action === 'test-start') {
      try {
        await startWebAudio(cmd.mic || state.cfg.mic || '', true);
        micTesting = true;
        $('#btnMicTest').textContent = 'Detener prueba';
      } catch (e) {
        showToast(`Micrófono no disponible: ${e.message}`);
      }
    } else if (cmd.action === 'test-stop') {
      await stopWebAudio(true);
      micTesting = false;
      lastExternalMeterPct = -1;
      $('#btnMicTest').textContent = 'Probar micrófono';
      $('#micMeter').style.width = '0%';
    } else if (cmd.action === 'stop') await stopWebAudio(false);
    else if (cmd.action === 'cancel') await stopWebAudio(true);
  }));

  window.addEventListener('pagehide', () => {
    clearInterval(timerId);
    clearTimeout(saveTimerId);
    unsubs.forEach((fn) => { if (typeof fn === 'function') fn(); });
    if (webAudioSession) stopWebAudio(true).catch(() => {});
    if (audioCueCtx) {
      audioCueCtx.close().catch(() => {});
      audioCueCtx = null;
    }
  }, { once: true });

  async function init() {
    populateHistoryFilter();
    bindSettings();
    const boot = await api.getBootstrap();
    state = boot.state;
    caps = boot.caps;
    if (Array.isArray(boot.cleanupPresets) && boot.cleanupPresets.length) presets = boot.cleanupPresets;
    hotkeyStatus = boot.hotkeyStatus || hotkeyStatus;
    mics = boot.mics || [];
    logs = boot.logs || [];
    phase = boot.phase || 'idle';
    lastError = boot.error || null;
    locked = Boolean(boot.locked);
    dataDir = boot.dataDir || '';

    renderAll();
    renderPhase();
    runTester();
    if (caps && caps.session && caps.session.type === 'windows') {
      refreshMicrophones(false).catch(() => {});
    }
    if (!state.cfg.onboardingDone) openOnboarding();
  }

  init().catch((err) => {
    phase = 'error';
    lastError = { title: 'Error iniciando Tinta', detail: err.message, action: 'retry' };
    renderPhase();
  });
})();
