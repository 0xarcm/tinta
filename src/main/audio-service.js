'use strict';

const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { execFileAsync, findBin } = require('./linux-platform');

function buildWavHeader(dataBytes, sampleRate = 16000, channels = 1, bitsPerSample = 16) {
  const buf = Buffer.alloc(44);
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);
  return buf;
}

function stripAuHeaderAndSwapIfNeeded(pcm) {
  // Defensive guard: older pw-record invocations without --raw emitted a
  // Sun/NeXT ".snd" container with big-endian s16be PCM.
  if (pcm.length >= 24 && pcm.readUInt32BE(0) === 0x2e736e64) {
    const dataOffset = pcm.readUInt32BE(4);
    const encoding = pcm.readUInt32BE(12);
    if (dataOffset >= 24 && dataOffset < pcm.length) {
      const payload = Buffer.from(pcm.subarray(dataOffset));
      const alignedLen = payload.length - (payload.length % 2);
      const out = payload.subarray(0, alignedLen);
      if (encoding === 3) {
        // 16-bit linear big-endian PCM -> little-endian
        out.swap16();
      }
      return { buf: out, convertedAu: true };
    }
  }
  return { buf: pcm, convertedAu: false };
}

function pcmToWavBuffer(chunks, sampleRate = 16000) {
  const raw = Buffer.concat(chunks);
  const { buf: pcm } = stripAuHeaderAndSwapIfNeeded(raw);
  // Ensure even byte length for s16le
  const aligned = pcm.length % 2 === 0 ? pcm : pcm.subarray(0, pcm.length - 1);
  const header = buildWavHeader(aligned.length, sampleRate, 1, 16);
  return Buffer.concat([header, aligned]);
}

function computePeakAndRms(buf) {
  const samples = Math.floor(buf.length / 2);
  if (samples === 0) return 0;
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < samples; i++) {
    const v = Math.abs(buf.readInt16LE(i * 2)) / 32768;
    if (v > peak) peak = v;
    sumSq += v * v;
  }
  const rms = Math.sqrt(sumSq / samples);
  // Perceptually responsive audio level in [0..1]
  return Math.min(1, Math.sqrt(Math.max(peak * 0.7, rms * 1.8)) * 1.35);
}

function analyzeAudioEnergy(wavBuf, sampleRate = 16000) {
  if (!wavBuf || wavBuf.length <= 44) {
    return { peak: 0, rms: 0, activeRatio: 0, secs: 0, isSilent: true };
  }
  const pcm = wavBuf.subarray(44);
  const totalSamples = Math.floor(pcm.length / 2);
  if (totalSamples === 0) {
    return { peak: 0, rms: 0, activeRatio: 0, secs: 0, isSilent: true };
  }

  const frameSamples = Math.max(160, Math.round(sampleRate * 0.02)); // 20 ms frames
  let sumSq = 0;
  let peak = 0;
  let activeFrames = 0;
  let totalFrames = 0;

  for (let start = 0; start < totalSamples; start += frameSamples) {
    const end = Math.min(totalSamples, start + frameSamples);
    let fSumSq = 0;
    for (let i = start; i < end; i++) {
      const v = Math.abs(pcm.readInt16LE(i * 2)) / 32768;
      if (v > peak) peak = v;
      fSumSq += v * v;
    }
    sumSq += fSumSq;
    const fRms = Math.sqrt(fSumSq / (end - start));
    if (fRms >= 0.0055) activeFrames++;
    totalFrames++;
  }

  const rms = Math.sqrt(sumSq / totalSamples);
  const activeRatio = totalFrames ? activeFrames / totalFrames : 0;
  const secs = totalSamples / sampleRate;
  const isSilent = (peak < 0.012 && rms < 0.0025) || (activeRatio < 0.02 && peak < 0.028);
  return { peak, rms, activeRatio, secs, isSilent };
}

class AudioService {
  constructor(tmpDir, onLevel, onLog, opts = {}) {
    this.tmpDir = tmpDir;
    this.onLevel = onLevel || (() => {});
    this.onLog = onLog || (() => {});
    this.platform = opts.platform || process.platform;
    this.winListMics = typeof opts.winListMics === 'function' ? opts.winListMics : null;
    this.proc = null;
    this.chunks = [];
    this.lastEmit = 0;
    this.meterCarry = null;
    this.testing = false;
  }

