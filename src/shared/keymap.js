(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.TintaKeymap = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Verified against /usr/include/linux/input-event-codes.h
  const CODE_TO_EVDEV = {
    Escape: 1,
    Digit1: 2, Digit2: 3, Digit3: 4, Digit4: 5, Digit5: 6,
    Digit6: 7, Digit7: 8, Digit8: 9, Digit9: 10, Digit0: 11,
    Minus: 12, Equal: 13, Backspace: 14, Tab: 15,
    KeyQ: 16, KeyW: 17, KeyE: 18, KeyR: 19, KeyT: 20,
    KeyY: 21, KeyU: 22, KeyI: 23, KeyO: 24, KeyP: 25,
    BracketLeft: 26, BracketRight: 27, Enter: 28,
    ControlLeft: 29, ControlRight: 97,
    KeyA: 30, KeyS: 31, KeyD: 32, KeyF: 33, KeyG: 34,
    KeyH: 35, KeyJ: 36, KeyK: 37, KeyL: 38,
    Semicolon: 39, Quote: 40, Backquote: 41,
    ShiftLeft: 42, ShiftRight: 54,
    Backslash: 43, IntlBackslash: 86,
    KeyZ: 44, KeyX: 45, KeyC: 46, KeyV: 47, KeyB: 48,
    KeyN: 49, KeyM: 50,
    Comma: 51, Period: 52, Slash: 53,
    AltLeft: 56, AltRight: 100,
    Space: 57, CapsLock: 58,
    F1: 59, F2: 60, F3: 61, F4: 62, F5: 63,
    F6: 64, F7: 65, F8: 66, F9: 67, F10: 68,
    F11: 87, F12: 88,
    NumLock: 69, ScrollLock: 70,
    Numpad7: 71, Numpad8: 72, Numpad9: 73, NumpadSubtract: 74,
    Numpad4: 75, Numpad5: 76, Numpad6: 77, NumpadAdd: 78,
    Numpad1: 79, Numpad2: 80, Numpad3: 81, Numpad0: 82,
    NumpadDecimal: 83, NumpadEnter: 96, NumpadDivide: 98, NumpadMultiply: 55,
    Home: 102, ArrowUp: 103, PageUp: 104,
    ArrowLeft: 105, ArrowRight: 106,
    End: 107, ArrowDown: 108, PageDown: 109,
    Insert: 110, Delete: 111, Pause: 119,
    MetaLeft: 125, MetaRight: 126,
    ContextMenu: 127,
    // Generic modifier aliases (used in combo shortcuts)
    Control: -1, Alt: -2, Shift: -3, Meta: -4,
  };

  const SPANISH_LABELS = {
    ControlLeft: 'Ctrl izq',
    ControlRight: 'Ctrl der',
    Control: 'Ctrl',
    AltLeft: 'Alt izq',
    AltRight: 'AltGr',
    Alt: 'Alt',
    ShiftLeft: 'Mayús izq',
    ShiftRight: 'Mayús der',
    Shift: 'Mayús',
    MetaLeft: 'Super izq',
    MetaRight: 'Super der',
    Meta: 'Super',
    Space: 'Espacio',
    CapsLock: 'Bloq Mayús',
    Tab: 'Tab',
    Enter: 'Intro',
    NumpadEnter: 'Intro núm',
    Backspace: 'Retroceso',
    Delete: 'Supr',
    Insert: 'Ins',
    Home: 'Inicio',
    End: 'Fin',
    PageUp: 'Re Pág',
    PageDown: 'Av Pág',
    ArrowLeft: '←',
    ArrowRight: '→',
    ArrowUp: '↑',
    ArrowDown: '↓',
    Escape: 'Esc',
    Pause: 'Pausa',
    ScrollLock: 'Bloq Despl',
    NumLock: 'Bloq Núm',
    ContextMenu: 'Menú',
    BracketLeft: '[',
    BracketRight: ']',
    Semicolon: 'Ñ / ;',
    Quote: '´ / \'',
    Backquote: 'º / `',
    Backslash: 'ç / \\',
    IntlBackslash: '< >',
    Comma: ',',
    Period: '.',
    Slash: '-',
    Minus: "'",
    Equal: '¡',
    NumpadAdd: 'Núm +',
    NumpadSubtract: 'Núm -',
    NumpadMultiply: 'Núm *',
    NumpadDivide: 'Núm /',
    NumpadDecimal: 'Núm .',
  };

  const ACCEL_MAP = {
    ControlLeft: 'Control', ControlRight: 'Control', Control: 'Control',
    AltLeft: 'Alt', AltRight: 'Alt', Alt: 'Alt',
    ShiftLeft: 'Shift', ShiftRight: 'Shift', Shift: 'Shift',
    MetaLeft: 'Super', MetaRight: 'Super', Meta: 'Super',
    Space: 'Space', CapsLock: 'Capslock', Tab: 'Tab',
    Enter: 'Return', NumpadEnter: 'numenter',
    Backspace: 'Backspace', Delete: 'Delete', Insert: 'Insert',
    Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
    ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down',
    Escape: 'Escape', Pause: 'Pause', ScrollLock: 'Scrolllock', NumLock: 'Numlock',
    BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'",
    Backquote: '`', Backslash: '\\', Comma: ',', Period: '.', Slash: '/',
    Minus: '-', Equal: '=',
  };

  const MOD_CODES = new Set([
    'ControlLeft', 'ControlRight', 'Control',
    'AltLeft', 'AltRight', 'Alt',
    'ShiftLeft', 'ShiftRight', 'Shift',
    'MetaLeft', 'MetaRight', 'Meta',
  ]);

  function isModifierCode(code) {
    return MOD_CODES.has(code);
  }

  function evdevOf(code) {
    return Object.prototype.hasOwnProperty.call(CODE_TO_EVDEV, code) ? CODE_TO_EVDEV[code] : 0;
  }

  function toEvdevList(codes) {
    if (!Array.isArray(codes)) return [];
    const seen = new Set();
    const out = [];
    for (const c of codes) {
      const k = evdevOf(c);
      if (k !== 0 && !seen.has(k)) {
        seen.add(k);
        out.push(k);
      }
    }
    return out;
  }

  function keyLabel(code) {
    if (SPANISH_LABELS[code]) return SPANISH_LABELS[code];
    if (/^Key([A-Z])$/.test(code)) return code.slice(3);
    if (/^Digit(\d)$/.test(code)) return code.slice(5);
    if (/^Numpad(\d)$/.test(code)) return 'Núm ' + code.slice(6);
    return code;
  }

  function formatCombo(codes) {
    if (!Array.isArray(codes) || codes.length === 0) return 'Sin asignar';
    return codes.map(keyLabel).join(' + ');
  }

  function toElectronAccelerator(codes) {
    if (!Array.isArray(codes) || codes.length === 0) return null;
    const mods = [];
    const keys = [];
    const seen = new Set();
    for (const c of codes) {
      if (isModifierCode(c)) {
        const m = ACCEL_MAP[c];
        if (m && !seen.has(m)) {
          seen.add(m);
          mods.push(m);
        }
      } else {
        let k = ACCEL_MAP[c];
        if (!k && /^F(\d+)$/.test(c)) k = c;
        if (!k && /^Key([A-Z])$/.test(c)) k = c.slice(3);
        if (!k && /^Digit(\d)$/.test(c)) k = c.slice(5);
        if (k && !seen.has(k)) {
          seen.add(k);
          keys.push(k);
        }
      }
    }
    // Electron globalShortcut requires at least one non-modifier key.
    if (keys.length === 0) return null;
    return [...mods, keys[0]].join('+');
  }

  function toPortalTrigger(codes) {
    if (!Array.isArray(codes) || codes.length === 0) return 'CTRL+ALT+space';
    const parts = [];
    const seen = new Set();
    for (const c of codes) {
      let p = '';
      if (/^Control/.test(c)) p = 'CTRL';
      else if (/^Alt/.test(c)) p = 'ALT';
      else if (/^Shift/.test(c)) p = 'SHIFT';
      else if (/^Meta/.test(c)) p = 'LOGO';
      else if (c === 'Space') p = 'space';
      else if (/^F(\d+)$/.test(c)) p = c;
      else if (/^Key([A-Z])$/.test(c)) p = c.slice(3).toLowerCase();
      else if (/^Digit(\d)$/.test(c)) p = c.slice(5);
      else p = c.toLowerCase();
      if (p && !seen.has(p)) {
        seen.add(p);
        parts.push(p);
      }
    }
    return parts.join('+');
  }

  function isValidKeyCode(code) {
    return evdevOf(code) !== 0;
  }

  return {
    CODE_TO_EVDEV,
    SPANISH_LABELS,
    isModifierCode,
    isValidKeyCode,
    evdevOf,
    toEvdevList,
    keyLabel,
    formatCombo,
    toElectronAccelerator,
    toPortalTrigger,
  };
});
