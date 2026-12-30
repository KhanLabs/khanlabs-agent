/**
 * App-wide settings that need the main process: start with Windows, the tray,
 * which terminal sessions open in, remembering the window's place, always on
 * top, and a hotkey that brings the window to the front. Stored in
 * config.json under `appSettings` (see config.ts) and applied as soon as they
 * change. Look-and-feel choices (theme, accent, text size) stay in the
 * renderer's localStorage; see src/renderer/settings.ts.
 */
import { app, BrowserWindow, globalShortcut, ipcMain, Menu, nativeImage, screen, Tray, type Rectangle } from 'electron';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, saveConfig, type AppSettings, type TerminalChoice } from './config';

export const TERMINALS: TerminalChoice[] = ['cmd', 'wt', 'powershell'];
/** Hotkeys offered in Settings (as Electron accelerators); '' turns it off. */
export const HOTKEYS = ['', 'Control+Alt+Space', 'Control+Shift+Space', 'Control+Alt+T'];

export function windowsTerminalPath(): string | null {
  const local = process.env.LOCALAPPDATA;
  if (!local) return null;
  const path = join(local, 'Microsoft', 'WindowsApps', 'wt.exe');
  return existsSync(path) ? path : null;
}

export function currentAppSettings(): AppSettings {
  return loadConfig().appSettings;
}

/**
 * The terminal to open sessions in. Falls back to Command Prompt when Windows
 * Terminal was chosen but isn't installed (or was removed since).
 */
export function chosenTerminal(): TerminalChoice {
  const choice = currentAppSettings().terminal;
  if (choice === 'wt' && !windowsTerminalPath()) return 'cmd';
  return choice;
}

// ---------- start with Windows ----------

// electron-builder's portable .exe unpacks itself to a temp folder and runs
// from there, so process.execPath changes every launch; the original .exe's
// path is in PORTABLE_EXECUTABLE_FILE. Registering that keeps the login entry
// pointing at the file the user actually keeps.
function launcherPath(): string {
  return process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
}

function applyStartWithWindows(on: boolean): void {
  if (process.platform !== 'win32') return;
  app.setLoginItemSettings({ openAtLogin: on, path: launcherPath(), args: ['--hidden'] });
}

/** True when Windows started the app at sign-in: it starts hidden in the tray. */
export function startedHidden(): boolean {
  return process.argv.includes('--hidden');
}

// ---------- tray ----------

let tray: Tray | null = null;
let quitting = false;

export function isQuitting(): boolean {
  return quitting;
}

export function markQuitting(): void {
  quitting = true;
}

function trayIcon(): Electron.NativeImage {
  const image = nativeImage.createFromPath(join(__dirname, '..', 'renderer', 'icon.png'));
  return image.isEmpty() ? image : image.resize({ width: 16, height: 16 });
}

/** The tray icon is there while it's needed: close-to-tray is on, or the app started hidden. */
export function updateTray(getWindow: () => BrowserWindow | null, showWindow: () => void): void {
  const settings = currentAppSettings();
  const wanted = settings.closeToTray || startedHidden() || settings.startWithWindows;
  if (!wanted) {
    tray?.destroy();
    tray = null;
    return;
  }
  if (tray) return;
  tray = new Tray(trayIcon());
  tray.setToolTip('Tiny Agent');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Tiny Agent', click: showWindow },
    { type: 'separator' },
    {
      label: 'Quit',
      click: () => {
        markQuitting();
        getWindow()?.close();
        app.quit();
      },
    },
  ]));
  tray.on('click', showWindow);
}

// ---------- window place ----------

/**
 * Bumped when the default window shape changes, so a place saved with the
 * old shape (3.2.0 opened tall and narrow) is dropped once and the window
 * opens at the new default size instead.
 */
const WINDOW_LAYOUT = 2;

