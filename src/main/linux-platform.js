'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const cp = require('child_process');

function getElectronClipboard() {
  try {
    const el = require('electron');
    return el && el.clipboard ? el.clipboard : null;
  } catch {
    return null;
  }
}

function findBin(name) {
  const paths = (process.env.PATH || '').split(path.delimiter);
  for (const dir of paths) {
    if (!dir) continue;
    const full = path.join(dir, name);
    try {
      fs.accessSync(full, fs.constants.X_OK);
      return full;
    } catch {}
  }
  return null;
}

function findHelperBinary() {
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'tinta-helper') : null,
    process.resourcesPath ? path.join(process.resourcesPath, 'bin', 'tinta-helper') : null,
    path.join(__dirname, '..', '..', 'build', 'tinta-helper'),
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch {}
  }
  return null;
}

function execFileAsync(bin, args, opts = {}) {
  return new Promise((resolve) => {
    cp.execFile(
      bin,
      args || [],
      { timeout: opts.timeout || 5000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8', env: opts.env || process.env },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
          stdout: stdout || '',
          stderr: stderr || '',
        });
      }
    );
  });
}

function runInputBin(bin, args, stdinData, timeout = 4000, opts = {}) {
  const ignoreOutput = Boolean(opts.ignoreOutput);
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok, out = '', err = '') => {
      if (settled) return;
      settled = true;
      resolve({ ok, stdout: out, stderr: err });
    };
    let p;
    try {
      p = cp.spawn(bin, args || [], {
        stdio: ignoreOutput ? ['pipe', 'ignore', 'ignore'] : ['pipe', 'pipe', 'pipe'],
      });
    } catch (e) {
      return done(false, '', e.message);
    }
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try { p.kill('SIGKILL'); } catch {}
      done(false, stdout, 'timeout');
    }, timeout);
    if (!ignoreOutput) {
      p.stdout.on('data', d => { stdout += d.toString('utf8'); });
      p.stderr.on('data', d => { stderr += d.toString('utf8'); });
    }
    p.on('error', e => { clearTimeout(timer); done(false, stdout, e.message); });
    // Tools like wl-copy/xclip fork a background daemon to own the selection;
    // ignoring stdout/stderr and resolving on 'exit' avoids waiting for daemon pipes.
    p.on(ignoreOutput ? 'exit' : 'close', code => { clearTimeout(timer); done(code === 0, stdout, stderr); });
    if (stdinData !== undefined && stdinData !== null) {
      p.stdin.end(stdinData);
    } else {
      p.stdin.end();
    }
  });
}

const TERMINAL_RE = /(konsole|alacritty|kitty|wezterm|foot|ghostty|gnome-terminal|tilix|xterm|urxvt|terminator|st-256color|warp|hyper|tabby|ptyxis|rio|sakura|xfce4-terminal|mate-terminal|kgx)/i;

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

class LinuxPlatform {
  constructor(onLog) {
    this.onLog = onLog || (() => {});
    this.helperPath = findHelperBinary();
    this.uinputProc = null;
    this.uinputReady = false;
    this.uinputWaiters = [];
    this.uinputBuf = '';
    this.caps = null;
    this._clipRestoreTimer = null;
    this._clipRestoreGen = 0;
  }

  getSessionInfo() {
    const type = (process.env.XDG_SESSION_TYPE || (process.env.WAYLAND_DISPLAY ? 'wayland' : process.env.DISPLAY ? 'x11' : 'unknown')).toLowerCase();
    const desktop = process.env.XDG_CURRENT_DESKTOP || process.env.DESKTOP_SESSION || 'Desconocido';
    return {
      type,
      isWayland: type === 'wayland' || Boolean(process.env.WAYLAND_DISPLAY),
      isX11: type === 'x11' || (!process.env.WAYLAND_DISPLAY && Boolean(process.env.DISPLAY)),
      desktop,
      waylandDisplay: process.env.WAYLAND_DISPLAY || '',
      display: process.env.DISPLAY || '',
    };
  }

