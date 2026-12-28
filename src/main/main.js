'use strict';

const fs = require('fs');
const path = require('path');
const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  ipcMain,
  shell,
  dialog,
  nativeImage,
  nativeTheme,
  Notification,
  screen,
  clipboard,
} = require('electron');

const store = require('./config-store');
const { LinuxPlatform } = require('./linux-platform');
const { WinPlatform } = require('./win-platform');
const { AudioService, analyzeAudioEnergy } = require('./audio-service');
const { HotkeyService } = require('./hotkey-service');
const stt = require('./stt-service');
const llm = require('./llm-service');
const nlp = require('../shared/spanish-nlp');
const keymap = require('../shared/keymap');
const core = require('../shared/core');

const IS_WIN = process.platform === 'win32';

app.setName(core.APP_BRAND.name);
if (IS_WIN && typeof app.setAppUserModelId === 'function') {
  app.setAppUserModelId('app.tinta.desktop');
}
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('disable-dev-shm-usage');
  // Prefer XWayland so setBounds and alwaysOnTop work on KWin unless TINTA_OZONE=wayland.
  if (
    process.env.WAYLAND_DISPLAY &&
    process.env.DISPLAY &&
    process.env.TINTA_OZONE !== 'wayland' &&
    !app.commandLine.hasSwitch('ozone-platform')
  ) {
    app.commandLine.appendSwitch('ozone-platform', 'x11');
  }
}

// Single-instance guard
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

const ASSETS_DIR = path.join(__dirname, '..', 'assets');
const RENDERER_DIR = path.join(__dirname, '..', 'renderer');

let mainWin = null;
let overlayWin = null;
let tray = null;
let quitting = false;
let state = store.loadState();
let logs = [];
let phase = 'idle'; // 'idle' | 'rec' | 'busy' | 'error'
let lastError = null;
let lockedHandsFree = false;
let recStartTs = 0;
let usingWebAudio = false;
let caps = null;
let hotkeyStatus = { backend: 'none', status: 'Iniciando…', accelerator: null };
let overlayTimer = null;
let overlayDestroyTimer = null;
let suggestionTimer = null;
let overlayReady = false;
let pendingOverlayPayload = null;
let overlayPreview = false;
let testPasteTimer = null;
let dictationGen = 0;
let activeAbort = null;
let pendingPostPasteWord = '';
let pendingPostPasteUntil = 0;
let pendingSuggestion = null;
let lastEditUndo = null;

function abortActiveNetwork() {
  if (activeAbort) {
    try { activeAbort.abort(); } catch {}
    activeAbort = null;
  }
}

const OVERLAY_IDLE_DESTROY_MS = 15000;

function destroyOverlayWindow() {
  clearTimeout(overlayDestroyTimer);
  clearTimeout(suggestionTimer);
  overlayDestroyTimer = null;
  suggestionTimer = null;
  overlayReady = false;
  pendingOverlayPayload = null;
  if (overlayWin && !overlayWin.isDestroyed()) {
    try { overlayWin.destroy(); } catch {}
  }
  overlayWin = null;
}

function scheduleOverlayDestroy() {
  clearTimeout(overlayDestroyTimer);
  if (overlayPreview || phase !== 'idle') return;
  overlayDestroyTimer = setTimeout(() => {
    overlayDestroyTimer = null;
    if (!overlayPreview && phase === 'idle') destroyOverlayWindow();
  }, OVERLAY_IDLE_DESTROY_MS);
  if (typeof overlayDestroyTimer.unref === 'function') overlayDestroyTimer.unref();
}

function addLog(msg) {
  const entry = `${new Date().toLocaleTimeString('es-ES', { hour12: false })}  ${String(msg).trim()}`;
  logs.unshift(entry);
  if (logs.length > 120) logs.length = 120;
  sendMain('tinta:log', entry);
}

function sendMain(ch, payload) {
  if (mainWin && !mainWin.isDestroyed() && mainWin.webContents) {
    mainWin.webContents.send(ch, payload);
  }
}

function sendOverlay(ch, payload) {
  if (overlayWin && !overlayWin.isDestroyed() && overlayWin.webContents) {
    overlayWin.webContents.send(ch, payload);
  }
}

function toast(message, kind = 'info') {
  addLog(message);
  sendMain('tinta:toast', { message, kind });
}

const platform = IS_WIN ? new WinPlatform(addLog) : new LinuxPlatform(addLog);
const audio = new AudioService(
  store.TMP_DIR,
  (level) => {
    sendMain('tinta:level', level);
    sendOverlay('tinta:level', level);
  },
  addLog,
  {
    platform: process.platform,
    winListMics: IS_WIN ? () => platform.listMicrophones() : null,
  }
);

function getIconPath(name) {
  return path.join(ASSETS_DIR, name);
}

function showMainWindow() {
  if (!mainWin) return;
  if (mainWin.isMinimized()) mainWin.restore();
  mainWin.show();
  mainWin.focus();
}

const OVERLAY_W = 360;
const OVERLAY_H = 104;
const TITLEBAR_H = 48;

function titleBarOverlayFor(theme) {
  return theme === 'dark'
    ? { color: '#0d0d0d', symbolColor: '#f5f5f5', height: TITLEBAR_H }
    : { color: '#ffffff', symbolColor: '#111111', height: TITLEBAR_H };
}

function syncWindowTheme() {
  if (!mainWin || mainWin.isDestroyed()) return;
  const eff = resolveTheme();
  mainWin.setBackgroundColor(eff === 'dark' ? '#0d0d0d' : '#ffffff');
  if (IS_WIN && typeof mainWin.setTitleBarOverlay === 'function') {
    try { mainWin.setTitleBarOverlay(titleBarOverlayFor(eff)); } catch {}
  }
}

function getAppIconImage() {
  const file = IS_WIN ? 'icon.ico' : 'icon-256.png';
  const img = nativeImage.createFromPath(getIconPath(file));
  return img.isEmpty() ? nativeImage.createFromPath(getIconPath('icon-256.png')) : img;
}

