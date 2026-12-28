'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const cp = require('child_process');

const HOLD_PS = `param([string]$Keys,[string]$Out,[string]$Mic,[string]$Lock)
$cs=@'
using System; using System.Collections.Generic; using System.Diagnostics; using System.Runtime.InteropServices; using System.Text; using System.Threading; using System.Windows.Forms;
public static class KH {
 delegate IntPtr Proc(int n, IntPtr w, IntPtr l);
 [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr h; public uint m; public IntPtr w; public IntPtr l; public uint t; public int x; public int y; }
 [DllImport("user32.dll",SetLastError=true)] static extern IntPtr SetWindowsHookEx(int id, Proc p, IntPtr mod, uint tid);
 [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr h, int n, IntPtr w, IntPtr l);
 [DllImport("user32.dll")] static extern int GetMessage(out MSG m, IntPtr h, uint a, uint b);
 [DllImport("user32.dll")] static extern bool TranslateMessage(ref MSG m);
 [DllImport("user32.dll")] static extern IntPtr DispatchMessage(ref MSG m);
 [DllImport("user32.dll")] static extern bool GetKeyboardState(byte[] st);
 [DllImport("user32.dll")] static extern int ToUnicode(uint vk, uint scan, byte[] st, StringBuilder outBuf, int cch, uint flags);
 [DllImport("user32.dll")] static extern short GetKeyState(int vk);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern IntPtr GetModuleHandle(string n);
 static Proc proc; static IntPtr hook;
 static HashSet<int> keys=new HashSet<int>(); static HashSet<int> down=new HashSet<int>(); static HashSet<int> swallowed=new HashSet<int>();
 static AutoResetEvent evt=new AutoResetEvent(false);
 static object gate=new object(); static Queue<bool> edges=new Queue<bool>(); static Queue<string> corrQ=new Queue<string>();
 static volatile bool obsOn=false; static int obsUntil=0; static int obsBs=0; static int obsMinBs=2; static int obsMaxBs=24; static bool obsTyping=false; static StringBuilder obsBuf=new StringBuilder();
 public static volatile bool Active; public static volatile bool Ready; static int last=Environment.TickCount;
 public static int IdleMs(){ return unchecked(Environment.TickCount-last); }
 public static void WaitEvent(int ms){ evt.WaitOne(ms); }
 public static bool TryDequeueEdge(out bool val){ lock(gate){ if(edges.Count>0){ val=edges.Dequeue(); return true; } } val=Active; return false; }
 public static bool TryDequeueCorrection(out string val){ lock(gate){ if(corrQ.Count>0){ val=corrQ.Dequeue(); return true; } } val=null; return false; }
 public static void StartObserve(int durationMs, int wordLen){
  lock(gate){
   obsOn=(durationMs>0 && wordLen>=2);
   obsUntil=unchecked(Environment.TickCount+durationMs);
   obsBs=0; obsMinBs=Math.Max(2,wordLen-2); obsMaxBs=wordLen+3; obsTyping=false; obsBuf.Clear();
  }
 }
 public static void StopObserve(){ lock(gate){ obsOn=false; obsTyping=false; obsBs=0; obsBuf.Clear(); } }
 public static void Reset(){ lock(gate){ down.Clear(); swallowed.Clear(); edges.Clear(); Active=false; obsOn=false; } evt.Set(); }
 static bool IsMod(int v){ return (v>=0xA0&&v<=0xA5)||v==0x5B||v==0x5C||(v>=0x10&&v<=0x12); }
 static void HandleObserve(int vk, uint scan){
  lock(gate){
   if(!obsOn) return;
   if(unchecked(Environment.TickCount-obsUntil)>0){ obsOn=false; obsBuf.Clear(); return; }
   if(vk==0x1B||vk==0x09||((GetKeyState(0x11)&0x8000)!=0)||((GetKeyState(0x12)&0x8000)!=0)){ obsOn=false; obsBuf.Clear(); return; }
   if(vk==0x08){
    if(obsTyping){ if(obsBuf.Length>0) obsBuf.Length--; else { obsTyping=false; obsBs++; } }
    else { obsBs++; if(obsBs>obsMaxBs){ obsOn=false; obsBuf.Clear(); } }
    return;
   }
   if(vk==0x0D||vk==0x20){
    if(obsTyping && obsBuf.Length>=2){ corrQ.Enqueue(obsBuf.ToString()); obsOn=false; obsBuf.Clear(); evt.Set(); }
    else { obsOn=false; obsBuf.Clear(); }
    return;
   }
   if(IsMod(vk)) return;
   if(obsBs>=obsMinBs && obsBs<=obsMaxBs){
    byte[] st=new byte[256];
    if(GetKeyboardState(st)){
     if((GetKeyState(0x10)&0x8000)!=0) st[0x10]=0x80;
     if((GetKeyState(0x14)&0x0001)!=0) st[0x14]=0x01;
     StringBuilder sb=new StringBuilder(4);
     int r=ToUnicode((uint)vk,scan,st,sb,sb.Capacity,0);
     if(r>0){
      for(int i=0;i<r;i++){
       char ch=sb[i];
       if(char.IsLetterOrDigit(ch)||ch=='-'||ch==(char)39){
        obsTyping=true;
        obsBuf.Append(ch);
        if(obsBuf.Length>40){ obsOn=false; obsBuf.Clear(); return; }
       } else {
        if(obsTyping && obsBuf.Length>=2){ corrQ.Enqueue(obsBuf.ToString()); evt.Set(); }
        obsOn=false; obsBuf.Clear(); return;
       }
      }
     }
    }
   } else if(!obsTyping && obsBs>0){
    obsOn=false; obsBuf.Clear();
   }
  }
 }
 static IntPtr Cb(int n, IntPtr w, IntPtr l){
  try{
   if(n>=0){
    int vk=Marshal.ReadInt32(l); uint scan=(uint)Marshal.ReadInt32(l,4); int fl=Marshal.ReadInt32(l,8); int msg=(int)w;
    long ex=Marshal.ReadIntPtr(l,16).ToInt64(); bool mine=((fl&0x10)!=0 && ex==0x54494E54L);
    if(!mine){
     bool dn=(msg==0x100||msg==0x104); bool up=(msg==0x101||msg==0x105);
     if(obsOn && dn) HandleObserve(vk,scan);
     if(keys.Contains(vk)){
      bool swallow=false;
      if(dn){ last=Environment.TickCount; down.Add(vk); if(!IsMod(vk)){ bool others=true; foreach(int k in keys){ if(k!=vk && !down.Contains(k)) others=false; } if(others){ swallowed.Add(vk); swallow=true; } } }
      else if(up){ down.Remove(vk); if(swallowed.Remove(vk)) swallow=true; }
      bool all=true; foreach(int k in keys){ if(!down.Contains(k)) all=false; }
      if(all!=Active){ lock(gate){ Active=all; edges.Enqueue(all); if(all) obsOn=false; } evt.Set(); }
      if(swallow) return (IntPtr)1;
     }
    }
   }
  }catch(Exception){}
  return CallNextHookEx(hook,n,w,l);
 }
 public static void Start(int[] ks){
  foreach(int k in ks) keys.Add(k);
  Thread cmdT=new Thread(delegate(){
   try{
    string line;
    while((line=Console.In.ReadLine())!=null){
     line=line.Trim();
     if(line.StartsWith("OBS|")){
      string[] p=line.Split('|');
      int ms=8000; int wl=0;
      if(p.Length>=3 && int.TryParse(p[1],out ms) && int.TryParse(p[2],out wl)) StartObserve(ms,wl);
     } else if(line=="CLEAR"){ StopObserve(); }
    }
   }catch(Exception){}
  });
  cmdT.IsBackground=true; cmdT.Start();
  Thread t=new Thread(delegate(){
   proc=Cb; hook=SetWindowsHookEx(13,proc,GetModuleHandle(Process.GetCurrentProcess().MainModule.ModuleName),0); Ready=(hook!=IntPtr.Zero);
   MSG m; while(GetMessage(out m,IntPtr.Zero,0,0)>0){ TranslateMessage(ref m); DispatchMessage(ref m); }
  });
  t.IsBackground=true; t.Start();
 }
}
'@
$enc=New-Object System.Text.UTF8Encoding($false)
try{ [Console]::OutputEncoding=$enc; [Console]::InputEncoding=$enc }catch{}
Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition $cs
$sig='[DllImport("winmm.dll",CharSet=CharSet.Unicode)] public static extern int mciSendString(string c, System.Text.StringBuilder r, int l, IntPtr h); [DllImport("winmm.dll")] public static extern int waveInGetNumDevs(); [DllImport("winmm.dll",CharSet=CharSet.Unicode)] public static extern int waveInGetDevCaps(IntPtr id, byte[] caps, int size); [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int k);'
Add-Type -MemberDefinition $sig -Name W -Namespace M
$z=[IntPtr]::Zero
$id=-1; $nd=[M.W]::waveInGetNumDevs()
for($i=0;$i -lt $nd;$i++){
  $b=New-Object byte[] 80; [void][M.W]::waveInGetDevCaps([IntPtr]$i,$b,80)
  $nm=([Text.Encoding]::Unicode.GetString($b,8,64)).Split([char]0)[0]
  if($Mic -ne 'default' -and $nm -eq $Mic){ $id=$i }
}
function Warm(){
  [void][M.W]::mciSendString('open new type waveaudio alias h',$null,0,$z)
  [void][M.W]::mciSendString('set h time format ms bitspersample 16 channels 1 samplespersec 16000 alignment 2 bytespersec 32000',$null,0,$z)
  if($id -ge 0){ [void][M.W]::mciSendString(('set h input '+$id),$null,0,$z) }
}
[int[]]$ks=$Keys.Split(',') | ForEach-Object { [int]$_ }
[KH]::Start($ks)
for($i=0;$i -lt 40 -and -not [KH]::Ready;$i++){ Start-Sleep -Milliseconds 50 }
$hook=[KH]::Ready
Write-Output ('ready|hook='+([int]$hook))
$on=$false;$locked=$false;$stopNext=$false;$prevA=$false;$t0=0;$lastTap=-100000
Warm
while($true){
  $edge=$false
  if($hook){ $hasEdge=[KH]::TryDequeueEdge([ref]$edge); $a=$edge } else { $hasEdge=$false; $a=$true; foreach($k in $ks){ if(([M.W]::GetAsyncKeyState($k) -band 0x8000) -eq 0){ $a=$false; break } } }
  if($a -and $on -and -not $locked -and $hook -and [KH]::IdleMs() -gt 2500){ [KH]::Reset(); $a=$false; $hasEdge=$false }
  $now=[Environment]::TickCount
  if($a -and -not $prevA){
    if($locked){ $stopNext=$true }
    else { $on=$true; [void][M.W]::mciSendString('record h',$null,0,$z); Write-Output 'DOWN'; $t0=$now }
  } elseif(-not $a -and $prevA){
    if($locked){ if($stopNext){
      [void][M.W]::mciSendString('stop h',$null,0,$z)
      [void][M.W]::mciSendString(('save h "'+$Out+'"'),$null,0,$z)
      [void][M.W]::mciSendString('close h',$null,0,$z)
      Write-Output 'SAVED'; Warm; $on=$false; $locked=$false; $stopNext=$false
    } } elseif($on){
      $held=$now-$t0
      if($Lock -eq '1' -and $held -lt 320 -and ($now-$lastTap) -lt 650){
        $locked=$true; $lastTap=-100000; Write-Output 'LOCKED'
      } else {
        if($held -lt 320){ $lastTap=$now }
        [void][M.W]::mciSendString('stop h',$null,0,$z)
        [void][M.W]::mciSendString(('save h "'+$Out+'"'),$null,0,$z)
        [void][M.W]::mciSendString('close h',$null,0,$z)
        Write-Output 'SAVED'; Warm; $on=$false
      }
    }
  }
  $prevA=$a
  if($hook){
    $corr=$null
    while([KH]::TryDequeueCorrection([ref]$corr)){ Write-Output ('CORRECTION|'+$corr) }
    if(-not $hasEdge){ [KH]::WaitEvent(500) }
  } else { Start-Sleep -Milliseconds 25 }
}
`;

