'use strict';

const path = require('path');
const cp = require('child_process');
const { globalShortcut } = require('electron');
const keymap = require('../shared/keymap');

const PORTAL_SCRIPT = path.join(__dirname, 'portal-shortcuts.py');

class HotkeyService {
  constructor(platform, handlers, onLog) {
    this.platform = platform;
    this.handlers = handlers || {};
    this.onLog = onLog || (() => {});
    this.activeBackend = 'none';
    this.statusText = 'Inactivo';
    this.needsInputOrKey = false;
    this.boundTrigger = '';
    this.evdevProc = null;
    this.portalProc = null;
    this.registeredAccel = null;
    this.portalDownTs = 0;
    this.portalLastTap = 0;
    this.portalLocked = false;
    this.portalStopNext = false;
  }

  stop() {
    if (this.evdevProc) {
      const p = this.evdevProc;
      this.evdevProc = null;
      try { p.kill('SIGTERM'); } catch {}
    }
    if (this.portalProc) {
      const p = this.portalProc;
      this.portalProc = null;
      try {
        if (p.stdin && p.stdin.writable) p.stdin.write('QUIT\n');
      } catch {}
      try { p.kill('SIGTERM'); } catch {}
    }
    this.portalLocked = false;
    this.portalStopNext = false;
    this.portalDownTs = 0;
    this.portalLastTap = 0;
    if (this.registeredAccel) {
      try { globalShortcut.unregister(this.registeredAccel); } catch {}
      this.registeredAccel = null;
    }
    this.activeBackend = 'none';
    this.statusText = 'Inactivo';
    this.needsInputOrKey = false;
    this.boundTrigger = '';
  }

  async start(cfg) {
    this.stop();
    const caps = this.platform.caps || await this.platform.probe();
    const pref = cfg.hotkeyMode || 'auto';
    const codes = Array.isArray(cfg.holdKeys) && cfg.holdKeys.length ? cfg.holdKeys : ['ControlLeft', 'AltLeft'];
    const handsFree = cfg.hands !== false;
    const hasNonModifier = codes.some((c) => !keymap.isModifierCode(c));

    if (pref === 'evdev' || (pref === 'auto' && caps.evdevOk && caps.helperPath)) {
      const ok = await this._startEvdev(codes, handsFree);
      if (ok) return this.getStatus();
      if (pref === 'evdev') {
        this.statusText = 'Sin permiso de lectura en /dev/input (grupo input)';
        this.needsInputOrKey = true;
        return this.getStatus();
      }
    }

    // XDG GlobalShortcuts portal and Electron globalShortcut cannot reliably
    // bind modifier-only combinations (like Ctrl+Alt) on KDE/GNOME Wayland.
    if (!hasNonModifier && pref !== 'evdev') {
      this.activeBackend = 'none';
      this.needsInputOrKey = true;
      this.statusText = `${keymap.formatCombo(codes)} requiere evdev (grupo input) o una tecla extra (ej. Ctrl + Espacio)`;
      this.onLog(`atajo ${keymap.formatCombo(codes)} sin tecla principal y evdev no disponible`);
      return this.getStatus();
    }

    if (pref === 'portal' || (pref === 'auto' && caps.portalGlobalShortcuts && caps.bins.python3)) {
      const ok = await this._startPortal(codes, handsFree);
      if (ok) return this.getStatus();
      if (pref === 'portal') {
        this.statusText = 'Portal GlobalShortcuts no pudo registrar el atajo';
        return this.getStatus();
      }
    }

    // Fallback: Electron globalShortcut (tap to toggle)
    const ok = this._startElectron(codes);
    if (!ok && pref === 'auto') {
      this.statusText = 'No se pudo registrar el atajo global; usa el botón o elige otra tecla';
    }
    return this.getStatus();
  }

  getStatus() {
    return {
      backend: this.activeBackend,
      status: this.statusText,
      accelerator: this.registeredAccel,
      boundTrigger: this.boundTrigger,
      needsInputOrKey: this.needsInputOrKey,
    };
  }

