'use strict';

const fs = require('fs');
const { buildWhisperPrompt } = require('../shared/spanish-nlp');

function normalizeBaseUrl(url, fallback) {
  const raw = String(url || fallback).trim().replace(/\/+$/, '');
  return raw || fallback;
}

async function fetchWithTimeout(url, options, timeoutMs = 45000, externalSignal = null) {
  const ac = new AbortController();
  let onExtAbort = null;
  if (externalSignal) {
    if (externalSignal.aborted) {
      const err = new Error('Solicitud cancelada');
      err.name = 'AbortError';
      throw err;
    }
    onExtAbort = () => ac.abort();
    externalSignal.addEventListener('abort', onExtAbort, { once: true });
  }
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ac.signal });
  } finally {
    clearTimeout(timer);
    if (externalSignal && onExtAbort) {
      externalSignal.removeEventListener('abort', onExtAbort);
    }
  }
}

function parseIntHeader(headers, name) {
  if (!headers || typeof headers.get !== 'function') return null;
  const raw = headers.get(name);
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function parseTextHeader(headers, name) {
  if (!headers || typeof headers.get !== 'function') return null;
  const raw = headers.get(name);
  return raw && String(raw).trim() ? String(raw).trim() : null;
}

function parseRateLimitHeaders(headers, model) {
  if (!headers || typeof headers.get !== 'function') return null;
  const snap = {
    model: model || null,
    limitRequests: parseIntHeader(headers, 'x-ratelimit-limit-requests'),
    remainingRequests: parseIntHeader(headers, 'x-ratelimit-remaining-requests'),
    resetRequests: parseTextHeader(headers, 'x-ratelimit-reset-requests'),
    limitTokens: parseIntHeader(headers, 'x-ratelimit-limit-tokens'),
    remainingTokens: parseIntHeader(headers, 'x-ratelimit-remaining-tokens'),
    resetTokens: parseTextHeader(headers, 'x-ratelimit-reset-tokens'),
    limitAudioSeconds: parseIntHeader(headers, 'x-ratelimit-limit-audio-seconds'),
    remainingAudioSeconds: parseIntHeader(headers, 'x-ratelimit-remaining-audio-seconds'),
    resetAudioSeconds: parseTextHeader(headers, 'x-ratelimit-reset-audio-seconds'),
    updatedAt: Date.now(),
  };
  const hasAny =
    snap.limitRequests !== null ||
    snap.remainingRequests !== null ||
    snap.limitTokens !== null ||
    snap.remainingTokens !== null ||
    snap.limitAudioSeconds !== null ||
    snap.remainingAudioSeconds !== null;
  return hasAny ? snap : null;
}

function parseVerboseWhisperResponse(rawBody) {
  const trimmed = String(rawBody || '').trim();
  if (!trimmed) return { text: '', noSpeechProb: 0, avgLogprob: 0, droppedSegments: 0 };
  let json = null;
  try {
    json = JSON.parse(trimmed);
  } catch {
    return { text: trimmed, noSpeechProb: 0, avgLogprob: 0, droppedSegments: 0 };
  }

  const segs = Array.isArray(json.segments) ? json.segments : [];
  if (!segs.length) {
    return {
      text: String(json.text || '').trim(),
      noSpeechProb: 0,
      avgLogprob: 0,
      droppedSegments: 0,
    };
  }

  const kept = [];
  let maxNoSpeech = 0;
  let minLogprob = 0;
  let dropped = 0;

  for (const s of segs) {
    const t = String(s.text || '').trim();
    const nsp = typeof s.no_speech_prob === 'number' ? s.no_speech_prob : 0;
    const lp = typeof s.avg_logprob === 'number' ? s.avg_logprob : 0;
    const cr = typeof s.compression_ratio === 'number' ? s.compression_ratio : 0;
    if (nsp > maxNoSpeech) maxNoSpeech = nsp;
    if (lp < minLogprob) minLogprob = lp;

    const isNoSpeech = nsp >= 0.9 || (nsp >= 0.75 && lp < -0.75);
    const isLoop = cr > 2.6 && lp < -0.9;
    if (!t || isNoSpeech || isLoop) {
      dropped++;
      continue;
    }
    kept.push(t);
  }

  return {
    text: kept.join(' ').replace(/\s+/g, ' ').trim(),
    noSpeechProb: maxNoSpeech,
    avgLogprob: minLogprob,
    droppedSegments: dropped,
  };
}

async function transcribeGroq(wavBuffer, cfg, dictEntries, opts = {}) {
  const key = String(cfg.groqKey || '').trim();
  if (!key) throw new Error('Falta la clave API de Groq. Añádela en Ajustes.');
  const model = String(cfg.groqModel || 'whisper-large-v3-turbo').trim();
  const form = new FormData();
  form.append('file', new Blob([wavBuffer], { type: 'audio/wav' }), 'dictado.wav');
  form.append('model', model);
  form.append('response_format', 'verbose_json');
  form.append('temperature', '0');
  if (cfg.lang && cfg.lang !== 'auto') {
    form.append('language', cfg.lang);
  }
  const prompt = buildWhisperPrompt(dictEntries, cfg);
  if (prompt) form.append('prompt', prompt);

  const res = await fetchWithTimeout('https://api.groq.com/openai/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}` },
    body: form,
  }, 60000, opts.signal || null);

  const rateLimit = parseRateLimitHeaders(res.headers, model);
  const body = (await res.text()).trim();
  if (!res.ok) {
    let msg = body;
    try {
      const j = JSON.parse(body);
      msg = j.error?.message || body;
    } catch {}
    let err;
    if (res.status === 401) err = new Error('Clave de Groq inválida o revocada (401).');
    else if (res.status === 429) err = new Error('Límite temporal de Groq alcanzado (429). Reintenta en unos segundos.');
    else err = new Error(`Groq (${res.status}): ${String(msg).slice(0, 180)}`);
    err.status = res.status;
    if (rateLimit) err.rateLimit = rateLimit;
    throw err;
  }
  return { ...parseVerboseWhisperResponse(body), rateLimit };
}