function updateOverlayPosition() {
  if (!overlayWin || overlayWin.isDestroyed()) return;
  try {
    const point = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(point) || screen.getPrimaryDisplay();
    const wa = display.workArea || display.bounds;
    const pos = core.normalizeOverlayPos(state.cfg.overlayPos);
    const x = wa.x + Math.round((wa.width - OVERLAY_W) / 2);
    // Account for the transparent inner shadow margin (.wrap padding) so the pill sits cleanly near screen edges.
    const y = pos === 'top-center' ? wa.y + 4 : wa.y + wa.height - OVERLAY_H - 4;

    overlayWin.setBounds({
      x: Math.round(x),
      y: Math.round(y),
      width: OVERLAY_W,
      height: OVERLAY_H,
    });
  } catch {}
}

function clearOverlaySuggestion() {
  clearTimeout(suggestionTimer);
  suggestionTimer = null;
  if (overlayWin && !overlayWin.isDestroyed()) {
    overlayWin.setIgnoreMouseEvents(true, { forward: false });
    if (!overlayPreview && phase === 'idle') {
      sendOverlay('tinta:overlay', { visible: false, phase: 'idle', pos: core.normalizeOverlayPos(state.cfg.overlayPos), theme: resolveTheme() });
      overlayWin.hide();
      scheduleOverlayDestroy();
    }
  }
}

function showOverlaySuggestion(cand, durationMs = 7000) {
  if (!cand || !cand.from || !cand.to) return;
  if (state.cfg.overlay === false || phase === 'rec' || phase === 'busy') return;
  clearTimeout(overlayTimer);
  clearTimeout(overlayDestroyTimer);
  clearTimeout(suggestionTimer);
  overlayDestroyTimer = null;
  if (!overlayWin || overlayWin.isDestroyed()) {
    createOverlayWindow();
  }
  const pos = core.normalizeOverlayPos(state.cfg.overlayPos);
  const payload = {
    phase: 'suggest',
    cand: { from: cand.from, to: cand.to },
    duration: durationMs,
    visible: true,
    pos,
    theme: resolveTheme(),
  };
  if (overlayReady) sendOverlay('tinta:overlay', payload);
  else pendingOverlayPayload = payload;
  updateOverlayPosition();
  if (!overlayWin.isVisible()) overlayWin.showInactive();
  overlayWin.setAlwaysOnTop(true, 'screen-saver');
  // Allow clicking Guardar / No without stealing keyboard focus from the user's app.
  overlayWin.setIgnoreMouseEvents(false);
  suggestionTimer = setTimeout(() => {
    suggestionTimer = null;
    if (pendingSuggestion && pendingSuggestion.from === cand.from && pendingSuggestion.to === cand.to) {
      pendingSuggestion = null;
      sendMain('tinta:dictSuggestion', null);
    }
    clearOverlaySuggestion();
  }, durationMs);
}

function pushOverlay(extra = {}) {
  clearTimeout(overlayTimer);
  const show = overlayPreview || (state.cfg.overlay !== false && (phase !== 'idle' || extra.flash));
  const pos = core.normalizeOverlayPos(state.cfg.overlayPos);
  if (!show) {
    if (pendingSuggestion && suggestionTimer) return;
    pendingOverlayPayload = null;
    if (overlayWin && !overlayWin.isDestroyed()) {
      overlayWin.setIgnoreMouseEvents(true, { forward: false });
      sendOverlay('tinta:overlay', { visible: false, phase: 'idle', pos, theme: resolveTheme() });
      overlayWin.hide();
      scheduleOverlayDestroy();
    }
    return;
  }

  clearTimeout(suggestionTimer);
  suggestionTimer = null;
  clearTimeout(overlayDestroyTimer);
  overlayDestroyTimer = null;
  if (!overlayWin || overlayWin.isDestroyed()) {
    createOverlayWindow();
  }

  const effPhase = extra.phase || (overlayPreview && phase === 'idle' ? 'rec' : phase);
  const effLabel = extra.label !== undefined
    ? extra.label
    : (effPhase === 'rec'
      ? (lockedHandsFree ? 'Manos libres' : '')
      : effPhase === 'busy'
        ? 'Puliendo'
        : effPhase === 'error'
          ? (lastError && lastError.title ? lastError.title : 'Error')
          : 'Pegado');
  const effStartTs = extra.recStartTs !== undefined
    ? extra.recStartTs
    : (phase === 'rec' ? recStartTs : (overlayPreview && effPhase === 'rec' ? Date.now() : 0));
  const payload = {
    phase: effPhase,
    label: effLabel,
    locked: lockedHandsFree,
    recStartTs: effStartTs,
    flash: Boolean(extra.flash),
    visible: true,
    pos,
    mode: state.cfg.mode,
    theme: resolveTheme(),
  };

  if (overlayReady) {
    sendOverlay('tinta:overlay', payload);
  } else {
    pendingOverlayPayload = payload;
  }

  updateOverlayPosition();
  if (!overlayWin.isVisible()) {
    overlayWin.showInactive();
  }
  overlayWin.setAlwaysOnTop(true, 'screen-saver');
  overlayWin.setIgnoreMouseEvents(true, { forward: false });
  // Re-apply after window mapping because X11/KWin may clamp or reset initial position.
  setImmediate(() => {
    if (overlayWin && !overlayWin.isDestroyed() && overlayWin.isVisible()) {
      updateOverlayPosition();
    }
  });
  if (extra.flash) {
    overlayTimer = setTimeout(() => {
      if (!overlayPreview && (phase === 'idle' || phase === 'error') && overlayWin && !overlayWin.isDestroyed()) {
        sendOverlay('tinta:overlay', { visible: false, phase: 'idle', pos, theme: resolveTheme() });
        overlayWin.hide();
        scheduleOverlayDestroy();
      }
    }, extra.duration || 1600);
  }
}

function resolveTheme() {
  if (state.cfg.theme === 'system') return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  return state.cfg.theme === 'light' ? 'light' : 'dark';
}

function broadcastStatus(extra = {}) {
  const payload = {
    phase,
    error: phase === 'error' ? lastError : null,
    locked: lockedHandsFree,
    recStartTs,
    caps,
    hotkeyStatus,
    ...extra,
  };
  sendMain('tinta:status', payload);
  updateTray();
  pushOverlay(extra.flash ? { flash: true, label: extra.flashLabel, phase: extra.flashPhase || phase } : {});
}

