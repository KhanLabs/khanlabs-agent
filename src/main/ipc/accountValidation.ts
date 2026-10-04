import { createHash } from 'node:crypto';
import { resolve, sep } from 'node:path';

/**
 * Ported from the backend's src/claude/accountValidation.ts so this app can
 * write accounts.json/secrets.env directly and stay byte-compatible with
 * what a real backend install would produce — without depending on one
 * being present. Keep in sync with that file if it changes.
 */
const ACCOUNT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

// Win32 reserved device names. These fail file/directory creation in
// confusing ways, and are reserved case-insensitively AND even when followed
// by an extension (e.g. "con", "CON", "con.txt", "lpt9.log" are all reserved).
const WINDOWS_RESERVED_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
]);

export function isValidAccountName(value: string): boolean {
  if (typeof value !== 'string') return false;
  if (value === '.' || value === '..') return false;
  if (value.includes('..')) return false;
  // Windows silently strips a trailing dot or space when creating a file or
  // directory, which would alias e.g. "foo." onto an existing "foo".
  if (value.endsWith('.') || value.endsWith(' ')) return false;
  // Reserved device name check: compare the segment before the first dot,
  // case-insensitively, so both "con" and "con.txt" are rejected.
  const baseSegment = value.split('.', 1)[0]!.toUpperCase();
  if (WINDOWS_RESERVED_NAMES.has(baseSegment)) return false;
  return ACCOUNT_NAME_PATTERN.test(value);
}

class AccountNameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AccountNameError';
  }
}

/** Defensive resolved-path containment check before any filesystem write. */
export function resolveAccountPath(accountsRoot: string, name: string): string {
  if (!isValidAccountName(name)) {
    throw new AccountNameError(`invalid account name: ${JSON.stringify(name)}`);
  }
  const root = resolve(accountsRoot);
  const candidate = resolve(root, name);
  const rootWithSep = root.endsWith(sep) ? root : `${root}${sep}`;
  if (candidate !== root && !candidate.startsWith(rootWithSep)) {
    throw new AccountNameError(`account name ${JSON.stringify(name)} escapes accounts root`);
  }
  if (candidate === root) {
    throw new AccountNameError(`account name ${JSON.stringify(name)} resolves to accounts root itself`);
  }
  return candidate;
}

/** Deterministic userSecrets-compatible key for an api_env account secret. */
export function accountSecretKey(name: string): string {
  if (!isValidAccountName(name)) {
    throw new AccountNameError(`invalid account name: ${JSON.stringify(name)}`);
  }
  const slug = name.replace(/[^A-Za-z0-9_]/g, '_');
  const suffix = base32Sha256Prefix(name, 8);
  return `ANTHROPIC_API_KEY__${slug}__${suffix}`;
}

/** Base32 (RFC 4648, A-Z2-7) of the SHA-256 hash of `value`, truncated. */
function base32Sha256Prefix(value: string, length: number): string {
  const digest = createHash('sha256').update(value, 'utf8').digest();
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let acc = 0;
  let out = '';
  for (const byte of digest) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5 && out.length < length) {
      bits -= 5;
      out += alphabet[(acc >> bits) & 0x1f];
    }
    if (out.length >= length) break;
  }
  return out;
}
