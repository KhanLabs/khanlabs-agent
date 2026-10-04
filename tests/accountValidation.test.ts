import { describe, expect, it } from 'vitest';
import { join, resolve, sep } from 'node:path';
import { accountSecretKey, isValidAccountName, resolveAccountPath } from '../src/main/ipc/accountValidation';

describe('isValidAccountName', () => {
  it('accepts ordinary names', () => {
    expect(isValidAccountName('primary')).toBe(true);
    expect(isValidAccountName('a')).toBe(true);
    expect(isValidAccountName('account-1')).toBe(true);
    expect(isValidAccountName('account.name')).toBe(true);
    expect(isValidAccountName('account_name')).toBe(true);
  });

  it('accepts exactly 64 characters and rejects 65', () => {
    expect(isValidAccountName('a'.repeat(64))).toBe(true);
    expect(isValidAccountName('a'.repeat(65))).toBe(false);
  });

  it('rejects empty string', () => {
    expect(isValidAccountName('')).toBe(false);
  });

  it('rejects "." and ".."', () => {
    expect(isValidAccountName('.')).toBe(false);
    expect(isValidAccountName('..')).toBe(false);
  });

  it('rejects any name containing ".."', () => {
    expect(isValidAccountName('foo..bar')).toBe(false);
    expect(isValidAccountName('..foo')).toBe(false);
    expect(isValidAccountName('foo..')).toBe(false);
  });

  it('rejects names starting with a non-alphanumeric character', () => {
    expect(isValidAccountName('.foo')).toBe(false);
    expect(isValidAccountName('-foo')).toBe(false);
    expect(isValidAccountName('_foo')).toBe(false);
  });

  it('rejects path separators', () => {
    expect(isValidAccountName('foo/bar')).toBe(false);
    expect(isValidAccountName('foo\\bar')).toBe(false);
    expect(isValidAccountName('../../etc/passwd')).toBe(false);
  });

  it('rejects whitespace and other punctuation', () => {
    expect(isValidAccountName('foo bar')).toBe(false);
    expect(isValidAccountName('foo@bar')).toBe(false);
    expect(isValidAccountName('foo:bar')).toBe(false);
  });

  it('rejects non-string input at runtime despite the type signature', () => {
    expect(isValidAccountName(null as unknown as string)).toBe(false);
    expect(isValidAccountName(undefined as unknown as string)).toBe(false);
    expect(isValidAccountName(42 as unknown as string)).toBe(false);
  });

  it('rejects Windows reserved device names, case-insensitively', () => {
    for (const name of ['con', 'CON', 'Con', 'prn', 'aux', 'nul', 'NUL', 'com1', 'COM9', 'lpt1', 'LPT9']) {
      expect(isValidAccountName(name)).toBe(false);
    }
  });

  it('rejects a reserved device name even with a trailing extension', () => {
    expect(isValidAccountName('con.txt')).toBe(false);
    expect(isValidAccountName('CON.TXT')).toBe(false);
    expect(isValidAccountName('lpt9.log')).toBe(false);
    expect(isValidAccountName('nul.anything')).toBe(false);
  });

  it('does not over-reject names that merely start like a reserved name', () => {
    expect(isValidAccountName('console')).toBe(true);
    expect(isValidAccountName('com0')).toBe(true);
    expect(isValidAccountName('com10')).toBe(true);
    expect(isValidAccountName('lpt0')).toBe(true);
    expect(isValidAccountName('auxiliary')).toBe(true);
  });

  it('rejects a name ending in a dot', () => {
    expect(isValidAccountName('foo.')).toBe(false);
  });

  it('rejects a name ending in a space', () => {
    expect(isValidAccountName('foo ')).toBe(false);
  });
});

describe('resolveAccountPath', () => {
  const accountsRoot = join('C:', 'fake', 'accounts');

  it('resolves a valid name to a direct child of the accounts root', () => {
    const result = resolveAccountPath(accountsRoot, 'primary');
    expect(result).toBe(resolve(accountsRoot, 'primary'));
    expect(result.startsWith(resolve(accountsRoot) + sep)).toBe(true);
  });

  it('throws for a name rejected by isValidAccountName', () => {
    expect(() => resolveAccountPath(accountsRoot, '..')).toThrow();
    expect(() => resolveAccountPath(accountsRoot, 'foo/bar')).toThrow();
    expect(() => resolveAccountPath(accountsRoot, '')).toThrow();
  });

  it('throws an error identifiable as AccountNameError by name', () => {
    try {
      resolveAccountPath(accountsRoot, '../escape');
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).name).toBe('AccountNameError');
    }
  });
});

describe('accountSecretKey', () => {
  it('produces a deterministic ANTHROPIC_API_KEY__ prefixed key', () => {
    const key = accountSecretKey('primary');
    expect(key).toMatch(/^ANTHROPIC_API_KEY__primary__[A-Z2-7]{8}$/);
  });

  it('is stable across repeated calls for the same name', () => {
    expect(accountSecretKey('primary')).toBe(accountSecretKey('primary'));
  });

  it('differs for different names', () => {
    expect(accountSecretKey('primary')).not.toBe(accountSecretKey('secondary'));
  });

  it('slugifies non-underscore characters in the name portion', () => {
    expect(accountSecretKey('account.name-1')).toMatch(/^ANTHROPIC_API_KEY__account_name_1__[A-Z2-7]{8}$/);
  });

  it('throws for an invalid name', () => {
    expect(() => accountSecretKey('..')).toThrow();
  });
});
