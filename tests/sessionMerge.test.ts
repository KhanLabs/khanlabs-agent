import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  deleteSessionFile,
  deleteSessionFiles,
  isContainedIn,
  moveSessionsToAccount,
  moveSessionToAccount,
} from '../src/main/ipc/sessionMerge';
import type { AccountEntry } from '../src/main/ipc/registryWatcher';

describe('isContainedIn', () => {
  const base = join('C:', 'Users', 'me', '.khanlabs', 'claude-accounts', 'primary', 'projects');

  it('accepts a file directly inside base', () => {
    expect(isContainedIn(base, join(base, 'proj1', 'sess.jsonl'))).toBe(true);
  });

  it('accepts a file in a deeply nested subdirectory', () => {
    expect(isContainedIn(base, join(base, 'a', 'b', 'c', 'sess.jsonl'))).toBe(true);
  });

  it('rejects a same-drive traversal outside base', () => {
    expect(isContainedIn(base, join(base, '..', '..', '..', 'secrets.env'))).toBe(false);
  });

  it('rejects a sibling directory that merely shares a name prefix', () => {
    // e.g. base = "...\projects", candidate = "...\projects-evil\x" — must not
    // pass on a naive string-prefix check without the separator boundary.
    expect(isContainedIn(base, join(`${base}-evil`, 'x'))).toBe(false);
  });

  it('rejects base itself (a directory is not "inside" itself)', () => {
    expect(isContainedIn(base, base)).toBe(false);
  });

  // The three bypasses empirically confirmed against the previous
  // relative().startsWith('..') check before this fix.
  it('rejects a different drive letter', () => {
    expect(isContainedIn(base, String.raw`D:\some\important\file.txt`)).toBe(false);
  });

  it('rejects a UNC path (including one that reaches this machine\'s own C: drive)', () => {
    expect(isContainedIn(base, String.raw`\\localhost\C$\Users\me\.ssh\id_rsa`)).toBe(false);
  });

  it('rejects a \\\\?\\ extended-length-prefixed path', () => {
    expect(isContainedIn(base, String.raw`\\?\C:\Users\me\.khanlabs\claude-accounts\primary\config.json`)).toBe(false);
  });
});

describe('deleteSessionFile', () => {
  let root: string;
  let configDir: string;
  let account: AccountEntry;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'tiny-agent-merge-'));
    configDir = join(root, 'account-primary');
    await mkdir(join(configDir, 'projects', 'proj1'), { recursive: true });
    account = { name: 'primary', mode: 'config_dir', config_dir_path: configDir };
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('deletes a real file inside the account\'s projects tree', async () => {
    const filePath = join(configDir, 'projects', 'proj1', 'sess.jsonl');
    await writeFile(filePath, '{}', 'utf8');

    const result = await deleteSessionFile([account], filePath, 'primary');
    expect(result).toBe('deleted');
    expect(existsSync(filePath)).toBe(false);
  });

  it('returns not_found for a legitimately-scoped path that does not exist', async () => {
    const filePath = join(configDir, 'projects', 'proj1', 'nope.jsonl');
    const result = await deleteSessionFile([account], filePath, 'primary');
    expect(result).toBe('not_found');
  });

  it('refuses to delete a real file outside the projects tree, and leaves it untouched', async () => {
    const outsideFile = join(root, 'outside.txt');
    await writeFile(outsideFile, 'do not delete me', 'utf8');

    const result = await deleteSessionFile([account], outsideFile, 'primary');
    expect(result).toBe('error');
    expect(existsSync(outsideFile)).toBe(true);
    expect(await readFile(outsideFile, 'utf8')).toBe('do not delete me');
  });

  it('returns error for an account with no config_dir_path (api_env mode)', async () => {
    const apiEnvAccount: AccountEntry = { name: 'ci', mode: 'api_env' };
    const result = await deleteSessionFile([apiEnvAccount], join(configDir, 'projects', 'proj1', 'sess.jsonl'), 'ci');
    expect(result).toBe('error');
  });
});

