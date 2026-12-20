import { app, BrowserWindow, nativeTheme, screen, shell, type Rectangle } from 'electron';
import { join } from 'node:path';
import { registerIpcHandlers } from './ipcHandlers';
import {
  applyAppSettingsAtStart,
  currentAppSettings,
  isQuitting,
  markQuitting,
  registerAppSettingsIpc,
  savedBounds,
  savedMaximized,
  startedHidden,
  trackWindowPlace,
  type WindowHooks,
} from './appSettings';
import { registerBackupIpc, registerUpdateIpc } from './backupAndUpdates';

let mainWindow: BrowserWindow | null = null;

// The size the app would like, in Windows' scaled pixels (DIPs): a narrow,
// tall window like the Amanah app's (560 x 860), so it sits beside a terminal
// or an editor instead of covering it. On a laptop
// at 150% scale a 1920x1080 screen is only 1280x720 DIPs, minus the taskbar,
// so the window is fitted to the work area of the screen it opens on
// instead, and kept inside it when Windows' scale or resolution changes.
const PREFERRED = { width: 600, height: 820 };
const MINIMUM = { width: 420, height: 480 };
const SCREEN_MARGIN = 24;

function fittedBounds(workArea: Rectangle): Rectangle {
  const width = Math.max(MINIMUM.width, Math.min(PREFERRED.width, workArea.width - SCREEN_MARGIN * 2));
  const height = Math.max(MINIMUM.height, Math.min(PREFERRED.height, workArea.height - SCREEN_MARGIN * 2));
  return {
    width: Math.min(width, workArea.width),
    height: Math.min(height, workArea.height),
    x: Math.round(workArea.x + (workArea.width - Math.min(width, workArea.width)) / 2),
    y: Math.round(workArea.y + (workArea.height - Math.min(height, workArea.height)) / 2),
  };
}

// If the window no longer fits the screen it is on (the scale went up, the
// resolution went down, or its screen was unplugged), shrink it and pull it
// back inside. Never grows it, so a size the user chose stays.
function keepOnScreen(win: BrowserWindow): void {
  if (win.isDestroyed() || win.isMaximized() || win.isFullScreen()) return;
  const bounds = win.getBounds();
  const { workArea } = screen.getDisplayMatching(bounds);
  const width = Math.min(bounds.width, workArea.width);
  const height = Math.min(bounds.height, workArea.height);
  const x = Math.min(Math.max(bounds.x, workArea.x), workArea.x + workArea.width - width);
  const y = Math.min(Math.max(bounds.y, workArea.y), workArea.y + workArea.height - height);
  if (width !== bounds.width || height !== bounds.height || x !== bounds.x || y !== bounds.y) {
    win.setBounds({ x, y, width, height });
  }
}

// Brings the window back from the tray, the taskbar or behind other windows.
function showWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

// The hotkey: bring it to the front, or put it away if it's already there.
function toggleWindow(): void {
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && mainWindow.isFocused() && !mainWindow.isMinimized()) {
    if (currentAppSettings().closeToTray) mainWindow.hide();
    else mainWindow.minimize();
    return;
  }
  showWindow();
}

const windowHooks: WindowHooks = { getWindow: () => mainWindow, showWindow, toggleWindow };

function createWindow(): void {
  // Open on the screen the mouse is on, sized for that screen's scale.
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  // Where it was last time, if that's remembered and still on a screen.
  const initial = savedBounds() ?? fittedBounds(display.workArea);
  mainWindow = new BrowserWindow({
    ...initial,
    // Started by Windows at sign-in: stay in the tray until opened.
    show: !startedHidden(),
    minWidth: Math.min(MINIMUM.width, display.workArea.width),
    minHeight: Math.min(MINIMUM.height, display.workArea.height),
    autoHideMenuBar: true,
    // No Windows title bar: the app draws its own top bar with its own
    // minimize / maximize / close buttons (see index.html .win-controls).
    // The window stays resizable from its edges and snaps like any other.
    frame: false,
    // Match the first paint to the theme the renderer will pick, so the
    // window never flashes the wrong colour while it loads.
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0B0D0E' : '#FEF7FF',
    title: 'Tiny Agent · KhanLabs',
    icon: join(__dirname, '..', 'renderer', 'icon.png'),
    webPreferences: {
      preload: join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // The "About" footer's khanlabs.dev link opens in the OS browser rather
  // than navigating this window away from the app. Restricted to http(s) so
  // this can never be used to hand an arbitrary URL scheme (file:, a custom
  // protocol handler, etc.) to the OS shell.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  // Keep the renderer's maximize/restore button in step with the window,
  // whichever way it changed (our button, a double-click on the top bar,
  // Windows snap, Win+Up, F11).
  const sendWindowState = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send('window:state', {
      maximized: mainWindow.isMaximized(),
      fullScreen: mainWindow.isFullScreen(),
    });
  };
  mainWindow.on('maximize', sendWindowState);
  mainWindow.on('unmaximize', sendWindowState);
  mainWindow.on('enter-full-screen', sendWindowState);
  mainWindow.on('leave-full-screen', sendWindowState);

  const win = mainWindow;
  if (savedMaximized() && !startedHidden()) win.maximize();
  trackWindowPlace(win);

  // With "keep running in the tray" on, the close button hides the window;
  // Quit in the tray menu (or quitting Windows) really quits.
  win.on('close', (event) => {
    if (!isQuitting() && currentAppSettings().closeToTray) {
      event.preventDefault();
      win.hide();
    }
  });

  const onDisplayChange = () => keepOnScreen(win);
  screen.on('display-metrics-changed', onDisplayChange);
  screen.on('display-removed', onDisplayChange);
  win.on('closed', () => {
    screen.removeListener('display-metrics-changed', onDisplayChange);
    screen.removeListener('display-removed', onDisplayChange);
  });

  mainWindow.loadFile(join(__dirname, '..', 'renderer', 'index.html'));
}

// Single-instance lock — acquired as the very first thing, before app.setName
// and before any window / IPC / registry-watcher setup. electron-builder's
// portable target self-extracts on every launch with a visible cold-start
// delay, which invites an impatient user to double-click the exe twice;
// without this, each process would get its own in-memory locks and watcher
// state and race writes to accounts.json / config.json / secrets.env. When
// the lock is already held by a running instance, quit immediately (and skip
// all setup below) so only one process ever owns the store.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Without this, Electron derives the userData folder name (and therefore
  // where config.json lives) from package.json's "name" field, which is an
  // npm-style identifier rather than the app's real name. Setting it
  // explicitly keeps %APPDATA%\KhanLabs Tiny Agent stable regardless of what
  // the package is called.
  app.setName('KhanLabs Tiny Agent');

  // A second launch attempt (blocked above by requestSingleInstanceLock)
  // fires this in the primary instance — restore if minimized, then focus, so
  // the second click does something useful instead of silently no-op-ing.
  app.on('second-instance', () => showWindow());
  app.on('before-quit', () => markQuitting());

  app.whenReady().then(() => {
    registerIpcHandlers(() => mainWindow);
    registerAppSettingsIpc(windowHooks);
    registerBackupIpc(windowHooks);
    registerUpdateIpc();
    createWindow();
    applyAppSettingsAtStart(windowHooks);

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
