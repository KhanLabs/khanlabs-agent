import { execFileSync } from 'node:child_process';

let cached: NodeJS.ProcessEnv | null = null;

/**
 * GUI apps launched by double-click inherit whatever environment Explorer
 * had cached at its own last (re)start — if PATH was updated afterward
 * (e.g. a new CLI tool installed), a double-clicked app can silently
 * resolve a different/older binary of the same name than a fresh terminal
 * would. Read the live registry-persisted PATH directly instead of
 * trusting inherited process.env, and use this for every subprocess this
 * app spawns. Computed once and cached — a user changing PATH while the
 * app is open can just restart it.
 */
export function getFreshEnv(): NodeJS.ProcessEnv {
  if (cached) return cached;
  if (process.platform !== 'win32') {
    cached = process.env;
    return cached;
  }
  try {
    const script =
      "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')";
    // Bounded so a slow/blocked PowerShell (heavy AV/EDR scanning, AppLocker,
    // a cold disk) can't hang the single-threaded Electron main process — and
    // therefore the whole UI — indefinitely. execFileSync throws on timeout
    // just like any other failure, so the catch below falls back to
    // process.env, which is a fine degradation.
    const freshPath = execFileSync('powershell', ['-NoProfile', '-Command', script], {
      encoding: 'utf8',
      timeout: 5000,
    }).trim();
    cached = { ...process.env, PATH: freshPath, Path: freshPath };
  } catch {
    cached = process.env;
  }
  return cached;
}
