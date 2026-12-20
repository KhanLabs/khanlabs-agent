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
      ]));
      body.appendChild(appSlot);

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
      body.appendChild(settingsGroup('About', [about]));
    },
  });
}