/** The saved place, if it still sits mostly on a connected screen. */
export function savedBounds(): Rectangle | null {
  const settings = currentAppSettings();
  const saved = settings.windowBounds;
  if (!settings.rememberWindow || !saved || settings.windowLayout !== WINDOW_LAYOUT) return null;
  const display = screen.getDisplayMatching(saved);
  const area = display.workArea;
  const overlapW = Math.min(saved.x + saved.width, area.x + area.width) - Math.max(saved.x, area.x);
  const overlapH = Math.min(saved.y + saved.height, area.y + area.height) - Math.max(saved.y, area.y);
  // At least 60% of it on screen, and not bigger than the screen (the scale
  // may have gone up since it was saved).
  if (overlapW < saved.width * 0.6 || overlapH < saved.height * 0.6) return null;
  if (saved.width > area.width || saved.height > area.height) return null;
  return saved;
}

export function savedMaximized(): boolean {
  const settings = currentAppSettings();
  return settings.rememberWindow && settings.windowMaximized;
}

let saveTimer: NodeJS.Timeout | null = null;

/** Remembers where the window is, a moment after it stops moving or resizing. */
export function trackWindowPlace(win: BrowserWindow): void {
  const save = () => {
    if (win.isDestroyed() || win.isMinimized() || win.isFullScreen() || miniActive) return;
    const settings = currentAppSettings();
    if (!settings.rememberWindow) return;
    const maximized = win.isMaximized();
    saveConfig({
      appSettings: {
        ...settings,
        windowMaximized: maximized,
        windowLayout: WINDOW_LAYOUT,
        // while maximized, keep the size it restores to
        windowBounds: maximized
          ? (settings.windowLayout === WINDOW_LAYOUT && settings.windowBounds ? settings.windowBounds : win.getNormalBounds())
          : win.getBounds(),
      },
    });
  };
  const later = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 500);
  };
  win.on('moved', later);
  win.on('resized', later);
  win.on('maximize', later);
  win.on('unmaximize', later);
  win.on('close', save);
}

// ---------- hotkey ----------

let registeredHotkey = '';

/** Returns false when another app already owns the key combination. */
function applyHotkey(accelerator: string, toggleWindow: () => void): boolean {
  if (registeredHotkey) {
    globalShortcut.unregister(registeredHotkey);
    registeredHotkey = '';
  }
  if (!accelerator) return true;
  try {
    const ok = globalShortcut.register(accelerator, toggleWindow);
    if (ok) registeredHotkey = accelerator;
    return ok;
  } catch {
    return false;
  }
}

// ---------- applying, and the IPC the Settings panel uses ----------

export interface WindowHooks {
  getWindow: () => BrowserWindow | null;
  showWindow: () => void;
  toggleWindow: () => void;
}

/** Applies everything once at startup. Returns a note if the hotkey is taken. */
export function applyAppSettingsAtStart(hooks: WindowHooks): void {
  const settings = currentAppSettings();
  applyStartWithWindows(settings.startWithWindows);
  updateTray(hooks.getWindow, hooks.showWindow);
  hooks.getWindow()?.setAlwaysOnTop(settings.alwaysOnTop);
  applyHotkey(settings.hotkey, hooks.toggleWindow);
  app.on('will-quit', () => globalShortcut.unregisterAll());
}

/** Applies whatever changed between `before` and what's saved now (used after a restore). */
export function reapplyAppSettings(hooks: WindowHooks, before: AppSettings): void {
  const now = currentAppSettings();
  if (now.startWithWindows !== before.startWithWindows) applyStartWithWindows(now.startWithWindows);
  updateTray(hooks.getWindow, hooks.showWindow);
  hooks.getWindow()?.setAlwaysOnTop(now.alwaysOnTop);
  if (now.hotkey !== registeredHotkey) applyHotkey(now.hotkey, hooks.toggleWindow);
}

// ---------- mini mode ----------

// A small window that shows only pinned sessions. The normal place and size
// are kept aside and put back when mini mode ends; nothing is saved while mini.
let miniActive = false;
let beforeMini: { bounds: Rectangle; maximized: boolean; minSize: number[] } | null = null;
const MINI = { width: 340, height: 460, minWidth: 280, minHeight: 240 };

