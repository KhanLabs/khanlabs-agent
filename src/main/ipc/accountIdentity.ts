import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AccountEntry } from './registryWatcher';

interface AccountWithEmail extends AccountEntry {
  email?: string;
}

/**
 * Best-effort read of the account's own login email out of Claude Code's
 * general .claude.json state file — never the OAuth .credentials.json token
 * file. Every failure mode (api_env account, no config dir, not logged in
 * yet, unexpected shape) degrades to "no email" rather than throwing, since
 * none of those are actual errors.
 */
function readAccountEmail(configDirPath: string): string | undefined {
  try {
    const path = join(configDirPath, '.claude.json');
    if (!existsSync(path)) return undefined;
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    const email = parsed?.oauthAccount?.emailAddress;
    return typeof email === 'string' && email.includes('@') ? email : undefined;
  } catch {
    return undefined;
  }
}

export function withEmails(accounts: AccountEntry[]): AccountWithEmail[] {
  return accounts.map((account) => ({
    ...account,
    email: account.mode === 'config_dir' && account.config_dir_path ? readAccountEmail(account.config_dir_path) : undefined,
  }));
}
