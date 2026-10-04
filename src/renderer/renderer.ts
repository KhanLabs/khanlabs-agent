function applyTheme(theme: 'dark' | 'light'): void {
  document.documentElement.setAttribute('data-theme', theme);
  const toggleButton = document.getElementById('theme-toggle');
  if (toggleButton) {
    toggleButton.innerHTML = icon(theme === 'dark' ? 'moon' : 'sun', 15);
    toggleButton.title = theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
  }
}

function initTheme(): void {
  let theme: 'dark' | 'light' = 'dark';
  try {
    if (localStorage.getItem('ao-theme') === 'light') theme = 'light';
  } catch {
    // localStorage can throw in locked-down contexts — dark stays the default.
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