function setErrorState(title, detail, action = 'settings') {
  phase = 'error';
  lockedHandsFree = false;
  lastError = { title: String(title || 'Error'), detail: String(detail || ''), action };
  addLog(`${lastError.title}: ${lastError.detail}`);
  broadcastStatus({ flash: true, flashPhase: 'error', flashLabel: lastError.title });
}

function updateTray() {
  if (!tray) return;
  const imgName = phase === 'rec' ? 'tray-rec.png' : phase === 'busy' ? 'tray-busy.png' : 'tray-idle.png';
  try {
    tray.setImage(nativeImage.createFromPath(getIconPath(imgName)));
  } catch {}
  const modeObj = nlp.MODES.find(m => m.id === state.cfg.mode);
  const tip = phase === 'rec'
    ? 'Tinta · Escuchando…'
    : phase === 'busy'
      ? 'Tinta · Procesando…'
      : phase === 'error'
        ? `Tinta · ${lastError ? lastError.title : 'Error'}`
        : `Tinta · ${modeObj ? modeObj.name : 'Limpio'} · ${keymap.formatCombo(state.cfg.holdKeys)}`;
  tray.setToolTip(tip);

  const menu = Menu.buildFromTemplate([
    {
      label: phase === 'rec' ? 'Detener dictado' : 'Iniciar dictado',
      enabled: phase !== 'busy',
      click: () => toggleDictation(),
    },
    { type: 'separator' },
    ...nlp.MODES.map(m => ({
      label: `Estilo: ${m.name}`,
      type: 'radio',
      checked: state.cfg.mode === m.id,
      click: () => {
        state.cfg.mode = m.id;
        store.saveState(state);
        sendMain('tinta:state', state);
        updateTray();
      },
    })),
    { type: 'separator' },
    { label: 'Abrir Tinta', click: showMainWindow },
    {
      label: state.cfg.overlay !== false ? 'Ocultar indicador flotante' : 'Mostrar indicador flotante',
      click: () => {
        state.cfg.overlay = state.cfg.overlay === false;
        store.saveState(state);
        sendMain('tinta:state', state);
        pushOverlay();
      },
    },
    { type: 'separator' },
    { label: 'Salir', click: () => { quitting = true; app.quit(); } },
  ]);
  tray.setContextMenu(menu);
}

async function startDictation(opts = {}) {
  if (phase !== 'idle' && phase !== 'error') return false;
  if (!core.isEngineReady(state.cfg)) {
    showMainWindow();
    setErrorState('Falta configurar el motor', core.getMissingSetupReason(state.cfg), 'settings');
    return false;
  }

  lastError = null;
  dictationGen++;
  abortActiveNetwork();
  phase = 'rec';
  lockedHandsFree = Boolean(opts.locked);
  recStartTs = Date.now();
  usingWebAudio = false;
  broadcastStatus({ label: 'Escuchando…' });

  const preferWebAudio = IS_WIN || state.cfg.audioBackend === 'webaudio' || (caps && caps.audioBackend === 'webaudio');
  if (preferWebAudio) {
    usingWebAudio = true;
    sendMain('tinta:webaudio', { action: 'start', mic: state.cfg.mic || '' });
    if (state.cfg.soundCue) sendMain('tinta:webaudio', { action: 'cue', kind: 'start' });
    return true;
  }

  try {
    audio.startRecording(state.cfg, false);
    if (state.cfg.soundCue) sendMain('tinta:webaudio', { action: 'cue', kind: 'start' });
    return true;
  } catch (e) {
    addLog(`Fallback a WebAudio: ${e.message}`);
    usingWebAudio = true;
    sendMain('tinta:webaudio', { action: 'start', mic: state.cfg.mic || '' });
    return true;
  }
}

async function stopDictation() {
  if (phase !== 'rec') return;
  if (state.cfg.soundCue) sendMain('tinta:webaudio', { action: 'cue', kind: 'stop' });

  if (usingWebAudio) {
    phase = 'busy';
    broadcastStatus({ label: 'Preparando audio…' });
    sendMain('tinta:webaudio', { action: 'stop' });
    return;
  }

  const gen = dictationGen;
  phase = 'busy';
  broadcastStatus({ label: 'Transcribiendo…' });
  try {
    const rec = await audio.stopRecording();
    if (gen !== dictationGen) return;
    if (!rec || rec.secs < 0.35) {
      phase = 'idle';
      lockedHandsFree = false;
      broadcastStatus({ flash: true, flashPhase: 'idle', flashLabel: 'Muy corto', label: 'Demasiado corto' });
      return;
    }
    await processRecordedAudio(rec, gen);
  } catch (e) {
    if (gen !== dictationGen) return;
    setErrorState('Error de audio', e.message, 'retry');
  }
}

function cancelDictation() {
  if (phase !== 'rec' && phase !== 'busy') return;
  dictationGen++;
  abortActiveNetwork();
  if (usingWebAudio) sendMain('tinta:webaudio', { action: 'cancel' });
  else audio.cancel();
  phase = 'idle';
  lastError = null;
  lockedHandsFree = false;
  usingWebAudio = false;
  broadcastStatus({ flash: true, flashPhase: 'idle', flashLabel: 'Cancelado' });
  toast('Dictado cancelado.', 'info');
}

async function toggleDictation() {
  if (phase === 'busy') return;
  if (phase === 'rec') return stopDictation();
  return startDictation();
}

function recordGroqLimit(kind, snap) {
  if (!snap || (kind !== 'stt' && kind !== 'llm')) return;
  state.groqLimits = state.groqLimits || { stt: null, llm: null };
  const prev = state.groqLimits[kind];
  if (prev && prev.model && snap.model && prev.model === snap.model) {
    const merged = { ...prev };
    for (const [k, v] of Object.entries(snap)) {
      if (v !== null && v !== undefined && v !== '') merged[k] = v;
    }
    state.groqLimits[kind] = merged;
  } else {
    state.groqLimits[kind] = snap;
  }
  state = store.saveState(state);
  sendMain('tinta:state', state);
}

