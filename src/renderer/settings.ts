/**
 * The Settings panel (the gear in the top bar), in the style of the Amanah
 * app's Settings: groups with a spaced-capitals heading, and rows of choice
 * chips that apply at once and are remembered on this PC.
 *
 * Everything here is a look-and-feel preference kept in localStorage, so it
 * needs no change to the main process. The inline script in index.html reads
 * the same keys before first paint, so the app never flashes the wrong look.
 */

type ThemeChoice = 'system' | 'light' | 'dark';
type AccentChoice = 'teal' | 'blue' | 'violet' | 'pink' | 'mono';
type TextSizeChoice = '100' | '115' | '130';

const ACCENTS: { key: AccentChoice; label: string }[] = [
  { key: 'teal', label: 'Teal' },
  { key: 'blue', label: 'Blue' },
  { key: 'violet', label: 'Violet' },
  { key: 'pink', label: 'Pink' },
  { key: 'mono', label: 'Mono' },
];

function readSetting(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSetting(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // best-effort persistence only
  }
}

function currentThemeChoice(): ThemeChoice {
  const saved = readSetting('ao-theme');
  return saved === 'light' || saved === 'dark' ? saved : 'system';
}

function currentAccent(): AccentChoice {
  const saved = readSetting('ao-accent');
  return ACCENTS.some((a) => a.key === saved) ? (saved as AccentChoice) : 'teal';
}

function currentTextSize(): TextSizeChoice {
  const saved = readSetting('ao-text-size');
  return saved === '115' || saved === '130' ? saved : '100';
}

/** The theme to show for a choice: "system" follows the host page or Windows. */
function resolveTheme(choice: ThemeChoice): 'light' | 'dark' {
  if (choice !== 'system') return choice;
  const host = document.documentElement.getAttribute('data-theme');
  if (host === 'light' || host === 'dark') return host;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function applyAccent(accent: AccentChoice): void {
  if (accent === 'teal') document.documentElement.removeAttribute('data-accent');
  else document.documentElement.setAttribute('data-accent', accent);
}

type GroupByChoice = 'none' | 'folder' | 'day';

function currentGroupBy(): GroupByChoice {
  const saved = readSetting('ao-group-by');
  return saved === 'folder' || saved === 'day' ? saved : 'none';
}

/** List and motion choices live as attributes on <html>, so CSS can act on them. */
function applyListPrefs(): void {
  const root = document.documentElement;
  root.toggleAttribute('data-reduce-motion', readSetting('ao-reduce-motion') === '1');
  root.toggleAttribute('data-hide-preview', readSetting('ao-show-preview') === '0');
  root.toggleAttribute('data-hide-paths', readSetting('ao-show-paths') === '0');
}

/** Tells the session list to draw itself again (grouping, mini mode). */
function layoutChanged(): void {
  window.dispatchEvent(new Event('ta-layout-changed'));
}

// ---------- mini mode ----------

function isMini(): boolean {
  return document.documentElement.hasAttribute('data-mini');
}

async function setMiniMode(on: boolean): Promise<void> {
  let mini = on;
  try {
    mini = await window.tinyAgent.windowControls.setMini(on);
  } catch {
    // keep the layout in step with what was asked even if the window didn't resize
  }
  document.documentElement.toggleAttribute('data-mini', mini);
  const button = document.getElementById('toggle-mini');
  if (button) {
    button.title = mini ? 'Back to the full window' : 'Mini mode: pinned sessions only';
    button.setAttribute('aria-label', button.title);
    button.setAttribute('aria-pressed', String(mini));
  }
  layoutChanged();
}

// ---------- updates ----------

/** The bar under the title row that says a new version is out. */
function showUpdateBar(version: string, url: string): void {
  const bar = document.getElementById('update-bar');
  if (!bar) return;
  bar.textContent = '';
  const text = document.createElement('span');
  text.textContent = `Tiny Agent ${version} is out.`;
  const open = document.createElement('button');
  open.className = 'btn btn-sm btn-primary';
  open.textContent = 'Get it';
  open.addEventListener('click', () => void window.tinyAgent.openReleasePage(url));
  const close = document.createElement('button');
  close.className = 'round-btn tap';
  close.title = 'Dismiss';
  close.setAttribute('aria-label', 'Dismiss');
  close.innerHTML = icon('x', 18);
  close.addEventListener('click', () => { bar.hidden = true; });
  bar.appendChild(text);
  bar.appendChild(open);
  bar.appendChild(close);
  bar.hidden = false;
}

async function checkUpdatesAtStart(): Promise<void> {
  try {
    const settings = await window.tinyAgent.getAppSettings();
    if (!settings.checkUpdates) return;
    const result = await window.tinyAgent.checkForUpdate();
    if (result.status === 'newer') showUpdateBar(result.version, result.url);
  } catch {
    // no network, or GitHub didn't answer: try again next time
  }
}

function updateStatusText(result: UpdateCheck): string {
  switch (result.status) {
    case 'newer': return `Version ${result.version} is out.`;
    case 'current': return 'You have the newest version.';
    case 'none': return 'No releases are published yet.';
    default: return result.message;
  }
}

function applyTextSize(size: TextSizeChoice): void {
  document.documentElement.style.zoom = size === '100' ? '' : String(Number(size) / 100);
}

/** One row of choice chips, like Amanah's ChoiceRow. */
function choiceRow<T extends string>(
  title: string,
  options: { key: T; label: string; swatch?: boolean; disabled?: boolean }[],
  current: T,
  onPick: (key: T) => void,
  note?: HTMLElement,
): HTMLElement {
  const row = document.createElement('div');
  row.className = 'setting-row';
  const label = document.createElement('div');
  label.className = 'setting-title';
  label.textContent = title;
  const chips = document.createElement('div');
  chips.className = 'chips';
  chips.setAttribute('role', 'radiogroup');
  chips.setAttribute('aria-label', title);
  for (const option of options) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `chip tap${option.key === current ? ' selected' : ''}`;
    chip.setAttribute('role', 'radio');
    chip.setAttribute('aria-checked', String(option.key === current));
    if (option.swatch) {
      const dot = document.createElement('span');
      dot.className = `swatch swatch-${option.key}`;
      chip.appendChild(dot);
    }
    const text = document.createElement('span');
    text.textContent = option.label;
    chip.appendChild(text);
    chip.disabled = Boolean(option.disabled);
    chip.addEventListener('click', () => {
      chips.querySelectorAll('.chip').forEach((c) => {
        c.classList.toggle('selected', c === chip);
        c.setAttribute('aria-checked', String(c === chip));
      });
      onPick(option.key);
    });
    chips.appendChild(chip);
  }
  row.appendChild(label);
  row.appendChild(chips);
  if (note) row.appendChild(note);
  return row;
}