  async probe() {
    const session = this.getSessionInfo();
    this.helperPath = findHelperBinary();
    let helperProbe = { uinput_exists: false, uinput_rw: false, evdev_ok: false, keyboards: [], readable_events: 0, total_events: 0 };
    if (this.helperPath) {
      const r = await execFileAsync(this.helperPath, ['probe'], { timeout: 4000 });
      if (r.ok) {
        try { helperProbe = JSON.parse(r.stdout.trim()); } catch {}
      }
    }

    const bins = {
      pwRecord: findBin('pw-record'),
      parecord: findBin('parecord'),
      arecord: findBin('arecord'),
      pactl: findBin('pactl'),
      wlCopy: findBin('wl-copy'),
      wlPaste: findBin('wl-paste'),
      xclip: findBin('xclip'),
      xsel: findBin('xsel'),
      wtype: findBin('wtype'),
      ydotool: findBin('ydotool'),
      dotool: findBin('dotool'),
      xdotool: findBin('xdotool'),
      hyprctl: findBin('hyprctl'),
      swaymsg: findBin('swaymsg'),
      gdbus: findBin('gdbus'),
      python3: findBin('python3'),
      notifySend: findBin('notify-send'),
    };

    let portalGlobalShortcuts = false;
    if (bins.gdbus) {
      const p = await execFileAsync(bins.gdbus, [
        'introspect', '--session',
        '--dest', 'org.freedesktop.portal.Desktop',
        '--object-path', '/org/freedesktop/portal/desktop',
      ], { timeout: 2500 });
      if (p.ok && p.stdout.includes('org.freedesktop.portal.GlobalShortcuts')) {
        portalGlobalShortcuts = true;
      }
    }

    const clipboardTool = session.isWayland && bins.wlCopy && bins.wlPaste
      ? 'wl-clipboard'
      : bins.xclip ? 'xclip'
        : bins.xsel ? 'xsel'
          : 'electron';

    const injector = (this.helperPath && helperProbe.uinput_rw) ? 'uinput'
      : (session.isWayland && bins.wtype) ? 'wtype'
        : bins.dotool ? 'dotool'
          : bins.ydotool ? 'ydotool'
            : (session.isX11 && bins.xdotool) ? 'xdotool'
              : 'none';

    const audioBackend = bins.pwRecord ? 'pipewire'
      : bins.parecord ? 'pulse'
        : bins.arecord ? 'alsa'
          : 'webaudio';

    const hasWaylandPortal = Boolean(portalGlobalShortcuts && bins.python3);
    this.caps = {
      session,
      helperPath: this.helperPath,
      uinputExists: helperProbe.uinput_exists,
      uinputOk: helperProbe.uinput_rw,
      uinputErrno: helperProbe.uinput_errno || 0,
      evdevOk: helperProbe.evdev_ok,
      keyboards: helperProbe.keyboards || [],
      totalEvents: helperProbe.total_events || 0,
      readableEvents: helperProbe.readable_events || 0,
      portalGlobalShortcuts,
      portalPythonOk: hasWaylandPortal,
      clipboardTool,
      injector,
      audioBackend,
      bins,
    };
    return this.caps;
  }

  getUdevHelpCommand() {
    return [
      '# 1) Añadir tu usuario al grupo input (para hold-to-talk evdev)',
      'sudo usermod -aG input $USER',
      '# 2) Permitir acceso a /dev/uinput (para pegado automático en Wayland/X11)',
      'echo \'KERNEL=="uinput", GROUP="input", MODE="0660", TAG+="uaccess"\' | sudo tee /etc/udev/rules.d/80-tinta-input.rules',
      'sudo udevadm control --reload-rules && sudo udevadm trigger /dev/uinput',
      '# Luego cierra sesión y vuelve a entrar.',
    ].join('\n');
  }

