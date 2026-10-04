import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanAllSessions, withDefaultAccount } from '../src/main/ipc/sessionScan';
import type { AccountEntry } from '../src/main/ipc/registryWatcher';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function jsonl(...records: unknown[]): string {
  return `${records.map((r) => JSON.stringify(r)).join('\n')}\n`;
}

describe('withDefaultAccount', () => {
  it('adds a synthetic "default" account pointing at ~/.claude when absent', () => {
    const result = withDefaultAccount([{ name: 'primary', mode: 'config_dir', config_dir_path: 'C:\\accounts\\primary' }]);
    expect(result).toHaveLength(2);
    expect(result[1]).toEqual({ name: 'default', mode: 'config_dir', config_dir_path: join(homedir(), '.claude') });
  });

  it('does not add a duplicate when an account is already named "default"', () => {
    const accounts: AccountEntry[] = [{ name: 'default', mode: 'config_dir', config_dir_path: 'C:\\custom' }];
    expect(withDefaultAccount(accounts)).toBe(accounts);
  });

  it('does not add a duplicate when another account already points at the same config dir', () => {
    const defaultDir = join(homedir(), '.claude');
    const accounts: AccountEntry[] = [{ name: 'primary', mode: 'config_dir', config_dir_path: defaultDir }];
    expect(withDefaultAccount(accounts)).toBe(accounts);
  });
});

