function applyTheme(theme: 'dark' | 'light'): void {
  document.documentElement.setAttribute('data-theme', theme);
  const toggleButton = document.getElementById('theme-toggle');
  if (toggleButton) {
    toggleButton.innerHTML = icon(theme === 'dark' ? 'moon' : 'sun', 15);
    toggleButton.title = theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
  }
}

function initTheme(): void {
  // With no saved choice, follow Windows' own light/dark setting (the inline
  // script in index.html already applied it before first paint).
  let theme: 'dark' | 'light' = window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  try {
    const saved = localStorage.getItem('ao-theme');
    if (saved === 'light' || saved === 'dark') theme = saved;
  } catch {
    // localStorage can throw in locked-down contexts — the system setting stands.
  }
  applyTheme(theme);

  document.getElementById('theme-toggle')?.addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
    try {
      localStorage.setItem('ao-theme', next);
    } catch {
      // best-effort persistence only
    }
    applyTheme(next);
  });
}

(function main() {
  initTheme();
  initLedgerView(document.querySelector('main.layout')!);

  void (async () => {
    const version = await window.tinyAgent.getAppVersion();
    const versionEl = document.getElementById('about-version');
    if (versionEl) versionEl.textContent = `KhanLabs Tiny Agent v${version}`;
  })();
})();
