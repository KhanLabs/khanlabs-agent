import { beforeEach, describe, expect, it, vi } from 'vitest';

// Hoisted so the vi.doMock factory below (evaluated when freshEnv is
// dynamically imported) can reference it.
const execFileSync = vi.hoisted(() => vi.fn());

describe('getFreshEnv', () => {
  beforeEach(() => {
    // Reset the module registry so each import re-runs freshEnv.ts with a
    // fresh module-level `cached = null`, and clear the mock between tests.
    vi.resetModules();
    execFileSync.mockReset();
  });

  // The fresh-PATH lookup (and therefore the PowerShell call this bounds) only
  // runs on Windows; elsewhere getFreshEnv returns process.env without shelling
  // out, so there's nothing to assert.
  it.skipIf(process.platform !== 'win32')(
    'bounds the PowerShell PATH lookup with a timeout so it cannot hang the main process',
    async () => {
      vi.doMock('node:child_process', () => ({ execFileSync }));
      execFileSync.mockReturnValue('C:\\Windows;C:\\Windows\\System32');

      const { getFreshEnv } = await import('../src/main/freshEnv');
      getFreshEnv();

      expect(execFileSync).toHaveBeenCalledTimes(1);
      const [command, , options] = execFileSync.mock.calls[0] as [string, string[], { timeout?: number }];
      expect(command).toBe('powershell');
      expect(options).toMatchObject({ timeout: 5000 });
    },
  );
});