function setMini(win: BrowserWindow, on: boolean): boolean {
  if (on === miniActive) return miniActive;
  if (on) {
    const maximized = win.isMaximized();
    const bounds = maximized ? win.getNormalBounds() : win.getBounds();
    beforeMini = { bounds, maximized, minSize: win.getMinimumSize() };
    if (maximized) win.unmaximize();
    win.setMinimumSize(MINI.minWidth, MINI.minHeight);
    const area = screen.getDisplayMatching(bounds).workArea;
    const width = Math.min(MINI.width, area.width);
    const height = Math.min(MINI.height, area.height);
    // keep the top-right corner where it was, inside the screen
    const x = Math.min(Math.max(bounds.x + bounds.width - width, area.x), area.x + area.width - width);
    const y = Math.min(Math.max(bounds.y, area.y), area.y + area.height - height);
    win.setBounds({ x, y, width, height });
    miniActive = true;
  } else {
    miniActive = false;
    if (beforeMini) {
      win.setMinimumSize(beforeMini.minSize[0] ?? 0, beforeMini.minSize[1] ?? 0);
      win.setBounds(beforeMini.bounds);
      if (beforeMini.maximized) win.maximize();
    }
    beforeMini = null;
  }
  return miniActive;
}

function settingsForRenderer(hotkeyTaken = false) {
  const settings = currentAppSettings();
  return {
    startWithWindows: settings.startWithWindows,
    closeToTray: settings.closeToTray,
    terminal: settings.terminal,
    rememberWindow: settings.rememberWindow,
    alwaysOnTop: settings.alwaysOnTop,
    hotkey: settings.hotkey,
    checkUpdates: settings.checkUpdates,
    windowsTerminalInstalled: windowsTerminalPath() !== null,
    hotkeyTaken,
  };
}

export function registerAppSettingsIpc(hooks: WindowHooks): void {
  ipcMain.handle('window:setMini', (event, on: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return win ? setMini(win, on === true) : false;
  });

  ipcMain.handle('appSettings:get', () => settingsForRenderer(hotkeyIsTaken()));

  ipcMain.handle('appSettings:set', (_event, change: Record<string, unknown>) => {
    const current = currentAppSettings();
    const next: AppSettings = { ...current };
    if (typeof change.startWithWindows === 'boolean') next.startWithWindows = change.startWithWindows;
    if (typeof change.closeToTray === 'boolean') next.closeToTray = change.closeToTray;
    if (typeof change.rememberWindow === 'boolean') next.rememberWindow = change.rememberWindow;
    if (typeof change.alwaysOnTop === 'boolean') next.alwaysOnTop = change.alwaysOnTop;
    if (typeof change.checkUpdates === 'boolean') next.checkUpdates = change.checkUpdates;
    if (typeof change.terminal === 'string' && (TERMINALS as string[]).includes(change.terminal)) {
      next.terminal = change.terminal as TerminalChoice;
    }
    if (typeof change.hotkey === 'string' && HOTKEYS.includes(change.hotkey)) next.hotkey = change.hotkey;
    if (!next.rememberWindow) {
      next.windowBounds = undefined;
      next.windowMaximized = false;
    }
    saveConfig({ appSettings: next });

    if (next.startWithWindows !== current.startWithWindows) applyStartWithWindows(next.startWithWindows);
    updateTray(hooks.getWindow, hooks.showWindow);
    if (next.alwaysOnTop !== current.alwaysOnTop) hooks.getWindow()?.setAlwaysOnTop(next.alwaysOnTop);
    let hotkeyTaken = false;
    if (next.hotkey !== current.hotkey || (next.hotkey && registeredHotkey !== next.hotkey)) {
      hotkeyTaken = !applyHotkey(next.hotkey, hooks.toggleWindow);
    }
    return settingsForRenderer(hotkeyTaken);
  });
}

// True when a hotkey is chosen but couldn't be registered (taken by another app).
function hotkeyIsTaken(): boolean {
  const { hotkey } = currentAppSettings();
  return hotkey !== '' && registeredHotkey !== hotkey;
}
