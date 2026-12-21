// Thump desktop app: main process.
// Owns the window, the SmartSpectra IPC bridge, the API key (encrypted with the
// OS keychain) and the one setting the user can change: SDK telemetry.

import { app, BrowserWindow, clipboard, ipcMain, safeStorage, session, shell } from 'electron';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { bindSmartSpectraIpc } = require('@smartspectra/node-sdk/main');

const CARD_BASE = 'https://thump-card.pages.dev/';
const OPEN_ALLOW = [
  'https://physiology.presagetech.com/',
  'https://smartspectra.presagetech.com/',
  'https://api.physiology.presagetech.com/privacypolicy',
  'https://github.com/lcbasu/thump',
  CARD_BASE,
];

// `--input=/path/to/video.mp4` feeds a recorded video to the SDK instead of the
// camera. The UI says so on every screen, and the card is marked "recorded".
const inputArg = process.argv.find((a) => a.startsWith('--input='));
const recordedInput = inputArg ? resolve(inputArg.slice('--input='.length)) : null;
if (recordedInput && !existsSync(recordedInput)) {
  console.error(`[thump] --input file not found: ${recordedInput}`);
  process.exit(2);
}

const userFile = (name) => join(app.getPath('userData'), name);
const readSettings = () => {
  try { return JSON.parse(readFileSync(userFile('settings.json'), 'utf8')); } catch { return {}; }
};
const writeSettings = (s) => writeFileSync(userFile('settings.json'), JSON.stringify(s, null, 2));

function readKey() {
  if (process.env.SMARTSPECTRA_API_KEY) return process.env.SMARTSPECTRA_API_KEY.trim();
  try {
    const buf = readFileSync(userFile('api-key.bin'));
    return safeStorage.decryptString(buf);
  } catch {
    return '';
  }
}

function registerIpc() {
  ipcMain.handle('thump:config', () => {
    const s = readSettings();
    return {
      hasKey: readKey().length > 0,
      keyFromEnv: !!process.env.SMARTSPECTRA_API_KEY,
      telemetry: s.telemetry === true, // off unless the user turns it on
      recordedInput: recordedInput ? pathToFileURL(recordedInput).href : null,
      recordedName: recordedInput ? recordedInput.split(/[\\/]/).pop() : null,
      cardBase: CARD_BASE,
      minConfidence: Number(process.env.THUMP_MIN_CONFIDENCE) || undefined,
      platform: process.platform,
    };
  });
  ipcMain.handle('thump:key', () => readKey());
  ipcMain.handle('thump:saveKey', (_e, key) => {
    const k = String(key || '').trim();
    if (!k || k.length > 512 || /\s/.test(k)) throw new Error('That does not look like an API key.');
    if (!safeStorage.isEncryptionAvailable()) throw new Error('This computer has no keychain to store the key in. Set SMARTSPECTRA_API_KEY instead.');
    writeFileSync(userFile('api-key.bin'), safeStorage.encryptString(k));
    return true;
  });
  ipcMain.handle('thump:forgetKey', () => {
    rmSync(userFile('api-key.bin'), { force: true });
    return true;
  });
  ipcMain.handle('thump:setTelemetry', (_e, on) => {
    writeSettings({ ...readSettings(), telemetry: on === true });
    return on === true;
  });
  ipcMain.handle('thump:copy', (_e, text) => {
    clipboard.writeText(String(text).slice(0, 8000));
    return true;
  });
  ipcMain.handle('thump:open', (_e, url) => {
    const u = String(url);
    if (OPEN_ALLOW.some((p) => u.startsWith(p))) shell.openExternal(u);
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1040,
    height: 760,
    minWidth: 760,
    minHeight: 640,
    title: 'Thump',
    backgroundColor: '#f4ebdd',
    show: false,
    webPreferences: {
      preload: join(here, 'dist/preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // Keep metrics, the waveform and beat flashes running at full rate if the
      // window is covered or loses focus during the 20 s capture.
      backgroundThrottling: false,
    },
  });
  bindSmartSpectraIpc(win);

  // Only our own bundled pages, never remote content, can live in this window.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('will-attach-webview', (e) => e.preventDefault());
  win.once('ready-to-show', () => win.show());
  if (process.env.THUMP_DEBUG || process.env.THUMP_SHOT) {
    win.webContents.on('console-message', (e) => console.log(`[renderer:${e.level}] ${e.message}`));
  }
  win.loadFile(join(here, 'index.html'));

  if (process.env.THUMP_SHOT) {
    // Screenshot helper for the README: THUMP_SHOT=out.png THUMP_SCREEN=hello
    win.webContents.once('did-finish-load', async () => {
      const screen = process.env.THUMP_SCREEN || '';
      // "go" presses Open the camera (with --input, the recorded video) to check the capture path.
      await win.webContents.executeJavaScript(screen === 'go'
        ? `document.getElementById('go').click()`
        : `window.__thumpShow && window.__thumpShow(${JSON.stringify(screen)})`);
      await new Promise((r) => setTimeout(r, Number(process.env.THUMP_SHOT_DELAY) || 1500));
      const img = await win.webContents.capturePage();
      writeFileSync(process.env.THUMP_SHOT, img.toPNG());
      app.quit();
    });
  }
}

app.whenReady().then(() => {
  // Camera only, video only, only for our own local page. Everything else is denied.
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    const url = details?.requestingUrl || wc?.getURL() || '';
    const types = details?.mediaTypes || [];
    callback(permission === 'media' && types.length === 1 && types[0] === 'video' && url.startsWith('file://'));
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission, origin) =>
    permission === 'media' && String(origin).startsWith('file://'));

  registerIpc();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => app.quit());