async function transcribeOpenAI(wavBuffer, cfg, dictEntries, opts = {}) {
  const base = normalizeBaseUrl(cfg.openaiBaseUrl, 'https://api.openai.com/v1');
  const key = String(cfg.openaiKey || '').trim();
  const model = String(cfg.openaiModel || 'whisper-1').trim();
  const form = new FormData();
  form.append('file', new Blob([wavBuffer], { type: 'audio/wav' }), 'dictado.wav');
  form.append('model', model);
  form.append('response_format', 'verbose_json');
  form.append('temperature', '0');
  if (cfg.lang && cfg.lang !== 'auto') {
    form.append('language', cfg.lang);
  }
  const prompt = buildWhisperPrompt(dictEntries, cfg);
  if (prompt) form.append('prompt', prompt);

  const headers = {};
  if (key) headers.Authorization = `Bearer ${key}`;

  const res = await fetchWithTimeout(`${base}/audio/transcriptions`, {
    method: 'POST',
    headers,
    body: form,
  }, 60000, opts.signal || null);

  const body = (await res.text()).trim();
  if (!res.ok) {
    let msg = body;
    try {
      const j = JSON.parse(body);
      msg = j.error?.message || body;
    } catch {}
    throw new Error(`Servidor STT (${res.status}): ${String(msg).slice(0, 180)}`);
  }
  return { ...parseVerboseWhisperResponse(body), rateLimit: null };
}

async function transcribeDetailed(input, cfg, dictEntries, opts = {}) {
  const wavBuf = input.bytes ? Buffer.from(input.bytes) : fs.readFileSync(input.path);
  if (!cfg.engine || cfg.engine === 'local' || cfg.engine === 'groq') {
    return transcribeGroq(wavBuf, cfg, dictEntries, opts);
  }
  if (cfg.engine === 'openai') return transcribeOpenAI(wavBuf, cfg, dictEntries, opts);
  throw new Error(`Motor desconocido: ${cfg.engine}`);
}

async function transcribe(input, cfg, dictEntries, opts = {}) {
  const res = await transcribeDetailed(input, cfg, dictEntries, opts);
  return res.text;
}

async function testGroqConnection(groqKey) {
  const key = String(groqKey || '').trim();
  if (!key) return { ok: false, error: 'Introduce una clave gsk_… primero.' };
  const t0 = Date.now();
  try {
    const res = await fetchWithTimeout('https://api.groq.com/openai/v1/models', {
      headers: { Authorization: `Bearer ${key}` },
    }, 10000);
    const ms = Date.now() - t0;
    const rateLimit = parseRateLimitHeaders(res.headers, 'models');
    if (!res.ok) {
      return { ok: false, error: res.status === 401 ? 'Clave inválida (401).' : `Error HTTP ${res.status}`, ms, rateLimit };
    }
    const j = await res.json();
    const models = Array.isArray(j.data) ? j.data.map((m) => m.id) : [];
    const whisper = models.filter((id) => /whisper/i.test(id));
    return { ok: true, ms, whisperModels: whisper, totalModels: models.length, rateLimit };
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? 'Tiempo de espera agotado.' : e.message };
  }
}

module.exports = {
  transcribe,
  transcribeDetailed,
  parseVerboseWhisperResponse,
  parseRateLimitHeaders,
  testGroqConnection,
  normalizeBaseUrl,
  fetchWithTimeout,
};
