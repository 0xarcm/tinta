(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.TintaCore = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const APP_BRAND = Object.freeze({
    name: 'Tinta',
    slug: 'tinta',
    tagline: 'Del habla al papel, en castellano.',
    wakeDefault: 'Tinta',
    configDirName: 'tinta',
  });

  const PHASES = Object.freeze(['idle', 'rec', 'busy', 'error']);

  const CLEANUP_PRESETS = Object.freeze([
    { id: 'none', label: 'Sin IA (instantáneo)', desc: 'Solo reglas locales en castellano', provider: 'none', model: '' },
    { id: 'groq-fast', label: 'Groq rápido · gpt-oss-20b', desc: 'Equilibrio entre velocidad y calidad', provider: 'groq', model: 'openai/gpt-oss-20b' },
    { id: 'groq-smart', label: 'Groq preciso · gpt-oss-120b', desc: 'Mejor redacción y contexto largo', provider: 'groq', model: 'openai/gpt-oss-120b' },
    { id: 'groq-qwen', label: 'Groq · Qwen 3.8 27B', desc: 'Alternativa rápida y fiel en castellano', provider: 'groq', model: 'qwen/qwen3.8-27b' },
    { id: 'ollama', label: 'Ollama local', desc: '100% offline en localhost:11434', provider: 'ollama', model: 'llama3.2' },
    { id: 'custom', label: 'OpenAI / personalizado', desc: 'Usa la URL y modelo de Ajustes', provider: 'openai', model: '' },
  ]);

  const OVERLAY_POSITIONS = Object.freeze([
    { id: 'top-center', label: 'Arriba centro' },
    { id: 'bottom-center', label: 'Abajo centro' },
  ]);

  function normalizeOverlayPos(pos) {
    const raw = String(pos || '').trim().toLowerCase();
    return raw.startsWith('top') ? 'top-center' : 'bottom-center';
  }

  const STOPWORDS_ES = new Set([
    'a', 'al', 'algo', 'ante', 'asi', 'aun', 'bajo', 'bien', 'con', 'cual', 'cuando',
    'de', 'del', 'desde', 'donde', 'e', 'el', 'ella', 'ellas', 'ellos', 'en', 'entre',
    'era', 'es', 'esa', 'ese', 'eso', 'esta', 'este', 'esto', 'fue', 'ha', 'han', 'has',
    'hasta', 'hay', 'he', 'la', 'las', 'le', 'les', 'lo', 'los', 'mas', 'me', 'mi', 'mis',
    'muy', 'ni', 'no', 'nos', 'o', 'otra', 'otro', 'para', 'pero', 'por', 'porque', 'pues',
    'que', 'quien', 'se', 'sea', 'ser', 'si', 'sin', 'sobre', 'solo', 'son', 'soy', 'su',
    'sus', 'tan', 'te', 'ti', 'tu', 'tus', 'u', 'un', 'una', 'unas', 'uno', 'unos', 'va',
    'ya', 'yo', 'y', 'the', 'and', 'or', 'to', 'of', 'in', 'is', 'it', 'for', 'on', 'at',
  ]);

  function normalizeTokenKey(tok) {
    return String(tok || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
  }

  function tokenizeWords(text) {
    const matches = String(text || '').match(/[\p{L}\p{N}]+(?:['’.-][\p{L}\p{N}]+)*/gu);
    return matches ? matches.map((w) => w.replace(/^['’.-]+|['’.-]+$/g, '')).filter(Boolean) : [];
  }

  function isValidDictCandidate(from, to) {
    const f = String(from || '').trim();
    const t = String(to || '').trim();
    if (!f || !t) return false;
    if (f === t) return false;
    if (f.length > 40 || t.length > 40) return false;
    if (!/[\p{L}]/u.test(f) && !/[\p{L}]/u.test(t)) return false;
    if (/^\d+(?:[.,]\d+)?$/.test(f) && /^\d+(?:[.,]\d+)?$/.test(t)) return false;
    const fNorm = normalizeTokenKey(f);
    const tNorm = normalizeTokenKey(t);
    const casingChanged = fNorm === tNorm && f !== t;
    // Skip plain stopwords unless the edit fixes casing/diacritics on a meaningful token.
    if (STOPWORDS_ES.has(fNorm) && STOPWORDS_ES.has(tNorm) && !casingChanged) return false;
    if (f.length < 3 && !casingChanged && !/[A-Z0-9ÑñÁÉÍÓÚáéíóú]/.test(t)) return false;
    if (STOPWORDS_ES.has(fNorm) && fNorm.length <= 2 && !casingChanged) return false;
    return true;
  }

  function extractWordCorrections(originalText, correctedText) {
    const orig = tokenizeWords(originalText);
    const corr = tokenizeWords(correctedText);
    if (!orig.length || !corr.length) return [];

    const out = [];
    const seen = new Set();
    const pushIfValid = (from, to) => {
      if (!isValidDictCandidate(from, to)) return;
      const key = from.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ from, to });
    };

    if (orig.length === corr.length) {
      for (let i = 0; i < orig.length; i++) {
        if (orig[i] !== corr[i]) {
          pushIfValid(orig[i], corr[i]);
        }
      }
      return out;
    }

    // Trim shared prefix and suffix for simple multi-word -> single-term edits (e.g. "ene ocho ene" -> "n8n").
    let start = 0;
    while (start < orig.length && start < corr.length && orig[start] === corr[start]) start++;
    let endO = orig.length - 1;
    let endC = corr.length - 1;
    while (endO >= start && endC >= start && orig[endO] === corr[endC]) {
      endO--;
      endC--;
    }
    const spanO = orig.slice(start, endO + 1);
    const spanC = corr.slice(start, endC + 1);
    if (spanO.length >= 1 && spanO.length <= 3 && spanC.length >= 1 && spanC.length <= 2) {
      pushIfValid(spanO.join(' '), spanC.join(' '));
    }
    return out;
  }

  function mergeAutoDictEntries(existingDict, candidates) {
    const prev = Array.isArray(existingDict) ? existingDict.map((d) => ({ ...d })) : [];
    const next = prev.map((d) => ({ ...d }));
    const added = [];
    const updated = [];
    for (const c of Array.isArray(candidates) ? candidates : []) {
      if (!c || !isValidDictCandidate(c.from, c.to)) continue;
      const idx = next.findIndex((d) => String(d.from || '').trim().toLowerCase() === c.from.toLowerCase());
      const needsCase = /[A-ZÁÉÍÓÚÜÑ]/.test(c.to) && c.to !== c.to.toLowerCase();
      if (idx >= 0) {
        if (next[idx].to !== c.to) {
          next[idx] = { ...next[idx], to: c.to, caseSensitive: Boolean(next[idx].caseSensitive || needsCase) };
          updated.push({ from: c.from, to: c.to });
        }
      } else {
        next.unshift({ from: c.from, to: c.to, caseSensitive: false });
        added.push({ from: c.from, to: c.to });
      }
    }
    return { nextDict: next, added, updated, previousDict: prev };
  }

  function extractLastWord(text) {
    const words = tokenizeWords(text);
    return words.length ? words[words.length - 1] : '';
  }

  const DEFAULT_CFG = Object.freeze({
    engine: 'groq',
    groqKey: '',
    groqModel: 'whisper-large-v3-turbo',
    groqLlmModel: 'openai/gpt-oss-20b',
    groqLlmBigModel: 'openai/gpt-oss-120b',
    openaiBaseUrl: 'https://api.openai.com/v1',
    openaiKey: '',
    openaiModel: 'whisper-1',
    llmProvider: 'auto',
    cleanupPreset: 'groq-fast',
    llmBaseUrl: 'http://localhost:11434/v1',
    llmKey: '',
    llmModel: 'llama3.2',
    lang: 'es',
    variant: 'es-ES',
    treatment: 'auto',
    quotes: 'guillemets',
    openingMarks: true,
    removeSpanishFillers: true,
    voiceCommands: true,
    spokenPunctuation: false,
    decimalComma: false,
    aiClean: true,
    mode: 'clean',
    custom: 'Escribe de forma directa, clara y concisa en castellano natural, sin florituras ni frases de relleno.',
    wake: APP_BRAND.wakeDefault,
    hotkeyMode: 'auto',
    holdKeys: ['ControlLeft', 'AltLeft'],
    hands: true,
    mic: '',
    audioBackend: 'auto',
    autoPaste: true,
    pasteShortcut: 'auto',
    restoreClipboard: true,
    soundCue: true,
    notify: false,
    overlay: true,
    overlayPos: 'bottom-center',
    autoDictLearn: true,
    minimizeToTray: true,
    autostart: false,
    theme: 'light',
    onboardingDone: false,
  });

  const VALID_MODES = Object.freeze(['clean', 'formal', 'notes', 'prompt', 'custom']);

  function normalizeEngine(engine) {
    return engine === 'openai' ? 'openai' : 'groq';
  }

  function normalizeMode(mode) {
    const raw = String(mode || '').trim().toLowerCase();
    if (raw === 'email') return 'formal';
    if (raw === 'chat' || raw === 'raw') return 'clean';
    return VALID_MODES.includes(raw) ? raw : 'clean';
  }

  function normalizeCleanupPreset(presetId) {
    const raw = String(presetId || '').trim().toLowerCase();
    if (raw === 'groq-llama70') return 'groq-smart';
    if (raw === 'groq-llama8') return 'groq-fast';
    const valid = CLEANUP_PRESETS.some((p) => p.id === raw);
    return valid ? raw : 'groq-fast';
  }

  function isEngineReady(cfg) {
    if (!cfg || typeof cfg !== 'object') return false;
    const eng = normalizeEngine(cfg.engine);
    if (eng === 'groq') return Boolean(String(cfg.groqKey || '').trim());
    if (eng === 'openai') return Boolean(String(cfg.openaiBaseUrl || '').trim());
    return false;
  }

  function getMissingSetupReason(cfg) {
    if (!cfg || typeof cfg !== 'object') return 'Configuración no disponible.';
    const eng = normalizeEngine(cfg.engine);
    if (eng === 'groq' && !String(cfg.groqKey || '').trim()) {
      return 'Añade tu clave gratuita de Groq en Ajustes o configura un servidor compatible.';
    }
    if (eng === 'openai' && !String(cfg.openaiBaseUrl || '').trim()) {
      return 'Configura la URL del servidor compatible con OpenAI en Ajustes.';
    }
    return '';
  }

  function normalizeWakeWord(wake) {
    const clean = String(wake || '').trim();
    return clean || APP_BRAND.wakeDefault;
  }

  function filterHistoryEntries(hist, query, modeFilter, normalizeFn) {
    const list = Array.isArray(hist) ? hist : [];
    const norm = typeof normalizeFn === 'function'
      ? normalizeFn
      : (v) => String(v || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const q = norm(String(query || '').trim());
    const flt = modeFilter || 'all';
    return list.filter((h) => {
      if (!h) return false;
      if (flt !== 'all' && h.mode !== flt) return false;
      if (!q) return true;
      return norm(h.out).includes(q) || norm(h.raw).includes(q);
    });
  }

  function formatShortReset(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    const h = /(\d+)h/i.exec(s);
    const m = /(\d+)m/i.exec(s);
    const sec = /([\d.]+)s/i.exec(s);
    if (h) return m ? `${h[1]}h ${m[1]}m` : `${h[1]}h`;
    if (m) return `${m[1]}m`;
    if (sec) return `${Math.max(1, Math.round(Number(sec[1])))}s`;
    return s;
  }

  function computeQuotaSummary(useEntries, nowTs) {
    const now = typeof nowTs === 'number' ? nowTs : Date.now();
    const list = Array.isArray(useEntries) ? useEntries : [];
    const dayEntries = list.filter((u) => u && u.t > now - 864e5);
    const hourSecs = dayEntries
      .filter((u) => u.t > now - 36e5)
      .reduce((acc, u) => acc + (Number(u.secs) || 0), 0);
    const daySecs = dayEntries.reduce((acc, u) => acc + (Number(u.secs) || 0), 0);
    return {
      hasUsage: dayEntries.length > 0,
      hourSecs,
      daySecs,
      hourPct: Math.min(100, (hourSecs / 7200) * 100),
      dayPct: Math.min(100, (daySecs / 28800) * 100),
    };
  }

  return {
    APP_BRAND,
    PHASES,
    CLEANUP_PRESETS,
    OVERLAY_POSITIONS,
    VALID_MODES,
    DEFAULT_CFG,
    normalizeOverlayPos,
    normalizeEngine,
    normalizeMode,
    normalizeCleanupPreset,
    tokenizeWords,
    isValidDictCandidate,
    extractWordCorrections,
    mergeAutoDictEntries,
    extractLastWord,
    isEngineReady,
    getMissingSetupReason,
    normalizeWakeWord,
    filterHistoryEntries,
    formatShortReset,
    computeQuotaSummary,
  };
});