  ensureUinputDaemon() {
    if (this.uinputProc && this.uinputReady) return Promise.resolve(true);
    if (!this.helperPath) return Promise.resolve(false);
    if (this.uinputProc) {
      return new Promise(resolve => {
        const t = setTimeout(() => resolve(this.uinputReady), 1200);
        this.uinputWaiters.push(() => { clearTimeout(t); resolve(this.uinputReady); });
      });
    }

    return new Promise((resolve) => {
      let resolved = false;
      const finish = (ok) => {
        if (!resolved) { resolved = true; resolve(ok); }
        while (this.uinputWaiters.length) {
          const fn = this.uinputWaiters.shift();
          try { fn(); } catch {}
        }
      };

      try {
        const p = cp.spawn(this.helperPath, ['uinput-daemon'], { stdio: ['pipe', 'pipe', 'pipe'] });
        this.uinputProc = p;
        this.uinputReady = false;
        this.uinputBuf = '';

        const bootTimer = setTimeout(() => finish(false), 1800);

        p.stdout.on('data', chunk => {
          this.uinputBuf += chunk.toString('utf8');
          let idx;
          while ((idx = this.uinputBuf.indexOf('\n')) >= 0) {
            const line = this.uinputBuf.slice(0, idx).trim();
            this.uinputBuf = this.uinputBuf.slice(idx + 1);
            if (!line) continue;
            let msg = null;
            try { msg = JSON.parse(line); } catch {}
            if (msg && msg.ev === 'ready') {
              clearTimeout(bootTimer);
              this.uinputReady = true;
              this.onLog('uinput virtual keyboard listo');
              finish(true);
            } else if (msg && msg.ev === 'ok' && this._pendingUinput) {
              const fn = this._pendingUinput; this._pendingUinput = null; fn({ ok: true });
            } else if (msg && msg.ev === 'err') {
              this.onLog('uinput error: ' + (msg.msg || 'unknown'));
              if (this._pendingUinput) {
                const fn = this._pendingUinput; this._pendingUinput = null; fn({ ok: false, msg: msg.msg });
              } else if (!this.uinputReady) {
                clearTimeout(bootTimer);
                finish(false);
              }
            }
          }
        });

        p.stderr.on('data', d => this.onLog('uinput stderr: ' + d.toString('utf8').trim()));
        p.on('exit', () => {
          clearTimeout(bootTimer);
          this.uinputProc = null;
          this.uinputReady = false;
          if (this._pendingUinput) {
            const fn = this._pendingUinput; this._pendingUinput = null; fn({ ok: false, msg: 'exited' });
          }
          finish(false);
        });
        p.on('error', e => {
          clearTimeout(bootTimer);
          this.onLog('uinput spawn error: ' + e.message);
          this.uinputProc = null;
          this.uinputReady = false;
          finish(false);
        });
      } catch (e) {
        this.onLog('uinput failed: ' + e.message);
        finish(false);
      }
    });
  }

