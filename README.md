# KhanLabs Tiny Agent

A Windows desktop app for managing several Claude Code accounts and going back to old sessions, without digging through terminal history.

![KhanLabs Tiny Agent: the account list on the left and the session list on the right](docs/screenshots/app.png)

## Why this exists

Claude Code stores each account's session history under its own config directory. If you use more than one account, for example a personal one and a work one, there's no single place to see what you were working on, which account it was under, or how to get back to it. You end up remembering folder paths and session IDs by hand.

This app scans every registered account's session history, shows it all in one list, and lets you resume, move, pin, or delete sessions without leaving the UI.

## Tech stack

- **Electron** for the desktop app
- **TypeScript** for all of the code
- **Plain DOM code** for the interface, with no UI framework. The only build step is `tsc`
- **vitest** for tests
- **electron-builder** for packaging a portable `.exe`
- **pnpm** for package management

## Requirements

- Windows 10 or 11
- The [Claude Code](https://claude.com/claude-code) CLI (`claude`) installed and on `PATH`, needed for launching or resuming sessions. Browsing accounts and past sessions works without it.
- Node.js 20+ and [pnpm](https://pnpm.io/), only if you're building from source.

## Installation and running

Clone the repo and install dependencies:

```bash
git clone https://github.com/KhanLabs/khanlabs-agent.git
cd khanlabs-agent
pnpm install
```

Run it in development:

```bash
pnpm start
```

This builds the TypeScript and launches Electron.

Build a portable executable:

```bash
pnpm package
```

The `.exe` lands in `release/`. There is no installer and no admin prompt. Copy it anywhere and run it.

Run the test suite:

```bash
pnpm test
```

The tests cover the parts where a mistake could lose data: path containment when moving or deleting session files, account registry writes, and the session-scanning logic.

## Features

- **All accounts and sessions in one place.** See every registered account, how many sessions it has, when it was last used, and search past conversations by title, preview, or project folder.
- **Account setup via API key or OAuth.** Add an account with a raw Anthropic API key, or run the normal `claude` login in a terminal. The app picks up the new account automatically once login finishes.
- **Move sessions between accounts.** Transfer a conversation to a different account without duplicating it. If the same session already exists and differs on both sides, the app leaves both alone instead of guessing which to keep.
- **Pin, sort, and filter.** Pin sessions you'll want again, sort by recency/title/account, and filter down to pinned items only.
- **Bulk actions.** Select multiple sessions and move or delete them together.
- **Per-account activity summary.** Session count, first/last activity, and the project folder each account is used with most.
- **Per-account launch settings.** Set a default working directory per account, and optionally enable `--dangerously-skip-permissions` (behind a confirmation prompt, since it disables Claude's permission checks).
- **Light and dark mode**, remembered across restarts.
- **Always resolves the current `claude` on PATH.** PATH is read fresh from the Windows registry on launch, so the app doesn't accidentally keep using a stale install.

## Configuration

The app's own settings (per-account working directories, the skip-permissions toggle, pinned sessions) live in `config.json` under `%APPDATA%\KhanLabs Tiny Agent`.

Accounts and secrets are stored separately:

| File | Location | Contents |
|---|---|---|
| `accounts.json` | `%KHANLABS_HOME%\claude` or `~\.khanlabs\claude` | Registered accounts: name, mode, and either a config directory path or a reference to a stored secret |
| `secrets.env` | `%KHANLABS_SECRETS_FILE%` or `~\.config\khanlabs\secrets.env` | API keys for accounts added via a raw key rather than OAuth |

Both `KHANLABS_HOME` and `KHANLABS_SECRETS_FILE`, if set, are honored.

## Usage

1. Add an account from the list on the left. Paste an API key, or start the OAuth login and finish Anthropic's sign-in in the terminal window that opens.
2. Set a working directory for it (gear icon). That's where "Start new session" opens a terminal.
3. Browse the ledger. Each row shows the conversation's title (once Claude Code has generated one), a preview of the first message, the directory it ran in, and how long ago it was touched.
4. Resume a session under any registered account, or delete one you don't need.

## Directory structure

```
src/
├── main/                        Electron main process
│   ├── index.ts                 Window creation, app lifecycle
│   ├── ipcHandlers.ts           IPC channel registration
│   ├── config.ts                This app's own config.json (working dirs, skip-permissions, pins)
│   ├── storeRoot.ts             Resolves the accounts/secrets store root
│   ├── freshEnv.ts              Live registry PATH resolution
│   └── ipc/
│       ├── accounts.ts          Add/remove accounts, launch terminals, OAuth flow
│       ├── accountValidation.ts Account name validation, secret key derivation
│       ├── accountIdentity.ts   Best-effort email lookup from a config dir's login state
│       ├── authCompleteCli.ts   Standalone script that finalizes OAuth registration
│       ├── registryWatcher.ts   accounts.json read/write, atomic writes, file watching
│       ├── userSecrets.ts       secrets.env read/write for API-key accounts
│       ├── sessionScan.ts       Scans every registered account's session history
│       └── sessionMerge.ts      Moves/deletes session files, with path-containment checks
├── preload/                     Typed contextBridge, so the interface cannot run commands directly
└── renderer/                    Vanilla TypeScript UI
    ├── renderer.ts               Theme toggle, app bootstrap
    ├── views/ledger.ts           The account rail + session list view
    ├── modal.ts                  Shared confirm dialog and slide-over panel
    ├── icons.ts                  Inline SVG icon set
    └── shared.ts, format.ts, global.d.ts

tests/                           vitest, one file per src/main module, including path-containment cases
```

## Troubleshooting

**`claude` isn't found when starting or resuming a session.** Confirm the Claude Code CLI is on `PATH`, then restart the app. `PATH` is read from the registry once at launch and cached for that run.

**OAuth login opened a terminal, but the account never registered.** The app waits for `claude`'s login flow to exit successfully in that same terminal before registering anything. If the terminal was closed early or login failed partway through, run "Launch OAuth login" again.

**A working directory was renamed or deleted after being set.** Starting a new session there shows an error. Set a new working directory for that account.

**A session I know exists isn't showing up in the ledger.** Only registered accounts' config directories get scanned, plus a "default" entry for `~\.claude`, which holds sessions from a plain `claude` run with no account override. A small set of known test-fixture directories are filtered out; real sessions, including ones run from a temp-based working directory, are not.

## License

MIT. See [LICENSE](LICENSE).
