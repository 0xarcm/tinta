'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  AudioService,
  pcmToWavBuffer,
  stripAuHeaderAndSwapIfNeeded,
  computePeakAndRms,
  analyzeAudioEnergy,
} = require('../src/main/audio-service');
const { splitArgs, parseVerboseWhisperResponse, transcribeDetailed } = require('../src/main/stt-service');
const { cleanModelOutput } = require('../src/main/llm-service');
const nlp = require('../src/shared/spanish-nlp');
const keymap = require('../src/shared/keymap');

test('pcmToWavBuffer writes valid 16kHz mono s16le RIFF WAV header', () => {
  const pcm = Buffer.alloc(32000); // 1 second of silence
  const wav = pcmToWavBuffer([pcm.subarray(0, 16000), pcm.subarray(16000)], 16000);
  assert.equal(wav.length, 44 + 32000);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  assert.equal(wav.toString('ascii', 36, 40), 'data');
  assert.equal(wav.readUInt32LE(24), 16000);
  assert.equal(wav.readUInt32LE(40), 32000);
});

test('computePeakAndRms returns bounded level in [0..1]', () => {
  const silence = Buffer.alloc(200);
  assert.equal(computePeakAndRms(silence), 0);
  const loud = Buffer.alloc(200);
  for (let i = 0; i < 100; i++) loud.writeInt16LE(i % 2 === 0 ? 32000 : -32000, i * 2);
  const lv = computePeakAndRms(loud);
  assert.ok(lv > 0.8 && lv <= 1);
});

test('splitArgs safely parses quoted arguments without shell execution', () => {
  assert.deepEqual(
    splitArgs('whisper-cli -m "/home/user/mi modelo/ggml-turbo.bin" -l es -f "/tmp/audio 1.wav" -nt -np'),
    ['whisper-cli', '-m', '/home/user/mi modelo/ggml-turbo.bin', '-l', 'es', '-f', '/tmp/audio 1.wav', '-nt', '-np']
  );
  // Injection characters stay literal inside a single arg
  assert.deepEqual(splitArgs('echo "$(whoami)"'), ['echo', '$(whoami)']);
});

test('cleanModelOutput removes accidental triple-quote wrapping', () => {
  assert.equal(cleanModelOutput('"""Hola mundo."""'), 'Hola mundo.');
  assert.equal(cleanModelOutput('Texto limpio.'), 'Texto limpio.');
});

test('AudioService passes --raw to pw-record so stdout is s16le PCM without .snd header', () => {
  const svc = new AudioService('/tmp');
  const argsDefault = svc.buildArgs({ kind: 'pipewire', bin: '/usr/bin/pw-record' }, '');
  assert.ok(argsDefault.includes('--raw'));
  assert.equal(argsDefault[argsDefault.length - 1], '-');
  const argsMic = svc.buildArgs({ kind: 'pipewire', bin: '/usr/bin/pw-record' }, 'bluez_input.00');
  assert.ok(argsMic.includes('--raw'));
  assert.deepEqual(argsMic.slice(0, 2), ['--target', 'bluez_input.00']);
});

test('stripAuHeaderAndSwapIfNeeded and pcmToWavBuffer convert accidental .snd big-endian PCM', () => {
  const au = Buffer.alloc(24 + 4);
  au.writeUInt32BE(0x2e736e64, 0); // ".snd"
  au.writeUInt32BE(24, 4);         // data offset
  au.writeUInt32BE(0xffffffff, 8); // unknown size
  au.writeUInt32BE(3, 12);         // 16-bit linear BE PCM
  au.writeUInt32BE(16000, 16);     // sample rate
  au.writeUInt32BE(1, 20);         // channels
  au.writeInt16BE(1234, 24);
  au.writeInt16BE(-5678, 26);

  const stripped = stripAuHeaderAndSwapIfNeeded(au);
  assert.equal(stripped.convertedAu, true);
  assert.equal(stripped.buf.length, 4);
  assert.equal(stripped.buf.readInt16LE(0), 1234);
  assert.equal(stripped.buf.readInt16LE(2), -5678);

  const wav = pcmToWavBuffer([au], 16000);
  assert.equal(wav.length, 44 + 4);
  assert.equal(wav.readInt16LE(44), 1234);
  assert.equal(wav.readInt16LE(46), -5678);
});

