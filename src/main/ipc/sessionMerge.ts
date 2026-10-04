import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import type { AccountEntry } from './registryWatcher';

/**
 * True only if `candidate` resolves to a path strictly inside `base`.
 * `path.relative(base, candidate).startsWith('..')` looks equivalent but
 * isn't: on Windows it fails open for a different drive letter, a UNC path
 * (including `\\localhost\C$\...`, which reaches this same machine's C:
 * drive), or a `\\?\`-prefixed path — relative() returns those inputs
 * essentially unchanged instead of a `..`-prefixed path, so that check never
 * fires. Comparing resolved absolute paths has no such gap.
 */
export function isContainedIn(base: string, candidate: string): boolean {
  const resolvedBase = resolve(base);
  const resolvedCandidate = resolve(candidate);
  const baseWithSep = resolvedBase.endsWith(sep) ? resolvedBase : `${resolvedBase}${sep}`;
  return resolvedCandidate.startsWith(baseWithSep);
}

type MoveResult = 'moved' | 'identical' | 'conflict' | 'error';

/**
 * Moves exactly one session file from its current account into a target
 * account's `projects/` tree (same encoded-cwd subdirectory, preserved
 * verbatim — no path decoding needed since we already have the real path
 * from the session's own JSONL content). This is a move, not a copy: once
 * the target holds the live copy, the source account keeping its own is
 * exactly the stale-duplicate risk this feature exists to prevent. The one
 * exception is a genuine conflict — the target already has a *different*
 * file at that path (the two accounts independently advanced this same
 * session at some point) — where neither copy is touched rather than
 * guessing which to keep.
 */
export async function moveSessionToAccount(
  accounts: AccountEntry[],
  sourceFilePath: string,
  sourceAccountName: string,
  targetAccountName: string,
): Promise<MoveResult> {
  const source = accounts.find((account) => account.name === sourceAccountName);
  const target = accounts.find((account) => account.name === targetAccountName);
  if (!source?.config_dir_path || !target?.config_dir_path) return 'error';

  const sourceProjectsDir = join(source.config_dir_path, 'projects');
  if (!isContainedIn(sourceProjectsDir, sourceFilePath)) return 'error'; // sourceFilePath wasn't actually under this account
  const relativePath = relative(sourceProjectsDir, sourceFilePath);
  const targetFilePath = join(target.config_dir_path, 'projects', relativePath);

  return moveOneFile(sourceFilePath, targetFilePath);
}

type DeleteResult = 'deleted' | 'not_found' | 'error';

/**
 * Deletes exactly one session file, scoped to the account it claims to
 * belong to — mirrors moveSessionToAccount's containment check so the
 * renderer can never point this at an arbitrary path outside a known
 * account's projects/ tree.
 */
export async function deleteSessionFile(
  accounts: AccountEntry[],
  filePath: string,
  accountName: string,
): Promise<DeleteResult> {
  const account = accounts.find((entry) => entry.name === accountName);
  if (!account?.config_dir_path) return 'error';

  const projectsDir = join(account.config_dir_path, 'projects');
  if (!isContainedIn(projectsDir, filePath)) return 'error';

  try {
    await fs.rm(filePath, { force: false });
    return 'deleted';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'not_found';
    return 'error';
  }
}

/**
 * Deletes multiple session files in one call, reusing deleteSessionFile's
 * containment check per item rather than any bulk-specific path logic. Each
 * target carries its own accountName since a bulk selection can span
 * multiple accounts (e.g. made from the "All accounts" view).
 */
export async function deleteSessionFiles(
  accounts: AccountEntry[],
  targets: { filePath: string; accountName: string }[],
): Promise<{ deleted: number; notFound: number; failed: number }> {
  let deleted = 0;
  let notFound = 0;
  let failed = 0;
  for (const target of targets) {
    const result = await deleteSessionFile(accounts, target.filePath, target.accountName);
    if (result === 'deleted') deleted += 1;
    else if (result === 'not_found') notFound += 1;
    else failed += 1;
  }
  return { deleted, notFound, failed };
}

/**
 * Moves multiple session files to a single target account, reusing
 * moveSessionToAccount's containment check and conflict handling per item.
 */
export async function moveSessionsToAccount(
  accounts: AccountEntry[],
  targets: { filePath: string; sourceAccountName: string }[],
  targetAccountName: string,
): Promise<{ moved: number; identical: number; conflict: number; error: number }> {
  let moved = 0;
  let identical = 0;
  let conflict = 0;
  let error = 0;
  for (const target of targets) {
    const result = await moveSessionToAccount(accounts, target.filePath, target.sourceAccountName, targetAccountName);
    if (result === 'moved') moved += 1;
    else if (result === 'identical') identical += 1;
    else if (result === 'conflict') conflict += 1;
    else error += 1;
  }
  return { moved, identical, conflict, error };
}

async function moveOneFile(sourcePath: string, targetPath: string): Promise<MoveResult> {
  try {
    const targetParent = dirname(targetPath);
    await fs.mkdir(targetParent, { recursive: true, mode: 0o700 });

    let existing: Buffer | null = null;
    try {
      existing = await fs.readFile(targetPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return 'error';
    }

    if (existing !== null) {
      const source = await fs.readFile(sourcePath);
      if (source.equals(existing)) {
        await fs.rm(sourcePath, { force: true });
        return 'identical';
      }
      return 'conflict';
    }

    const tmpPath = `${targetPath}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
    try {
      await fs.copyFile(sourcePath, tmpPath);
      await fs.chmod(tmpPath, 0o600);
      await fs.rename(tmpPath, targetPath);
    } catch (error) {
      // The target isn't in place, so this is a genuine failure — but clean up
      // the stray tmp copy (best-effort) so a failed move doesn't leak a file.
      await fs.rm(tmpPath, { force: true }).catch(() => undefined);
      throw error;
    }

    // The session is now safely at the target. Removing the stale source copy
    // is cleanup, not part of the move succeeding: if AV briefly locks the
    // source right after the rename and this throws, the data is still intact
    // at the target (just duplicated at the old path too), so report 'moved'
    // either way rather than scaring the user with a false failure.
    try {
      await fs.rm(sourcePath, { force: true });
    } catch {
      // best-effort — a leftover source copy is harmless duplication
    }
    return 'moved';
  } catch {
    return 'error';
  }
}