  async sendUinput(cmd) {
    const ready = await this.ensureUinputDaemon();
    if (!ready || !this.uinputProc || !this.uinputProc.stdin.writable) return false;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this._pendingUinput = null;
        resolve(false);
      }, 1500);
      this._pendingUinput = (res) => {
        clearTimeout(timer);
        resolve(Boolean(res && res.ok));
      };
      try {
        this.uinputProc.stdin.write(cmd + '\n');
      } catch {
        clearTimeout(timer);
        this._pendingUinput = null;
        resolve(false);
      }
    });
  }

  async readClipboard() {
    const caps = this.caps || await this.probe();
    if (caps.clipboardTool === 'wl-clipboard') {
      const r = await execFileAsync(caps.bins.wlPaste, ['--no-newline'], { timeout: 1500 });
      if (r.ok) return r.stdout;
    } else if (caps.clipboardTool === 'xclip') {
      const r = await execFileAsync(caps.bins.xclip, ['-o', '-selection', 'clipboard'], { timeout: 1500 });
      if (r.ok) return r.stdout;
    } else if (caps.clipboardTool === 'xsel') {
      const r = await execFileAsync(caps.bins.xsel, ['-ob'], { timeout: 1500 });
      if (r.ok) return r.stdout;
    }
    const cb = getElectronClipboard();
    try { return cb ? cb.readText() : ''; } catch { return ''; }
  }

  _cancelPendingClipboardRestore() {
    this._clipRestoreGen++;
    if (this._clipRestoreTimer) {
      clearTimeout(this._clipRestoreTimer);
      this._clipRestoreTimer = null;
    }
  }

  async writeClipboard(text, opts = {}) {
    if (!opts.internalRestore) this._cancelPendingClipboardRestore();
    const value = String(text ?? '');
    const caps = this.caps || await this.probe();
    const cb = getElectronClipboard();
    if (caps.clipboardTool === 'wl-clipboard') {
      const args = value === '' ? ['--clear'] : ['--type', 'text/plain;charset=utf-8'];
      const r = await runInputBin(caps.bins.wlCopy, args, value === '' ? null : value, 1500, { ignoreOutput: true });
      if (r.ok) return true;
    } else if (caps.clipboardTool === 'xclip') {
      const r = await runInputBin(caps.bins.xclip, ['-selection', 'clipboard'], value, 1500, { ignoreOutput: true });
      if (r.ok) return true;
    } else if (caps.clipboardTool === 'xsel') {
      const r = await runInputBin(caps.bins.xsel, ['-ib'], value, 1500, { ignoreOutput: true });
      if (r.ok) return true;
    }
    try {
      if (cb) { cb.writeText(value); return true; }
      return false;
    } catch {
      return false;
    }
  }

  async getActiveWindowClass() {
    const caps = this.caps || await this.probe();
    if (caps.bins.hyprctl && process.env.HYPRLAND_INSTANCE_SIGNATURE) {
      const r = await execFileAsync(caps.bins.hyprctl, ['activewindow', '-j'], { timeout: 800 });
      if (r.ok) {
        try { const j = JSON.parse(r.stdout); return String(j.class || j.initialClass || ''); } catch {}
      }
    }
    if (caps.bins.swaymsg && process.env.SWAYSOCK) {
      const r = await execFileAsync(caps.bins.swaymsg, ['-t', 'get_tree'], { timeout: 1000 });
      if (r.ok) {
        try {
          const findFocused = (n) => {
            if (n.focused) return n.app_id || (n.window_properties && n.window_properties.class) || '';
            for (const c of [...(n.nodes || []), ...(n.floating_nodes || [])]) {
              const f = findFocused(c);
              if (f) return f;
            }
            return '';
          };
          return String(findFocused(JSON.parse(r.stdout)) || '');
        } catch {}
      }
    }
    if (caps.session.isX11 && caps.bins.xdotool) {
      const r = await execFileAsync(caps.bins.xdotool, ['getactivewindow', 'getwindowclassname'], { timeout: 800 });
      if (r.ok) return r.stdout.trim();
    }
    return '';
  }

  async resolvePasteShortcut(pref) {
    if (pref && pref !== 'auto') return pref;
    const cls = await this.getActiveWindowClass();
    if (cls && TERMINAL_RE.test(cls)) return 'ctrl+shift+v';
    return 'ctrl+v';
  }

  async sendKeySpec(spec) {
    const caps = this.caps || await this.probe();
    const umap = {
      'ctrl+v': 'PASTE_CTRL_V',
      'ctrl+shift+v': 'PASTE_CTRL_SHIFT_V',
      'shift+insert': 'PASTE_SHIFT_INSERT',
      'ctrl+c': 'COPY_CTRL_C',
      'enter': 'ENTER',
      'escape': 'ESCAPE',
      'backspace': 'BACKSPACE',
    };

    if (caps.uinputOk && this.helperPath && umap[spec]) {
      if (await this.sendUinput(umap[spec])) return { ok: true, method: 'uinput' };
      const one = await execFileAsync(this.helperPath, ['key', spec], { timeout: 3000 });
      if (one.ok) return { ok: true, method: 'uinput-oneshot' };
    }

    if (caps.session.isWayland && caps.bins.wtype) {
      let args = [];
      if (spec === 'ctrl+v') args = ['-M', 'ctrl', '-k', 'v', '-m', 'ctrl'];
      else if (spec === 'ctrl+shift+v') args = ['-M', 'ctrl', '-M', 'shift', '-k', 'v', '-m', 'shift', '-m', 'ctrl'];
      else if (spec === 'shift+insert') args = ['-M', 'shift', '-k', 'Insert', '-m', 'shift'];
      else if (spec === 'ctrl+c') args = ['-M', 'ctrl', '-k', 'c', '-m', 'ctrl'];
      else if (spec === 'enter') args = ['-k', 'Return'];
      if (args.length) {
        const r = await execFileAsync(caps.bins.wtype, args, { timeout: 2000 });
        if (r.ok) return { ok: true, method: 'wtype' };
      }
    }

    if (caps.bins.dotool) {
      const dmap = {
        'ctrl+v': 'key ctrl+v\n',
        'ctrl+shift+v': 'key ctrl+shift+v\n',
        'shift+insert': 'key shift+insert\n',
        'ctrl+c': 'key ctrl+c\n',
        'enter': 'key enter\n',
      };
      if (dmap[spec]) {
        const r = await runInputBin(caps.bins.dotool, [], dmap[spec], 2000);
        if (r.ok) return { ok: true, method: 'dotool' };
      }
    }

    if (caps.bins.ydotool) {
      // ydotool v1 Linux keycodes
      const ymap = {
        'ctrl+v': ['key', '29:1', '47:1', '47:0', '29:0'],
        'ctrl+shift+v': ['key', '29:1', '42:1', '47:1', '47:0', '42:0', '29:0'],
        'shift+insert': ['key', '42:1', '110:1', '110:0', '42:0'],
        'ctrl+c': ['key', '29:1', '46:1', '46:0', '29:0'],
        'enter': ['key', '28:1', '28:0'],
      };
      if (ymap[spec]) {
        const r = await execFileAsync(caps.bins.ydotool, ymap[spec], { timeout: 2000 });
        if (r.ok) return { ok: true, method: 'ydotool' };
      }
    }

    if (caps.session.isX11 && caps.bins.xdotool) {
      const xmap = {
        'ctrl+v': ['key', '--clearmodifiers', 'ctrl+v'],
        'ctrl+shift+v': ['key', '--clearmodifiers', 'ctrl+shift+v'],
        'shift+insert': ['key', '--clearmodifiers', 'shift+Insert'],
        'ctrl+c': ['key', '--clearmodifiers', 'ctrl+c'],
        'enter': ['key', '--clearmodifiers', 'Return'],
      };
      if (xmap[spec]) {
        const r = await execFileAsync(caps.bins.xdotool, xmap[spec], { timeout: 2000 });
        if (r.ok) return { ok: true, method: 'xdotool' };
      }
    }

    return { ok: false, method: 'none' };
  }

  async pasteText(text, opts = {}) {
    const restore = opts.restoreClipboard !== false;
    const prev = restore ? await this.readClipboard().catch(() => null) : null;
    const copied = await this.writeClipboard(text);
    if (!copied) return { ok: false, clipboardOnly: false, method: 'none', error: 'No se pudo escribir en el portapapeles' };

    await sleep(50);
    const restoreGen = this._clipRestoreGen;
    const spec = await this.resolvePasteShortcut(opts.pasteShortcut || 'auto');
    const injected = await this.sendKeySpec(spec);

    if (injected.ok && opts.pressEnter) {
      await sleep(70);
      await this.sendKeySpec('enter');
    }

    if (injected.ok && restore && prev !== null && prev !== text && restoreGen === this._clipRestoreGen) {
      // Wait for target app to consume the clipboard before restoring
      this._clipRestoreTimer = setTimeout(() => {
        this._clipRestoreTimer = null;
        if (restoreGen !== this._clipRestoreGen) return;
        this.writeClipboard(prev, { internalRestore: true }).catch(() => {});
      }, 420);
    }

    return {
      ok: injected.ok,
      clipboardOnly: !injected.ok,
      method: injected.method,
      shortcut: spec,
    };
  }

  async grabSelection() {
    const prev = await this.readClipboard().catch(() => '');
    await this.writeClipboard('');
    await sleep(40);
    const res = await this.sendKeySpec('ctrl+c');
    if (!res.ok) {
      if (prev) await this.writeClipboard(prev).catch(() => {});
      return '';
    }
    await sleep(180);
    const sel = (await this.readClipboard().catch(() => '')).trim();
    if (prev) await this.writeClipboard(prev).catch(() => {});
    return sel;
  }

  getAutostartPath() {
    const configDir = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
    return path.join(configDir, 'autostart', 'tinta.desktop');
  }

  getAutostartStatus() {
    const desktopPath = this.getAutostartPath();
    return { enabled: fs.existsSync(desktopPath), value: desktopPath };
  }

  setAutostart(enabled) {
    const desktopPath = this.getAutostartPath();
    if (!enabled) {
      try { fs.rmSync(desktopPath, { force: true }); } catch {}
      return true;
    }
    const execTarget = process.env.APPIMAGE || process.execPath;
    const quoted = execTarget.includes(' ') ? `"${execTarget}"` : execTarget;
    const content = [
      '[Desktop Entry]',
      'Type=Application',
      'Name=Tinta',
      'Comment=Del habla al papel, en castellano',
      `Exec=${quoted} --hidden`,
      'Icon=tinta',
      'Terminal=false',
      'Categories=Utility;',
      'X-GNOME-Autostart-enabled=true',
      '',
    ].join('\n');
    fs.mkdirSync(path.dirname(desktopPath), { recursive: true });
    fs.writeFileSync(desktopPath, content, 'utf8');
    return true;
  }

  dispose() {
    this._cancelPendingClipboardRestore();
    if (this._pendingUinput) {
      const fn = this._pendingUinput;
      this._pendingUinput = null;
      try { fn({ ok: false, msg: 'disposed' }); } catch {}
    }
    while (this.uinputWaiters.length) {
      const fn = this.uinputWaiters.shift();
      try { fn(); } catch {}
    }
    if (this.uinputProc) {
      try { this.uinputProc.stdin.write('QUIT\n'); } catch {}
      try { this.uinputProc.kill('SIGTERM'); } catch {}
      this.uinputProc = null;
      this.uinputReady = false;
    }
  }
}

module.exports = { LinuxPlatform, findBin, findHelperBinary, execFileAsync };