const PASTE_PS = `param([string]$Spec)
Add-Type -AssemblyName System.Windows.Forms
Start-Sleep -Milliseconds 60
if($Spec -eq 'ctrl+shift+v'){ [System.Windows.Forms.SendKeys]::SendWait('^+v') }
elseif($Spec -eq 'shift+insert'){ [System.Windows.Forms.SendKeys]::SendWait('+{INSERT}') }
elseif($Spec -eq 'ctrl+c'){ [System.Windows.Forms.SendKeys]::SendWait('^c') }
elseif($Spec -eq 'enter'){ [System.Windows.Forms.SendKeys]::SendWait('{ENTER}') }
else { [System.Windows.Forms.SendKeys]::SendWait('^v') }
`;

const VK_MAP = {
  ControlLeft: 0xA2, ControlRight: 0xA3, AltLeft: 0xA4, AltRight: 0xA5,
  ShiftLeft: 0xA0, ShiftRight: 0xA1, MetaLeft: 0x5B, MetaRight: 0x5C,
  Space: 0x20, CapsLock: 0x14, Tab: 9, Enter: 13, NumpadEnter: 13,
  Backspace: 8, Delete: 0x2E, Insert: 0x2D, Home: 0x24, End: 0x23,
  PageUp: 0x21, PageDown: 0x22, ScrollLock: 0x91, Pause: 0x13,
  BracketLeft: 0xDB, BracketRight: 0xDD, Semicolon: 0xBA, Equal: 0xBB,
  Comma: 0xBC, Minus: 0xBD, Period: 0xBE, Slash: 0xBF, Backquote: 0xC0,
  Backslash: 0xDC, Quote: 0xDE,
};