/** One on/off setting with a line under it, like Amanah's SettingRow + switch. */
function switchRow(title: string, summary: string, checked: boolean, onChange: (on: boolean) => void): HTMLElement {
  const row = document.createElement('label');
  row.className = 'setting-row inline tap';
  const text = document.createElement('div');
  text.className = 'setting-text';
  const t = document.createElement('div');
  t.className = 'setting-title';
  t.textContent = title;
  const n = document.createElement('div');
  n.className = 'setting-note';
  n.textContent = summary;
  text.appendChild(t);
  text.appendChild(n);
  const toggle = document.createElement('span');
  toggle.className = 'toggle';
  toggle.innerHTML = '<input type="checkbox" /><span class="track"></span><span class="knob"></span>';
  const input = toggle.querySelector('input')!;
  input.checked = checked;
  input.setAttribute('aria-label', title);
  input.addEventListener('change', () => onChange(input.checked));
  row.appendChild(text);
  row.appendChild(toggle);
  return row;
}

const HOTKEY_LABELS: { key: string; label: string }[] = [
  { key: '', label: 'Off' },
  { key: 'Control+Alt+Space', label: 'Ctrl+Alt+Space' },
  { key: 'Control+Shift+Space', label: 'Ctrl+Shift+Space' },
  { key: 'Control+Alt+T', label: 'Ctrl+Alt+T' },
];

