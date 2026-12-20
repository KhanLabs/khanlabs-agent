function applyTheme(theme: 'dark' | 'light'): void {
  document.documentElement.setAttribute('data-mode', theme);
  const toggleButton = document.getElementById('theme-toggle');
  if (toggleButton) {
    toggleButton.innerHTML = icon(theme === 'dark' ? 'moon' : 'sun', 20);
    toggleButton.title = theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
    toggleButton.setAttribute('aria-label', toggleButton.title);
  }
}

function initTheme(): void {
  // Same order as the inline script in index.html: your saved choice, then a
  // theme the hosting page set, then Windows' own light/dark setting.
  const root = document.documentElement;
  let theme: 'dark' | 'light' = window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  const host = root.getAttribute('data-theme');
  if (host === 'light' || host === 'dark') theme = host;
  try {
    const saved = localStorage.getItem('ao-theme');
    if (saved === 'light' || saved === 'dark') theme = saved;
  } catch {
    // localStorage can throw in locked-down contexts — the other sources stand.
  }
  applyTheme(theme);

  document.getElementById('theme-toggle')?.addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-mode') === 'light' ? 'dark' : 'light';
    try {
      localStorage.setItem('ao-theme', next);
    } catch {
      // best-effort persistence only
    }
    applyTheme(next);
  });
}

// The window has no Windows title bar; these are the app's own buttons.
// The top bar itself is the drag handle (-webkit-app-region in index.html),
// so double-clicking it and dragging it to a screen edge still work.
function initWindowControls(): void {
  const controls = window.tinyAgent.windowControls;
  const minBtn = document.getElementById('win-min');
  const maxBtn = document.getElementById('win-max');
  const closeBtn = document.getElementById('win-close');
  if (!controls || !minBtn || !maxBtn || !closeBtn) return;

  minBtn.innerHTML = icon('win-min', 20);
  closeBtn.innerHTML = icon('win-close', 20);

  const showState = (state: WindowState) => {
    const restore = state.maximized || state.fullScreen;
    maxBtn.innerHTML = icon(restore ? 'win-restore' : 'win-max', 20);
    const label = state.fullScreen ? 'Exit full screen' : state.maximized ? 'Restore down' : 'Maximize';
    maxBtn.title = label;
    maxBtn.setAttribute('aria-label', label);
    document.documentElement.classList.toggle('is-maximized', restore);
  };
  showState({ maximized: false, fullScreen: false });
  void controls.getState().then(showState).catch(() => {});
  controls.onStateChange(showState);

  minBtn.addEventListener('click', () => void controls.minimize());
  maxBtn.addEventListener('click', () => void controls.toggleMaximize());
  closeBtn.addEventListener('click', () => void controls.close());
}

(function main() {
  initTheme();
  initWindowControls();
  const heart = document.getElementById('about-heart');
  if (heart) heart.innerHTML = icon('heart', 14);
  initLedgerView(document.querySelector('main.layout')!);

  void (async () => {
    const version = await window.tinyAgent.getAppVersion();
    const versionEl = document.getElementById('about-version');
    if (versionEl) versionEl.textContent = `Tiny Agent ${version}`;
  })();
})();
