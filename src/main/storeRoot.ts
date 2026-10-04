import { homedir } from 'node:os';
import { join } from 'node:path';

export function runStoreRoot(): string {
  // KHANLABS_HOME override, else a fixed per-user path under the home
  // directory. homedir() (not USERPROFILE) is used since it still resolves
  // correctly in odd process environments where USERPROFILE isn't set.
  return process.env.KHANLABS_HOME || join(homedir(), '.khanlabs');
}