/** The settings that live in the main process (start with Windows, tray, terminal, window, hotkey). */
async function appSettingsGroups(): Promise<HTMLElement[]> {
  let settings: AppSettingsView;
  try {
    settings = await window.tinyAgent.getAppSettings();
  } catch {
    return [];
  }
  const save = async (change: Parameters<typeof window.tinyAgent.setAppSettings>[0]) => {
    try {
      settings = await window.tinyAgent.setAppSettings(change);
      showHotkeyNote();
    } catch {
      // the switch shows the new state already; nothing to undo on screen
    }
  };

  const hotkeyNote = document.createElement('div');
  hotkeyNote.className = 'setting-note';
  const showHotkeyNote = () => {
    const chosen = HOTKEY_LABELS.find((h) => h.key === settings.hotkey);
    if (!settings.hotkey) {
      hotkeyNote.className = 'setting-note';
      hotkeyNote.textContent = 'No hotkey.';
    } else if (settings.hotkeyTaken) {
      hotkeyNote.className = 'setting-note bad';
      hotkeyNote.textContent = `${chosen?.label ?? settings.hotkey} is already used by another app. Pick another one.`;
    } else {
      hotkeyNote.className = 'setting-note';
      hotkeyNote.textContent = `Press ${chosen?.label ?? settings.hotkey} anywhere to bring Tiny Agent to the front, or to put it away.`;
    }
  };
  showHotkeyNote();

  return [
    settingsGroup('Windows', [
      switchRow('Start with Windows', 'Opens in the tray when you sign in, ready when you need it.', settings.startWithWindows,
        (on) => void save({ startWithWindows: on })),
      switchRow('Keep running in the tray', 'The close button hides Tiny Agent in the tray. Quit from the tray icon.', settings.closeToTray,
        (on) => void save({ closeToTray: on })),
    ]),
    settingsGroup('Sessions', [
      choiceRow<AppSettingsView['terminal']>('Open sessions in', [
        { key: 'cmd', label: 'Command Prompt' },
        { key: 'wt', label: 'Windows Terminal', disabled: !settings.windowsTerminalInstalled },
        { key: 'powershell', label: 'PowerShell' },
      ], settings.terminal, (terminal) => void save({ terminal }),
      (() => {
        if (settings.windowsTerminalInstalled) return undefined;
        const n = document.createElement('div');
        n.className = 'setting-note';
        n.textContent = 'Windows Terminal isn\'t installed on this PC.';
        return n;
      })()),
    ]),
    settingsGroup('Window', [
      switchRow('Remember where it was', 'Reopens at the same place and size, if that still fits the screen.', settings.rememberWindow,
        (on) => void save({ rememberWindow: on })),
      switchRow('Always on top', 'Keeps Tiny Agent above other windows.', settings.alwaysOnTop,
        (on) => void save({ alwaysOnTop: on })),
      choiceRow('Hotkey', HOTKEY_LABELS, settings.hotkey, (hotkey) => void save({ hotkey }), hotkeyNote),
    ]),
  ];
}

function settingsGroup(title: string, rows: HTMLElement[]): HTMLElement {
  const group = document.createElement('div');
  group.className = 'settings-group';
  const heading = document.createElement('div');
  heading.className = 'panel-section-title';
  heading.textContent = title;
  const card = document.createElement('div');
  card.className = 'settings-card';
  rows.forEach((r) => card.appendChild(r));
  group.appendChild(heading);
  group.appendChild(card);
  return group;
}

/** Save a backup / Restore from a backup. API keys and logins never go in. */
function backupGroup(): HTMLElement {
  const row = document.createElement('div');
  row.className = 'setting-row';
  const note = document.createElement('div');
  note.className = 'setting-note';
  note.textContent = 'One file with your accounts list, working folders, pins and settings. API keys and logins are never included, so on another PC you sign in to each account again.';
  const buttons = document.createElement('div');
  buttons.className = 'chips';
  const save = document.createElement('button');
  save.className = 'btn btn-sm btn-ghost';
  save.textContent = 'Save a backup…';
  const restore = document.createElement('button');
  restore.className = 'btn btn-sm btn-ghost';
  restore.textContent = 'Restore…';
  const status = document.createElement('div');
  status.className = 'setting-note';

  const appearance = (): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const key of ['ao-theme', 'ao-accent', 'ao-text-size', 'ao-reduce-motion', 'ao-show-preview', 'ao-show-paths', 'ao-group-by', 'ao-sort-order', 'ao-rail-collapsed']) {
      const value = readSetting(key);
      if (value !== null) out[key] = value;
    }
    return out;
  };

  save.addEventListener('click', () => {
    void (async () => {
      try {
        const result = await window.tinyAgent.saveBackup(appearance());
        if (!result.cancelled) {
          status.className = `setting-note${result.ok ? '' : ' bad'}`;
          status.textContent = result.message;
        }
      } catch {
        status.className = 'setting-note bad';
        status.textContent = 'Couldn\'t save the backup.';
      }
    })();
  });

  restore.addEventListener('click', () => {
    void (async () => {
      const proceed = await showModal({
        title: 'Restore from a backup?',
        body: 'Your settings, pins and working folders are replaced by the ones in the backup. Accounts on this PC stay as they are.',
        confirmLabel: 'Choose a backup',
      });
      if (!proceed) return;
      try {
        const result = await window.tinyAgent.restoreBackup();
        if (result.cancelled) return;
        status.className = `setting-note${result.ok ? '' : ' bad'}`;
        status.textContent = result.message;
        if (result.ok && result.appearance) {
          for (const [key, value] of Object.entries(result.appearance)) writeSetting(key, value);
          applyTheme(resolveTheme(currentThemeChoice()));
          applyAccent(currentAccent());
          applyTextSize(currentTextSize());
          applyListPrefs();
          window.dispatchEvent(new Event('ta-data-changed'));
        }
      } catch {
        status.className = 'setting-note bad';
        status.textContent = 'Couldn\'t restore that backup.';
      }
    })();
  });

  buttons.appendChild(save);
  buttons.appendChild(restore);
  row.appendChild(note);
  row.appendChild(buttons);
  row.appendChild(status);
  return settingsGroup('Back up and restore', [row]);
}