async function processRecordedAudio(rec, gen = dictationGen) {
  const t0 = Date.now();
  const cfg = state.cfg;
  const energy = analyzeAudioEnergy(rec.bytes, 16000);
  if (energy.isSilent) {
    addLog(`Sin voz detectada (${rec.secs.toFixed(1)}s, peak=${energy.peak.toFixed(3)}, rms=${energy.rms.toFixed(4)})`);
    if (gen !== dictationGen) return;
    phase = 'idle';
    lockedHandsFree = false;
    broadcastStatus({ flash: true, flashLabel: 'Sin voz' });
    return;
  }

  abortActiveNetwork();
  const ac = new AbortController();
  activeAbort = ac;
  try {
    broadcastStatus({ label: 'Transcribiendo…' });
    const sttRes = await stt.transcribeDetailed(rec, cfg, state.dict, { signal: ac.signal });
    if (gen !== dictationGen) return;
    if (sttRes.rateLimit) recordGroqLimit('stt', sttRes.rateLimit);
    const raw = String(sttRes.text || '').trim();
    const sttMs = Date.now() - t0;
    const lowEnergy = energy.rms < 0.012 && energy.activeRatio < 0.12;
    addLog(
      `STT (${sttMs} ms, ${rec.secs.toFixed(1)}s, peak=${energy.peak.toFixed(2)}, nsp=${sttRes.noSpeechProb.toFixed(2)}): ${raw || '(vacío)'}`
    );

    if (!raw || nlp.isWhisperHallucination(raw, { lowEnergy, noSpeechProb: sttRes.noSpeechProb })) {
      if (raw) addLog(`Alucinación de Whisper descartada: "${raw}"`);
      phase = 'idle';
      lockedHandsFree = false;
      broadcastStatus({ flash: true, flashLabel: 'Sin voz' });
      return;
    }

    await finalizeTranscript(raw, rec.secs, sttMs, gen, ac.signal);
  } catch (e) {
    if (gen !== dictationGen || (e && e.name === 'AbortError' && ac.signal.aborted)) return;
    if (e.rateLimit) recordGroqLimit('stt', e.rateLimit);
    setErrorState('Error de transcripción', e.message, /401|clave/i.test(e.message) ? 'settings' : 'retry');
  } finally {
    if (activeAbort === ac) activeAbort = null;
  }
}

async function finalizeTranscript(raw, secs, sttMs = 0, gen = dictationGen, signal = null) {
  const cfg = state.cfg;
  const clipNow = await platform.readClipboard().catch(() => '');
  if (gen !== dictationGen) return;
  const tAi = Date.now();
  let llmMs = 0;
  let out = '';
  let enter = false;
  let commandMode = false;
  let usedModel = '';

  try {
    const diag = nlp.diagnoseCommand(raw, cfg.wake);
    if (diag.matched) {
      const cmd = diag.command;
      commandMode = true;
      broadcastStatus({ label: 'Ejecutando orden…' });
      const selInfo = typeof platform.grabSelectionDetailed === 'function'
        ? await platform.grabSelectionDetailed()
        : { text: await platform.grabSelection(), ok: true, reason: 'legacy' };
      if (gen !== dictationGen) return;
      const selected = selInfo.text || '';
      addLog(
        `Modo Comandos detectado ("${cmd.wake}"): "${cmd.instruction}" · selección=${selected ? `${selected.length} car.` : `vacía (${selInfo.reason})`}`
      );
      const prompt = nlp.buildCommandPrompt(cmd.instruction, selected, cfg);
      const res = await llm.runPrompt(prompt, cfg, { big: true, temperature: 0.15, forceCommandFallback: true, signal });
      if (gen !== dictationGen) return;
      if (res.rateLimit) recordGroqLimit('llm', res.rateLimit);
      llmMs = Date.now() - tAi;
      if (!res.ok || !res.text) {
        addLog(`Modo Comandos falló: ${res.error || 'sin respuesta IA'}`);
        setErrorState('Modo Comandos sin IA', res.error || 'No se pudo conectar con el proveedor IA.', 'settings');
        return;
      }
      out = res.text;
      usedModel = res.model || '';
    } else {
      if (diag.reason) {
        addLog(`Wake descartado (${diag.reason}): "${raw}"`);
      }
      const vc = nlp.parseVoiceCommands(raw, cfg);
      if (vc.cancel) {
        phase = 'idle';
        lockedHandsFree = false;
        broadcastStatus({ flash: true, flashLabel: 'Cancelado' });
        toast('Dictado cancelado por voz.', 'info');
        return;
      }
      enter = vc.enter;
      let prepared = nlp.applySnippets(
        nlp.applyDictionary(vc.text, state.dict),
        state.snips,
        { clipboard: clipNow }
      );
      let trail = '';
      prepared = prepared.replace(/(?:\[\[N[PL]\]\]\s*)+$/g, (m) => {
        trail = m.includes('[[NP]]') ? '\n\n' : '\n';
        return '';
      });

      const modeObj = nlp.MODES.find((m) => m.id === cfg.mode) || nlp.MODES[0];
      const shouldUseAi = cfg.aiClean && nlp.needsAiPolish(prepared, cfg) && llm.resolveProvider(cfg) !== null;

      if (!shouldUseAi) {
        out = nlp.basicCleanup(prepared, cfg);
      } else {
        broadcastStatus({ label: 'Puliendo…' });
        const preClean = nlp.collapseRepetitionsAndDangling(
          cfg.removeSpanishFillers !== false ? nlp.removeFillers(prepared, cfg) : prepared
        );
        const prompt = nlp.buildPolishPrompt(preClean, cfg, state.dict);
        const res = await llm.runPrompt(prompt, cfg, {
          big: Boolean(modeObj.bigModel),
          temperature: typeof modeObj.temperature === 'number' ? modeObj.temperature : 0,
          signal,
        });
        if (gen !== dictationGen) return;
        if (res.rateLimit) recordGroqLimit('llm', res.rateLimit);
        llmMs = Date.now() - tAi;
        if (res.ok && res.text) {
          let polished = nlp.applyDictionary(res.text, state.dict);
          if (modeObj.id === 'clean') {
            polished = nlp.finalizeCleanOutput(polished, cfg);
          }
          out = polished;
          usedModel = res.model || '';
        } else {
          addLog(`IA no disponible (${res.error}), usando limpieza local`);
          out = nlp.basicCleanup(prepared, cfg);
        }
      }
      out = nlp.restoreTokens(out) + trail;
    }

    const entry = {
      t: Date.now(),
      raw,
      out,
      words: nlp.countWords(out),
      rw: nlp.countWords(raw),
      secs,
      mode: commandMode ? 'command' : cfg.mode,
      sttMs,
      llmMs,
      model: usedModel,
    };

    state.hist.unshift(entry);
    if (state.hist.length > 1000) state.hist.length = 1000;
    if (cfg.engine === 'groq') {
      state.use = state.use || [];
      state.use.push({ t: entry.t, secs });
      state.use.sort((a, b) => a.t - b.t);
    }
    store.saveState(state);
    sendMain('tinta:state', state);

    let pasteMsg = 'Listo';
    if (cfg.autoPaste && out) {
      broadcastStatus({ label: 'Pegando…' });
      const pr = await platform.pasteText(out, {
        pasteShortcut: cfg.pasteShortcut,
        restoreClipboard: cfg.restoreClipboard,
        pressEnter: enter,
      });
      if (gen !== dictationGen) return;
      if (pr.ok) {
        addLog(`Pegado (${pr.method}, ${pr.shortcut}${enter ? ' + Enter' : ''}) · ${entry.words} palabras`);
        pasteMsg = 'Pegado';
        if (IS_WIN && cfg.autoDictLearn !== false && !enter) {
          const lastWord = core.extractLastWord(out);
          if (lastWord && lastWord.length >= 2) {
            pendingPostPasteWord = lastWord;
            pendingPostPasteUntil = Date.now() + 8500;
            platform.observePostPaste(lastWord.length, 8000);
          }
        }
      } else {
        addLog('Copiado al portapapeles (sin inyector automático)');
        pasteMsg = 'Copiado';
        toast('Texto copiado al portapapeles. Para pegado automático revisa permisos de /dev/uinput en Ajustes.', 'warn');
      }
      if (cfg.notify && Notification.isSupported()) {
        new Notification({
          title: core.APP_BRAND.name,
          body: pr.ok ? `Pegado: ${out.slice(0, 90)}` : `Copiado al portapapeles: ${out.slice(0, 80)}`,
          silent: true,
        }).show();
      }
    }

    phase = 'idle';
    lastError = null;
    lockedHandsFree = false;
    broadcastStatus({
      lastOutput: out,
      lastMeta: entry,
      flash: true,
      flashPhase: 'idle',
      flashLabel: pasteMsg,
    });
  } catch (e) {
    if (gen !== dictationGen || (e && e.name === 'AbortError')) return;
    setErrorState('Error procesando dictado', e.message, 'retry');
  }
}

