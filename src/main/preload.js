'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, cb) {
  if (typeof cb !== 'function') return () => {};
  const listener = (_, payload) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('tinta', {
  getBootstrap: () => ipcRenderer.invoke('app:bootstrap'),
  saveState: (partial) => ipcRenderer.invoke('state:save', partial),
  resetHistory: () => ipcRenderer.invoke('history:clear'),
  deleteHistoryItem: (t) => ipcRenderer.invoke('history:delete', t),
  reprocessHistoryItem: (t, mode) => ipcRenderer.invoke('history:reprocess', { t, mode }),
  editHistoryItem: (t, text) => ipcRenderer.invoke('history:edit', { t, text }),
  undoHistoryEdit: (token) => ipcRenderer.invoke('history:undoEdit', token),
  applyDictSuggestion: (cand) => ipcRenderer.invoke('dict:applySuggestion', cand),
  dismissDictSuggestion: () => ipcRenderer.invoke('dict:dismissSuggestion'),
  pasteText: (text, opts) => ipcRenderer.invoke('platform:paste', { text, opts }),
  copyText: (text) => ipcRenderer.invoke('platform:copy', text),
  testPasteCountdown: () => ipcRenderer.invoke('platform:testPaste'),
  probePlatform: () => ipcRenderer.invoke('platform:probe'),
  getUdevHelp: () => ipcRenderer.invoke('platform:udevHelp'),
  openDataDir: () => ipcRenderer.invoke('platform:openDataDir'),
  openExternal: (url) => ipcRenderer.invoke('platform:openExternal', url),
  listMics: () => ipcRenderer.invoke('audio:listMics'),
  startMicTest: () => ipcRenderer.invoke('audio:testStart'),
  stopMicTest: () => ipcRenderer.invoke('audio:testStop'),
  toggleDictation: () => ipcRenderer.invoke('dictation:toggle'),
  startDictation: () => ipcRenderer.invoke('dictation:start'),
  stopDictation: () => ipcRenderer.invoke('dictation:stop'),
  cancelDictation: () => ipcRenderer.invoke('dictation:cancel'),
  dismissError: () => ipcRenderer.invoke('dictation:dismissError'),
  reportWebAudioError: (message) => ipcRenderer.invoke('dictation:webAudioError', message),
  submitWebAudioWav: (arrayBuffer, secs) => ipcRenderer.invoke('dictation:webAudioWav', { bytes: new Uint8Array(arrayBuffer), secs }),
  emitLevel: (level) => ipcRenderer.send('audio:level', level),
  testGroqKey: (key) => ipcRenderer.invoke('stt:testGroq', key),
  setOverlayPreview: (visible) => ipcRenderer.invoke('overlay:preview', visible),
  flashOverlayTest: () => ipcRenderer.invoke('overlay:flashTest'),
  setTheme: (theme) => ipcRenderer.invoke('window:setTheme', theme),
  exportData: (format) => ipcRenderer.invoke('data:export', format),
  importDictionary: () => ipcRenderer.invoke('dict:import'),
  pickModelFile: () => ipcRenderer.invoke('dialog:pickModel'),
  getLogs: () => ipcRenderer.invoke('logs:get'),
  clearLogs: () => ipcRenderer.invoke('logs:clear'),

  onState: (cb) => subscribe('tinta:state', cb),
  onStatus: (cb) => subscribe('tinta:status', cb),
  onLevel: (cb) => subscribe('tinta:level', cb),
  onLog: (cb) => subscribe('tinta:log', cb),
  onToast: (cb) => subscribe('tinta:toast', cb),
  onWebAudioCmd: (cb) => subscribe('tinta:webaudio', cb),
  onOverlayUpdate: (cb) => subscribe('tinta:overlay', cb),
  onDictSuggestion: (cb) => subscribe('tinta:dictSuggestion', cb),
});