describe('moveSessionToAccount', () => {
  let root: string;
  let sourceDir: string;
  let targetDir: string;
  let accounts: AccountEntry[];

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'tiny-agent-merge-move-'));
    sourceDir = join(root, 'account-primary');
    targetDir = join(root, 'account-secondary');
    await mkdir(join(sourceDir, 'projects', 'proj1'), { recursive: true });
    await mkdir(join(targetDir, 'projects'), { recursive: true });
    accounts = [
      { name: 'primary', mode: 'config_dir', config_dir_path: sourceDir },
      { name: 'secondary', mode: 'config_dir', config_dir_path: targetDir },
    ];
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('moves a real session file into the mirrored path under the target account', async () => {
    const sourcePath = join(sourceDir, 'projects', 'proj1', 'sess.jsonl');
    await writeFile(sourcePath, '{"hello":"world"}', 'utf8');

    const result = await moveSessionToAccount(accounts, sourcePath, 'primary', 'secondary');
    expect(result).toBe('moved');
    expect(existsSync(sourcePath)).toBe(false);
    const targetPath = join(targetDir, 'projects', 'proj1', 'sess.jsonl');
    expect(await readFile(targetPath, 'utf8')).toBe('{"hello":"world"}');
  });

  it('refuses to move a file outside the source account\'s projects tree', async () => {
    const outsideFile = join(root, 'outside.txt');
    await writeFile(outsideFile, 'do not move me', 'utf8');

    const result = await moveSessionToAccount(accounts, outsideFile, 'primary', 'secondary');
    expect(result).toBe('error');
    expect(existsSync(outsideFile)).toBe(true);
  });

  it('reports identical and removes the source when the target already has byte-identical content', async () => {
    const sourcePath = join(sourceDir, 'projects', 'proj1', 'sess.jsonl');
    const targetPath = join(targetDir, 'projects', 'proj1', 'sess.jsonl');
    await writeFile(sourcePath, 'same-content', 'utf8');
    await mkdir(join(targetDir, 'projects', 'proj1'), { recursive: true });
    await writeFile(targetPath, 'same-content', 'utf8');

    const result = await moveSessionToAccount(accounts, sourcePath, 'primary', 'secondary');
    expect(result).toBe('identical');
    expect(existsSync(sourcePath)).toBe(false);
  });

  it('reports conflict and leaves both files untouched when target content differs', async () => {
    const sourcePath = join(sourceDir, 'projects', 'proj1', 'sess.jsonl');
    const targetPath = join(targetDir, 'projects', 'proj1', 'sess.jsonl');
    await writeFile(sourcePath, 'source-version', 'utf8');
    await mkdir(join(targetDir, 'projects', 'proj1'), { recursive: true });
    await writeFile(targetPath, 'target-version', 'utf8');

    const result = await moveSessionToAccount(accounts, sourcePath, 'primary', 'secondary');
    expect(result).toBe('conflict');
    expect(await readFile(sourcePath, 'utf8')).toBe('source-version');
    expect(await readFile(targetPath, 'utf8')).toBe('target-version');
  });

  it('still reports moved when removing the stale source fails after a successful rename', async () => {
    const sourcePath = join(sourceDir, 'projects', 'proj1', 'sess.jsonl');
    await writeFile(sourcePath, 'payload', 'utf8');
    const targetPath = join(targetDir, 'projects', 'proj1', 'sess.jsonl');

    // Simulate AV briefly locking the source right after the rename: the only
    // rm in the success path is the post-rename source cleanup.
    const rmSpy = vi.spyOn(fs, 'rm').mockRejectedValueOnce(
      Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }),
    );
    try {
      const result = await moveSessionToAccount(accounts, sourcePath, 'primary', 'secondary');
      // Data is safely at the target regardless of the source-cleanup failure.
      expect(result).toBe('moved');
      expect(await readFile(targetPath, 'utf8')).toBe('payload');
    } finally {
      rmSpy.mockRestore();
    }
  });

  it('cleans up the tmp file and reports error when the rename step fails', async () => {
    const sourcePath = join(sourceDir, 'projects', 'proj1', 'sess.jsonl');
    await writeFile(sourcePath, 'payload', 'utf8');

    const renameSpy = vi.spyOn(fs, 'rename').mockRejectedValueOnce(
      Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }),
    );
    try {
      const result = await moveSessionToAccount(accounts, sourcePath, 'primary', 'secondary');
      expect(result).toBe('error');

      // The stray tmp copy must not be left behind in the target tree.
      const targetProjDir = join(targetDir, 'projects', 'proj1');
      const leftovers = existsSync(targetProjDir)
        ? (await readdir(targetProjDir)).filter((f) => f.includes('.tmp.'))
        : [];
      expect(leftovers).toEqual([]);
      // The move didn't complete, so the source is left intact.
      expect(existsSync(sourcePath)).toBe(true);
    } finally {
      renameSpy.mockRestore();
    }
  });
});

