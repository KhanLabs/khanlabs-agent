import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

/**
 * Trimmed port of the backend's src/auth/userSecrets.ts — save and unset
 * only (this app never needs to load secrets into a worker env). Same
 * on-disk format: an .env-style file, comments/blank lines and unrelated
 * keys preserved, atomic write, 0o600 file / 0o700 dir.
 */
const SECRETS_FILE_MODE = 0o600;
const SECRETS_DIR_MODE = 0o700;
const KEY_VALUE_PATTERN = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/;

export function resolveSecretsPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.KHANLABS_SECRETS_FILE?.trim();
  if (override) return resolve(override);
  return join(homedir(), '.config', 'khanlabs', 'secrets.env');
}

type FileEntry =
  | { kind: 'key'; key: string; rawValue: string; value: string }
  | { kind: 'other'; raw: string };

// Serializes this process's own writers against the same secrets file.
// Each save/unset is a full read -> mutate -> tmp-write -> rename, which is
// not atomic across calls: two concurrent calls (e.g. adding two api_env
// accounts back to back) would both read the old file and the later rename
// would win, silently losing the earlier change. This also closes the
// same-millisecond tmp-name collision, since same-path calls no longer
// overlap. Mirrors registryWatcher.ts's withAccountRegistryLock, keyed by the
// resolved secrets path.
const secretsLocks = new Map<string, Promise<void>>();

async function withSecretsLock<T>(path: string, fn: () => Promise<T>): Promise<T> {
  const previous = secretsLocks.get(path) ?? Promise.resolve();
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => released);
  secretsLocks.set(path, tail);
  try {
    await previous;
    return await fn();
  } finally {
    release();
    if (secretsLocks.get(path) === tail) {
      secretsLocks.delete(path);
    }
  }
}

export async function saveUserSecret(key: string, value: string, path: string): Promise<void> {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error(`invalid env-style key: ${key}`);
  if (value.includes('\n') || value.includes('\r')) {
    throw new Error('secret values must not contain newlines');
  }

  return withSecretsLock(path, async () => {
    const dir = dirname(path);
    await mkdir(dir, { recursive: true, mode: SECRETS_DIR_MODE });
    if (process.platform !== 'win32') {
      try {
        const info = await stat(dir);
        if ((info.mode & 0o777) !== SECRETS_DIR_MODE) await chmod(dir, SECRETS_DIR_MODE);
      } catch {
        // best-effort, matches backend behavior
      }
    }

    let entries: FileEntry[] = [];
    if (existsSync(path)) {
      entries = parseSecretsText(await readFile(path, 'utf8'));
    }

    const formattedValue = formatValue(value);
    let replaced = false;
    for (const entry of entries) {
      if (entry.kind === 'key' && entry.key === key) {
        entry.rawValue = formattedValue;
        entry.value = value;
        replaced = true;
      }
    }
    if (!replaced) entries.push({ kind: 'key', key, rawValue: formattedValue, value });

    const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmp, serializeSecrets(entries), { mode: SECRETS_FILE_MODE });
    try {
      await chmod(tmp, SECRETS_FILE_MODE);
    } catch {
      // best-effort
    }
    await rename(tmp, path);
  });
}

/** Removes a key from the secrets file if present. Returns whether one was actually removed. */
export async function unsetUserSecret(key: string, path: string): Promise<boolean> {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error(`invalid env-style key: ${key}`);

  return withSecretsLock(path, async () => {
    if (!existsSync(path)) return false;

    const entries = parseSecretsText(await readFile(path, 'utf8'));
    const before = entries.length;
    const filtered = entries.filter((entry) => entry.kind !== 'key' || entry.key !== key);
    if (filtered.length === before) return false;

    const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmp, serializeSecrets(filtered), { mode: SECRETS_FILE_MODE });
    try {
      await chmod(tmp, SECRETS_FILE_MODE);
    } catch {
      // best-effort
    }
    await rename(tmp, path);
    return true;
  });
}

function parseSecretsText(text: string): FileEntry[] {
  const entries: FileEntry[] = [];
  const lines = text.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  for (const line of lines) {
    const match = line.match(KEY_VALUE_PATTERN);
    if (!match) {
      entries.push({ kind: 'other', raw: line });
      continue;
    }
    const [, key, rawValue] = match;
    entries.push({ kind: 'key', key: key!, rawValue: rawValue!, value: unquote(rawValue!) });
  }
  return entries;
}

function serializeSecrets(entries: FileEntry[]): string {
  const out = entries.map((entry) => (entry.kind === 'key' ? `${entry.key}=${entry.rawValue}` : entry.raw));
  return `${out.join('\n')}\n`;
}

function formatValue(value: string): string {
  if (value === '') return '';
  if (/[\s"'#=]/.test(value)) {
    return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  }
  return value;
}

function unquote(value: string): string {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return value.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
  }
  return value;
}
