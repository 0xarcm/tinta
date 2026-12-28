'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const km = require('../src/shared/keymap');

test('keymap converts browser codes to verified Linux evdev codes', () => {
  assert.deepEqual(km.toEvdevList(['ControlLeft', 'AltLeft']), [29, 56]);
  assert.deepEqual(km.toEvdevList(['F9']), [67]);
  assert.deepEqual(km.toEvdevList(['AltRight']), [100]);
  assert.deepEqual(km.toEvdevList(['Space']), [57]);
  assert.deepEqual(km.toEvdevList(['UnknownKey']), []);
});

test('toElectronAccelerator produces valid accelerator strings', () => {
  assert.equal(km.toElectronAccelerator(['ControlLeft', 'AltLeft', 'Space']), 'Control+Alt+Space');
  assert.equal(km.toElectronAccelerator(['ShiftLeft', 'F9']), 'Shift+F9');
  assert.equal(km.toElectronAccelerator(['ControlLeft', 'AltLeft']), null);
});

test('formatCombo uses Spanish labels', () => {
  assert.equal(km.formatCombo(['ControlLeft', 'AltLeft']), 'Ctrl izq + Alt izq');
  assert.equal(km.formatCombo(['AltRight']), 'AltGr');
  assert.equal(km.formatCombo(['CapsLock']), 'Bloq Mayús');
  assert.equal(km.formatCombo([]), 'Sin asignar');
});

test('toPortalTrigger generates XDG GlobalShortcuts triggers', () => {
  assert.equal(km.toPortalTrigger(['ControlLeft', 'AltLeft', 'Space']), 'CTRL+ALT+space');
  assert.equal(km.toPortalTrigger(['F9']), 'F9');
});