test('keymap.toPortalTrigger formats XDG GlobalShortcuts triggers', () => {
  assert.equal(keymap.toPortalTrigger(['ControlLeft', 'Space']), 'CTRL+space');
  assert.equal(keymap.toPortalTrigger(['ControlLeft', 'AltLeft', 'Space']), 'CTRL+ALT+space');
  assert.equal(keymap.toPortalTrigger(['F9']), 'F9');
});

test('analyzeAudioEnergy detects silence vs real speech', () => {
  const silenceWav = pcmToWavBuffer([Buffer.alloc(32000)], 16000);
  const s = analyzeAudioEnergy(silenceWav, 16000);
  assert.equal(s.isSilent, true);

  // Build 1s of quiet low-level speech-like signal (amplitude ~3000/32768)
  const pcm = Buffer.alloc(32000);
  for (let i = 0; i < 16000; i++) {
    pcm.writeInt16LE(Math.round(Math.sin(i / 20) * 3000), i * 2);
  }
  const speechWav = pcmToWavBuffer([pcm], 16000);
  const sp = analyzeAudioEnergy(speechWav, 16000);
  assert.equal(sp.isSilent, false);
  assert.ok(sp.peak > 0.08 && sp.activeRatio > 0.9);
});

test('parseVerboseWhisperResponse drops silent and looping segments', () => {
  const res = parseVerboseWhisperResponse(JSON.stringify({
    text: '¡Gracias por ver el video! Hola mundo',
    segments: [
      { text: '¡Gracias por ver el video!', no_speech_prob: 0.95, avg_logprob: -1.1, compression_ratio: 1.1 },
      { text: 'Hola mundo.', no_speech_prob: 0.08, avg_logprob: -0.2, compression_ratio: 1.0 },
      { text: 'la la la la la la la', no_speech_prob: 0.2, avg_logprob: -1.3, compression_ratio: 3.1 },
    ],
  }));
  assert.equal(res.text, 'Hola mundo.');
  assert.equal(res.droppedSegments, 2);

  // Plain-text fallback
  const plain = parseVerboseWhisperResponse('Texto directo');
  assert.equal(plain.text, 'Texto directo');
});

test('isWhisperHallucination filters silence boilerplate while keeping real speech', () => {
  assert.equal(nlp.isWhisperHallucination('¡Gracias por ver el video!'), true);
  assert.equal(nlp.isWhisperHallucination('Subtítulos realizados por la comunidad de Amara.org'), true);
  assert.equal(nlp.isWhisperHallucination('Gracias', { lowEnergy: true }), true);
  assert.equal(nlp.isWhisperHallucination('¡Gracias!', { noSpeechProb: 0.6 }), true);
  assert.equal(nlp.isWhisperHallucination('¡Gracias!', { lowEnergy: false, noSpeechProb: 0.05 }), false);
  assert.equal(nlp.isWhisperHallucination('GitHub, GitHub', { lowEnergy: true }), true);
  assert.equal(nlp.isWhisperHallucination('Mañana quedamos a las seis en la oficina.'), false);
});

