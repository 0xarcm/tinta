'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const nlp = require('../src/shared/spanish-nlp');

test('Unicode dictionary handles Spanish accents and ñ properly', () => {
  const dict = [
    { from: 'camión', to: 'Camión Eléctrico', caseSensitive: false },
    { from: 'españa', to: 'España', caseSensitive: false },
    { from: 'n8n', to: 'n8n', caseSensitive: true },
    { from: 'ene ocho ene', to: 'n8n', caseSensitive: false },
  ];
  assert.equal(
    nlp.applyDictionary('El camión de españa usa ene ocho ene y no es camionero.', dict),
    'El Camión Eléctrico de España usa n8n y no es camionero.'
  );
  // Ensure partial word is NOT replaced
  assert.equal(nlp.applyDictionary('camioneta española', dict), 'camioneta española');
  // Case sensitive check
  assert.equal(nlp.applyDictionary('N8N', dict), 'N8N');
});

test('Longest dictionary entry wins over shorter overlapping entry', () => {
  const dict = [
    { from: 'claude', to: 'Claude', caseSensitive: false },
    { from: 'claude code', to: 'Claude Code CLI', caseSensitive: false },
  ];
  assert.equal(nlp.applyDictionary('Uso claude code y claude.', dict), 'Uso Claude Code CLI y Claude.');
});

test('Spanish snippets expand dynamic placeholders and accents', () => {
  const now = new Date('2026-12-26T19:30:00');
  const snips = [
    { trigger: 'mi dirección', text: 'Calle Mayor 10' },
    { trigger: 'hoy es', text: '{{fecha}} ({{fecha_corta}} {{hora}})' },
    { trigger: 'pega esto', text: 'Valor: {{portapapeles}}' },
  ];
  assert.equal(nlp.applySnippets('Envíalo a mi dirección.', snips, { now }), 'Envíalo a Calle Mayor 10');
  const dateOut = nlp.applySnippets('hoy es', snips, { now });
  assert.match(dateOut, /26 de diciembre de 2026/);
  assert.match(dateOut, /26\/12\/2026/);
  assert.equal(nlp.applySnippets('pega esto', snips, { now, clipboard: 'ABC-123' }), 'Valor: ABC-123');
});

test('Spanish voice commands parse line breaks, punctuation, cancel, and enter', () => {
  const r1 = nlp.parseVoiceCommands('Hola nueva línea qué tal punto y aparte nos vemos pulsa enter', { quotes: 'guillemets' });
  assert.equal(r1.enter, true);
  assert.equal(r1.cancel, false);
  assert.equal(r1.text, 'Hola [[NL]] qué tal [[NP]] nos vemos');

  const r2 = nlp.parseVoiceCommands('abre interrogación cómo estás cierra interrogación', { quotes: 'guillemets' });
  assert.equal(r2.text, '¿cómo estás?');

  const r3 = nlp.parseVoiceCommands('dijo abre comillas hola cierra comillas', { quotes: 'guillemets' });
  assert.equal(r3.text, 'dijo «hola»');

  const r4 = nlp.parseVoiceCommands('Tengo que enviar');
  assert.equal(r4.enter, false);
  assert.equal(r4.text, 'Tengo que enviar');

  const r5 = nlp.parseVoiceCommands('Cancela dictado.');
  assert.equal(r5.cancel, true);
});

test('Spanish fillers removed without eating meaningful prose', () => {
  assert.equal(
    nlp.removeFillers('eh em, bueno, creo que el plan de trabajo vale la pena'),
    'creo que el plan de trabajo vale la pena'
  );
});

test('Opening Spanish marks ¿ and ¡ added safely in offline mode', () => {
  assert.equal(nlp.ensureSpanishOpeningMarks('Hola! Que tal?'), '¡Hola! ¿Que tal?');
  assert.equal(nlp.ensureSpanishOpeningMarks('¿Ya está?'), '¿Ya está?');
  assert.equal(nlp.ensureSpanishOpeningMarks('Todo bien.'), 'Todo bien.');
});

test('Decimal comma skips URLs, versions, and filenames', () => {
  assert.equal(
    nlp.applyDecimalComma('Cuesta 12.5 euros en v2.0 dentro de app.js y https://a.com/1.2', true),
    'Cuesta 12,5 euros en v2.0 dentro de app.js y https://a.com/1.2'
  );
});

