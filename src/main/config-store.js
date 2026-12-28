'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { DEFAULT_DICT, DEFAULT_SNIPS } = require('../shared/spanish-nlp');
const {
  APP_BRAND,
  DEFAULT_CFG,
  normalizeWakeWord,
  normalizeOverlayPos,
  normalizeEngine,
  normalizeMode,
  normalizeCleanupPreset,
} = require('../shared/core');

const XDG_CONFIG = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
const DATA_DIR = path.join(XDG_CONFIG, APP_BRAND.configDirName);
const DATA_FILE = path.join(DATA_DIR, 'tinta-data.json');
const TMP_DIR = path.join(DATA_DIR, 'tmp');

function defaultState() {
  return {
    version: 1,
    cfg: { ...DEFAULT_CFG },
    hist: [],
    dict: DEFAULT_DICT.map((d) => ({ ...d })),
    snips: DEFAULT_SNIPS.map((s) => ({ ...s })),
    use: [],
    groqLimits: { stt: null, llm: null },
  };
}

function ensureDirs() {
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  fs.mkdirSync(TMP_DIR, { recursive: true, mode: 0o700 });
}

function sanitizeLimitSnap(s) {
  if (!s || typeof s !== 'object') return null;
  const pick = (k) => (s[k] === undefined || s[k] === null || s[k] === '' ? null : s[k]);
  return {
    model: pick('model'),
    limitRequests: pick('limitRequests'),
    remainingRequests: pick('remainingRequests'),
    resetRequests: pick('resetRequests'),
    limitTokens: pick('limitTokens'),
    remainingTokens: pick('remainingTokens'),
    resetTokens: pick('resetTokens'),
    limitAudioSeconds: pick('limitAudioSeconds'),
    remainingAudioSeconds: pick('remainingAudioSeconds'),
    resetAudioSeconds: pick('resetAudioSeconds'),
    updatedAt: typeof s.updatedAt === 'number' ? s.updatedAt : Date.now(),
  };
}

function mergeState(raw) {
  const base = defaultState();
  if (!raw || typeof raw !== 'object') return base;
  const rawCfg = raw.cfg && typeof raw.cfg === 'object' ? raw.cfg : {};
  const cfg = { ...DEFAULT_CFG, ...rawCfg };
  cfg.engine = normalizeEngine(cfg.engine);
  cfg.mode = normalizeMode(cfg.mode);
  cfg.cleanupPreset = normalizeCleanupPreset(cfg.cleanupPreset);
  cfg.wake = normalizeWakeWord(cfg.wake);
  cfg.overlayPos = normalizeOverlayPos(cfg.overlayPos);
  delete cfg.localCmd;
  delete cfg.localModelPath;
  if (!Array.isArray(cfg.holdKeys) || cfg.holdKeys.length === 0) {
    cfg.holdKeys = [...DEFAULT_CFG.holdKeys];
  }
  const hist = Array.isArray(raw.hist) ? raw.hist.slice(0, 1000) : [];
  const dict = Array.isArray(raw.dict) ? raw.dict : base.dict;
  const snips = Array.isArray(raw.snips) ? raw.snips : base.snips;
  const now = Date.now();
  const use = Array.isArray(raw.use) ? raw.use.filter((u) => u && u.t > now - 864e5) : [];
  const rawLimits = raw.groqLimits && typeof raw.groqLimits === 'object' ? raw.groqLimits : {};
  const groqLimits = {
    stt: sanitizeLimitSnap(rawLimits.stt),
    llm: sanitizeLimitSnap(rawLimits.llm),
  };
  return { version: 1, cfg, hist, dict, snips, use, groqLimits };
}

function parseJsonFile(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(raw);
}

function loadState() {
  ensureDirs();
  try {
    if (fs.existsSync(DATA_FILE)) {
      return mergeState(parseJsonFile(DATA_FILE));
    }
    return defaultState();
  } catch (err) {
    console.error('[config-store] failed to load state:', err.message);
    return defaultState();
  }
}

function saveState(state) {
  ensureDirs();
  const safe = mergeState(state);
  const tmpFile = `${DATA_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(safe, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpFile, DATA_FILE);
  try { fs.chmodSync(DATA_FILE, 0o600); } catch {}
  return safe;
}

module.exports = {
  DATA_DIR,
  DATA_FILE,
  TMP_DIR,
  DEFAULT_CFG,
  defaultState,
  ensureDirs,
  loadState,
  saveState,
};