const hotkeys = new HotkeyService(
  platform,
  {
    onDown: () => {
      if (phase === 'idle' || phase === 'error') startDictation({ locked: false });
    },
    onUp: () => {
      if (phase === 'rec' && !lockedHandsFree) stopDictation();
    },
    onLocked: () => {
      lockedHandsFree = true;
      broadcastStatus({ label: 'Manos libres' });
    },
    onUnlockStop: () => {
      lockedHandsFree = false;
      stopDictation();
    },
    onCancel: () => {
      cancelDictation();
    },
    onToggle: () => {
      toggleDictation();
    },
    onStatusChange: (st) => {
      hotkeyStatus = st;
      broadcastStatus();
    },
  },
  addLog
);

async function applyHotkeys() {
  if (IS_WIN) {
    platform.stopWinHook();
    const outWav = path.join(store.TMP_DIR, 'win-hold.wav');
    const ok = platform.startWinHook(
      state.cfg.holdKeys,
      state.cfg.hands !== false,
      outWav,
      state.cfg.mic || 'default',
      {
        onDown: () => {
          if (phase === 'idle' || phase === 'error') {
            if (String(state.cfg.mic || '').trim()) {
              startDictation({ locked: false });
              return;
            }
            lastError = null;
            dictationGen++;
            abortActiveNetwork();
            phase = 'rec';
            usingWebAudio = false;
            recStartTs = Date.now();
            lockedHandsFree = false;
            broadcastStatus({ label: 'Escuchando…' });
          }
        },
        onLocked: () => {
          lockedHandsFree = true;
          broadcastStatus({ label: 'Manos libres' });
        },
        onSaved: async (wavPath) => {
          if (phase !== 'rec') return;
          if (usingWebAudio) {
            await stopDictation();
            return;
          }
          const gen = dictationGen;
          phase = 'busy';
          lockedHandsFree = false;
          broadcastStatus({ label: 'Transcribiendo…' });
          try {
            const bytes = fs.readFileSync(wavPath);
            if (gen !== dictationGen) return;
            const secs = Math.max(0, (bytes.length - 44) / 32000);
            if (secs < 0.35) {
              phase = 'idle';
              broadcastStatus({ flash: true, flashLabel: 'Muy corto' });
              return;
            }
            await processRecordedAudio({ path: wavPath, bytes, secs }, gen);
          } catch (e) {
            if (gen !== dictationGen) return;
            setErrorState('Error leyendo audio', e.message, 'retry');
          }
        },
        onCorrection: (replacement) => {
          if (!state.cfg.autoDictLearn || !pendingPostPasteWord || Date.now() > pendingPostPasteUntil) return;
          const orig = pendingPostPasteWord;
          pendingPostPasteWord = '';
          pendingPostPasteUntil = 0;
          const cands = core.extractWordCorrections(orig, replacement);
          if (!cands.length) return;
          const cand = cands[0];
          const exists = state.dict.some((d) => String(d.from || '').toLowerCase() === cand.from.toLowerCase() && d.to === cand.to);
          if (exists) return;
          pendingSuggestion = cand;
          addLog(`Corrección detectada tras pegar: "${cand.from}" -> "${cand.to}"`);
          sendMain('tinta:dictSuggestion', cand);
          showOverlaySuggestion(cand, 7000);
        },
      }
    );
    hotkeyStatus = ok
      ? { backend: 'win32', status: `Hold-to-talk activo (${keymap.formatCombo(state.cfg.holdKeys)})`, accelerator: null }
      : await hotkeys.start(state.cfg);
    broadcastStatus();
    return;
  }
  hotkeyStatus = await hotkeys.start(state.cfg);
  broadcastStatus();
}

