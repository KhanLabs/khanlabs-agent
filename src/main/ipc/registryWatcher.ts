import { existsSync, mkdirSync, readFileSync, statSync, watch, type FSWatcher } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isValidAccountName, resolveAccountPath } from './accountValidation';

export interface AccountEntry {
  name: string;
  mode: 'config_dir' | 'api_env';
  config_dir_path?: string;
  secret_key?: string;
}

type Listener = (accounts: AccountEntry[]) => void;

let watcher: FSWatcher | null = null;
let lastMtimeMs = 0;
const listeners = new Set<Listener>();

function registryPath(runStoreRoot: string): string {
  return join(runStoreRoot, 'claude', 'accounts.json');
}

export function readAccounts(runStoreRoot: string): AccountEntry[] {
  const path = registryPath(runStoreRoot);
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    if (!Array.isArray(parsed.accounts)) return [];
    // Filter at this single read boundary rather than trusting every element:
    // every downstream consumer (withEmails, scanAllSessions/withDefaultAccount,
    // moveSessionToAccount/deleteSessionFile) directly reads .mode/.name/
    // .config_dir_path off each entry with no guard, so one malformed element
    // (null, a bare string, a wrong-shaped object) would throw a TypeError out
    // of their .map()/.some()/.find() and abort the ENTIRE accounts/sessions
    // list — hiding every account, not just the bad one. Drop anything that
    // isn't a well-formed entry (non-fatal, one diagnostic per drop).
    return (parsed.accounts as unknown[]).filter((entry): entry is AccountEntry => {
      if (typeof entry !== 'object' || entry === null) {
        console.error('readAccounts: dropping malformed account entry (not an object):', entry);
        return false;
      }
      const { name, mode } = entry as { name?: unknown; mode?: unknown };
      if (typeof name !== 'string' || name.length === 0) {
        console.error('readAccounts: dropping account entry with missing or non-string name:', entry);
        return false;
      }
      if (mode !== 'config_dir' && mode !== 'api_env') {
        console.error(`readAccounts: dropping account entry "${name}" with invalid mode:`, mode);
        return false;
      }
      return true;
    });
  } catch {
    return [];
  }
}

/**
 * Watches accounts.json by mtime (mirrors the statusline script's approach)
 * rather than re-shelling to the CLI on a timer, so polling stays cheap.
 */
export function startRegistryWatch(runStoreRoot: string, onChange: Listener): () => void {
  listeners.add(onChange);
  const path = registryPath(runStoreRoot);

  if (!watcher) {
    try {
      lastMtimeMs = existsSync(path) ? statSync(path).mtimeMs : 0;
    } catch {
      lastMtimeMs = 0;
    }
    // Watch the containing directory, not the file itself — the file may
    // not exist yet on a fresh install, and atomic-rename writes replace
    // the inode, which some platforms report inconsistently if watched
    // directly. Created eagerly (mirrors DIR_MODE below) rather than only
    // relying on it existing already — this runs once at app launch, and on
    // a fresh install (no accounts yet) the dir wouldn't exist at that
    // moment, so the guard below would skip attaching the watcher and, since
    // nothing ever retries, every account added for the rest of that run
    // would silently never reach the UI.
    const dir = join(runStoreRoot, 'claude');
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
    } catch {
      // best-effort; existsSync below still guards a failed mkdir
    }
    if (existsSync(dir)) {
      watcher = watch(dir, { persistent: false }, () => {
        try {
          const mtimeMs = statSync(path).mtimeMs;
          if (mtimeMs === lastMtimeMs) return;
          lastMtimeMs = mtimeMs;
        } catch {
          return;
        }
        const accounts = readAccounts(runStoreRoot);
        for (const listener of listeners) listener(accounts);
      });
    }
  }

  return () => {
    listeners.delete(onChange);
    if (listeners.size === 0 && watcher) {
      watcher.close();
      watcher = null;
    }
  };
}

// ---- write side: register/update an account -------------------------------
//
// Ported from the backend's src/claude/accountRegistry.ts (accountRegistryPaths,
// upsertAccount, ensureAccountConfigDir, withAccountRegistryLock) so this app
// can register accounts itself instead of shelling out to a sibling backend
// checkout — the previous design meant "Add via API key" and "Launch OAuth
// login" were the only two features in the entire app that couldn't work
// without one, and silently broke (with a confusing unrelated stack trace)
// whenever that backend wasn't where the default guess expected it.

const REGISTRY_VERSION = 1 as const;
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;

export interface AccountRegistryPaths {
  registry: string;
  accountsRoot: string;
}

export function accountRegistryPaths(runStoreRoot: string): AccountRegistryPaths {
  const root = join(runStoreRoot, 'claude');
  return { registry: join(root, 'accounts.json'), accountsRoot: join(root, 'accounts') };
}

interface RegistryFile {
  version: 1;
  accounts: AccountEntry[];
}

class AccountRegistryVersionError extends Error {}

