import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { getFreshEnv } from '../freshEnv';
import { runStoreRoot, type TerminalChoice } from '../config';
import { moveSessionToAccount } from './sessionMerge';
import { isValidAccountName, accountSecretKey } from './accountValidation';
import { resolveSecretsPath, saveUserSecret, unsetUserSecret } from './userSecrets';
import {
  accountRegistryPaths,
  ensureAccountConfigDir,
  readAccounts,
  removeAccountEntry,
  upsertAccountEntry,
  watchForOAuthCompletion,
  type AccountEntry,
} from './registryWatcher';

// Mirrors the backend's own session id pattern (src/claude/sessionCopy.ts) —
// validated here too since it's interpolated into a shell command string.
const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

// A working directory ends up interpolated into a generated .cmd script as
// `cd /d "<value>"` (see launchTerminal). None of these characters can occur
// in a real Windows path anyway, so rejecting them costs nothing — but
// leaving them unblocked would let a crafted value (e.g. a session's own
// cwd, read verbatim from that session's JSONL) break out of the quotes via
// `"` and chain an arbitrary command via `&`/`|`/`^`, or trigger cmd.exe's
// own %VAR% expansion.
const UNSAFE_PATH_PATTERN = /[\r\n"%&|<>^]/;

/**
 * Opens a visible terminal running the given command lines. Writes them to
 * a temporary .cmd script and launches *that* via `start`, rather than
 * threading a compound `cd /d "..." && ...` string through nested
 * `cmd.exe /c start "" cmd.exe /k "<...>"` argv quoting — Node's Windows
 * argv-to-command-line escaping and cmd.exe's own parsing of `/k`'s
 * argument don't compose cleanly for a string that itself contains quotes,
 * which silently corrupted the `cd /d` path (confirmed live: the spawned
 * terminal failed with "The filename, directory name, or volume label
 * syntax is incorrect" and fell back to the app's own directory instead of
 * the intended one). A script file's content needs no such escaping.
 */
function launchTerminal(commandLines: string[], env: NodeJS.ProcessEnv, terminal: TerminalChoice = 'cmd'): void {
  const scriptPath = join(tmpdir(), `khanlabs-tiny-agent-launch-${Date.now()}-${randomBytes(4).toString('hex')}.cmd`);
  // Windows Terminal opens its tabs from its own process, which doesn't
  // reliably pass on the environment it was started with — so for anything
  // but plain Command Prompt the script sets the account's config dir itself,
  // so the session can never land under the wrong account.
  const preamble: string[] = [];
  if (terminal !== 'cmd' && env.CLAUDE_CONFIG_DIR) {
    if (UNSAFE_PATH_PATTERN.test(env.CLAUDE_CONFIG_DIR)) throw new Error('Invalid account config directory.');
    preamble.push(`set "CLAUDE_CONFIG_DIR=${env.CLAUDE_CONFIG_DIR}"`);
  }
  writeFileSync(scriptPath, `${['@echo off', ...preamble, ...commandLines].join('\r\n')}\r\n`, 'utf8');
  const options = { shell: false, detached: true, windowsHide: false, env };

  if (terminal === 'wt') {
    // A new Windows Terminal window running the same script in cmd.
    const wt = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'wt.exe') : '';
    if (wt && existsSync(wt)) {
      spawn(wt, ['-w', 'new', 'cmd.exe', '/k', scriptPath], options).unref();
      return;
    }
    // not installed (any more): fall through to Command Prompt
  } else if (terminal === 'powershell') {
    // PowerShell runs the script (claude starts in the right folder, under
    // the right account), and stays open at a PowerShell prompt afterwards.
    const quoted = scriptPath.replace(/'/g, "''");
    spawn('cmd.exe', ['/c', 'start', '""', 'powershell.exe', '-NoLogo', '-NoExit', '-Command', `& '${quoted}'`], options).unref();
    return;
  }

  // The empty '""' title argument is required: without it, `start` consumes
  // the first quoted token as the window title and the real command never runs.
  spawn('cmd.exe', ['/c', 'start', '""', 'cmd.exe', '/k', scriptPath], options).unref();
}

/**
 * `cd /d "<dir>"` followed by a hard stop if it failed. A config_dir_path,
 * session cwd, or configured working directory can go stale (the folder gets
 * renamed, moved, or deleted after it was set) — and cmd.exe's default
 * behavior on a failed `cd /d` is to silently fall through to the *next*
 * script line from wherever it already was, not the requested directory.
 * Without this gate, `claude` launched quietly from the wrong place, so the
 * new/resumed session landed somewhere the user would never think to look.
 */
function cdOrStop(dir: string): string[] {
  return [
    `cd /d "${dir}"`,
    `if errorlevel 1 (echo. & echo Could not open "${dir}" - it may have been moved or deleted. & pause & exit /b 1)`,
  ];
}

/**
 * api_env path: fully automatable, entirely local — writes the key straight
 * into the same accounts.json / secrets.env a real backend install would
 * (see accountValidation.ts / userSecrets.ts / registryWatcher.ts's write
 * side, all ported from the backend's own account-registry code), with no
 * dependency on one being present. The key never touches argv, an env var,
 * or a log — only this file write.
 */
export async function submitApiKey(name: string, apiKey: string): Promise<{ ok: boolean; message: string }> {
  if (!isValidAccountName(name)) {
    return { ok: false, message: 'Invalid account name.' };
  }
  const trimmed = apiKey.trim();
  if (!trimmed) {
    return { ok: false, message: 'Refusing to save: value is empty.' };
  }
  if (trimmed.includes('\n') || trimmed.includes('\r')) {
    return { ok: false, message: 'Refusing to save: secret values must not contain newlines.' };
  }

  try {
    const paths = accountRegistryPaths(runStoreRoot());
    // Same NTFS case-insensitive aliasing guard as launchOAuthLogin — reject a
    // case-variant of an existing name before writing the secret, so "alice"
    // and "Alice" can't become two registry entries sharing one on-disk slot.
    const caseAlias = readAccounts(runStoreRoot()).find(
      (account) => account.name !== name && account.name.toLowerCase() === name.toLowerCase(),
    );
    if (caseAlias) {
      return {
        ok: false,
        message: `Windows account names are case-insensitive; "${caseAlias.name}" already exists. Re-use that exact name or choose a different one.`,
      };
    }
    const secretKey = accountSecretKey(name);
    const secretsPath = resolveSecretsPath();
    await saveUserSecret(secretKey, trimmed, secretsPath);
    await upsertAccountEntry(paths, { name, mode: 'api_env', secretKey });
    return { ok: true, message: `Account "${name}" added (api_env).` };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Unregisters an account — accounts.json entry only, plus the stored key in
 * secrets.env for api_env accounts. Deliberately never touches config_dir:
 * that's where an account's real Claude Code login and local session
 * history live, and preserving it is what makes an accidental removal
 * recoverable — re-adding the same name later picks it back up. Matches the
 * backend's own `auth remove` default (it only deletes config_dir behind an
 * explicit --delete-config-dir flag, which this app doesn't expose).
 */
export async function removeAccount(name: string): Promise<{ ok: boolean; message: string }> {
  if (!isValidAccountName(name)) {
    return { ok: false, message: 'Invalid account name.' };
  }
  try {
    const paths = accountRegistryPaths(runStoreRoot());
    const result = await removeAccountEntry(paths, name);
    if (!result.removed) {
      return { ok: true, message: `"${name}" was already removed.` };
    }
    if (result.previous?.mode === 'api_env' && result.previous.secret_key) {
      try {
        await unsetUserSecret(result.previous.secret_key, resolveSecretsPath());
      } catch {
        // Non-blocking — matches the backend's warn-only behavior; the
        // account is already unregistered either way.
      }
    }
    return {
      ok: true,
      message: `Removed "${name}". Its local login and session history stay on disk — add it again under the same name to pick up where it left off.`,
    };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Resume one specific, explicitly-chosen session under a (possibly
 * different) account: move that one session file over — never a blanket
 * sweep of everything — then open a real terminal resuming it by id in its
 * own real working directory (read directly from the session's own JSONL
 * content when it was scanned, never guessed). A moved session has exactly
 * one home afterward, so there's nothing left to go stale.
 */
export async function resumeSession(
  accounts: AccountEntry[],
  sourceFilePath: string,
  sourceAccountName: string,
  targetAccountName: string,
  sessionId: string,
  cwd: string,
  dangerouslySkipPermissions: boolean,
  terminal: TerminalChoice = 'cmd',
): Promise<{ ok: boolean; message: string }> {
  if (!isValidAccountName(targetAccountName) || !isValidAccountName(sourceAccountName)) {
    return { ok: false, message: 'Invalid account name.' };
  }
  const target = accounts.find((account) => account.name === targetAccountName);
  if (!target) {
    return { ok: false, message: `Account "${targetAccountName}" is not registered.` };
  }
  if (target.mode !== 'config_dir' || !target.config_dir_path) {
    return { ok: false, message: `Account "${targetAccountName}" is not a config_dir (OAuth) account; there's no interactive session to open.` };
  }
  if (!cwd.trim() || UNSAFE_PATH_PATTERN.test(cwd)) {
    return { ok: false, message: 'Invalid working directory.' };
  }
  if (!SESSION_ID_PATTERN.test(sessionId)) {
    return { ok: false, message: 'Invalid session id.' };
  }

  if (sourceAccountName !== targetAccountName) {
    const result = await moveSessionToAccount(accounts, sourceFilePath, sourceAccountName, targetAccountName);
    if (result === 'conflict') {
      return {
        ok: false,
        message: `"${targetAccountName}" already has a different version of this session — left both alone rather than guess which to keep.`,
      };
    }
    if (result === 'error') {
      return { ok: false, message: 'Failed to move the session file.' };
    }
  }

  try {
    // Bare interactive resume — no -p, no --output-format: this opens a
    // real terminal for the user, not a headless worker turn.
    const flag = dangerouslySkipPermissions ? ' --dangerously-skip-permissions' : '';
    launchTerminal([...cdOrStop(cwd), `claude --resume ${sessionId}${flag}`], { ...getFreshEnv(), CLAUDE_CONFIG_DIR: target.config_dir_path }, terminal);
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }

  return { ok: true, message: `Resumed under "${targetAccountName}".` };
}

/**
 * Start a brand-new (non-resumed) interactive session under an account, in
 * the configured working directory. No merge, no resume — the Sessions tab
 * is where an *existing* conversation gets picked up; this is purely for
 * starting something new.
 */
export function startNewSession(
  accounts: AccountEntry[],
  targetAccountName: string,
  workingDirectory: string,
  dangerouslySkipPermissions: boolean,
  terminal: TerminalChoice = 'cmd',
): { ok: boolean; message: string } {
  if (!isValidAccountName(targetAccountName)) {
    return { ok: false, message: 'Invalid account name.' };
  }
  if (!workingDirectory.trim() || UNSAFE_PATH_PATTERN.test(workingDirectory)) {
    return { ok: false, message: 'Invalid working directory.' };
  }
  const target = accounts.find((account) => account.name === targetAccountName);
  if (!target) {
    return { ok: false, message: `Account "${targetAccountName}" is not registered.` };
  }
  if (target.mode !== 'config_dir' || !target.config_dir_path) {
    return { ok: false, message: `Account "${targetAccountName}" is not a config_dir (OAuth) account; there's no interactive session to start.` };
  }
  // Checked up front so a stale/renamed/deleted working directory fails
  // loudly here, in the app, instead of the launched terminal quietly `cd`
  // failing and `claude` starting somewhere unexpected while this function
  // has already reported success back to the UI.
  if (!existsSync(workingDirectory)) {
    return { ok: false, message: `Working directory "${workingDirectory}" does not exist — it may have been moved or deleted. Set a new one for "${targetAccountName}".` };
  }

  try {
    const command = dangerouslySkipPermissions ? 'claude --dangerously-skip-permissions' : 'claude';
    launchTerminal([...cdOrStop(workingDirectory), command], { ...getFreshEnv(), CLAUDE_CONFIG_DIR: target.config_dir_path }, terminal);
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }

  return {
    ok: true,
    message: dangerouslySkipPermissions
      ? `Started a new session under "${targetAccountName}" with --dangerously-skip-permissions.`
      : `Started a new session under "${targetAccountName}".`,
  };
}

/**
 * config_dir/OAuth path: genuinely not automatable — Anthropic's login flow
 * requires a real interactive browser session. This launches a visible
 * terminal running `claude` itself (no backend dependency), then — once
 * that exits successfully in the same terminal — this app's own bundled
 * binary running as plain Node (`ELECTRON_RUN_AS_NODE=1`, so no system-wide
 * `node` install is required either) registers the account by invoking its
 * own compiled authCompleteCli.js. watchForOAuthCompletion races the same
 * registration independently (see its own comment) so a closed-too-early
 * terminal doesn't lose the login. Re-running this for an already-registered
 * name is treated as a deliberate re-login (`claude /login` against the
 * existing config_dir) rather than refused — there's no separate "refresh"
 * control in this UI, and re-authenticating is a normal thing to want.
 */
export async function launchOAuthLogin(name: string): Promise<{ ok: boolean; message?: string }> {
  if (!isValidAccountName(name)) {
    return { ok: false, message: 'Invalid account name.' };
  }
  try {
    const paths = accountRegistryPaths(runStoreRoot());
    const accounts = readAccounts(runStoreRoot());
    // NTFS is case-insensitive-but-preserving, so registering "alice" when
    // "Alice" already exists would silently alias the SAME on-disk config_dir
    // (ensureAccountConfigDir resolves the same physical folder), corrupting
    // whichever's credentials got written last. Reject before creating any
    // directory. Checked here at the entry point; upsertAccountEntry's own
    // exact-match semantics stay untouched.
    const caseAlias = accounts.find(
      (account) => account.name !== name && account.name.toLowerCase() === name.toLowerCase(),
    );
    if (caseAlias) {
      return {
        ok: false,
        message: `Windows account names are case-insensitive; "${caseAlias.name}" already exists. Re-use that exact name or choose a different one.`,
      };
    }
    const configDir = await ensureAccountConfigDir(paths, name);
    const existing = accounts.find((account) => account.name === name);
    const isRefresh = existing?.mode === 'config_dir';
    const claudeCommand = isRefresh ? 'claude /login' : 'claude';
    const authCompleteScript = join(__dirname, 'authCompleteCli.js');

    watchForOAuthCompletion(paths, name, configDir);

    launchTerminal(
      [
        claudeCommand,
        'if errorlevel 1 (echo. & echo Claude exited with an error - account not registered. & pause & exit /b 1)',
        `"${process.execPath}" "${authCompleteScript}" "${name}" "${configDir}"`,
        'if errorlevel 1 (echo. & pause & exit /b 1)',
        'echo.',
        'echo Done - you can close this window.',
        'pause',
      ],
      { ...getFreshEnv(), CLAUDE_CONFIG_DIR: configDir, ELECTRON_RUN_AS_NODE: '1' },
    );
    return { ok: true };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}