function createMainWindow(startHidden) {
  const eff = resolveTheme();
  const winOpts = {
    width: 980,
    height: 680,
    minWidth: 720,
    minHeight: 540,
    title: core.APP_BRAND.name,
    backgroundColor: eff === 'dark' ? '#0d0d0d' : '#ffffff',
    autoHideMenuBar: true,
    show: !startHidden,
    icon: getAppIconImage(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  };
  if (IS_WIN) {
    winOpts.titleBarStyle = 'hidden';
    winOpts.titleBarOverlay = titleBarOverlayFor(eff);
  }
  mainWin = new BrowserWindow(winOpts);
  mainWin.setMenu(null);
  if (IS_WIN) {
    try { mainWin.setIcon(getAppIconImage()); } catch {}
  }
  mainWin.loadFile(path.join(RENDERER_DIR, 'index.html'));
  mainWin.on('close', (e) => {
    if (!quitting && state.cfg.minimizeToTray !== false) {
      e.preventDefault();
      mainWin.hide();
    }
  });
  mainWin.webContents.on('render-process-gone', () => {
    if (phase === 'rec' || phase === 'busy') {
      dictationGen++;
      abortActiveNetwork();
      phase = 'idle';
      usingWebAudio = false;
      lockedHandsFree = false;
    }
  });
  mainWin.on('closed', () => { mainWin = null; });
}

function createOverlayWindow() {
  overlayReady = false;
  overlayWin = new BrowserWindow({
    width: OVERLAY_W,
    height: OVERLAY_H,
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: '#00000000',
    roundedCorners: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    closable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  overlayWin.setAlwaysOnTop(true, 'screen-saver');
  try {
    overlayWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  } catch {}
  overlayWin.setIgnoreMouseEvents(true, { forward: false });
  overlayWin.loadFile(path.join(RENDERER_DIR, 'overlay.html'));
  overlayWin.webContents.once('did-finish-load', () => {
    overlayReady = true;
    updateOverlayPosition();
    if (pendingOverlayPayload) {
      const payload = pendingOverlayPayload;
      pendingOverlayPayload = null;
      sendOverlay('tinta:overlay', payload);
    }
  });
  overlayWin.on('closed', () => {
    overlayWin = null;
    overlayReady = false;
  });
}

function setupIpc() {
  ipcMain.handle('app:bootstrap', async () => {
    if (!caps) caps = await platform.probe();
    const mics = await audio.listMicrophones().catch(() => []);
    return {
      cleanupPresets: llm.CLEANUP_PRESETS,
      version: app.getVersion(),
      dataDir: store.DATA_DIR,
      state,
      caps,
      hotkeyStatus,
      mics,
      logs,
      phase,
      error: phase === 'error' ? lastError : null,
      locked: lockedHandsFree,
      resolvedTheme: resolveTheme(),
    };
  });

  ipcMain.handle('state:save', async (_, nextPartial) => {
    const prevKeys = JSON.stringify(state.cfg.holdKeys);
    const prevMode = state.cfg.hotkeyMode;
    const prevHands = state.cfg.hands;
    const prevAuto = state.cfg.autostart;
    const prevTheme = state.cfg.theme;

    if (nextPartial && typeof nextPartial === 'object') {
      state = {
        ...state,
        ...nextPartial,
        cfg: { ...state.cfg, ...(nextPartial.cfg || {}) },
      };
    }
    state = store.saveState(state);

    if (state.cfg.autostart !== prevAuto) {
      try { platform.setAutostart(Boolean(state.cfg.autostart)); } catch (e) { addLog('autostart error: ' + e.message); }
    }
    if (state.cfg.theme !== prevTheme) {
      syncWindowTheme();
    }
    if (
      JSON.stringify(state.cfg.holdKeys) !== prevKeys ||
      state.cfg.hotkeyMode !== prevMode ||
      state.cfg.hands !== prevHands
    ) {
      await applyHotkeys();
    } else {
      updateTray();
      pushOverlay();
    }
    return state;
  });

  ipcMain.handle('history:clear', () => {
    state.hist = [];
    state = store.saveState(state);
    sendMain('tinta:state', state);
    return true;
  });

  ipcMain.handle('history:delete', (_, t) => {
    state.hist = state.hist.filter(h => h.t !== t);
    state = store.saveState(state);
    sendMain('tinta:state', state);
    return true;
  });

  ipcMain.handle('history:reprocess', async (_, { t, mode }) => {
    const item = state.hist.find((h) => h.t === t);
    if (!item) return { ok: false, error: 'Elemento no encontrado' };
    const safeMode = core.normalizeMode(mode);
    const cfg = { ...state.cfg, mode: safeMode };
    const modeObj = nlp.MODES.find((m) => m.id === safeMode) || nlp.MODES[0];
    if (llm.resolveProvider(cfg)) {
      const preClean = nlp.collapseRepetitionsAndDangling(
        cfg.removeSpanishFillers !== false ? nlp.removeFillers(item.raw, cfg) : item.raw
      );
      const prompt = nlp.buildPolishPrompt(preClean, cfg, state.dict);
      const r = await llm.runPrompt(prompt, cfg, {
        big: Boolean(modeObj.bigModel),
        temperature: typeof modeObj.temperature === 'number' ? modeObj.temperature : 0,
      });
      if (r.rateLimit) recordGroqLimit('llm', r.rateLimit);
      if (!r.ok || !r.text) return { ok: false, error: r.error || 'No se pudo reprocesar' };
      let out = nlp.restoreTokens(nlp.applyDictionary(r.text, state.dict));
      if (safeMode === 'clean') out = nlp.finalizeCleanOutput(out, cfg);
      item.out = out;
      item.model = r.model || '';
    } else {
      item.out = nlp.processOffline(item.raw, cfg, state.dict, state.snips).text;
    }
    item.mode = safeMode;
    item.words = nlp.countWords(item.out);
    state = store.saveState(state);
    sendMain('tinta:state', state);
    return { ok: true, item };
  });

  ipcMain.handle('history:edit', async (_, { t, text }) => {
    const item = state.hist.find((h) => h.t === t);
    if (!item) return { ok: false, error: 'Elemento no encontrado' };
    const nextText = String(text ?? '').trim();
    if (!nextText) return { ok: false, error: 'El texto no puede estar vacío.' };
    if (nextText === item.out) return { ok: true, unchanged: true, item, learned: [] };

    const prevOut = item.out;
    const prevWords = item.words;
    const prevDict = state.dict.map((d) => ({ ...d }));
    const candidates = core.extractWordCorrections(item.out, nextText);
    const merged = core.mergeAutoDictEntries(state.dict, candidates);

    item.out = nextText;
    item.words = nlp.countWords(nextText);
    state.dict = merged.nextDict;
    state = store.saveState(state);

    if (IS_WIN) {
      await platform.writeClipboard(nextText).catch(() => {});
    } else {
      clipboard.writeText(nextText);
      await platform.writeClipboard(nextText).catch(() => {});
    }

    const undoToken = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    lastEditUndo = { token: undoToken, t, prevOut, prevWords, prevDict };

    sendMain('tinta:state', state);
    const learned = [...merged.added, ...merged.updated];
    return { ok: true, item, learned, undoToken };
  });

  ipcMain.handle('history:undoEdit', (_, token) => {
    if (!lastEditUndo || (token && lastEditUndo.token !== token)) {
      return { ok: false, error: 'No hay cambios para deshacer.' };
    }
    const { t, prevOut, prevWords, prevDict } = lastEditUndo;
    lastEditUndo = null;
    const item = state.hist.find((h) => h.t === t);
    if (item) {
      item.out = prevOut;
      item.words = prevWords;
    }
    state.dict = prevDict;
    state = store.saveState(state);
    if (IS_WIN) {
      platform.writeClipboard(prevOut).catch(() => {});
    } else {
      clipboard.writeText(prevOut);
      platform.writeClipboard(prevOut).catch(() => {});
    }
    sendMain('tinta:state', state);
    return { ok: true, item };
  });

  ipcMain.handle('dict:applySuggestion', (_, cand) => {
    const target = cand && cand.from && cand.to ? cand : pendingSuggestion;
    pendingSuggestion = null;
    sendMain('tinta:dictSuggestion', null);
    if (!target) {
      clearOverlaySuggestion();
      return { ok: false, error: 'Sugerencia expirada.' };
    }
    const merged = core.mergeAutoDictEntries(state.dict, [target]);
    const undoToken = `sug-${Date.now()}`;
    lastEditUndo = { token: undoToken, t: null, prevOut: '', prevWords: 0, prevDict: merged.previousDict };
    state.dict = merged.nextDict;
    state = store.saveState(state);
    sendMain('tinta:state', state);
    addLog(`Diccionario actualizado: "${target.from}" -> "${target.to}"`);
    clearOverlaySuggestion();
    pushOverlay({ flash: true, flashPhase: 'idle', phase: 'idle', label: 'Guardado', duration: 1300 });
    return { ok: true, learned: [...merged.added, ...merged.updated], undoToken };
  });

  ipcMain.handle('dict:dismissSuggestion', () => {
    pendingSuggestion = null;
    sendMain('tinta:dictSuggestion', null);
    clearOverlaySuggestion();
    return true;
  });

  ipcMain.handle('platform:paste', async (_, { text, opts }) => {
    return platform.pasteText(String(text || ''), {
      pasteShortcut: state.cfg.pasteShortcut,
      restoreClipboard: state.cfg.restoreClipboard,
      ...(opts || {}),
    });
  });

  ipcMain.handle('platform:copy', (_, text) => {
    const val = String(text || '');
    if (IS_WIN) return platform.writeClipboard(val);
    clipboard.writeText(val);
    return platform.writeClipboard(val);
  });

  ipcMain.handle('platform:testPaste', () => {
    clearTimeout(testPasteTimer);
    toast('Coloca el cursor en cualquier otra app: pegando en 3 segundos…', 'info');
    testPasteTimer = setTimeout(async () => {
      testPasteTimer = null;
      if (quitting) return;
      const pr = await platform.pasteText('Prueba de pegado de Tinta: todo funciona correctamente.', {
        pasteShortcut: state.cfg.pasteShortcut,
        restoreClipboard: state.cfg.restoreClipboard,
      });
      if (pr.ok) toast(`Prueba de pegado correcta vía ${pr.method} (${pr.shortcut}).`, 'ok');
      else toast('No se pudo pegar automáticamente; el texto quedó en el portapapeles.', 'warn');
    }, 3000);
    return true;
  });

  ipcMain.handle('platform:probe', async () => {
    caps = await platform.probe();
    broadcastStatus();
    return caps;
  });

  ipcMain.handle('platform:udevHelp', () => platform.getUdevHelpCommand());
  ipcMain.handle('platform:openDataDir', () => shell.openPath(store.DATA_DIR));
  ipcMain.handle('platform:openExternal', (_, url) => {
    if (typeof url === 'string' && /^https:\/\//.test(url)) return shell.openExternal(url);
    return false;
  });

  ipcMain.handle('audio:listMics', () => audio.listMicrophones());
  ipcMain.handle('audio:testStart', () => {
    if (IS_WIN) {
      sendMain('tinta:webaudio', { action: 'test-start', mic: state.cfg.mic || '' });
      return { ok: true, backend: 'webaudio' };
    }
    try {
      audio.startRecording(state.cfg, true);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });
  ipcMain.handle('audio:testStop', () => {
    if (IS_WIN) {
      sendMain('tinta:webaudio', { action: 'test-stop' });
      sendMain('tinta:level', 0);
      return { ok: true };
    }
    audio.cancel();
    return { ok: true };
  });
  ipcMain.on('audio:level', (_, level) => {
    const lv = Math.max(0, Math.min(1, Number(level) || 0));
    if (phase === 'rec') sendOverlay('tinta:level', lv);
  });

  ipcMain.handle('dictation:toggle', () => toggleDictation());
  ipcMain.handle('dictation:cancel', () => cancelDictation());
  ipcMain.handle('dictation:dismissError', () => {
    if (phase === 'error') {
      phase = 'idle';
      lastError = null;
      broadcastStatus();
    }
    return true;
  });
  ipcMain.handle('dictation:webAudioWav', async (_, { bytes, secs }) => {
    if (phase !== 'busy') return;
    const gen = dictationGen;
    try {
      const buf = Buffer.from(bytes);
      fs.mkdirSync(store.TMP_DIR, { recursive: true, mode: 0o700 });
      const wavPath = path.join(store.TMP_DIR, 'webaudio-rec.wav');
      fs.writeFileSync(wavPath, buf, { mode: 0o600 });
      await processRecordedAudio({ path: wavPath, bytes: buf, secs: Number(secs) || 0 }, gen);
    } catch (e) {
      if (gen !== dictationGen) return;
      setErrorState('Error preparando audio', e.message, 'retry');
    }
  });
  ipcMain.handle('dictation:webAudioError', (_, message) => {
    if (phase === 'busy' || phase === 'rec') {
      setErrorState('Error de micrófono', String(message || 'No se pudo capturar audio.'), 'retry');
    }
    return true;
  });

  ipcMain.handle('stt:testGroq', (_, key) => stt.testGroqConnection(key || state.cfg.groqKey));

  ipcMain.handle('overlay:preview', (_, visible) => {
    overlayPreview = Boolean(visible);
    pushOverlay(overlayPreview ? { label: '', phase: 'rec', recStartTs: Date.now() } : {});
    return true;
  });

  ipcMain.handle('overlay:flashTest', () => {
    updateOverlayPosition();
    pushOverlay({ flash: true, label: '', phase: 'rec', recStartTs: Date.now(), duration: 2000 });
    return true;
  });

  ipcMain.handle('window:setTheme', (_, theme) => {
    state.cfg.theme = theme;
    store.saveState(state);
    syncWindowTheme();
    pushOverlay();
    return resolveTheme();
  });

  ipcMain.handle('data:export', async (_, format) => {
    const ext = format === 'txt' ? 'txt' : format === 'csv' ? 'csv' : 'json';
    const { canceled, filePath } = await dialog.showSaveDialog(mainWin, {
      title: 'Exportar historial de Tinta',
      defaultPath: `tinta-historial.${ext}`,
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    });
    if (canceled || !filePath) return { ok: false, canceled: true };
    let content = '';
    if (ext === 'json') {
      content = JSON.stringify({ exportedAt: new Date().toISOString(), hist: state.hist, dict: state.dict, snips: state.snips }, null, 2);
    } else if (ext === 'csv') {
      const q = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
      content = 'fecha,modo,palabras,segundos,original,procesado\n' +
        state.hist.map(h => [new Date(h.t).toISOString(), h.mode, h.words, Number(h.secs || 0).toFixed(1), h.raw, h.out].map(q).join(',')).join('\n');
    } else {
      content = state.hist.map(h => `[${new Date(h.t).toLocaleString('es-ES')} · ${h.mode}]\n${h.out}\n`).join('\n---\n\n');
    }
    fs.writeFileSync(filePath, content, 'utf8');
    return { ok: true, filePath };
  });

  ipcMain.handle('dict:import', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWin, {
      title: 'Importar diccionario JSON',
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (canceled || !filePaths.length) return { ok: false, canceled: true };
    try {
      const parsed = JSON.parse(fs.readFileSync(filePaths[0], 'utf8'));
      const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.dict) ? parsed.dict : null);
      if (!arr) return { ok: false, error: 'El JSON debe ser una lista de {from, to}.' };
      const cleaned = arr
        .filter(x => x && typeof x.from === 'string' && typeof x.to === 'string' && x.from.trim())
        .map(x => ({ from: x.from.trim(), to: x.to.trim(), caseSensitive: Boolean(x.caseSensitive) }));
      const existing = new Set(state.dict.map(d => d.from.toLowerCase()));
      let added = 0;
      for (const item of cleaned) {
        if (!existing.has(item.from.toLowerCase())) {
          state.dict.unshift(item);
          existing.add(item.from.toLowerCase());
          added++;
        }
      }
      state = store.saveState(state);
      sendMain('tinta:state', state);
      return { ok: true, added, dict: state.dict };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('logs:clear', () => { logs = []; return true; });
}

app.on('second-instance', showMainWindow);

app.whenReady().then(async () => {
  const startHidden = process.argv.includes('--hidden');
  store.ensureDirs();
  setupIpc();
  caps = await platform.probe();

  createMainWindow(startHidden);
  screen.on('display-metrics-changed', updateOverlayPosition);
  screen.on('display-added', updateOverlayPosition);
  screen.on('display-removed', updateOverlayPosition);

  try {
    tray = new Tray(nativeImage.createFromPath(getIconPath('tray-idle.png')));
    tray.on('click', showMainWindow);
    updateTray();
  } catch (e) {
    addLog('tray no disponible: ' + e.message);
  }

  await applyHotkeys();
  // Keep OS autostart entry aligned with saved config when running the packaged app.
  if (app.isPackaged && typeof platform.getAutostartStatus === 'function') {
    const osAuto = platform.getAutostartStatus();
    if (Boolean(state.cfg.autostart) !== Boolean(osAuto.enabled)) {
      platform.setAutostart(Boolean(state.cfg.autostart));
    }
  }
  addLog(`Tinta v${app.getVersion()} listo · ${caps.session.type} (${caps.session.desktop}) · audio=${caps.audioBackend} · inyector=${caps.injector}`);

  // Pre-warm uinput virtual keyboard if available for instant <5ms paste latency
  if (caps.uinputOk) {
    platform.ensureUinputDaemon().catch(() => {});
  }
});

app.on('before-quit', () => {
  quitting = true;
  dictationGen++;
  abortActiveNetwork();
  clearTimeout(overlayTimer);
  clearTimeout(overlayDestroyTimer);
  clearTimeout(suggestionTimer);
  clearTimeout(testPasteTimer);
  screen.removeListener('display-metrics-changed', updateOverlayPosition);
  screen.removeListener('display-added', updateOverlayPosition);
  screen.removeListener('display-removed', updateOverlayPosition);
  destroyOverlayWindow();
  hotkeys.stop();
  audio.cancel();
  platform.dispose();
});

app.on('window-all-closed', () => {
  if (quitting || state.cfg.minimizeToTray === false) app.quit();
});
