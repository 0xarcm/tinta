'use strict';

const { normalizeBaseUrl } = require('./stt-service');
const { CLEANUP_PRESETS } = require('../shared/core');

const GROQ_FALLBACKS = [
  'openai/gpt-oss-20b',
  'llama-3.3-70b-versatile',
  'llama-3.1-8b-instant',
];

function cleanModelOutput(text) {
  let s = String(text || '').trim();
  // Remove accidental wrapping triple quotes or markdown code fences if the LLM echoed them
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
      temperature: 0.15,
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
    const text = await res.text();
    if (!res.ok) {
      let msg = text;
      try { msg = JSON.parse(text).error?.message || text; } catch {}
      const err = new Error(`HTTP ${res.status}: ${String(msg).slice(0, 160)}`);
      err.status = res.status;
      throw err;
    }
    const json = JSON.parse(text);
    const out = json.choices?.[0]?.message?.content;
    if (!out || typeof out !== 'string') throw new Error('Respuesta vacía del modelo');
    return cleanModelOutput(out);
  } finally {
    clearTimeout(timer);
  }
}

function resolveProvider(cfg) {
  const presetId = cfg.cleanupPreset || '';
  if (presetId === 'none') return null;
  if (presetId === 'groq-fast' || presetId === 'groq-smart' || presetId === 'groq-llama70' || presetId === 'groq-llama8') {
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
  if (p === 'none') return null;
  if (p === 'groq') {
    if (!String(cfg.groqKey || '').trim()) return null;
    return {
      kind: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      apiKey: cfg.groqKey.trim(),
      models: (big) => {
        const first = big ? (cfg.groqLlmBigModel || 'openai/gpt-oss-120b') : (cfg.groqLlmModel || 'openai/gpt-oss-20b');
        return [first, ...GROQ_FALLBACKS.filter(m => m !== first)];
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
  // 'auto': prefer Groq if key configured, else OpenAI key if configured
  if (String(cfg.groqKey || '').trim()) {
    return {
      kind: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      apiKey: cfg.groqKey.trim(),
      models: (big) => {
        const first = big ? (cfg.groqLlmBigModel || 'openai/gpt-oss-120b') : (cfg.groqLlmModel || 'openai/gpt-oss-20b');
        return [first, ...GROQ_FALLBACKS.filter(m => m !== first)];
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
  const prov = resolveProvider(cfg);
  if (!prov) return { ok: false, text: null, error: 'Sin proveedor IA configurado' };

  const candidates = prov.models(Boolean(opts.big));
  let lastErr = null;
  for (const model of candidates) {
    try {
      const extra = {};
      if (prov.kind === 'groq' && /gpt-oss/.test(model)) {
        extra.reasoning_effort = 'low';
        extra.max_completion_tokens = 2000;
        delete extra.max_tokens;
      }
      const text = await callChatCompletion(prov.baseUrl, prov.apiKey, model, prompt, 22000, extra);
      return { ok: true, text, model, provider: prov.kind };
    } catch (e) {
      lastErr = e;
      if (e.status === 401) break; // Invalid key won't succeed on another model
    }
  }
  return { ok: false, text: null, error: lastErr ? lastErr.message : 'Error LLM' };
}

module.exports = { CLEANUP_PRESETS, runPrompt, resolveProvider, cleanModelOutput };
