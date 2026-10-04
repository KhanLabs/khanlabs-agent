import { promises as fs, createReadStream, type Stats } from 'node:fs';
import { createInterface } from 'node:readline';
import { homedir, tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import type { AccountEntry } from './registryWatcher';

interface SessionSummary {
  accountName: string;
  sessionId: string;
  /** The session's real, human working directory — read directly out of the
   * JSONL content (Claude Code embeds it verbatim on every record), never
   * guessed or reverse-engineered from the encoded projects/ folder name. */
  cwd: string;
  /** Claude Code's own AI-generated conversation title (an "ai-title"
   * record), the same title shown in the CLI's own --resume picker. Absent
   * for sessions too short to have had one generated yet. */
  title: string | null;
  /** First user message, truncated — lets you recognize a session at a glance. */
  preview: string;
  mtimeMs: number;
  filePath: string;
}

const PREVIEW_MAX_LENGTH = 140;

const DEFAULT_ACCOUNT_NAME = 'default';

/**
 * Registered accounts only cover the CLAUDE_CONFIG_DIR overrides this app
 * created itself (Accounts tab entries). A plain `claude` invocation run
 * outside this app — no CLAUDE_CONFIG_DIR set — writes its sessions to the
 * CLI's own default config dir instead, which is otherwise never scanned and
 * makes those sessions silently invisible to this tab. Surface them under a
 * synthetic "default" pseudo-account rather than skip them.
 */
export function withDefaultAccount(registryAccounts: AccountEntry[]): AccountEntry[] {
  if (registryAccounts.some((account) => account.name === DEFAULT_ACCOUNT_NAME)) return registryAccounts;
  const defaultConfigDir = join(homedir(), '.claude');
  const alreadyRegistered = registryAccounts.some(
    (account) => account.config_dir_path && resolve(account.config_dir_path) === resolve(defaultConfigDir),
  );
  if (alreadyRegistered) return registryAccounts;
  return [...registryAccounts, { name: DEFAULT_ACCOUNT_NAME, mode: 'config_dir', config_dir_path: defaultConfigDir }];
}

/**
 * Keyed by filePath, holding the mtime a session file had when it was last
 * summarized. A repeat scan skips re-reading/re-parsing any file whose mtime
 * hasn't moved since — only touched or brand-new sessions cost real I/O.
 * Unbounded for the process's lifetime: fine at personal-history scale, and
 * an entry for a since-deleted file is simply never looked up again (it
 * won't reappear in a directory listing).
 */
const summaryCache = new Map<string, { mtimeMs: number; summary: SessionSummary | null }>();

/**
 * Scans every registered account's `projects/*\/*.jsonl` tree and returns
 * every session found, newest first. Self-contained — no dependency on the
 * backend package.
 */
export async function scanAllSessions(accounts: AccountEntry[]): Promise<SessionSummary[]> {
  const sessions: SessionSummary[] = [];

  for (const account of accounts) {
    if (!account.config_dir_path) continue;
    const projectsDir = join(account.config_dir_path, 'projects');
    let projectDirs: string[];
    try {
      projectDirs = await fs.readdir(projectsDir);
    } catch {
      continue;
    }
    for (const projectDir of projectDirs) {
      const projectPath = join(projectsDir, projectDir);
      let sessionFiles: string[];
      try {
        sessionFiles = (await fs.readdir(projectPath)).filter((name) => name.endsWith('.jsonl'));
      } catch {
        continue;
      }
      for (const sessionFile of sessionFiles) {
        const filePath = join(projectPath, sessionFile);
        const summary = await summarizeSessionFile(filePath, account.name, sessionFile.slice(0, -'.jsonl'.length));
        if (summary) sessions.push(summary);
      }
    }
  }

  sessions.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return sessions;
}

async function summarizeSessionFile(filePath: string, accountName: string, sessionId: string): Promise<SessionSummary | null> {
  let stat: Stats;
  try {
    stat = await fs.stat(filePath);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;

  const cached = summaryCache.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs) {
    return cached.summary;
  }

  let fields: { cwd: string | null; preview: string; title: string | null };
  try {
    fields = await extractSessionFields(filePath);
  } catch {
    return null;
  }

  const summary = toSummary(fields, stat, accountName, sessionId, filePath);
  summaryCache.set(filePath, { mtimeMs: stat.mtimeMs, summary });
  return summary;
}

// Known throwaway test-fixture directory-name prefixes, matched only against
// the first path segment directly under the OS temp dir. Deliberately a
// narrow, explicit allowlist of *recognized* noise sources rather than
// "anything under the OS temp dir" — that blanket version previously hid
// genuine sessions too, since plenty of real, content-ful conversations run
// from temp-based sandboxes (coding-agent harnesses routinely put a
// session's whole working directory under %TEMP%).
//  - "tiny-agent-": this project's own vitest suite (tests/*.test.ts)
//    mkdtemp()s under this prefix; a crashed run can leave real-looking
//    fixture files behind.
//  - "agent-rot-": an observed rotation/isolation test harness that leaves
//    real session files with automated trigger-prompt content (e.g.
//    "TRIGGER_RATE_LIMIT please") rather than an actual conversation.
const TEST_FIXTURE_DIR_PREFIXES = ['tiny-agent-', 'agent-rot-'];

function isThrowawayTestFixtureDir(cwd: string): boolean {
  const tmpRoot = resolve(tmpdir()).toLowerCase();
  const resolvedCwd = resolve(cwd).toLowerCase();
  if (!resolvedCwd.startsWith(`${tmpRoot}${sep}`)) return false;
  const firstSegment = resolvedCwd.slice(tmpRoot.length + sep.length).split(sep)[0] ?? '';
  return TEST_FIXTURE_DIR_PREFIXES.some((prefix) => firstSegment.startsWith(prefix));
}

function toSummary(
  fields: { cwd: string | null; preview: string; title: string | null },
  stat: Stats,
  accountName: string,
  sessionId: string,
  filePath: string,
): SessionSummary | null {
  const { cwd, preview, title } = fields;
  if (cwd === null) return null;
  if (isThrowawayTestFixtureDir(cwd)) return null;

  return {
    accountName,
    sessionId,
    cwd,
    title,
    preview: preview.length > PREVIEW_MAX_LENGTH ? `${preview.slice(0, PREVIEW_MAX_LENGTH)}…` : preview,
    mtimeMs: stat.mtimeMs,
    filePath,
  };
}

/**
 * Reads only as many lines as needed to find cwd/preview/title, then stops —
 * a session file can be sizeable, and everything this needs is almost always
 * in its first few records, so this never loads a whole file into memory
 * just to throw most of it away.
 */
async function extractSessionFields(filePath: string): Promise<{ cwd: string | null; preview: string; title: string | null }> {
  let cwd: string | null = null;
  let preview = '';
  let title: string | null = null;

  const stream = createReadStream(filePath, { encoding: 'utf8' });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of rl) {
      if (!line.trim()) continue;
      let record: Record<string, unknown>;
      try {
        record = JSON.parse(line);
      } catch {
        continue;
      }
      if (cwd === null && typeof record.cwd === 'string') {
        cwd = record.cwd;
      }
      if (!preview && record.type === 'user') {
        const message = record.message as { content?: unknown } | undefined;
        const content = message?.content;
        if (typeof content === 'string') {
          preview = content;
        } else if (Array.isArray(content)) {
          const firstText = content.find((block): block is { type: string; text: string } => (
            typeof block === 'object' && block !== null && (block as { type?: unknown }).type === 'text'
          ));
          if (firstText) preview = firstText.text;
        }
      }
      if (title === null && record.type === 'ai-title' && typeof record.aiTitle === 'string' && record.aiTitle.trim()) {
        title = record.aiTitle.trim();
      }
      if (cwd !== null && preview && title !== null) break;
    }
  } finally {
    rl.close();
    stream.destroy();
  }
  return { cwd, preview, title };
}
