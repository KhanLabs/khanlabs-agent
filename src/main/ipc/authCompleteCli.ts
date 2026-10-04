/**
 * Standalone entry point, not imported by anything — invoked directly from
 * the terminal script `launchOAuthLogin` writes, via this app's own bundled
 * binary running as plain Node (`ELECTRON_RUN_AS_NODE=1`) rather than a
 * system-wide `node`, once the real `claude` CLI's interactive OAuth flow
 * has exited successfully in that same terminal. Registers the account in
 * accounts.json — the one step that has to happen after login completes,
 * which nothing else is left running to do once the terminal script's
 * parent (this Electron app) already returned.
 *
 * Usage: authCompleteCli.js <accountName> <configDirPath>
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { accountRegistryPaths, upsertAccountEntry } from './registryWatcher';
import { runStoreRoot } from '../storeRoot';

async function main(): Promise<void> {
  const [name, configDirPath] = process.argv.slice(2);
  if (!name || !configDirPath) {
    console.error('usage: authCompleteCli <accountName> <configDirPath>');
    process.exitCode = 1;
    return;
  }
  // This runs purely on the calling .cmd script's `if errorlevel 1` check of
  // `claude`'s exit code — but `claude` can exit 0 without a completed login,
  // which would register a config_dir account pointing at a folder with no
  // credentials: it shows up in the UI but is non-functional. Require the
  // actual credentials file (the real signal Anthropic's login succeeded,
  // written by `claude` itself) to exist before registering — mirroring
  // watchForOAuthCompletion's credentials-based gate, minus the mtime poll it
  // needs only because it runs in a loop; this runs once per invocation.
  const credentialsPath = join(configDirPath, '.credentials.json');
  if (!existsSync(credentialsPath)) {
    console.error(
      `Not registering "${name}": no credentials file found at ${credentialsPath}. ` +
        'Login did not complete — finish signing in before closing the terminal, then try again.',
    );
    process.exitCode = 1;
    return;
  }
  const paths = accountRegistryPaths(runStoreRoot());
  await upsertAccountEntry(paths, { name, mode: 'config_dir', configDirPath });
  console.log(`Registered claude account "${name}" (config_dir mode) at ${configDirPath}.`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
