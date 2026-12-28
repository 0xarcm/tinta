'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../src/shared/core');
const nlp = require('../src/shared/spanish-nlp');

test('core defines Tinta brand, default config, and explicit phases', () => {
  assert.equal(core.APP_BRAND.name, 'Tinta');
  assert.equal(core.DEFAULT_CFG.wake, 'Tinta');
  assert.deepEqual(core.PHASES, ['idle', 'rec', 'busy', 'error']);
  assert.ok(core.CLEANUP_PRESETS.some((p) => p.id === 'groq-fast'));
  assert.equal(core.OVERLAY_POSITIONS.length, 2);
  assert.deepEqual(core.OVERLAY_POSITIONS.map((p) => p.id), ['top-center', 'bottom-center']);
});

test('normalizeOverlayPos migrates legacy corner positions to center', () => {
  assert.equal(core.normalizeOverlayPos('top-left'), 'top-center');
  assert.equal(core.normalizeOverlayPos('top-right'), 'top-center');
  assert.equal(core.normalizeOverlayPos('top-center'), 'top-center');
  assert.equal(core.normalizeOverlayPos('bottom-left'), 'bottom-center');
  assert.equal(core.normalizeOverlayPos('bottom-right'), 'bottom-center');
  assert.equal(core.normalizeOverlayPos('bottom-center'), 'bottom-center');
  assert.equal(core.normalizeOverlayPos('invalid'), 'bottom-center');
  assert.equal(core.normalizeOverlayPos(''), 'bottom-center');
});

test('extractWordCorrections and mergeAutoDictEntries learn clean terms and skip stopwords', () => {
  assert.deepEqual(
    core.extractWordCorrections('Uso githab y ene ocho ene.', 'Uso GitHub y n8n.'),
    [] // multi-span diff skipped when word counts differ at two separate positions
  );
  assert.deepEqual(
    core.extractWordCorrections('Subí el código a githab.', 'Subí el código a GitHub.'),
    [{ from: 'githab', to: 'GitHub' }]
  );
  assert.deepEqual(
    core.extractWordCorrections('Uso ene ocho ene todos los días.', 'Uso n8n todos los días.'),
    [{ from: 'ene ocho ene', to: 'n8n' }]
  );
  assert.deepEqual(
    core.extractWordCorrections('Abre github ahora.', 'Abre GitHub ahora.'),
    [{ from: 'github', to: 'GitHub' }]
  );
  // Stopword-to-stopword and numeric-only edits are ignored.
  assert.deepEqual(core.extractWordCorrections('Voy a casa.', 'Voy de casa.'), []);
  assert.deepEqual(core.extractWordCorrections('Quedamos a las 5.', 'Quedamos a las 6.'), []);

  const merged = core.mergeAutoDictEntries(
    [{ from: 'githab', to: 'Github', caseSensitive: false }],
    [{ from: 'githab', to: 'GitHub' }, { from: 'tinta', to: 'Tinta' }]
  );
  assert.equal(merged.updated.length, 1);
  assert.equal(merged.added.length, 1);
  assert.equal(merged.previousDict.length, 1);
  assert.equal(merged.previousDict[0].to, 'Github');
  assert.equal(merged.nextDict.find((d) => d.from === 'githab').to, 'GitHub');
  assert.equal(merged.nextDict.find((d) => d.from === 'tinta').to, 'Tinta');

  assert.equal(core.extractLastWord('Hola desde GitHub.'), 'GitHub');
  assert.equal(core.extractLastWord('«prueba»'), 'prueba');
});

test('isEngineReady and getMissingSetupReason validate active provider', () => {
  assert.equal(core.isEngineReady({ engine: 'groq', groqKey: '' }), false);
  assert.match(core.getMissingSetupReason({ engine: 'groq', groqKey: '' }), /Groq/);
  assert.equal(core.isEngineReady({ engine: 'groq', groqKey: 'gsk_123' }), true);
  assert.equal(core.getMissingSetupReason({ engine: 'groq', groqKey: 'gsk_123' }), '');
  assert.equal(core.isEngineReady({ engine: 'openai', openaiBaseUrl: 'https://api.openai.com/v1' }), true);
  assert.equal(core.normalizeEngine('local'), 'groq');
  assert.equal(core.normalizeEngine('openai'), 'openai');
  assert.equal(core.normalizeMode('email'), 'formal');
  assert.equal(core.normalizeMode('chat'), 'clean');
  assert.equal(core.normalizeMode('raw'), 'clean');
  assert.equal(core.normalizeMode('notes'), 'notes');
  assert.equal(core.normalizeMode('prompt'), 'prompt');
  assert.equal(core.normalizeMode('custom'), 'custom');
  assert.deepEqual(core.VALID_MODES, ['clean', 'formal', 'notes', 'prompt', 'custom']);
  assert.equal(core.normalizeCleanupPreset('groq-llama70'), 'groq-smart');
  assert.equal(core.normalizeCleanupPreset('groq-llama8'), 'groq-fast');
  assert.equal(core.normalizeCleanupPreset('groq-qwen'), 'groq-qwen');
  assert.equal(core.CLEANUP_PRESETS.some((p) => /llama-3\./.test(p.model)), false);
});

test('normalizeWakeWord falls back to Tinta when empty and preserves custom names', () => {
  assert.equal(core.normalizeWakeWord(''), 'Tinta');
  assert.equal(core.normalizeWakeWord('   '), 'Tinta');
  assert.equal(core.normalizeWakeWord('Pluma'), 'Pluma');
  assert.equal(core.normalizeWakeWord('Boli'), 'Boli');
});

test('filterHistoryEntries filters accent-insensitively and by mode', () => {
  const hist = [
    { t: 1, mode: 'clean', raw: 'camión', out: 'Camión rojo en España.' },
    { t: 2, mode: 'email', raw: 'hola', out: 'Hola Carlos.' },
  ];
  const byAccent = core.filterHistoryEntries(hist, 'camion', 'all', nlp.normalizeSearch);
  assert.equal(byAccent.length, 1);
  assert.equal(byAccent[0].t, 1);

  const byMode = core.filterHistoryEntries(hist, '', 'email', nlp.normalizeSearch);
  assert.equal(byMode.length, 1);
  assert.equal(byMode[0].t, 2);

  const empty = core.filterHistoryEntries(hist, 'inexistente', 'all', nlp.normalizeSearch);
  assert.equal(empty.length, 0);
});

test('computeQuotaSummary computes hourly and daily usage safely', () => {
  const now = 1_700_000_000_000;
  const entries = [
    { t: now - 10 * 60_000, secs: 60 },
    { t: now - 3 * 3600_000, secs: 120 },
    { t: now - 25 * 3600_000, secs: 300 },
  ];
  const q = core.computeQuotaSummary(entries, now);
  assert.equal(q.hasUsage, true);
  assert.equal(q.hourSecs, 60);
  assert.equal(q.daySecs, 180);
  assert.ok(q.hourPct > 0 && q.hourPct < 100);
  assert.equal(core.computeQuotaSummary([], now).hasUsage, false);
});

test('formatShortReset condenses Groq duration strings cleanly', () => {
  assert.equal(core.formatShortReset('9h36m0s'), '9h 36m');
  assert.equal(core.formatShortReset('12h57m36s'), '12h 57m');
  assert.equal(core.formatShortReset('1m20s'), '1m');
  assert.equal(core.formatShortReset('5.415s'), '5s');
  assert.equal(core.formatShortReset('0.2s'), '1s');
  assert.equal(core.formatShortReset(''), '');
});
