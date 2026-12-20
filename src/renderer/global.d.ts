interface AccountEntry {
  name: string;
  mode: 'config_dir' | 'api_env';
  config_dir_path?: string;
  email?: string;
}

interface SessionSummary {
  accountName: string;
  sessionId: string;
  cwd: string;
  title: string | null;
  preview: string;
  mtimeMs: number;
  filePath: string;
}

interface WindowState {
  maximized: boolean;
  fullScreen: boolean;
}

interface WindowControlsBridge {
  minimize: () => Promise<void>;
  toggleMaximize: () => Promise<void>;
  close: () => Promise<void>;
  getState: () => Promise<WindowState>;
  onStateChange: (callback: (state: WindowState) => void) => () => void;
}

interface AppSettingsView {
  startWithWindows: boolean;
  closeToTray: boolean;
  terminal: 'cmd' | 'wt' | 'powershell';
  rememberWindow: boolean;
  alwaysOnTop: boolean;
  hotkey: string;
  windowsTerminalInstalled: boolean;
  /** The chosen hotkey couldn't be registered: another app already uses it. */
  hotkeyTaken: boolean;
}

interface TinyAgentBridge {
  windowControls: WindowControlsBridge;
  getAppSettings: () => Promise<AppSettingsView>;
  setAppSettings: (change: Partial<Omit<AppSettingsView, 'windowsTerminalInstalled' | 'hotkeyTaken'>>) => Promise<AppSettingsView>;
  getConfig: () => Promise<{ workingDirectoryByAccount: Record<string, string>; dangerouslySkipPermissions: Record<string, boolean>; pinnedSessions: Record<string, boolean> }>;
  getAppVersion: () => Promise<string>;
  setAccountWorkingDirectory: (name: string, path: string) => Promise<void>;
  pickWorkingDirectory: () => Promise<string | null>;
  setDangerousSkipPermissions: (name: string, enabled: boolean) => Promise<void>;
  setSessionPinned: (sessionId: string, pinned: boolean) => Promise<void>;

  getAccounts: () => Promise<AccountEntry[]>;
  submitApiKey: (name: string, key: string) => Promise<{ ok: boolean; message?: string }>;
  launchOAuthLogin: (name: string) => Promise<{ ok: boolean; message?: string }>;
  removeAccount: (name: string) => Promise<{ ok: boolean; message?: string }>;
  startNewSession: (name: string) => Promise<{ ok: boolean; message?: string }>;
  onAccountsChanged: (callback: (accounts: AccountEntry[]) => void) => () => void;

  getSessions: () => Promise<SessionSummary[]>;
  resumeSession: (options: { filePath: string; sourceAccount: string; targetAccount: string; sessionId: string; cwd: string }) => Promise<{ ok: boolean; message?: string }>;
  deleteSession: (options: { filePath: string; accountName: string }) => Promise<{ ok: boolean; message?: string }>;
  deleteSessions: (targets: { filePath: string; accountName: string }[]) =>
    Promise<{ ok: boolean; deletedCount: number; notFoundCount: number; failedCount: number; message: string }>;
  moveSessions: (targets: { filePath: string; sourceAccountName: string }[], targetAccountName: string) =>
    Promise<{ ok: boolean; movedCount: number; identicalCount: number; conflictCount: number; errorCount: number; message: string }>;
}

interface Window {
  tinyAgent: TinyAgentBridge;
}
