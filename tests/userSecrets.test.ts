import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { resolveSecretsPath, saveUserSecret, unsetUserSecret } from '../src/main/ipc/userSecrets';

describe('resolveSecretsPath', () => {
  it('defaults to ~/.config/khanlabs/secrets.env when unset', () => {
    expect(resolveSecretsPath({})).toBe(join(homedir(), '.config', 'khanlabs', 'secrets.env'));
  });

  it('honors KHANLABS_SECRETS_FILE when set', () => {
    const custom = join('C:', 'custom', 'secrets.env');
    expect(resolveSecretsPath({ KHANLABS_SECRETS_FILE: custom })).toBe(custom);
  });

  it('trims whitespace around the override', () => {
    const custom = join('C:', 'custom', 'secrets.env');
    expect(resolveSecretsPath({ KHANLABS_SECRETS_FILE: `  ${custom}  ` })).toBe(custom);
  });

  it('falls back to the default when the override is blank', () => {
    expect(resolveSecretsPath({ KHANLABS_SECRETS_FILE: '   ' })).toBe(join(homedir(), '.config', 'khanlabs', 'secrets.env'));
  });
});

describe('saveUserSecret / unsetUserSecret', () => {
  let dir: string;
  let path: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'tiny-agent-secrets-'));
    path = join(dir, 'secrets.env');
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('creates the file and writes a simple key=value line', async () => {
    await saveUserSecret('MY_KEY', 'plainvalue', path);
    const text = await readFile(path, 'utf8');
    expect(text).toBe('MY_KEY=plainvalue\n');
  });

  it('quotes values containing spaces or special characters', async () => {
    await saveUserSecret('MY_KEY', 'has a space', path);
    const text = await readFile(path, 'utf8');
    expect(text).toBe('MY_KEY="has a space"\n');
  });

  it('replaces an existing key in place rather than duplicating it', async () => {
    await saveUserSecret('MY_KEY', 'first', path);
    await saveUserSecret('MY_KEY', 'second', path);
    const text = await readFile(path, 'utf8');
    expect(text).toBe('MY_KEY=second\n');
  });

  it('does not lose an update when two saves for different keys run concurrently', async () => {
    // Without the per-path lock both calls read the same (empty) file, and the
    // later rename wins — silently dropping the other key. The lock serializes
    // them so both survive.
    await Promise.all([
      saveUserSecret('KEY_ONE', 'one', path),
      saveUserSecret('KEY_TWO', 'two', path),
    ]);
    const text = await readFile(path, 'utf8');
    expect(text).toContain('KEY_ONE=one');
    expect(text).toContain('KEY_TWO=two');
  });

  it('preserves unrelated keys, comments, and blank lines', async () => {
    await writeFile(path, '# a comment\nOTHER_KEY=untouched\n\nMY_KEY=old\n', 'utf8');
    await saveUserSecret('MY_KEY', 'new', path);
    const text = await readFile(path, 'utf8');
    expect(text).toBe('# a comment\nOTHER_KEY=untouched\n\nMY_KEY=new\n');
  });

  it('round-trips a value containing quotes and backslashes', async () => {
    await saveUserSecret('MY_KEY', 'has "quotes" and \\backslash', path);
    const raw = await readFile(path, 'utf8');
    expect(raw).toContain('MY_KEY="has \\"quotes\\" and \\\\backslash"');

    // Saving a second, unrelated key must parse the quoted value above
    // correctly rather than corrupt it.
    await saveUserSecret('OTHER_KEY', 'x', path);
    const finalRaw = await readFile(path, 'utf8');
    expect(finalRaw).toContain('MY_KEY="has \\"quotes\\" and \\\\backslash"');
    expect(finalRaw).toContain('OTHER_KEY=x');
  });

  it('rejects values containing newlines', async () => {
    await expect(saveUserSecret('MY_KEY', 'line1\nline2', path)).rejects.toThrow();
  });

  it('rejects an invalid env-style key', async () => {
    await expect(saveUserSecret('123KEY', 'value', path)).rejects.toThrow();
    await expect(saveUserSecret('my-key', 'value', path)).rejects.toThrow();
  });

  it('removes an existing key and returns true', async () => {
    await saveUserSecret('MY_KEY', 'value', path);
    const removed = await unsetUserSecret('MY_KEY', path);
    expect(removed).toBe(true);
    const text = await readFile(path, 'utf8');
    expect(text).not.toContain('MY_KEY');
  });

  it('returns false when unsetting a key that is not present', async () => {
    await saveUserSecret('OTHER_KEY', 'value', path);
    const removed = await unsetUserSecret('MY_KEY', path);
    expect(removed).toBe(false);
  });

  it('returns false rather than throwing when the file does not exist', async () => {
    const removed = await unsetUserSecret('MY_KEY', path);
    expect(removed).toBe(false);
  });
});
