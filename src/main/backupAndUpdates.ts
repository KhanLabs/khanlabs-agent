/**
 * Back up and restore, and the check for a new release on GitHub.
 *
 * A backup is one JSON file: the account list (names and how each signs in),
 * the app's settings (working folders, pins, skip-permissions, the Settings
 * panel's choices) and the look-and-feel choices the renderer keeps. It never
 * holds an API key, a login, a config folder path or a window position: keys
 * and logins stay on the PC they were made on, and paths and positions don't
 * carry over to another PC.
 */
import { app, dialog, ipcMain, net, shell } from 'electron';
import { readFileSync, writeFileSync } from 'node:fs';
import { loadConfig, saveConfig, DEFAULT_APP_SETTINGS, type AppSettings } from './config';
import { readAccounts } from './ipc/registryWatcher';
import { runStoreRoot } from './storeRoot';
import { HOTKEYS, reapplyAppSettings, type WindowHooks } from './appSettings';

const BACKUP_KIND = 'khanlabs-tiny-agent-backup';
const RELEASES_API = 'https://api.github.com/repos/KhanLabs/khanlabs-agent/releases/latest';
const RELEASES_PAGE_PREFIX = 'https://github.com/KhanLabs/khanlabs-agent/releases/';

/** Renderer-side look-and-feel keys that travel in a backup (all plain strings). */
const RENDERER_KEYS = new Set([
  'ao-theme', 'ao-accent', 'ao-text-size', 'ao-reduce-motion',
  'ao-show-preview', 'ao-show-paths', 'ao-group-by', 'ao-sort-order', 'ao-rail-collapsed',
]);

function cleanRendererPrefs(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (RENDERER_KEYS.has(key) && typeof value === 'string' && value.length <= 40) out[key] = value;
  }
  return out;
}

function stringMap<T>(raw: unknown, keep: (v: unknown) => v is T): Record<string, T> {
  const out: Record<string, T> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (keep(value)) out[key] = value;
  }
  return out;
}

const isString = (v: unknown): v is string => typeof v === 'string';
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';