describe('scanAllSessions', () => {
  let configDir: string;

  beforeEach(async () => {
    configDir = await mkdtemp(join(tmpdir(), 'tiny-agent-sessions-'));
  });

  afterEach(async () => {
    await rm(configDir, { recursive: true, force: true });
  });

  it('extracts cwd, title, and string preview from a session file', async () => {
    const dir = join(configDir, 'projects', 'proj1');
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, 'sess-1.jsonl'),
      jsonl(
        { cwd: 'C:\\Users\\me\\work' },
        { type: 'user', message: { content: 'Hello world' } },
        { type: 'ai-title', aiTitle: 'My Session Title' },
      ),
      'utf8',
    );

    const account: AccountEntry = { name: 'primary', mode: 'config_dir', config_dir_path: configDir };
    const sessions = await scanAllSessions([account]);

    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      accountName: 'primary',
      sessionId: 'sess-1',
      cwd: 'C:\\Users\\me\\work',
      title: 'My Session Title',
      preview: 'Hello world',
    });
  });

  it('extracts preview from array-style message content', async () => {
    const dir = join(configDir, 'projects', 'proj1');
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, 'sess-1.jsonl'),
      jsonl(
        { cwd: 'C:\\work' },
        { type: 'user', message: { content: [{ type: 'text', text: 'From an array' }] } },
      ),
      'utf8',
    );

    const sessions = await scanAllSessions([{ name: 'primary', mode: 'config_dir', config_dir_path: configDir }]);
    expect(sessions[0].preview).toBe('From an array');
    expect(sessions[0].title).toBeNull();
  });

  it('truncates a long preview with an ellipsis', async () => {
    const longText = 'x'.repeat(200);
    const dir = join(configDir, 'projects', 'proj1');
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, 'sess-1.jsonl'),
      jsonl({ cwd: 'C:\\work' }, { type: 'user', message: { content: longText } }),
      'utf8',
    );

    const sessions = await scanAllSessions([{ name: 'primary', mode: 'config_dir', config_dir_path: configDir }]);
    expect(sessions[0].preview).toHaveLength(141); // 140 chars + ellipsis
    expect(sessions[0].preview.endsWith('…')).toBe(true);
  });

  it('excludes a session whose cwd is under a tiny-agent- test-fixture dir (this project\'s own vitest mkdtemp prefix)', async () => {
    const dir = join(configDir, 'projects', 'proj1');
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, 'sess-1.jsonl'),
      jsonl({ cwd: join(tmpdir(), 'tiny-agent-sessions-abc123') }, { type: 'user', message: { content: 'hi' } }),
      'utf8',
    );

    const sessions = await scanAllSessions([{ name: 'primary', mode: 'config_dir', config_dir_path: configDir }]);
    expect(sessions).toHaveLength(0);
  });

  it('excludes a session whose cwd is under an agent-rot- dir (observed rotation/isolation test-harness noise)', async () => {
    const dir = join(configDir, 'projects', 'proj1');
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, 'sess-1.jsonl'),
      jsonl({ cwd: join(tmpdir(), 'agent-rot-3tIkFR', 'cwd') }, { type: 'user', message: { content: 'TRIGGER_RATE_LIMIT please' } }),
      'utf8',
    );

    const sessions = await scanAllSessions([{ name: 'primary', mode: 'config_dir', config_dir_path: configDir }]);
    expect(sessions).toHaveLength(0);
  });

  it('does not exclude a session under an unrecognized temp-dir prefix (e.g. a real coding-agent sandbox, not a known test-fixture pattern)', async () => {
    const dir = join(configDir, 'projects', 'proj1');
    await mkdir(dir, { recursive: true });
    const cwd = join(tmpdir(), '3GLUB1xN3Kl0xHoB5KkXm5yIy5M');
    await writeFile(
      join(dir, 'sess-1.jsonl'),
      jsonl({ cwd }, { type: 'user', message: { content: 'hi' } }),
      'utf8',
    );

    const sessions = await scanAllSessions([{ name: 'primary', mode: 'config_dir', config_dir_path: configDir }]);
    expect(sessions).toHaveLength(1);
    expect(sessions[0].cwd).toBe(cwd);
  });

  it('excludes a session file with no cwd field at all', async () => {
    const dir = join(configDir, 'projects', 'proj1');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'sess-1.jsonl'), jsonl({ type: 'user', message: { content: 'hi' } }), 'utf8');

    const sessions = await scanAllSessions([{ name: 'primary', mode: 'config_dir', config_dir_path: configDir }]);
    expect(sessions).toHaveLength(0);
  });

  it('ignores non-.jsonl files in a project directory', async () => {
    const dir = join(configDir, 'projects', 'proj1');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'notes.txt'), 'not a session', 'utf8');

    const sessions = await scanAllSessions([{ name: 'primary', mode: 'config_dir', config_dir_path: configDir }]);
    expect(sessions).toHaveLength(0);
  });

  it('skips an account with no config_dir_path without throwing', async () => {
    const sessions = await scanAllSessions([{ name: 'ci', mode: 'api_env' }]);
    expect(sessions).toEqual([]);
  });

  it('skips an account whose projects directory does not exist', async () => {
    const sessions = await scanAllSessions([{ name: 'primary', mode: 'config_dir', config_dir_path: join(configDir, 'nonexistent') }]);
    expect(sessions).toEqual([]);
  });

  it('derives sessionId from the filename with .jsonl stripped', async () => {
    const dir = join(configDir, 'projects', 'proj1');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'abc-123.jsonl'), jsonl({ cwd: 'C:\\work' }), 'utf8');

    const sessions = await scanAllSessions([{ name: 'primary', mode: 'config_dir', config_dir_path: configDir }]);
    expect(sessions[0].sessionId).toBe('abc-123');
  });

  it('returns sessions newest-first across multiple accounts and projects', async () => {
    const dirA = join(configDir, 'projects', 'projA');
    const dirB = join(configDir, 'projects', 'projB');
    await mkdir(dirA, { recursive: true });
    await mkdir(dirB, { recursive: true });
    await writeFile(join(dirA, 'older.jsonl'), jsonl({ cwd: 'C:\\a' }), 'utf8');
    await sleep(20);
    await writeFile(join(dirB, 'newer.jsonl'), jsonl({ cwd: 'C:\\b' }), 'utf8');

    const sessions = await scanAllSessions([{ name: 'primary', mode: 'config_dir', config_dir_path: configDir }]);
    expect(sessions.map((s) => s.sessionId)).toEqual(['newer', 'older']);
  });

  it('re-reads a session file after it changes and reflects the new content', async () => {
    const dir = join(configDir, 'projects', 'proj1');
    await mkdir(dir, { recursive: true });
    const filePath = join(dir, 'sess-1.jsonl');
    await writeFile(filePath, jsonl({ cwd: 'C:\\work' }, { type: 'ai-title', aiTitle: 'First Title' }), 'utf8');

    const account: AccountEntry = { name: 'primary', mode: 'config_dir', config_dir_path: configDir };
    const first = await scanAllSessions([account]);
    expect(first[0].title).toBe('First Title');

    await sleep(20);
    await writeFile(filePath, jsonl({ cwd: 'C:\\work' }, { type: 'ai-title', aiTitle: 'Updated Title' }), 'utf8');

    const second = await scanAllSessions([account]);
    expect(second[0].title).toBe('Updated Title');
  });
});
