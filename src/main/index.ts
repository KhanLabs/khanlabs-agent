import { app, BrowserWindow, nativeTheme, shell } from 'electron';
import { join } from 'node:path';
import { registerIpcHandlers } from './ipcHandlers';

let mainWindow: BrowserWindow | null = null;

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1040,
    height: 780,
    minWidth: 760,
    minHeight: 560,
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
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    registerIpcHandlers(() => mainWindow);
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