  _startEvdev(codes, handsFree) {
    const helper = this.platform.helperPath;
    if (!helper) return Promise.resolve(false);
    const evCodes = keymap.toEvdevList(codes);
    if (!evCodes.length) {
      this.onLog('evdev: sin códigos de tecla válidos');
      return Promise.resolve(false);
    }

    return new Promise((resolve) => {
      let settled = false;
      const done = (ok) => { if (!settled) { settled = true; resolve(ok); } };
      let buf = '';

      const p = cp.spawn(helper, [
        'watch',
        '--keys', evCodes.join(','),
        '--hands-free', handsFree ? '1' : '0',
      ], { stdio: ['ignore', 'pipe', 'pipe'] });
      this.evdevProc = p;

      const timer = setTimeout(() => {
        if (!settled) {
          this.onLog('evdev: timeout esperando inicio');
          done(false);
        }
      }, 2000);

      p.stdout.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          let msg;
          try { msg = JSON.parse(line); } catch { continue; }
          if (msg.ev === 'ready') {
            clearTimeout(timer);
            this.activeBackend = 'evdev';
            this.needsInputOrKey = false;
            this.boundTrigger = keymap.formatCombo(codes);
            this.statusText = `Hold-to-talk activo (${msg.devices} teclado${msg.devices === 1 ? '' : 's'})`;
            this.onLog(`evdev activo en ${msg.devices} teclados para ${keymap.formatCombo(codes)}`);
            done(true);
          } else if (msg.ev === 'err') {
            clearTimeout(timer);
            this.onLog('evdev error: ' + (msg.msg || 'unknown'));
            done(false);
          } else if (msg.ev === 'down') {
            this.handlers.onDown?.({ source: 'evdev', locked: false });
          } else if (msg.ev === 'up') {
            this.handlers.onUp?.({ source: 'evdev', heldMs: msg.held_ms || 0, tap: Boolean(msg.tap) });
          } else if (msg.ev === 'locked') {
            this.handlers.onLocked?.({ source: 'evdev' });
          } else if (msg.ev === 'unlock_stop') {
            this.handlers.onUnlockStop?.({ source: 'evdev' });
          } else if (msg.ev === 'cancel') {
            this.handlers.onCancel?.({ source: 'evdev' });
          } else if (msg.ev === 'warn') {
            this.onLog('evdev: ' + (msg.msg || ''));
          }
        }
      });

