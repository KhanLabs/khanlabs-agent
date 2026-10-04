import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  accountRegistryPaths,
  ensureAccountConfigDir,
  readAccounts,
  removeAccountEntry,
  startRegistryWatch,
  upsertAccountEntry,
  watchForOAuthCompletion,
  type AccountRegistryPaths,
} from '../src/main/ipc/registryWatcher';

async function waitUntil(predicate: () => boolean, timeoutMs = 3000, intervalMs = 25): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('condition not met within timeout');
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

describe('accountRegistryPaths', () => {
  it('derives registry and accountsRoot from the store root', () => {
    const runStoreRoot = join('C:', 'fake', 'store');
    const paths = accountRegistryPaths(runStoreRoot);
    expect(paths.registry).toBe(join(runStoreRoot, 'claude', 'accounts.json'));
    expect(paths.accountsRoot).toBe(join(runStoreRoot, 'claude', 'accounts'));
  });
});

describe('registryWatcher read/write against a real temp dir', () => {
  let runStoreRoot: string;
  let paths: AccountRegistryPaths;

  beforeEach(async () => {
    runStoreRoot = await mkdtemp(join(tmpdir(), 'tiny-agent-registry-'));
    paths = accountRegistryPaths(runStoreRoot);
  });

  afterEach(async () => {
    await rm(runStoreRoot, { recursive: true, force: true });
  });

  describe('readAccounts', () => {
    it('returns an empty array when the registry file does not exist', () => {
      expect(readAccounts(runStoreRoot)).toEqual([]);
    });

    it('returns an empty array for malformed JSON instead of throwing', async () => {
      await mkdir(join(runStoreRoot, 'claude'), { recursive: true });
      await writeFile(paths.registry, '{ not valid json', 'utf8');
      expect(readAccounts(runStoreRoot)).toEqual([]);
    });

    it('returns an empty array when "accounts" is not an array', async () => {
      await mkdir(join(runStoreRoot, 'claude'), { recursive: true });
      await writeFile(paths.registry, JSON.stringify({ version: 1, accounts: 'nope' }), 'utf8');
      expect(readAccounts(runStoreRoot)).toEqual([]);
    });

    it('drops a null element but keeps sibling valid entries', async () => {
      await mkdir(join(runStoreRoot, 'claude'), { recursive: true });
      const valid = { name: 'primary', mode: 'config_dir', config_dir_path: 'x' };
      await writeFile(paths.registry, JSON.stringify({ version: 1, accounts: [null, valid] }), 'utf8');
      expect(readAccounts(runStoreRoot)).toEqual([valid]);
    });

    it('drops an entry missing a name but keeps sibling valid entries', async () => {
      await mkdir(join(runStoreRoot, 'claude'), { recursive: true });
      const valid = { name: 'primary', mode: 'config_dir', config_dir_path: 'x' };
      await writeFile(
        paths.registry,
        JSON.stringify({ version: 1, accounts: [{ mode: 'config_dir', config_dir_path: 'y' }, valid] }),
        'utf8',
      );
      expect(readAccounts(runStoreRoot)).toEqual([valid]);
    });

    it('drops an entry with an invalid mode but keeps sibling valid entries', async () => {
      await mkdir(join(runStoreRoot, 'claude'), { recursive: true });
      const valid = { name: 'primary', mode: 'api_env', secret_key: 'ANTHROPIC_API_KEY__primary__ABCDEFGH' };
      await writeFile(
        paths.registry,
        JSON.stringify({ version: 1, accounts: [{ name: 'broken', mode: 'bogus' }, valid] }),
        'utf8',
      );
      expect(readAccounts(runStoreRoot)).toEqual([valid]);
    });

    it('drops a plain string element in the array', async () => {
      await mkdir(join(runStoreRoot, 'claude'), { recursive: true });
      const valid = { name: 'primary', mode: 'config_dir', config_dir_path: 'x' };
      await writeFile(paths.registry, JSON.stringify({ version: 1, accounts: ['not-an-object', valid] }), 'utf8');
      expect(readAccounts(runStoreRoot)).toEqual([valid]);
    });
  });

  describe('upsertAccountEntry', () => {
    it('creates the registry file and adds a new config_dir account', async () => {
      const entry = await upsertAccountEntry(paths, { name: 'primary', mode: 'config_dir', configDirPath: 'C:\\accounts\\primary' });
      expect(entry).toEqual({ name: 'primary', mode: 'config_dir', config_dir_path: 'C:\\accounts\\primary' });
      expect(readAccounts(runStoreRoot)).toEqual([entry]);
    });

    it('adds a new api_env account with a secret_key, no config_dir_path', async () => {
      const entry = await upsertAccountEntry(paths, { name: 'ci', mode: 'api_env', secretKey: 'ANTHROPIC_API_KEY__ci__ABCDEFGH' });
      expect(entry.secret_key).toBe('ANTHROPIC_API_KEY__ci__ABCDEFGH');
      expect(entry.config_dir_path).toBeUndefined();
    });

    it('accumulates multiple distinct accounts', async () => {
      await upsertAccountEntry(paths, { name: 'primary', mode: 'config_dir', configDirPath: 'a' });
      await upsertAccountEntry(paths, { name: 'secondary', mode: 'config_dir', configDirPath: 'b' });
      const names = readAccounts(runStoreRoot).map((a) => a.name).sort();
      expect(names).toEqual(['primary', 'secondary']);
    });

    it('replaces an existing entry in place rather than duplicating it', async () => {
      await upsertAccountEntry(paths, { name: 'primary', mode: 'config_dir', configDirPath: 'old-path' });
      await upsertAccountEntry(paths, { name: 'primary', mode: 'config_dir', configDirPath: 'new-path' });
      const accounts = readAccounts(runStoreRoot);
      expect(accounts).toHaveLength(1);
      expect(accounts[0].config_dir_path).toBe('new-path');
    });

    it('rejects an invalid account name without writing anything', async () => {
      await expect(upsertAccountEntry(paths, { name: '../escape', mode: 'config_dir', configDirPath: 'x' })).rejects.toThrow();
      expect(existsSync(paths.registry)).toBe(false);
    });

    it('rejects a registry file with a mismatched version', async () => {
      await mkdir(join(runStoreRoot, 'claude'), { recursive: true });
      await writeFile(paths.registry, JSON.stringify({ version: 2, accounts: [] }), 'utf8');
      await expect(
        upsertAccountEntry(paths, { name: 'primary', mode: 'config_dir', configDirPath: 'x' }),
      ).rejects.toThrow(/version mismatch/);
    });

    it('writes valid, re-readable JSON with a version field', async () => {
      await upsertAccountEntry(paths, { name: 'primary', mode: 'config_dir', configDirPath: 'x' });
      const raw = JSON.parse(await readFile(paths.registry, 'utf8'));
      expect(raw.version).toBe(1);
      expect(Array.isArray(raw.accounts)).toBe(true);
    });
  });

  describe('removeAccountEntry', () => {
    it('removes an existing account and returns it as "previous"', async () => {
      await upsertAccountEntry(paths, { name: 'primary', mode: 'config_dir', configDirPath: 'x' });
      const result = await removeAccountEntry(paths, 'primary');
      expect(result.removed).toBe(true);
      expect(result.previous?.name).toBe('primary');
      expect(readAccounts(runStoreRoot)).toEqual([]);
    });

    it('leaves other accounts untouched', async () => {
      await upsertAccountEntry(paths, { name: 'primary', mode: 'config_dir', configDirPath: 'x' });
      await upsertAccountEntry(paths, { name: 'secondary', mode: 'config_dir', configDirPath: 'y' });
      await removeAccountEntry(paths, 'primary');
      const names = readAccounts(runStoreRoot).map((a) => a.name);
      expect(names).toEqual(['secondary']);
    });

    it('returns removed:false for a name that is not registered', async () => {
      await upsertAccountEntry(paths, { name: 'primary', mode: 'config_dir', configDirPath: 'x' });
      const result = await removeAccountEntry(paths, 'nobody');
      expect(result).toEqual({ removed: false, previous: null });
    });

    it('returns removed:false when the registry file does not exist yet', async () => {
      const result = await removeAccountEntry(paths, 'primary');
      expect(result).toEqual({ removed: false, previous: null });
    });

    it('rejects an invalid account name', async () => {
      await expect(removeAccountEntry(paths, '..')).rejects.toThrow();
    });
  });

  describe('ensureAccountConfigDir', () => {
    it('creates and returns a directory under accountsRoot', async () => {
      const dir = await ensureAccountConfigDir(paths, 'primary');
      expect(dir).toBe(join(paths.accountsRoot, 'primary'));
      expect(existsSync(dir)).toBe(true);
    });

    it('is idempotent when called twice for the same name', async () => {
      const first = await ensureAccountConfigDir(paths, 'primary');
      const second = await ensureAccountConfigDir(paths, 'primary');
      expect(second).toBe(first);
      expect(existsSync(second)).toBe(true);
    });
  });

  describe('startRegistryWatch', () => {
    it('attaches even on a fresh install (claude dir missing yet) and still notices an account registered afterward', async () => {
      // fs.watch's Windows backend reports change paths in long-path form
      // via ReadDirectoryChangesW; os.tmpdir() (and so runStoreRoot here)
      // can be a short 8.3 alias, and libuv's internal prefix-match between
      // the two forms aborts the whole process rather than throwing a
      // catchable JS error. realpathSync.native (unlike plain realpathSync)
      // resolves 8.3 segments, so watching through it sidesteps the mismatch.
      const watchRoot = realpathSync.native(runStoreRoot);

      // Mirrors app launch on a brand-new install: nothing under
      // runStoreRoot exists yet when the watch is set up.
      expect(existsSync(join(watchRoot, 'claude'))).toBe(false);

      const notifications: ReturnType<typeof readAccounts>[] = [];
      const stop = startRegistryWatch(watchRoot, (accounts) => {
        notifications.push(accounts);
      });

      try {
        // The watch must create its own directory rather than silently
        // skipping attachment when it doesn't find one already there.
        expect(existsSync(join(watchRoot, 'claude'))).toBe(true);

        // Mirrors authCompleteCli.js: a separate process registers the
        // account well after this watch was already set up.
        await upsertAccountEntry(paths, { name: 'primary', mode: 'config_dir', configDirPath: 'x' });

        await waitUntil(() => notifications.some((accounts) => accounts.some((a) => a.name === 'primary')));
      } finally {
        stop();
      }
    });
  });

  describe('watchForOAuthCompletion', () => {
    it('registers the account once the credentials file appears, independent of the launched terminal', async () => {
      const configDir = await ensureAccountConfigDir(paths, 'fresh');

      watchForOAuthCompletion(paths, 'fresh', configDir, 25, 3000);

      // Simulates `claude`'s own OAuth flow writing credentials mid-login,
      // well after the watch was already set up — never touches a terminal.
      await new Promise((resolve) => setTimeout(resolve, 60));
      await writeFile(join(configDir, '.credentials.json'), '{"token":"x"}', 'utf8');

      await waitUntil(() => readAccounts(runStoreRoot).some((a) => a.name === 'fresh'));
      expect(readAccounts(runStoreRoot)).toEqual([{ name: 'fresh', mode: 'config_dir', config_dir_path: configDir }]);
    });

    it('ignores a pre-existing credentials file from before a re-login, only firing once it actually changes', async () => {
      const configDir = await ensureAccountConfigDir(paths, 'refresh');
      await writeFile(join(configDir, '.credentials.json'), '{"token":"old"}', 'utf8');

      watchForOAuthCompletion(paths, 'refresh', configDir, 25, 3000);

      // A few ticks against the untouched, already-there file — must not
      // register on the stale baseline alone.
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(readAccounts(runStoreRoot)).toEqual([]);

      await writeFile(join(configDir, '.credentials.json'), '{"token":"new"}', 'utf8');
      await waitUntil(() => readAccounts(runStoreRoot).some((a) => a.name === 'refresh'));
    });

    it('gives up after the timeout and registers nothing for an abandoned login', async () => {
      const configDir = await ensureAccountConfigDir(paths, 'abandoned');

      watchForOAuthCompletion(paths, 'abandoned', configDir, 20, 100);

      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(readAccounts(runStoreRoot)).toEqual([]);
    });
  });
});