function loadFreshConfigStore(xdgDir) {
  const prev = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = xdgDir;
  const modPath = require.resolve('../src/main/config-store');
  delete require.cache[modPath];
  const store = require('../src/main/config-store');
  return {
    store,
    restore: () => {
      delete require.cache[modPath];
      if (prev === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = prev;
    },
  };
}

test('config-store persists atomically, normalizes overlayPos, and reads UTF-8 BOM safely', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tinta-cfg-'));
  const { store, restore } = loadFreshConfigStore(tmpRoot);
  try {
    assert.equal(store.DATA_DIR, path.join(tmpRoot, 'tinta'));
    assert.equal(store.DATA_FILE, path.join(tmpRoot, 'tinta', 'tinta-data.json'));
    assert.equal(store.TMP_DIR, path.join(tmpRoot, 'tinta', 'tmp'));

    const initial = store.loadState();
    assert.equal(initial.version, 1);
    assert.equal(initial.cfg.wake, 'Tinta');
    assert.equal(initial.cfg.overlayPos, 'bottom-center');

    const saved = store.saveState({
      ...initial,
      cfg: { ...initial.cfg, groqKey: 'gsk_local_test', wake: 'Pluma', mode: 'email', overlayPos: 'top-right' },
      hist: [{ t: 100, raw: 'hola', out: 'Hola.', words: 1, secs: 1.0, mode: 'email' }],
      dict: [{ from: 'githab', to: 'GitHub', caseSensitive: false }],
      snips: [{ trigger: 'firma', text: 'Saludos' }],
    });
    assert.equal(saved.cfg.overlayPos, 'top-center');

    const reloaded = store.loadState();
    assert.equal(reloaded.cfg.groqKey, 'gsk_local_test');
    assert.equal(reloaded.cfg.wake, 'Pluma');
    assert.equal(reloaded.cfg.mode, 'email');
    assert.equal(reloaded.cfg.overlayPos, 'top-center');
    assert.equal(reloaded.hist.length, 1);
    assert.equal(reloaded.dict[0].to, 'GitHub');
    assert.equal(reloaded.snips[0].trigger, 'firma');

    // Verify UTF-8 BOM written by Windows editors/PowerShell does not wipe out saved settings.
    const rawWithBom = '\uFEFF' + JSON.stringify({ ...reloaded, cfg: { ...reloaded.cfg, groqKey: 'gsk_bom_ok' } });
    fs.writeFileSync(store.DATA_FILE, rawWithBom, 'utf8');
    const bomLoaded = store.loadState();
    assert.equal(bomLoaded.cfg.groqKey, 'gsk_bom_ok');
  } finally {
    restore();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('transcribeDetailed rejects clearly and main.js routes all busy failures to error phase', async () => {
  const wav = pcmToWavBuffer([Buffer.alloc(16000)], 16000);
  await assert.rejects(() => transcribeDetailed({ bytes: wav }, { engine: 'groq', groqKey: '' }, []), /clave/i);
  await assert.rejects(() => transcribeDetailed({ bytes: wav }, { engine: 'invalid' }, []), /desconocido/i);

  const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  const preloadSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'preload.js'), 'utf8');
  assert.match(mainSrc, /ipcMain\.handle\('dictation:webAudioWav',[\s\S]*?catch \(e\) \{\s*setErrorState\(/);
  assert.match(mainSrc, /ipcMain\.handle\('dictation:webAudioError',[\s\S]*?setErrorState\(/);
  assert.match(mainSrc, /function setErrorState[\s\S]*?phase = 'error';[\s\S]*?broadcastStatus\(/);
  assert.match(preloadSrc, /reportWebAudioError:\s*\(message\)\s*=>\s*ipcRenderer\.invoke\('dictation:webAudioError'/);
});

test('AudioService win32 path never invokes Linux CLI binaries or emits Linux recorder errors', async () => {
  const winMics = [{ id: 'Micrófono USB', label: 'Micrófono USB', backend: 'winmm' }];
  const svc = new AudioService(os.tmpdir(), () => {}, () => {}, {
    platform: 'win32',
    winListMics: async () => winMics,
  });
  const listed = await svc.listMicrophones();
  assert.deepEqual(listed, winMics);
  assert.equal(svc.resolveRecorder('auto'), null);
  assert.throws(
    () => svc.startRecording({}, true),
    (err) => /Windows/i.test(err.message) && !/pw-record|parecord|arecord/i.test(err.message)
  );
});

test('stt-service always injects Tinta, active wake word, and dictionary terms in Whisper prompt', async () => {
  const wav = pcmToWavBuffer([Buffer.alloc(3200)], 16000);
  const origFetch = global.fetch;
  let capturedPrompt = '';
  global.fetch = async (_url, opts) => {
    capturedPrompt = String(opts.body.get('prompt') || '');
    return new Response(JSON.stringify({ text: 'Oye Tinta, hazlo más formal.' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  try {
    await transcribeDetailed(
      { bytes: wav },
      { engine: 'groq', groqKey: 'gsk_test_prompt', lang: 'es', wake: 'Pluma' },
      [{ from: 'githab', to: 'GitHub' }, { from: 'tinta', to: 'tinta' }]
    );
    assert.match(capturedPrompt, /\bTinta\b/);
    assert.match(capturedPrompt, /\bPluma\b/);
    assert.match(capturedPrompt, /\bGitHub\b/);
    // Deduplicates case-insensitively so "Tinta" is not repeated twice
    assert.equal((capturedPrompt.match(/\btinta\b/gi) || []).length, 1);

    capturedPrompt = '';
    await transcribeDetailed(
      { bytes: wav },
      { engine: 'openai', openaiBaseUrl: 'https://example.test/v1', openaiKey: 'sk_test', lang: 'es' },
      [{ from: 'ene ocho ene', to: 'n8n' }]
    );
    assert.match(capturedPrompt, /\bTinta\b/);
    assert.match(capturedPrompt, /\bn8n\b/);
  } finally {
    global.fetch = origFetch;
  }
});