      p.stderr.on('data', d => this.onLog('evdev stderr: ' + d.toString('utf8').trim()));
      p.on('error', e => {
        clearTimeout(timer);
        this.onLog('evdev spawn error: ' + e.message);
        if (this.evdevProc === p) this.evdevProc = null;
        done(false);
      });
      p.on('exit', () => {
        clearTimeout(timer);
        if (this.evdevProc === p) {
          this.evdevProc = null;
          if (this.activeBackend === 'evdev') {
            this.activeBackend = 'none';
            this.statusText = 'Listener evdev detenido';
          }
        }
        done(false);
      });
    });
  }

  _startPortal(codes, handsFree) {
    const py = this.platform.caps?.bins?.python3;
    if (!py) return Promise.resolve(false);
    const trigger = keymap.toPortalTrigger(codes);
    const shortcutId = `dictate_${trigger.replace(/[^a-zA-Z0-9]+/g, '_')}`;

    return new Promise((resolve) => {
      let settled = false;
      const done = (ok) => { if (!settled) { settled = true; resolve(ok); } };
      let buf = '';

      const p = cp.spawn(py, [
        PORTAL_SCRIPT,
        '--trigger', trigger,
        '--id', shortcutId,
        '--description', `Tinta: Dictar (${keymap.formatCombo(codes)})`,
      ], { stdio: ['pipe', 'pipe', 'pipe'] });
      this.portalProc = p;

      // Allow time for the desktop portal confirmation dialog on first bind.
      const timer = setTimeout(() => {
        if (!settled) {
          this.onLog('portal GlobalShortcuts: sin confirmación tras 30 s');
          if (this.portalProc === p) {
            this.portalProc = null;
            try { p.kill('SIGTERM'); } catch {}
          }
          done(false);
        }
      }, 30000);

      p.stdout.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          let msg;
          try { msg = JSON.parse(line); } catch { continue; }

          if (msg.ev === 'waiting') {
            this.statusText = `Confirma el atajo ${trigger} en el diálogo del escritorio...`;
            this.handlers.onStatusChange?.(this.getStatus());
          } else if (msg.ev === 'ready') {
            clearTimeout(timer);
            const shown = msg.bound_desc || trigger;
            this.activeBackend = 'portal';
            this.needsInputOrKey = false;
            this.boundTrigger = shown;
            this.statusText = `Portal activo (${shown})`;
            this.onLog(`Portal GlobalShortcuts activo (${shown})`);
            done(true);
          } else if (msg.ev === 'err') {
            clearTimeout(timer);
            this.onLog('portal error: ' + (msg.msg || 'unknown'));
            if (this.portalProc === p) {
              this.portalProc = null;
              try { p.kill('SIGTERM'); } catch {}
            }
            done(false);
          } else if (msg.ev === 'changed') {
            const first = Array.isArray(msg.shortcuts) ? msg.shortcuts.find((s) => s.id === shortcutId) : null;
            if (first && first.trigger_description) {
              this.boundTrigger = first.trigger_description;
              this.statusText = `Portal activo (${first.trigger_description})`;
              this.onLog(`Portal atajo actualizado: ${first.trigger_description}`);
              this.handlers.onStatusChange?.(this.getStatus());
            }
          } else if (msg.ev === 'activated') {
            const now = Date.now();
            if (this.portalLocked) {
              this.portalStopNext = true;
            } else {
              this.portalDownTs = now;
              this.handlers.onDown?.({ source: 'portal', locked: false });
            }
          } else if (msg.ev === 'deactivated') {
            const now = Date.now();
            if (this.portalLocked) {
              if (this.portalStopNext) {
                this.portalLocked = false;
                this.portalStopNext = false;
                this.handlers.onUnlockStop?.({ source: 'portal' });
              }
            } else {
              const held = now - this.portalDownTs;
              const isTap = held < 350;
              if (handsFree && isTap && this.portalLastTap > 0 && (now - this.portalLastTap) < 650) {
                this.portalLocked = true;
                this.portalLastTap = 0;
                this.handlers.onLocked?.({ source: 'portal' });
              } else {
                this.portalLastTap = isTap ? now : 0;
                this.handlers.onUp?.({ source: 'portal', heldMs: held, tap: isTap });
              }
            }
          }
        }
      });

      p.stderr.on('data', (d) => {
        const msg = d.toString('utf8').trim();
        if (msg) this.onLog('portal stderr: ' + msg);
      });

      p.on('error', (e) => {
        clearTimeout(timer);
        this.onLog('portal spawn error: ' + e.message);
        if (this.portalProc === p) this.portalProc = null;
        done(false);
      });

      p.on('exit', () => {
        clearTimeout(timer);
        if (this.portalProc === p) {
          this.portalProc = null;
          if (this.activeBackend === 'portal') {
            this.activeBackend = 'none';
            this.statusText = 'Portal GlobalShortcuts detenido';
          }
        }
        done(false);
      });
    });
  }

  _startElectron(codes) {
    const accel = keymap.toElectronAccelerator(codes);
    if (!accel) {
      this.activeBackend = 'none';
      this.needsInputOrKey = true;
      this.statusText = 'Combinación de solo modificadores: usa evdev o añade una tecla (ej. Ctrl + Espacio)';
      this.onLog('Electron globalShortcut requiere al menos una tecla no modificadora');
      return false;
    }
    try {
      const ok = globalShortcut.register(accel, () => {
        this.handlers.onToggle?.({ source: 'electron' });
      });
      if (!ok) {
        this.activeBackend = 'none';
        this.statusText = `El atajo ${accel} está ocupado por otra aplicación`;
        this.onLog('globalShortcut ocupado: ' + accel);
        return false;
      }
      this.registeredAccel = accel;
      this.activeBackend = 'electron';
      this.needsInputOrKey = false;
      this.boundTrigger = keymap.formatCombo(codes);
      this.statusText = `Alternar con ${keymap.formatCombo(codes)} (pulsa para iniciar/parar)`;
      this.onLog('Electron globalShortcut registrado: ' + accel);
      return true;
    } catch (e) {
      this.onLog('globalShortcut error: ' + e.message);
      this.activeBackend = 'none';
      this.statusText = 'Error registrando atajo global';
      return false;
    }
  }
}

module.exports = { HotkeyService };
