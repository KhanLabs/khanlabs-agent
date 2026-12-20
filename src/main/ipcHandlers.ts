import { app, ipcMain, dialog, BrowserWindow } from 'electron';
import { loadConfig, saveConfig, migrateLegacyWorkingDirectory, runStoreRoot } from './config';
import { submitApiKey, launchOAuthLogin, removeAccount, resumeSession, startNewSession } from './ipc/accounts';
import { readAccounts, startRegistryWatch } from './ipc/registryWatcher';
import { scanAllSessions, withDefaultAccount } from './ipc/sessionScan';
import { deleteSessionFile, deleteSessionFiles, moveSessionsToAccount } from './ipc/sessionMerge';
import { withEmails } from './ipc/accountIdentity';
import { chosenTerminal } from './appSettings';

export function registerIpcHandlers(getWindow: () => BrowserWindow | null): void {
  ipcMain.handle('config:get', () => {
    migrateLegacyWorkingDirectory(readAccounts(runStoreRoot()).map((account) => account.name));
    const { legacyWorkingDirectory: _legacy, ...config } = loadConfig();
    return config;
  });
  ipcMain.handle('app:getVersion', () => app.getVersion());

  // The app's own title-bar buttons (the window is frameless). Each acts only
  // on the window that sent it.
  ipcMain.handle('window:minimize', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize();
  });
  ipcMain.handle('window:toggleMaximize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return;
    if (win.isFullScreen()) win.setFullScreen(false);
    else if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.handle('window:close', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close();
  });
  ipcMain.handle('window:getState', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return { maximized: win?.isMaximized() ?? false, fullScreen: win?.isFullScreen() ?? false };
  });

  ipcMain.handle('config:setAccountWorkingDirectory', (_event, name: string, path: string) => {
    const { workingDirectoryByAccount } = loadConfig();
    saveConfig({ workingDirectoryByAccount: { ...workingDirectoryByAccount, [name]: path } });
  });

  ipcMain.handle('config:setDangerousSkipPermissions', (_event, name: string, enabled: boolean) => {
    const { dangerouslySkipPermissions } = loadConfig();
    saveConfig({ dangerouslySkipPermissions: { ...dangerouslySkipPermissions, [name]: enabled } });
  });

  ipcMain.handle('config:setSessionPinned', (_event, sessionId: string, pinned: boolean) => {
    const { pinnedSessions } = loadConfig();
    saveConfig({ pinnedSessions: { ...pinnedSessions, [sessionId]: pinned } });
  });

  ipcMain.handle('config:pickWorkingDirectory', async () => {
    const window = getWindow();
    if (!window) return null;
    const result = await dialog.showOpenDialog(window, { properties: ['openDirectory'] });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });

  ipcMain.handle('accounts:list', () => {
    // Last-resort defense-in-depth under readAccounts's own per-entry
    // filtering: a thrown error here rejects the ipcMain.handle promise, and
    // the renderer's initial-load Promise.all has no .catch(), so a rejection
    // would strand the UI on its loading skeleton forever. Return an empty
    // list instead of throwing.
    try {
      const accounts = readAccounts(runStoreRoot());
      migrateLegacyWorkingDirectory(accounts.map((account) => account.name));
      return withEmails(accounts);
    } catch (error) {
      console.error('accounts:list failed:', error);
      return [];
    }
  });

  ipcMain.handle('accounts:submitApiKey', async (_event, name: string, key: string) => {
    const result = await submitApiKey(name, key);
    if (result.ok) {
      getWindow()?.webContents.send('accounts:changed', withEmails(readAccounts(runStoreRoot())));
    }
    return result;
  });

  ipcMain.handle('accounts:launchOAuthLogin', (_event, name: string) => launchOAuthLogin(name));

  ipcMain.handle('accounts:remove', async (_event, name: string) => {
    const result = await removeAccount(name);
    if (result.ok) {
      getWindow()?.webContents.send('accounts:changed', withEmails(readAccounts(runStoreRoot())));
    }
    return result;
  });

  ipcMain.handle('accounts:startNewSession', (_event, name: string) => {
    const { workingDirectoryByAccount, dangerouslySkipPermissions } = loadConfig();
    const workingDirectory = workingDirectoryByAccount[name];
    if (!workingDirectory) {
      return { ok: false, message: `Set a working directory for "${name}" first.` };
    }
    return startNewSession(readAccounts(runStoreRoot()), name, workingDirectory, Boolean(dangerouslySkipPermissions[name]), chosenTerminal());
  });

  ipcMain.handle('sessions:list', async () => {
    // Same last-resort guard as accounts:list — async here so a rejected
    // scanAllSessions() is caught too, not just a synchronous throw.
    try {
      return await scanAllSessions(withDefaultAccount(readAccounts(runStoreRoot())));
    } catch (error) {
      console.error('sessions:list failed:', error);
      return [];
    }
  });

  ipcMain.handle('sessions:resume', async (
    _event,
    options: { filePath: string; sourceAccount: string; targetAccount: string; sessionId: string; cwd: string },
  ) => {
    const accounts = withDefaultAccount(readAccounts(runStoreRoot()));
    const { dangerouslySkipPermissions } = loadConfig();
    const result = await resumeSession(
      accounts,
      options.filePath,
      options.sourceAccount,
      options.targetAccount,
      options.sessionId,
      options.cwd,
      Boolean(dangerouslySkipPermissions[options.targetAccount]),
      chosenTerminal(),
    );
    if (result.ok) {
      getWindow()?.webContents.send('accounts:changed', withEmails(readAccounts(runStoreRoot())));
    }
    return result;
  });

  ipcMain.handle('sessions:delete', async (_event, options: { filePath: string; accountName: string }) => {
    const accounts = withDefaultAccount(readAccounts(runStoreRoot()));
    const result = await deleteSessionFile(accounts, options.filePath, options.accountName);
    if (result === 'deleted') return { ok: true, message: 'Session deleted.' };
    if (result === 'not_found') return { ok: true, message: 'Session was already gone.' };
    return { ok: false, message: 'Failed to delete session.' };
  });

  ipcMain.handle('sessions:deleteMany', async (_event, targets: { filePath: string; accountName: string }[]) => {
    const accounts = withDefaultAccount(readAccounts(runStoreRoot()));
    const { deleted, notFound, failed } = await deleteSessionFiles(accounts, targets);
    const parts = [`${deleted} deleted`];
    if (notFound > 0) parts.push(`${notFound} already gone`);
    if (failed > 0) parts.push(`${failed} failed`);
    return { ok: failed === 0, deletedCount: deleted, notFoundCount: notFound, failedCount: failed, message: parts.join(', ') + '.' };
  });

  ipcMain.handle('sessions:moveMany', async (
    _event,
    targets: { filePath: string; sourceAccountName: string }[],
    targetAccountName: string,
  ) => {
    const accounts = withDefaultAccount(readAccounts(runStoreRoot()));
    const { moved, identical, conflict, error } = await moveSessionsToAccount(accounts, targets, targetAccountName);
    if (moved > 0 || identical > 0) {
      getWindow()?.webContents.send('accounts:changed', withEmails(readAccounts(runStoreRoot())));
    }
    const parts = [`${moved} moved`];
    if (identical > 0) parts.push(`${identical} already identical`);
    if (conflict > 0) parts.push(`${conflict} conflicts left untouched`);
    if (error > 0) parts.push(`${error} failed`);
    return { ok: error === 0, movedCount: moved, identicalCount: identical, conflictCount: conflict, errorCount: error, message: parts.join(', ') + '.' };
  });

  // One shared registry watcher backs the Accounts view — started once at
  // app launch so it gets near-instant, event-driven updates instead of
  // polling.
  startRegistryWatch(runStoreRoot(), (accounts) => {
    getWindow()?.webContents.send('accounts:changed', withEmails(accounts));
  });
}
