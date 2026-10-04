import { app } from 'electron';
import { join } from 'node:path';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';

export { runStoreRoot } from './storeRoot';

interface InstallerConfig {
  /** Per-account name -> the folder "Start new session" launches a terminal in for that account. */
  workingDirectoryByAccount: Record<string, string>;
  /** Per-account name -> whether new/resumed terminal sessions launch with `claude --dangerously-skip-permissions`. */
  dangerouslySkipPermissions: Record<string, boolean>;
  /**
   * Per-sessionId (not per-filePath/account) -> whether it's pinned. Keyed by
   * sessionId specifically so a pin survives a cross-account resume — that
   * moves the file and changes its owning account, but preserves sessionId.
   */
  pinnedSessions: Record<string, boolean>;
}

interface LoadedConfig extends InstallerConfig {
  /**
   * Present only when an old single-shared-directory config.json hasn't
   * been migrated to per-account yet — a transient read-time signal, never
   * itself written back (see saveConfig).
   */
  legacyWorkingDirectory?: string;
}

function configPath(): string {
  const dir = app.getPath('userData');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return join(dir, 'config.json');
}

const DEFAULT_CONFIG: LoadedConfig = { workingDirectoryByAccount: {}, dangerouslySkipPermissions: {}, pinnedSessions: {} };

export function loadConfig(): LoadedConfig {
  const path = configPath();
  if (!existsSync(path)) {
    return DEFAULT_CONFIG;
  }
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    const result: LoadedConfig = {
      workingDirectoryByAccount: parsed.workingDirectoryByAccount && typeof parsed.workingDirectoryByAccount === 'object'
        ? parsed.workingDirectoryByAccount
        : {},
      dangerouslySkipPermissions: parsed.dangerouslySkipPermissions && typeof parsed.dangerouslySkipPermissions === 'object'
        ? parsed.dangerouslySkipPermissions
        : {},
      pinnedSessions: parsed.pinnedSessions && typeof parsed.pinnedSessions === 'object'
        ? parsed.pinnedSessions
        : {},
    };
    // Old shape: a single `workingDirectory: string` shared by every
    // account. Surfaced here for migrateLegacyWorkingDirectory to consume —
    // never persisted forward as-is (saveConfig always strips it).
    if (typeof parsed.workingDirectory === 'string' && parsed.workingDirectory) {
      result.legacyWorkingDirectory = parsed.workingDirectory;
    }
    return result;
  } catch {
    return DEFAULT_CONFIG;
  }
}

/**
 * Merges into the existing saved config rather than overwriting wholesale —
 * callers only ever update one field at a time (a single account's working
 * directory, a single account's skip-permissions flag), and a blind
 * overwrite would silently drop the rest. Also where the legacy
 * `workingDirectory` key permanently drops out of the persisted file, once
 * loadConfig() has translated it into `legacyWorkingDirectory` for readers.
 */
export function saveConfig(partial: Partial<InstallerConfig>): void {
  const { legacyWorkingDirectory: _legacy, ...current } = loadConfig();
  // Atomic write (mirrors registryWatcher.ts's writeRegistryAtomic): write to
  // a tmp sibling then rename over the real file, so a process kill mid-write
  // (AV/EDR termination, forced restart, power loss) can never leave a
  // truncated config.json — loadConfig()'s catch-all would silently reset a
  // truncated file to DEFAULT_CONFIG, wiping every account's working
  // directory, skip-permissions flag, and all pinned sessions. Kept
  // synchronous: signature and all call sites are sync today.
  const path = configPath();
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify({ ...current, ...partial }, null, 2), 'utf8');
  try {
    renameSync(tmp, path);
  } catch (error) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // best-effort cleanup; surface the original rename failure below
    }
    throw error;
  }
}

/**
 * One-time migration for the old single-shared-directory config shape:
 * seeds the legacy value onto every currently-registered account that
 * doesn't yet have its own per-account entry, then persists — which also
 * drops the legacy key from the file (see saveConfig). Safe to call on
 * every `config:get`/`accounts:list`; it's a no-op once there's nothing
 * legacy left to migrate. If no accounts are registered yet, the legacy
 * value is left alone rather than discarded — nothing to migrate it onto.
 */
export function migrateLegacyWorkingDirectory(accountNames: string[]): void {
  const loaded = loadConfig();
  if (!loaded.legacyWorkingDirectory || accountNames.length === 0) return;
  const next = { ...loaded.workingDirectoryByAccount };
  for (const name of accountNames) {
    if (!(name in next)) next[name] = loaded.legacyWorkingDirectory;
  }
  saveConfig({ workingDirectoryByAccount: next });
}