  async listMicrophones() {
    if (this.platform === 'win32') {
      return this.winListMics ? this.winListMics() : [];
    }
    const pactl = findBin('pactl');
    if (pactl) {
      const r = await execFileAsync(pactl, ['list', 'sources'], { timeout: 2500 });
      if (r.ok) {
        const mics = [];
        const blocks = r.stdout.split(/^Source #\d+/m);
        for (const blk of blocks) {
          const nameM = /^\s*Name:\s*(.+)$/m.exec(blk);
          const descM = /^\s*Description:\s*(.+)$/m.exec(blk);
          if (!nameM) continue;
          const id = nameM[1].trim();
          // Skip monitor sources (desktop loopback outputs)
          if (id.endsWith('.monitor')) continue;
          mics.push({
            id,
            label: descM ? descM[1].trim() : id,
            isMonitor: false,
          });
        }
        return mics;
      }
    }

    const arecord = findBin('arecord');
    if (arecord) {
      const r = await execFileAsync(arecord, ['-l'], { timeout: 2000 });
      if (r.ok) {
        const mics = [];
        const re = /^card (\d+): [^\[]+\[([^\]]+)\], device (\d+): [^\[]+\[([^\]]+)\]/gm;
        let m;
        while ((m = re.exec(r.stdout)) !== null) {
          mics.push({
            id: `plughw:${m[1]},${m[3]}`,
            label: `${m[2].trim()} · ${m[4].trim()}`,
          });
        }
        return mics;
      }
    }
    return [];
  }

  resolveRecorder(pref) {
    if (this.platform === 'win32') return null;
    const pw = findBin('pw-record');
    const pa = findBin('parecord');
    const al = findBin('arecord');
    if (pref === 'pipewire' && pw) return { kind: 'pipewire', bin: pw };
    if (pref === 'pulse' && pa) return { kind: 'pulse', bin: pa };
    if (pref === 'alsa' && al) return { kind: 'alsa', bin: al };
    if (pw) return { kind: 'pipewire', bin: pw };
    if (pa) return { kind: 'pulse', bin: pa };
    if (al) return { kind: 'alsa', bin: al };
    return null;
  }

  buildArgs(recorder, micId) {
    if (recorder.kind === 'pipewire') {
      // --raw is mandatory: without it pw-record emits an .au (big-endian .snd) container to stdout.
      const args = ['--raw', '--format', 's16', '--rate', '16000', '--channels', '1', '-'];
      if (micId) args.unshift('--target', micId);
      return args;
    }
    if (recorder.kind === 'pulse') {
      const args = ['--raw', '--format=s16le', '--rate=16000', '--channels=1'];
      if (micId) args.push('--device', micId);
      return args;
    }
    // alsa
    const args = ['-q', '-f', 'S16_LE', '-r', '16000', '-c', '1', '-t', 'raw'];
    if (micId && micId.startsWith('plughw:')) args.unshift('-D', micId);
    args.push('-');
    return args;
  }

  startRecording(cfg = {}, isTest = false) {
    if (this.proc) this.cancel();
    if (this.platform === 'win32') {
      throw new Error('En Windows la captura y prueba de micrófono se gestiona con WebAudio.');
    }
    const rec = this.resolveRecorder(cfg.audioBackend || 'auto');
    if (!rec) {
      throw new Error('No se encontró pw-record, parecord ni arecord. Cambia a WebAudio en Ajustes.');
    }

    const args = this.buildArgs(rec, cfg.mic || '');
    this.chunks = [];
    this.meterCarry = null;
    this.testing = isTest;
    this.lastEmit = 0;

    let p;
    try {
      p = cp.spawn(rec.bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      throw new Error(`No se pudo iniciar ${rec.kind}: ${e.message}`);
    }

    this.proc = p;
    this.startTime = Date.now();
    this.recKind = rec.kind;

    p.stdout.on('data', (chunk) => {
      if (!this.testing) this.chunks.push(chunk);
      let sampleBuf = chunk;
      if (this.meterCarry && this.meterCarry.length) {
        sampleBuf = Buffer.concat([this.meterCarry, chunk]);
        this.meterCarry = null;
      }
      if (sampleBuf.length % 2 === 1) {
        this.meterCarry = sampleBuf.subarray(sampleBuf.length - 1);
        sampleBuf = sampleBuf.subarray(0, sampleBuf.length - 1);
      }
      const now = Date.now();
      if (now - this.lastEmit >= 33 && sampleBuf.length >= 2) {
        this.lastEmit = now;
        const lv = computePeakAndRms(sampleBuf);
        this.onLevel(lv);
      }
    });

    p.stderr.on('data', d => {
      const msg = d.toString('utf8').trim();
      if (msg) this.onLog(`audio (${rec.kind}): ${msg.slice(0, 180)}`);
    });

    p.on('error', e => {
      this.onLog(`audio spawn error: ${e.message}`);
      if (this.proc === p) this.proc = null;
    });

    p.on('exit', () => {
      if (this.proc === p && this.testing) {
        this.proc = null;
        this.testing = false;
      }
    });

    this.onLog(`grabando con ${rec.kind}${cfg.mic ? ' (' + cfg.mic + ')' : ' (predeterminado)'}`);
    return { backend: rec.kind };
  }

  async stopRecording() {
    const p = this.proc;
    this.proc = null;
    if (!p) return null;
    const chunks = this.chunks;
    this.chunks = [];
    this.meterCarry = null;
    const wasTest = this.testing;
    this.testing = false;

    await new Promise((resolve) => {
      let done = false;
      const fin = () => { if (!done) { done = true; resolve(); } };
      const timer = setTimeout(() => {
        try { p.kill('SIGKILL'); } catch {}
        fin();
      }, 900);
      p.once('close', () => { clearTimeout(timer); fin(); });
      try { p.kill('SIGTERM'); } catch { clearTimeout(timer); fin(); }
    });

    this.onLevel(0);
    if (wasTest) return null;

    const wavBuf = pcmToWavBuffer(chunks, 16000);
    const secs = Math.max(0, (wavBuf.length - 44) / 32000);
    fs.mkdirSync(this.tmpDir, { recursive: true, mode: 0o700 });
    const outPath = path.join(this.tmpDir, 'last-rec.wav');
    fs.writeFileSync(outPath, wavBuf, { mode: 0o600 });
    return { path: outPath, bytes: wavBuf, secs };
  }

  cancel() {
    const p = this.proc;
    this.proc = null;
    this.chunks = [];
    this.meterCarry = null;
    this.testing = false;
    if (p) {
      try { p.kill('SIGTERM'); } catch {}
      const killer = setTimeout(() => {
        try { p.kill('SIGKILL'); } catch {}
      }, 500);
      if (typeof killer.unref === 'function') killer.unref();
      p.once('close', () => clearTimeout(killer));
    }
    this.onLevel(0);
  }
}

module.exports = {
  AudioService,
  buildWavHeader,
  pcmToWavBuffer,
  stripAuHeaderAndSwapIfNeeded,
  computePeakAndRms,
  analyzeAudioEnergy,
};