async function loadRegistryForWrite(paths: AccountRegistryPaths): Promise<RegistryFile> {
  let raw: string;
  try {
    raw = await readFile(paths.registry, 'utf8');
  } catch {
    return { version: REGISTRY_VERSION, accounts: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { version: REGISTRY_VERSION, accounts: [] };
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return { version: REGISTRY_VERSION, accounts: [] };
  }
  const version = (parsed as { version?: unknown }).version;
  if (version !== REGISTRY_VERSION) {
    throw new AccountRegistryVersionError(`claude account registry version mismatch (observed: ${String(version)})`);
  }
  const accounts = (parsed as { accounts?: unknown }).accounts;
  return { version: REGISTRY_VERSION, accounts: Array.isArray(accounts) ? (accounts as AccountEntry[]) : [] };
}

async function writeRegistryAtomic(paths: AccountRegistryPaths, file: RegistryFile): Promise<void> {
  await mkdir(dirname(paths.registry), { recursive: true, mode: DIR_MODE });
  const tmp = `${paths.registry}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, `${JSON.stringify(file, null, 2)}\n`, { mode: FILE_MODE });
  try {
    await rename(tmp, paths.registry);
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw error;
  }
}

const registryLocks = new Map<string, Promise<void>>();

/** Serializes concurrent writers within this process against the same file. */
async function withAccountRegistryLock<T>(paths: AccountRegistryPaths, fn: () => Promise<T>): Promise<T> {
  const previous = registryLocks.get(paths.registry) ?? Promise.resolve();
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => released);
  registryLocks.set(paths.registry, tail);
  try {
    await previous;
    return await fn();
  } finally {
    release();
    if (registryLocks.get(paths.registry) === tail) {
      registryLocks.delete(paths.registry);
    }
  }
}

export type UpsertAccountInput =
  | { name: string; mode: 'config_dir'; configDirPath: string }
  | { name: string; mode: 'api_env'; secretKey: string };

export async function upsertAccountEntry(paths: AccountRegistryPaths, input: UpsertAccountInput): Promise<AccountEntry> {
  if (!isValidAccountName(input.name)) {
    throw new Error(`invalid account name: ${JSON.stringify(input.name)}`);
  }
  return withAccountRegistryLock(paths, async () => {
    const file = await loadRegistryForWrite(paths);
    const accounts = [...file.accounts];
    const previousIndex = accounts.findIndex((entry) => entry.name === input.name);
    const next: AccountEntry = {
      name: input.name,
      mode: input.mode,
    };
    if (input.mode === 'config_dir') {
      next.config_dir_path = input.configDirPath;
    } else {
      next.secret_key = input.secretKey;
    }
    if (previousIndex === -1) accounts.push(next);
    else accounts[previousIndex] = next;
    await writeRegistryAtomic(paths, { version: REGISTRY_VERSION, accounts });
    return next;
  });
}

/** Creates (if needed) and returns the account's config_dir path. */
export async function ensureAccountConfigDir(paths: AccountRegistryPaths, name: string): Promise<string> {
  const target = resolveAccountPath(paths.accountsRoot, name);
  await mkdir(target, { recursive: true, mode: DIR_MODE });
  return target;
}

export interface RemoveAccountResult {
  removed: boolean;
  previous: AccountEntry | null;
}

/**
 * Unregisters an account — removes its accounts.json entry only. Never
 * touches config_dir: the login/session history that lives there is exactly
 * what makes a mistaken removal recoverable (re-add the same name later and
 * it's picked back up), matching the backend's own `auth remove` default.
 */
export async function removeAccountEntry(paths: AccountRegistryPaths, name: string): Promise<RemoveAccountResult> {
  if (!isValidAccountName(name)) {
    throw new Error(`invalid account name: ${JSON.stringify(name)}`);
  }
  return withAccountRegistryLock(paths, async () => {
    const file = await loadRegistryForWrite(paths);
    const accounts = [...file.accounts];
    const index = accounts.findIndex((entry) => entry.name === name);
    if (index === -1) return { removed: false, previous: null };
    const previous = accounts[index]!;
    accounts.splice(index, 1);
    await writeRegistryAtomic(paths, { version: REGISTRY_VERSION, accounts });
    return { removed: true, previous };
  });
}

const OAUTH_CREDENTIAL_POLL_INTERVAL_MS = 1000;
const OAUTH_CREDENTIAL_POLL_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * The launched terminal's own registration step only runs if `claude` exits
 * normally *and* the window stays open long enough for the next line to
 * run — closing the window as soon as login/chat looks like it's working
 * (easy to do, since nothing in `claude` itself prompts you to type /exit)
 * kills the whole process tree first and silently skips it. Watching the
 * account's own credentials file sidesteps that: it's the actual signal
 * Anthropic's login succeeded, written by `claude` itself, independent of
 * whatever happens to the terminal afterward. Registering twice (this and
 * the terminal script's own registration call, if it does get to run) is
 * harmless — upsertAccountEntry replaces the same entry in place either way.
 * Bounded by a timeout so an abandoned login (window closed before ever
 * logging in, or never finished) just stops polling rather than watching
 * forever; a config_dir with no credentials file is correctly never
 * registered.
 */
export function watchForOAuthCompletion(
  paths: AccountRegistryPaths,
  name: string,
  configDir: string,
  pollIntervalMs = OAUTH_CREDENTIAL_POLL_INTERVAL_MS,
  timeoutMs = OAUTH_CREDENTIAL_POLL_TIMEOUT_MS,
): void {
  const credentialsPath = join(configDir, '.credentials.json');
  const baselineMtimeMs = (() => {
    try {
      return statSync(credentialsPath).mtimeMs;
    } catch {
      return 0;
    }
  })();
  const deadline = Date.now() + timeoutMs;

  const tick = async (): Promise<void> => {
    let mtimeMs = 0;
    try {
      mtimeMs = statSync(credentialsPath).mtimeMs;
    } catch {
      // not written (yet, or ever) — keep polling until the deadline
    }
    if (mtimeMs !== 0 && mtimeMs !== baselineMtimeMs) {
      try {
        await upsertAccountEntry(paths, { name, mode: 'config_dir', configDirPath: configDir });
      } catch {
        // best-effort — the terminal script's own registration call is still a fallback
      }
      return;
    }
    if (Date.now() >= deadline) return;
    setTimeout(() => void tick(), pollIntervalMs);
  };

  void tick();
}