describe('deleteSessionFiles', () => {
  let root: string;
  let primaryDir: string;
  let secondaryDir: string;
  let accounts: AccountEntry[];

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'tiny-agent-merge-bulk-delete-'));
    primaryDir = join(root, 'account-primary');
    secondaryDir = join(root, 'account-secondary');
    await mkdir(join(primaryDir, 'projects', 'proj1'), { recursive: true });
    await mkdir(join(secondaryDir, 'projects', 'proj1'), { recursive: true });
    accounts = [
      { name: 'primary', mode: 'config_dir', config_dir_path: primaryDir },
      { name: 'secondary', mode: 'config_dir', config_dir_path: secondaryDir },
    ];
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('deletes every target when all succeed, across accounts', async () => {
    const filePathA = join(primaryDir, 'projects', 'proj1', 'a.jsonl');
    const filePathB = join(secondaryDir, 'projects', 'proj1', 'b.jsonl');
    await writeFile(filePathA, '{}', 'utf8');
    await writeFile(filePathB, '{}', 'utf8');

    const result = await deleteSessionFiles(accounts, [
      { filePath: filePathA, accountName: 'primary' },
      { filePath: filePathB, accountName: 'secondary' },
    ]);
    expect(result).toEqual({ deleted: 2, notFound: 0, failed: 0 });
    expect(existsSync(filePathA)).toBe(false);
    expect(existsSync(filePathB)).toBe(false);
  });

  it('tallies not-found and failed outcomes separately from deleted', async () => {
    const existingPath = join(primaryDir, 'projects', 'proj1', 'a.jsonl');
    const missingPath = join(primaryDir, 'projects', 'proj1', 'missing.jsonl');
    const outsidePath = join(root, 'outside.txt');
    await writeFile(existingPath, '{}', 'utf8');
    await writeFile(outsidePath, 'do not delete me', 'utf8');

    const result = await deleteSessionFiles(accounts, [
      { filePath: existingPath, accountName: 'primary' },
      { filePath: missingPath, accountName: 'primary' },
      { filePath: outsidePath, accountName: 'primary' },
    ]);
    expect(result).toEqual({ deleted: 1, notFound: 1, failed: 1 });
    expect(existsSync(existingPath)).toBe(false);
    expect(existsSync(outsidePath)).toBe(true);
  });

  it('handles an empty target list', async () => {
    const result = await deleteSessionFiles(accounts, []);
    expect(result).toEqual({ deleted: 0, notFound: 0, failed: 0 });
  });
});

describe('moveSessionsToAccount', () => {
  let root: string;
  let sourceDir: string;
  let source2Dir: string;
  let targetDir: string;
  let accounts: AccountEntry[];

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'tiny-agent-merge-bulk-move-'));
    sourceDir = join(root, 'account-primary');
    source2Dir = join(root, 'account-tertiary');
    targetDir = join(root, 'account-secondary');
    await mkdir(join(sourceDir, 'projects', 'proj1'), { recursive: true });
    await mkdir(join(source2Dir, 'projects', 'proj1'), { recursive: true });
    await mkdir(join(targetDir, 'projects'), { recursive: true });
    accounts = [
      { name: 'primary', mode: 'config_dir', config_dir_path: sourceDir },
      { name: 'tertiary', mode: 'config_dir', config_dir_path: source2Dir },
      { name: 'secondary', mode: 'config_dir', config_dir_path: targetDir },
    ];
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('moves every target to the same destination account, from different source accounts', async () => {
    const pathA = join(sourceDir, 'projects', 'proj1', 'a.jsonl');
    const pathB = join(source2Dir, 'projects', 'proj1', 'b.jsonl');
    await writeFile(pathA, 'A', 'utf8');
    await writeFile(pathB, 'B', 'utf8');

    const result = await moveSessionsToAccount(
      accounts,
      [
        { filePath: pathA, sourceAccountName: 'primary' },
        { filePath: pathB, sourceAccountName: 'tertiary' },
      ],
      'secondary',
    );
    expect(result).toEqual({ moved: 2, identical: 0, conflict: 0, error: 0 });
    expect(existsSync(join(targetDir, 'projects', 'proj1', 'a.jsonl'))).toBe(true);
    expect(existsSync(join(targetDir, 'projects', 'proj1', 'b.jsonl'))).toBe(true);
  });

  it('tallies conflict and error outcomes separately from moved', async () => {
    const conflictSource = join(sourceDir, 'projects', 'proj1', 'conflict.jsonl');
    const conflictTarget = join(targetDir, 'projects', 'proj1', 'conflict.jsonl');
    const okSource = join(sourceDir, 'projects', 'proj1', 'ok.jsonl');
    const outsideSource = join(root, 'outside.txt');
    await mkdir(join(targetDir, 'projects', 'proj1'), { recursive: true });
    await writeFile(conflictSource, 'source-version', 'utf8');
    await writeFile(conflictTarget, 'target-version', 'utf8');
    await writeFile(okSource, 'ok', 'utf8');
    await writeFile(outsideSource, 'do not move me', 'utf8');

    const result = await moveSessionsToAccount(
      accounts,
      [
        { filePath: conflictSource, sourceAccountName: 'primary' },
        { filePath: okSource, sourceAccountName: 'primary' },
        { filePath: outsideSource, sourceAccountName: 'primary' },
      ],
      'secondary',
    );
    expect(result).toEqual({ moved: 1, identical: 0, conflict: 1, error: 1 });
    expect(existsSync(outsideSource)).toBe(true);
  });
});