export function registerBackupIpc(hooks: WindowHooks): void {
  ipcMain.handle('backup:save', async (_event, rendererPrefs: unknown) => {
    const win = hooks.getWindow();
    const stamp = new Date().toISOString().slice(0, 10);
    const options = {
      title: 'Save a Tiny Agent backup',
      defaultPath: `tiny-agent-backup-${stamp}.json`,
      filters: [{ name: 'Tiny Agent backup', extensions: ['json'] }],
    };
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return { ok: false, cancelled: true, message: '' };

    const config = loadConfig();
    const { windowBounds: _bounds, windowMaximized: _max, windowLayout: _layout, ...appSettings } = config.appSettings;
    const backup = {
      kind: BACKUP_KIND,
      version: 1,
      appVersion: app.getVersion(),
      savedAt: new Date().toISOString(),
      // names and sign-in kind only: no keys, no config folder paths
      accounts: readAccounts(runStoreRoot()).map((a) => ({ name: a.name, mode: a.mode })),
      workingDirectoryByAccount: config.workingDirectoryByAccount,
      dangerouslySkipPermissions: config.dangerouslySkipPermissions,
      pinnedSessions: config.pinnedSessions,
      appSettings,
      appearance: cleanRendererPrefs(rendererPrefs),
    };
    try {
      writeFileSync(result.filePath, JSON.stringify(backup, null, 2), 'utf8');
      return { ok: true, message: `Backup saved: ${result.filePath}` };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : 'Could not save the backup.' };
    }
  });

  ipcMain.handle('backup:restore', async () => {
    const win = hooks.getWindow();
    const options = {
      title: 'Restore a Tiny Agent backup',
      properties: ['openFile'] as Array<'openFile'>,
      filters: [{ name: 'Tiny Agent backup', extensions: ['json'] }],
    };
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    if (result.canceled || result.filePaths.length === 0) return { ok: false, cancelled: true, message: '' };

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(readFileSync(result.filePaths[0], 'utf8'));
    } catch {
      return { ok: false, message: 'That file isn\'t a Tiny Agent backup.' };
    }
    if (!parsed || parsed.kind !== BACKUP_KIND) {
      return { ok: false, message: 'That file isn\'t a Tiny Agent backup.' };
    }

    const current = loadConfig();
    const rawSettings = (parsed.appSettings && typeof parsed.appSettings === 'object' ? parsed.appSettings : {}) as Record<string, unknown>;
    const restoredSettings: AppSettings = {
      ...current.appSettings,
      startWithWindows: isBool(rawSettings.startWithWindows) ? rawSettings.startWithWindows : current.appSettings.startWithWindows,
      closeToTray: isBool(rawSettings.closeToTray) ? rawSettings.closeToTray : current.appSettings.closeToTray,
      rememberWindow: isBool(rawSettings.rememberWindow) ? rawSettings.rememberWindow : current.appSettings.rememberWindow,
      alwaysOnTop: isBool(rawSettings.alwaysOnTop) ? rawSettings.alwaysOnTop : current.appSettings.alwaysOnTop,
      checkUpdates: isBool(rawSettings.checkUpdates) ? rawSettings.checkUpdates : current.appSettings.checkUpdates,
      terminal: rawSettings.terminal === 'cmd' || rawSettings.terminal === 'wt' || rawSettings.terminal === 'powershell'
        ? rawSettings.terminal : current.appSettings.terminal,
      hotkey: isString(rawSettings.hotkey) && HOTKEYS.includes(rawSettings.hotkey) ? rawSettings.hotkey : DEFAULT_APP_SETTINGS.hotkey,
    };
    saveConfig({
      // merged over what's here, so accounts only on this PC keep their entries
      workingDirectoryByAccount: { ...current.workingDirectoryByAccount, ...stringMap(parsed.workingDirectoryByAccount, isString) },
      dangerouslySkipPermissions: { ...current.dangerouslySkipPermissions, ...stringMap(parsed.dangerouslySkipPermissions, isBool) },
      pinnedSessions: { ...current.pinnedSessions, ...stringMap(parsed.pinnedSessions, isBool) },
      appSettings: restoredSettings,
    });
    reapplyAppSettings(hooks, current.appSettings);

    // Accounts can't be restored from a file: a login or API key never
    // leaves the PC it was made on. Say which ones need adding here.
    const here = new Set(readAccounts(runStoreRoot()).map((a) => a.name.toLowerCase()));
    const inBackup = Array.isArray(parsed.accounts) ? parsed.accounts as Array<Record<string, unknown>> : [];
    const missing = inBackup
      .filter((a) => isString(a.name) && !here.has(a.name.toLowerCase()))
      .map((a) => `${a.name as string} (${a.mode === 'api_env' ? 'API key' : 'OAuth login'})`);

    return {
      ok: true,
      appearance: cleanRendererPrefs(parsed.appearance),
      missingAccounts: missing,
      message: missing.length
        ? `Settings restored. Add these accounts with Add account to sign in on this PC: ${missing.join(', ')}.`
        : 'Settings restored.',
    };
  });
}

// ---------- update check ----------

function parseVersion(v: string): number[] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function isNewer(latest: string, current: string): boolean {
  const a = parseVersion(latest);
  const b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

export type UpdateResult =
  | { status: 'newer'; version: string; url: string }
  | { status: 'current'; version: string }
  | { status: 'none' }
  | { status: 'error'; message: string };

/** Asks GitHub for the newest published release. Sends nothing about you. */
export async function checkForUpdate(): Promise<UpdateResult> {
  try {
    const response = await net.fetch(RELEASES_API, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Tiny-Agent' },
    });
    if (response.status === 404) return { status: 'none' };
    if (!response.ok) return { status: 'error', message: `GitHub answered ${response.status}.` };
    const data = await response.json() as { tag_name?: unknown; html_url?: unknown; draft?: unknown; prerelease?: unknown };
    const tag = typeof data.tag_name === 'string' ? data.tag_name : '';
    const url = typeof data.html_url === 'string' && data.html_url.startsWith(RELEASES_PAGE_PREFIX)
      ? data.html_url
      : `${RELEASES_PAGE_PREFIX}latest`;
    if (!tag || data.draft === true || data.prerelease === true) return { status: 'none' };
    return isNewer(tag, app.getVersion())
      ? { status: 'newer', version: tag.replace(/^v/, ''), url }
      : { status: 'current', version: app.getVersion() };
  } catch {
    return { status: 'error', message: 'Couldn\'t reach GitHub.' };
  }
}

export function registerUpdateIpc(): void {
  ipcMain.handle('updates:check', () => checkForUpdate());
  // Only ever opens this repo's own releases page.
  ipcMain.handle('updates:openPage', (_event, url: unknown) => {
    if (typeof url === 'string' && url.startsWith(RELEASES_PAGE_PREFIX)) void shell.openExternal(url);
  });
}