function vkOf(code) {
  if (VK_MAP[code]) return VK_MAP[code];
  let m;
  if ((m = /^F(\d+)$/.exec(code))) return 0x6F + Number(m[1]);
  if ((m = /^Key([A-Z])$/.exec(code))) return m[1].charCodeAt(0);
  if ((m = /^Digit(\d)$/.exec(code))) return 0x30 + Number(m[1]);
  return 0;
}

function getElectronClipboard() {
  try {
    const el = require('electron');
    return el && el.clipboard ? el.clipboard : null;
  } catch {
    return null;
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

class WinPlatform {
  constructor(onLog) {
    this.onLog = onLog || (() => {});
    this.caps = null;
    this.hookProc = null;
  }

  getSessionInfo() {
    return {
      type: 'windows',
      isWayland: false,
      isX11: false,
      desktop: `Windows ${os.release()}`,
    };
  }

  async probe() {
    this.caps = {
      session: this.getSessionInfo(),
      helperPath: 'win32-hook',
      uinputExists: false,
      uinputOk: true,
      evdevOk: true,
      keyboards: [{ path: 'win32', name: 'Teclado Windows (hook WH_KEYBOARD_LL)' }],
      portalGlobalShortcuts: false,
      clipboardTool: 'electron',
      injector: 'win32-sendkeys',
      audioBackend: 'winmm',
      bins: {},
      localWhisperDetected: '',
    };
    return this.caps;
  }

  async listMicrophones() {
    const ps = [
      '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)',
      'Add-Type -MemberDefinition \'[DllImport("winmm.dll")] public static extern int waveInGetNumDevs(); [DllImport("winmm.dll",CharSet=CharSet.Unicode)] public static extern int waveInGetDevCaps(IntPtr id, byte[] caps, int size);\' -Name W -Namespace ListM',
      '$n=[ListM.W]::waveInGetNumDevs()',
      '$out=@()',
      'for($i=0;$i -lt $n;$i++){ $b=New-Object byte[] 80; if([ListM.W]::waveInGetDevCaps([IntPtr]$i,$b,80) -eq 0){ $nm=([Text.Encoding]::Unicode.GetString($b,8,64)).Split([char]0)[0].Trim(); if($nm){ $out += $nm } } }',
      '$out | ConvertTo-Json -Compress',
    ].join('; ');
    return new Promise((resolve) => {
      cp.execFile(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps],
        { windowsHide: true, timeout: 4000, encoding: 'utf8' },
        (err, stdout) => {
          if (err || !stdout || !stdout.trim()) return resolve([]);
          try {
            const parsed = JSON.parse(stdout.trim());
            const names = Array.isArray(parsed) ? parsed : [parsed];
            const seen = new Set();
            const mics = [];
            for (const raw of names) {
              const label = String(raw || '').trim();
              if (!label || seen.has(label.toLowerCase())) continue;
              seen.add(label.toLowerCase());
              mics.push({ id: label, label, backend: 'winmm' });
            }
            resolve(mics);
          } catch {
            resolve([]);
          }
        }
      );
    });
  }

  getUdevHelpCommand() {
    return 'En Windows no hace falta configurar udev ni permisos extra.';
  }

  ensureUinputDaemon() {
    return Promise.resolve(true);
  }

  async readClipboard() {
    const cb = getElectronClipboard();
    return cb ? cb.readText() : '';
  }

  async writeClipboard(text) {
    const cb = getElectronClipboard();
    if (!cb) return false;
    cb.writeText(String(text ?? ''));
    return true;
  }

  async resolvePasteShortcut(pref) {
    if (pref && pref !== 'auto') return pref;
    return 'ctrl+v';
  }

  async sendKeySpec(spec) {
    const tmpScript = path.join(os.tmpdir(), 'tinta-paste.ps1');
    fs.writeFileSync(tmpScript, PASTE_PS, 'utf8');
    return new Promise((resolve) => {
      cp.execFile(
        'powershell.exe',
        ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', tmpScript, '-Spec', spec],
        { windowsHide: true, timeout: 5000 },
        (err) => resolve({ ok: !err, method: err ? 'none' : 'win32-sendkeys' })
      );
    });
  }

  async pasteText(text, opts = {}) {
    const restore = opts.restoreClipboard !== false;
    const prev = restore ? await this.readClipboard().catch(() => null) : null;
    await this.writeClipboard(text);
    await sleep(60);
    const spec = await this.resolvePasteShortcut(opts.pasteShortcut || 'auto');
    const injected = await this.sendKeySpec(spec);
    if (injected.ok && opts.pressEnter) {
      await sleep(70);
      await this.sendKeySpec('enter');
    }
    if (injected.ok && restore && prev !== null && prev !== text) {
      setTimeout(() => { this.writeClipboard(prev).catch(() => {}); }, 450);
    }
    return { ok: injected.ok, clipboardOnly: !injected.ok, method: injected.method, shortcut: spec };
  }

  async grabSelectionDetailed() {
    const prev = await this.readClipboard().catch(() => '');
    await this.writeClipboard('');
    // Wait briefly so modifier keys (e.g. Ctrl+Alt) finish releasing before sending Ctrl+C.
    await sleep(90);
    const res = await this.sendKeySpec('ctrl+c');
    if (!res.ok) {
      if (prev) await this.writeClipboard(prev).catch(() => {});
      return { text: '', ok: false, reason: 'ctrl+c falló' };
    }
    let sel = '';
    for (let i = 0; i < 10; i++) {
      await sleep(35);
      const cur = (await this.readClipboard().catch(() => '')).trim();
      if (cur) {
        sel = cur;
        break;
      }
    }
    if (prev) await this.writeClipboard(prev).catch(() => {});
    return { text: sel, ok: true, reason: sel ? 'ok' : 'sin selección' };
  }

  async grabSelection() {
    const r = await this.grabSelectionDetailed();
    return r.text;
  }

  startWinHook(codes, handsFree, outWavPath, micName, handlers) {
    this.stopWinHook();
    const vks = (codes || []).map(vkOf).filter(Boolean);
    if (!vks.length) return false;
    const sp = path.join(os.tmpdir(), 'tinta-hold.ps1');
    fs.writeFileSync(sp, HOLD_PS, 'utf8');
    const p = cp.spawn(
      'powershell.exe',
      [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', sp,
        '-Keys', vks.join(','), '-Out', outWavPath,
        '-Mic', micName || 'default', '-Lock', handsFree ? '1' : '0',
      ],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }
    );
    this.hookProc = p;
    let buf = '';
    p.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line === 'DOWN') handlers.onDown?.();
        else if (line === 'LOCKED') handlers.onLocked?.();
        else if (line === 'SAVED') handlers.onSaved?.(outWavPath);
        else if (line.startsWith('CORRECTION|')) handlers.onCorrection?.(line.slice(11));
      }
    });
    p.stderr.on('data', (d) => this.onLog('win-hook: ' + d.toString('utf8').trim()));
    p.on('exit', () => { if (this.hookProc === p) this.hookProc = null; });
    return true;
  }

  observePostPaste(wordLen, durationMs = 8000) {
    if (!this.hookProc || !this.hookProc.stdin || !this.hookProc.stdin.writable) return false;
    const len = Math.max(0, Number(wordLen) || 0);
    if (len < 2) return false;
    try {
      this.hookProc.stdin.write(`OBS|${Math.round(durationMs)}|${len}\n`);
      return true;
    } catch {
      return false;
    }
  }

  clearPostPasteObserve() {
    if (!this.hookProc || !this.hookProc.stdin || !this.hookProc.stdin.writable) return;
    try { this.hookProc.stdin.write('CLEAR\n'); } catch {}
  }

  stopWinHook() {
    if (this.hookProc) {
      try { this.hookProc.kill('SIGTERM'); } catch {}
      this.hookProc = null;
    }
  }

  setAutostart(enabled) {
    try {
      const { app } = require('electron');
      app.setLoginItemSettings({ openAtLogin: Boolean(enabled), args: ['--hidden'] });
      return true;
    } catch {
      return false;
    }
  }

  dispose() {
    this.stopWinHook();
  }
}

module.exports = { WinPlatform, vkOf };