function openSettingsPanel(): void {
  showPanel({
    title: 'Settings',
    render(body) {
      // The main-process settings load asynchronously; they slot in after
      // Appearance, ahead of About.
      const appSlot = document.createElement('div');
      appSlot.className = 'panel-body';
      appSlot.style.display = 'contents';
      void appSettingsGroups().then((groups) => groups.forEach((g) => appSlot.appendChild(g)));
      body.appendChild(settingsGroup('Appearance', [
        choiceRow<ThemeChoice>('Theme', [
          { key: 'system', label: 'System' },
          { key: 'light', label: 'Light' },
          { key: 'dark', label: 'Dark' },
        ], currentThemeChoice(), (choice) => {
          writeSetting('ao-theme', choice === 'system' ? null : choice);
          applyTheme(resolveTheme(choice));
        }),
        choiceRow<AccentChoice>('Accent colour', ACCENTS.map((a) => ({ ...a, swatch: true })), currentAccent(), (accent) => {
          writeSetting('ao-accent', accent === 'teal' ? null : accent);
          applyAccent(accent);
        }),
        choiceRow<TextSizeChoice>('Text size', [
          { key: '100', label: '100%' },
          { key: '115', label: '115%' },
          { key: '130', label: '130%' },
        ], currentTextSize(), (size) => {
          writeSetting('ao-text-size', size === '100' ? null : size);
          applyTextSize(size);
        }),
        switchRow('Reduce motion', 'No animations, whatever Windows is set to.', readSetting('ao-reduce-motion') === '1', (on) => {
          writeSetting('ao-reduce-motion', on ? '1' : null);
          applyListPrefs();
        }),
      ]));

      body.appendChild(settingsGroup('Session list', [
        switchRow('Show the preview line', 'The first words of each conversation, under its title.', readSetting('ao-show-preview') !== '0', (on) => {
          writeSetting('ao-show-preview', on ? null : '0');
          applyListPrefs();
        }),
        switchRow('Show the folder', 'The project folder each session ran in.', readSetting('ao-show-paths') !== '0', (on) => {
          writeSetting('ao-show-paths', on ? null : '0');
          applyListPrefs();
        }),
        choiceRow<GroupByChoice>('Group sessions', [
          { key: 'none', label: 'No groups' },
          { key: 'folder', label: 'By folder' },
          { key: 'day', label: 'By day' },
        ], currentGroupBy(), (group) => {
          writeSetting('ao-group-by', group === 'none' ? null : group);
          layoutChanged();
        }),
      ]));
      body.appendChild(appSlot);

      body.appendChild(backupGroup());

      const about = document.createElement('div');
      about.className = 'setting-row';
      const aboutTitle = document.createElement('div');
      aboutTitle.className = 'setting-title';
      aboutTitle.textContent = 'Tiny Agent';
      const aboutText = document.createElement('div');
      aboutText.className = 'hint';
      aboutText.textContent = 'Version …';
      void window.tinyAgent.getAppVersion().then((v) => {
        aboutText.textContent = `Version ${v} · made by KhanLabs`;
      }).catch(() => {});
      about.appendChild(aboutTitle);
      about.appendChild(aboutText);

      // Updates: a switch from the main-process settings, and Check now.
      const updates = document.createElement('div');
      updates.className = 'setting-row';
      const updateLine = document.createElement('div');
      updateLine.className = 'setting-note';
      const checkNow = document.createElement('button');
      checkNow.className = 'btn btn-sm btn-ghost';
      checkNow.textContent = 'Check for updates now';
      checkNow.style.alignSelf = 'flex-start';
      checkNow.addEventListener('click', () => {
        void (async () => {
          checkNow.disabled = true;
          updateLine.className = 'setting-note';
          updateLine.textContent = 'Checking GitHub…';
          try {
            const result = await window.tinyAgent.checkForUpdate();
            updateLine.textContent = updateStatusText(result);
            if (result.status === 'newer') showUpdateBar(result.version, result.url);
          } catch {
            updateLine.textContent = 'Couldn\'t check just now.';
          } finally {
            checkNow.disabled = false;
          }
        })();
      });
      updates.appendChild(checkNow);
      updates.appendChild(updateLine);
      const aboutRows = [about, updates];
      const aboutGroup = settingsGroup('About', aboutRows);
      body.appendChild(aboutGroup);
      void window.tinyAgent.getAppSettings().then((st) => {
        const row = switchRow('Check for updates when it opens', 'Asks GitHub for a newer release. Nothing about you is sent.', st.checkUpdates,
          (on) => void window.tinyAgent.setAppSettings({ checkUpdates: on }));
        aboutGroup.querySelector('.settings-card')?.insertBefore(row, updates);
      }).catch(() => {});
    },
  });
}
