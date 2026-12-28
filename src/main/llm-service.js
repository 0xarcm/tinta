'use strict';

const { normalizeBaseUrl, parseRateLimitHeaders } = require('./stt-service');
const { CLEANUP_PRESETS } = require('../shared/core');

const GROQ_FALLBACKS = [
  'openai/gpt-oss-20b',
  'openai/gpt-oss-120b',
  'qwen/qwen3.8-27b',
];

function cleanModelOutput(text) {
  let s = String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  if (s.startsWith('"""') && s.endsWith('"""') && s.length > 6) {
    s = s.slice(3, -3).trim();
  }
  return s;
}

async function callChatCompletion(baseUrl, apiKey, model, prompt, timeoutMs = 20000, extra = {}) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const body = {
      model,
      temperature: typeof extra.temperature === 'number' ? extra.temperature : 0,
      max_tokens: 2000,
      messages: [
        { role: 'system', content: 'Eres un editor de texto preciso especializado en castellano. Responde únicamente con el texto final solicitado.' },
        { role: 'user', content: prompt },
      ],
      ...extra,
    };
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: ac.signal,
    });
    const isGroq = /api\.groq\.com/i.test(baseUrl);
    const rateLimit = isGroq ? parseRateLimitHeaders(res.headers, model) : null;
    const text = await res.text();
    if (!res.ok) {
      let msg = text;
      try { msg = JSON.parse(text).error?.message || text; } catch {}
      const err = new Error(`HTTP ${res.status}: ${String(msg).slice(0, 160)}`);
      err.status = res.status;
      if (rateLimit) err.rateLimit = rateLimit;
      throw err;
    }
    const json = JSON.parse(text);
    const out = json.choices?.[0]?.message?.content;
    if (!out || typeof out !== 'string') throw new Error('Respuesta vacía del modelo');
    return { text: cleanModelOutput(out), rateLimit };
  } finally {
    clearTimeout(timer);
  }
}

function resolveProvider(cfg, opts = {}) {
  const rawPresetId = cfg.cleanupPreset || '';
  const presetId = rawPresetId === 'groq-llama70'
    ? 'groq-smart'
    : rawPresetId === 'groq-llama8'
      ? 'groq-fast'
      : rawPresetId;
  if (!opts.forceCommandFallback && presetId === 'none') return null;

  if (presetId === 'groq-fast' || presetId === 'groq-smart' || presetId === 'groq-qwen') {
    if (!String(cfg.groqKey || '').trim()) return null;
    const preset = CLEANUP_PRESETS.find((x) => x.id === presetId);
    const chosen = preset ? preset.model : 'openai/gpt-oss-20b';
    return {
      kind: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      apiKey: cfg.groqKey.trim(),
      models: () => [chosen, ...GROQ_FALLBACKS.filter((m) => m !== chosen)],
    };
  }
  if (presetId === 'ollama') {
    return {
      kind: 'ollama',
      baseUrl: normalizeBaseUrl(cfg.llmBaseUrl, 'http://localhost:11434/v1'),
      apiKey: String(cfg.llmKey || '').trim(),
      models: () => [String(cfg.llmModel || 'llama3.2').trim()],
    };
  }
  if (presetId === 'custom') {
    return {
      kind: 'openai',
      baseUrl: normalizeBaseUrl(cfg.llmBaseUrl || cfg.openaiBaseUrl, 'https://api.openai.com/v1'),
      apiKey: String(cfg.llmKey || cfg.openaiKey || '').trim(),
      models: () => [String(cfg.llmModel || 'gpt-4o-mini').trim()],
    };
  }

  const p = cfg.llmProvider || 'auto';
  if (!opts.forceCommandFallback && p === 'none') return null;
  if (p === 'groq') {
    if (!String(cfg.groqKey || '').trim()) return null;
    return {
      kind: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      apiKey: cfg.groqKey.trim(),
      models: (big) => {
        const first = big ? (cfg.groqLlmBigModel || 'openai/gpt-oss-120b') : (cfg.groqLlmModel || 'openai/gpt-oss-20b');
        return [first, ...GROQ_FALLBACKS.filter((m) => m !== first)];
      },
    };
  }
  if (p === 'openai' || p === 'ollama') {
    const base = normalizeBaseUrl(
      cfg.llmBaseUrl,
      p === 'ollama' ? 'http://localhost:11434/v1' : 'https://api.openai.com/v1'
    );
    return {
      kind: p,
      baseUrl: base,
      apiKey: String(cfg.llmKey || (p === 'openai' ? cfg.openaiKey : '') || '').trim(),
      models: () => [String(cfg.llmModel || (p === 'ollama' ? 'llama3.2' : 'gpt-4o-mini')).trim()],
    };
  }
  if (String(cfg.groqKey || '').trim()) {
    return {
      kind: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      apiKey: cfg.groqKey.trim(),
      models: (big) => {
        const first = big ? (cfg.groqLlmBigModel || 'openai/gpt-oss-120b') : (cfg.groqLlmModel || 'openai/gpt-oss-20b');
        return [first, ...GROQ_FALLBACKS.filter((m) => m !== first)];
      },
    };
  }
  if (String(cfg.openaiKey || '').trim() && cfg.engine === 'openai') {
    return {
      kind: 'openai',
      baseUrl: normalizeBaseUrl(cfg.openaiBaseUrl, 'https://api.openai.com/v1'),
      apiKey: cfg.openaiKey.trim(),
      models: () => [String(cfg.llmModel || 'gpt-4o-mini').trim()],
    };
  }
  return null;
}

async function runPrompt(prompt, cfg, opts = {}) {
  const prov = resolveProvider(cfg, opts);
  if (!prov) return { ok: false, text: null, error: 'Sin proveedor IA configurado', rateLimit: null };

  const candidates = prov.models(Boolean(opts.big));
  let lastErr = null;
  let lastRateLimit = null;
  for (const model of candidates) {
    try {
      const extra = { temperature: typeof opts.temperature === 'number' ? opts.temperature : 0 };
      if (prov.kind === 'groq' && /gpt-oss/.test(model)) {
        extra.reasoning_effort = 'low';
        extra.max_completion_tokens = 2000;
      }
      const res = await callChatCompletion(prov.baseUrl, prov.apiKey, model, prompt, 22000, extra);
      return { ok: true, text: res.text, model, provider: prov.kind, rateLimit: res.rateLimit };
    } catch (e) {
      lastErr = e;
      if (e.rateLimit) lastRateLimit = e.rateLimit;
      if (e.status === 401) break;
    }
  }
  return { ok: false, text: null, error: lastErr ? lastErr.message : 'Error LLM', rateLimit: lastRateLimit };
}

module.exports = { CLEANUP_PRESETS, runPrompt, resolveProvider, cleanModelOutput };
