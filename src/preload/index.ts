import { contextBridge, ipcRenderer } from 'electron';

/**
 * Typed bridge surface exposed to the renderer. No raw exec/require
 * passthrough is exposed here — every entry is a specific, narrow channel
 * implemented in src/main/ipcHandlers.ts.
 */
contextBridge.exposeInMainWorld('tinyAgent', {
  getConfig: () => ipcRenderer.invoke('config:get'),
  getAppVersion: () => ipcRenderer.invoke('app:getVersion'),

  getAppSettings: () => ipcRenderer.invoke('appSettings:get'),
  setAppSettings: (change: Record<string, unknown>) => ipcRenderer.invoke('appSettings:set', change),

  saveBackup: (appearance: Record<string, string>) => ipcRenderer.invoke('backup:save', appearance),
  restoreBackup: () => ipcRenderer.invoke('backup:restore'),
  checkForUpdate: () => ipcRenderer.invoke('updates:check'),
  openReleasePage: (url: string) => ipcRenderer.invoke('updates:openPage', url),

  windowControls: {
    setMini: (on: boolean) => ipcRenderer.invoke('window:setMini', on),
    minimize: () => ipcRenderer.invoke('window:minimize'),
    toggleMaximize: () => ipcRenderer.invoke('window:toggleMaximize'),
    close: () => ipcRenderer.invoke('window:close'),
    getState: () => ipcRenderer.invoke('window:getState'),
    onStateChange: (callback: (state: { maximized: boolean; fullScreen: boolean }) => void) => {
      const listener = (_event: unknown, state: { maximized: boolean; fullScreen: boolean }) => callback(state);
      ipcRenderer.on('window:state', listener);
      return () => ipcRenderer.removeListener('window:state', listener);
    },
  },
  setAccountWorkingDirectory: (name: string, path: string) => ipcRenderer.invoke('config:setAccountWorkingDirectory', name, path),
  pickWorkingDirectory: () => ipcRenderer.invoke('config:pickWorkingDirectory'),
  setDangerousSkipPermissions: (name: string, enabled: boolean) => ipcRenderer.invoke('config:setDangerousSkipPermissions', name, enabled),
  setSessionPinned: (sessionId: string, pinned: boolean) => ipcRenderer.invoke('config:setSessionPinned', sessionId, pinned),

  getAccounts: () => ipcRenderer.invoke('accounts:list'),
  submitApiKey: (name: string, key: string) => ipcRenderer.invoke('accounts:submitApiKey', name, key),
  launchOAuthLogin: (name: string) => ipcRenderer.invoke('accounts:launchOAuthLogin', name),
  removeAccount: (name: string) => ipcRenderer.invoke('accounts:remove', name),
  startNewSession: (name: string) => ipcRenderer.invoke('accounts:startNewSession', name),
  onAccountsChanged: (callback: (accounts: unknown[]) => void) => {
    const listener = (_event: unknown, accounts: unknown[]) => callback(accounts);
    ipcRenderer.on('accounts:changed', listener);
    return () => ipcRenderer.removeListener('accounts:changed', listener);
  },

  getSessions: () => ipcRenderer.invoke('sessions:list'),
  resumeSession: (options: { filePath: string; sourceAccount: string; targetAccount: string; sessionId: string; cwd: string }) =>
    ipcRenderer.invoke('sessions:resume', options),
  deleteSession: (options: { filePath: string; accountName: string }) => ipcRenderer.invoke('sessions:delete', options),
  deleteSessions: (targets: { filePath: string; accountName: string }[]) => ipcRenderer.invoke('sessions:deleteMany', targets),
  moveSessions: (targets: { filePath: string; sourceAccountName: string }[], targetAccountName: string) =>
    ipcRenderer.invoke('sessions:moveMany', targets, targetAccountName),
});
