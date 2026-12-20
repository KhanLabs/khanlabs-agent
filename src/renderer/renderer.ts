function applyTheme(theme: 'dark' | 'light'): void {
  document.documentElement.setAttribute('data-mode', theme);
}

// Theme, accent and text size come from Settings (settings.ts). "System"
// follows the page hosting the app, then Windows; if Windows switches between
// light and dark while the app is open, follow it.
function initAppearance(): void {
  applyTheme(resolveTheme(currentThemeChoice()));
  applyAccent(currentAccent());
  applyTextSize(currentTextSize());
  window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (currentThemeChoice() === 'system') applyTheme(resolveTheme('system'));
  });

  applyListPrefs();
  const miniButton = document.getElementById('toggle-mini');
  if (miniButton) {
    miniButton.innerHTML = icon('mini', 19);
    miniButton.addEventListener('click', () => void setMiniMode(!isMini()));
  }

  const settingsButton = document.getElementById('open-settings');
  if (settingsButton) {
    settingsButton.innerHTML = icon('settings', 20);
    settingsButton.addEventListener('click', () => openSettingsPanel());
  }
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
  initAppearance();
  void checkUpdatesAtStart();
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
