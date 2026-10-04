import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AccountEntry } from '../src/main/ipc/registryWatcher';

// Hoisted so the vi.doMock factory below (evaluated when accounts.ts is
// dynamically imported) can reference it. Real spawn() would pop open an
// actual terminal window, so it's replaced rather than left to run for real.
const spawnMock = vi.hoisted(() => vi.fn(() => ({ unref: vi.fn() })));
vi.doMock('node:child_process', () => ({ spawn: spawnMock }));

// accounts.ts imports runStoreRoot from ../config, which imports electron's
// `app` at module scope — requiring the real 'electron' package outside an
// actual Electron process throws before this file's own code even runs.
// Neither startNewSession nor resumeSession touch app.getPath, so a stub is
// enough to let the module load under plain Node/vitest.
vi.doMock('electron', () => ({ app: { getPath: () => tmpdir() } }));

const { startNewSession, resumeSession } = await import('../src/main/ipc/accounts');

/** Pulls the generated .cmd script's path out of a captured spawn() call and reads it back. */
function readGeneratedScript(): string {
  const [, args] = spawnMock.mock.calls[0] as [string, string[], unknown];
  return readFileSync(args[args.length - 1], 'utf8');
}

describe('startNewSession', () => {
  let workDir: string;
  let account: AccountEntry;

  beforeEach(async () => {
    spawnMock.mockClear();
    workDir = await mkdtemp(join(tmpdir(), 'tiny-agent-accounts-'));
    account = { name: 'primary', mode: 'config_dir', config_dir_path: join(workDir, 'config') };
  });

  afterEach(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  it('refuses to start when the working directory no longer exists, without spawning a terminal', () => {
    const missing = join(workDir, 'renamed-or-deleted-project');
    const result = startNewSession([account], 'primary', missing, false);
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/exist|moved|deleted/i);
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('starts a session and spawns a terminal when the working directory exists', () => {
    const result = startNewSession([account], 'primary', workDir, false);
    expect(result.ok).toBe(true);
    expect(spawnMock).toHaveBeenCalledTimes(1);
  });

  it('gates the claude invocation on the cd succeeding, in case the directory disappears between the check and launch', () => {
    startNewSession([account], 'primary', workDir, false);
    const script = readGeneratedScript();

    const cdIndex = script.indexOf('cd /d');
    const gateIndex = script.indexOf('errorlevel');
    const claudeIndex = script.indexOf('claude');

    expect(cdIndex).toBeGreaterThanOrEqual(0);
    expect(gateIndex).toBeGreaterThan(cdIndex);
    expect(claudeIndex).toBeGreaterThan(gateIndex);
  });
});

describe('resumeSession', () => {
  let workDir: string;
  let account: AccountEntry;

  beforeEach(async () => {
    spawnMock.mockClear();
    workDir = await mkdtemp(join(tmpdir(), 'tiny-agent-accounts-resume-'));
    account = { name: 'primary', mode: 'config_dir', config_dir_path: join(workDir, 'config') };
  });

  afterEach(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  it('gates the claude --resume invocation on the cd succeeding', async () => {
    // Same source/target account, so resumeSession skips the file-move step
    // entirely and goes straight to launching the terminal.
    const result = await resumeSession([account], 'unused-path', 'primary', 'primary', 'sess-123', workDir, false);
    expect(result.ok).toBe(true);

    const script = readGeneratedScript();
    const cdIndex = script.indexOf('cd /d');
    const gateIndex = script.indexOf('errorlevel');
    const claudeIndex = script.indexOf('claude');

    expect(cdIndex).toBeGreaterThanOrEqual(0);
    expect(gateIndex).toBeGreaterThan(cdIndex);
    expect(claudeIndex).toBeGreaterThan(gateIndex);
  });
});
