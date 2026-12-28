'use strict';

const fs = require('fs');
const cp = require('child_process');
const { buildWhisperPrompt } = require('../shared/spanish-nlp');

function splitArgs(cmdStr) {
  const out = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < cmdStr.length; i++) {
    const ch = cmdStr[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === '\\' && quote === '"' && i + 1 < cmdStr.length) cur += cmdStr[++i];
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) { out.push(cur); cur = ''; }
    } else {
      cur += ch;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function normalizeBaseUrl(url, fallback) {
  const raw = String(url || fallback).trim().replace(/\/+$/, '');
  return raw || fallback;
}

async function fetchWithTimeout(url, options, timeoutMs = 45000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ac.signal });
  } finally {
    clearTimeout(timer);
  }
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

async function transcribeGroq(wavBuffer, cfg, dictEntries) {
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
  }, 60000);

  const body = (await res.text()).trim();
  if (!res.ok) {
    let msg = body;
    try {
      const j = JSON.parse(body);
      msg = j.error?.message || body;
    } catch {}
    if (res.status === 401) throw new Error('Clave de Groq inválida o revocada (401).');
    if (res.status === 429) throw new Error('Límite temporal de Groq alcanzado (429). Reintenta en unos segundos.');
    throw new Error(`Groq (${res.status}): ${String(msg).slice(0, 180)}`);
  }
  return parseVerboseWhisperResponse(body);
}

async function transcribeOpenAI(wavBuffer, cfg, dictEntries) {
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
  }, 60000);

  const body = (await res.text()).trim();
  if (!res.ok) {
    let msg = body;
    try {
      const j = JSON.parse(body);
      msg = j.error?.message || body;
    } catch {}
    throw new Error(`Servidor STT (${res.status}): ${String(msg).slice(0, 180)}`);
  }
  return parseVerboseWhisperResponse(body);
}

function transcribeLocal(wavPath, cfg) {
  const template = String(cfg.localCmd || '').trim();
  if (!template) throw new Error('No hay comando de Whisper local configurado en Ajustes.');
  const lang = cfg.lang && cfg.lang !== 'auto' ? cfg.lang : 'auto';
  const model = String(cfg.localModelPath || '').trim();
  if (template.includes('{model}') && !model) {
    throw new Error('Selecciona o escribe la ruta del modelo GGML en Ajustes (Whisper local).');
  }
  const replaced = template
    .split('{file}').join(wavPath)
    .split('{lang}').join(lang)
    .split('{model}').join(model);

  const parts = splitArgs(replaced);
  if (parts.length === 0) throw new Error('Comando local inválido.');
  const [cmd, ...args] = parts;

  return new Promise((resolve, reject) => {
    cp.execFile(cmd, args, { timeout: 180000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' }, (err, stdout, stderr) => {
      const out = (stdout || '').replace(/\[[\d:.\s\->]+\]/g, '').replace(/\s+/g, ' ').trim();
      if (err && !out) {
        return reject(new Error((stderr || err.message || 'Falló Whisper local').slice(0, 220)));
      }
      resolve({ text: out, noSpeechProb: 0, avgLogprob: 0, droppedSegments: 0 });
    });
  });
}

async function transcribeDetailed(input, cfg, dictEntries) {
  const wavBuf = input.bytes ? Buffer.from(input.bytes) : fs.readFileSync(input.path);
  if (cfg.engine === 'groq') return transcribeGroq(wavBuf, cfg, dictEntries);
  if (cfg.engine === 'openai') return transcribeOpenAI(wavBuf, cfg, dictEntries);
  if (cfg.engine === 'local') {
    if (!input.path) throw new Error('Whisper local requiere un archivo WAV.');
    return transcribeLocal(input.path, cfg);
  }
  throw new Error(`Motor desconocido: ${cfg.engine}`);
}

async function transcribe(input, cfg, dictEntries) {
  const res = await transcribeDetailed(input, cfg, dictEntries);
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
    if (!res.ok) {
      return { ok: false, error: res.status === 401 ? 'Clave inválida (401).' : `Error HTTP ${res.status}`, ms };
    }
    const j = await res.json();
    const models = Array.isArray(j.data) ? j.data.map(m => m.id) : [];
    const whisper = models.filter(id => /whisper/i.test(id));
    return { ok: true, ms, whisperModels: whisper, totalModels: models.length };
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? 'Tiempo de espera agotado.' : e.message };
  }
}

module.exports = {
  splitArgs,
  transcribe,
  transcribeDetailed,
  parseVerboseWhisperResponse,
  testGroqConnection,
  normalizeBaseUrl,
};