test('Command mode wake phrase accepts greetings, bare wake word, and Whisper punctuation', () => {
  assert.deepEqual(
    nlp.extractCommand('Oye Tinta, hazlo más formal', 'Tinta'),
    { greeting: 'Oye', wake: 'Tinta', instruction: 'hazlo más formal' }
  );
  assert.deepEqual(
    nlp.extractCommand('¡Oye, Tinta! ¿Puedes resumir esto?', 'Tinta'),
    { greeting: 'Oye', wake: 'Tinta', instruction: '¿Puedes resumir esto?' }
  );
  assert.deepEqual(
    nlp.extractCommand('Oye. Tinta: tradúcelo al inglés', 'Tinta'),
    { greeting: 'Oye', wake: 'Tinta', instruction: 'tradúcelo al inglés' }
  );
  assert.deepEqual(
    nlp.extractCommand('Hola, tínta resume esto en dos puntos', 'Tinta'),
    { greeting: 'Hola', wake: 'tínta', instruction: 'resume esto en dos puntos' }
  );
  assert.deepEqual(
    nlp.extractCommand('Tinta, hazlo más corto', 'Tinta'),
    { greeting: '', wake: 'Tinta', instruction: 'hazlo más corto' }
  );
  assert.deepEqual(
    nlp.extractCommand('Tinta: escribe un correo', 'Tinta'),
    { greeting: '', wake: 'Tinta', instruction: 'escribe un correo' }
  );
  assert.deepEqual(
    nlp.extractCommand('¿Tinta? Corrige las tildes', 'Tinta'),
    { greeting: '', wake: 'Tinta', instruction: 'Corrige las tildes' }
  );
  assert.deepEqual(
    nlp.extractCommand('Tinta. Resume este párrafo', 'Tinta'),
    { greeting: '', wake: 'Tinta', instruction: 'Resume este párrafo' }
  );
  assert.deepEqual(
    nlp.extractCommand('Tinta hazlo más formal', 'Tinta'),
    { greeting: '', wake: 'Tinta', instruction: 'hazlo más formal' }
  );
  assert.equal(nlp.extractCommand('Tinta negra para la impresora', 'Tinta'), null);
  assert.equal(nlp.extractCommand('Oye Tinta', 'Tinta'), null);
  assert.equal(nlp.extractCommand('Oye María, qué tal', 'Tinta'), null);
  assert.match(nlp.diagnoseCommand('Oye María, qué tal', 'Tinta').reason, /María/);
  assert.match(nlp.diagnoseCommand('Tinta negra para la impresora', 'Tinta').reason, /verbo/);

  const pWithSel = nlp.buildCommandPrompt('hazlo más formal', 'hola buenas que tal', { lang: 'es' });
  assert.match(pWithSel, /Texto seleccionado:/);
  assert.match(pWithSel, /hola buenas que tal/);
  const pNoSel = nlp.buildCommandPrompt('escribe un saludo', '', { lang: 'es' });
  assert.doesNotMatch(pNoSel, /Texto seleccionado:/);
  assert.match(pNoSel, /escribe un saludo/);
});

test('collapseRepetitionsAndDangling cleans stutters, repeated phrases, and dangling endings', () => {
  assert.equal(
    nlp.collapseRepetitionsAndDangling('por ejemplo, o por ejemplo, para para ir el jueves y'),
    'por ejemplo, para ir el jueves'
  );
  assert.equal(
    nlp.collapseRepetitionsAndDangling('es decir, o sea, es decir, revisamos el informe de'),
    'es decir, revisamos el informe'
  );
  assert.equal(
    nlp.basicCleanup('eh bueno, por ejemplo, o por ejemplo, para para enviar esto pero', { lang: 'es' }),
    'Por ejemplo, para enviar esto.'
  );
  assert.equal(
    nlp.finalizeCleanOutput('por ejemplo, para ir el jueves a ver lo del informe y', { lang: 'es', openingMarks: true }),
    'Por ejemplo, para ir el jueves a ver lo del informe.'
  );
  assert.equal(
    nlp.finalizeCleanOutput('revisa src/main/main.js y añade un test de', { lang: 'es' }),
    'Revisa src/main/main.js y añade un test.'
  );
});

test('needsAiPolish detects Spanish backtracking and non-clean modes', () => {
  assert.equal(nlp.needsAiPolish('Quedamos a las 2, mejor dicho a las 3', { mode: 'clean' }), true);
  assert.equal(nlp.needsAiPolish('Hola mundo', { mode: 'clean' }), false);
  assert.equal(nlp.needsAiPolish('Hola mundo', { mode: 'formal' }), true);
  assert.equal(nlp.needsAiPolish('uno pan dos leche', { mode: 'notes' }), true);
  assert.equal(nlp.MODES.map((m) => m.id).join(','), 'clean,formal,notes,prompt,custom');
});

test('Accent-insensitive search works for Spanish history queries', () => {
  assert.equal(nlp.normalizeSearch('Camión en España').includes(nlp.normalizeSearch('camion espana')), false);
  assert.equal(nlp.normalizeSearch('Camión en España').includes(nlp.normalizeSearch('camion')), true);
  assert.equal(nlp.normalizeSearch('PINGÜINO').includes('pinguino'), true);
});

test('processOffline handles full pipeline including Spanish capitalization after newline', () => {
  const res = nlp.processOffline(
    'eh hola nueva línea cómo estás? pulsa enter',
    { mode: 'clean', lang: 'es', openingMarks: true, removeSpanishFillers: true, voiceCommands: true },
    [],
    []
  );
  assert.equal(res.enter, true);
  assert.equal(res.text, 'Hola\n¿Cómo estás?');
});

test('buildPolishPrompt and buildWhisperPrompt include Spanish context and dictionary terms', () => {
  const dict = [{ from: 'tinta', to: 'Tinta' }];
  const wp = nlp.buildWhisperPrompt(dict, { lang: 'es' });
  assert.match(wp, /castellano/i);
  assert.match(wp, /Tinta/);
  const pp = nlp.buildPolishPrompt('prueba', { mode: 'formal', variant: 'es-ES', quotes: 'guillemets', treatment: 'usted' }, dict);
  assert.match(pp, /castellano de España/i);
  assert.match(pp, /usted/i);
  assert.match(pp, /«»/);
  assert.match(pp, /Tinta/);
});
