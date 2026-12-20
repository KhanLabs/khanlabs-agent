/**
 * Unified account-rail + session-ledger view, replacing the old
 * Accounts/Sessions tabs. All IPC calls are unchanged from the previous
 * views — this is a presentation rework, not a new feature set.
 */

type SortOrder = 'recent' | 'oldest' | 'title' | 'account';

function initLedgerView(root: HTMLElement): void {
  const railEl = root.querySelector<HTMLElement>('#account-rail')!;
  const ledgerEl = root.querySelector<HTMLElement>('#ledger')!;

  const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

  let accounts: AccountEntry[] = [];
  let sessions: SessionSummary[] = [];
  let skipPermissionsByAccount: Record<string, boolean> = {};
  let workingDirectoryByAccount: Record<string, string> = {};
  let pinnedSessions: Record<string, boolean> = {};
  let selectedAccount: string | null = null;
  let searchQuery = '';
  let sortOrder: SortOrder = loadSortOrder();
  let showPinnedOnly = false;
  let selectedFilePaths = new Set<string>();
  // Rows rise in once, on the first real load — not on every re-render from
  // typing in search or pinning, which would make the list flicker.
  let hasAnimatedIn = false;
  // The account list can fold down to one avatar per account (remembered).
  let railCollapsed = loadRailCollapsed();

  ledgerEl.innerHTML = `
    <div class="ledger-toolbar">
      <div class="ledger-search-field">
        <span class="icon-search">${icon('search', 22)}</span>
        <input type="text" id="ledger-search" placeholder="Search sessions" title="Search by title, project folder or account" />
      </div>
      <button class="btn btn-sm" id="ledger-pinned-filter" title="Show pinned sessions only">${icon('star', 18)}<span>Pinned</span></button>
      <select id="ledger-sort">
        <option value="recent">Most recent</option>
        <option value="oldest">Oldest first</option>
        <option value="title">Title (A–Z)</option>
        <option value="account">Account (A–Z)</option>
      </select>
      <button class="btn btn-icon" id="ledger-refresh" title="Refresh" aria-label="Refresh">${icon('refresh', 22)}</button>
    </div>
    <div class="bulk-toolbar" id="bulk-toolbar"></div>
    <div class="banner" id="ledger-banner"></div>
    <div class="ledger-heading-row">
      <input type="checkbox" id="ledger-select-all" title="Select all" />
      <div class="ledger-heading" id="ledger-heading"></div>
    </div>
    <div class="session-list" id="session-list"></div>
  `;

  const searchInput = ledgerEl.querySelector<HTMLInputElement>('#ledger-search')!;
  const pinnedFilterButton = ledgerEl.querySelector<HTMLButtonElement>('#ledger-pinned-filter')!;
  const sortSelect = ledgerEl.querySelector<HTMLSelectElement>('#ledger-sort')!;
  sortSelect.value = sortOrder;
  const bulkToolbarEl = ledgerEl.querySelector<HTMLElement>('#bulk-toolbar')!;
  const bannerEl = ledgerEl.querySelector<HTMLElement>('#ledger-banner')!;
  const selectAllCheckbox = ledgerEl.querySelector<HTMLInputElement>('#ledger-select-all')!;
  const headingEl = ledgerEl.querySelector<HTMLElement>('#ledger-heading')!;
  const listEl = ledgerEl.querySelector<HTMLElement>('#session-list')!;
  const refreshButton = ledgerEl.querySelector<HTMLButtonElement>('#ledger-refresh')!;

  // Pull a user-presentable string out of an unknown thrown value: the Error's
  // own message when present, else a caller-supplied fallback. Used by the async
  // failure paths below so a rejected IPC call surfaces something instead of
  // leaving an "in progress" banner or disabled control stuck forever.
  function errorText(err: unknown, fallback: string): string {
    return err instanceof Error && err.message ? err.message : fallback;
  }

  function computeSparkline(accountName: string): number[] {
    const buckets = new Array(14).fill(0) as number[];
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    for (const session of sessions) {
      if (session.accountName !== accountName) continue;
      const d = new Date(session.mtimeMs);
      const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
      const dayDiff = Math.round((todayStart - dayStart) / 86400000);
      if (dayDiff >= 0 && dayDiff < 14) buckets[13 - dayDiff] += 1;
    }
    return buckets;
  }

  function sessionCountFor(accountName: string): number {
    return sessions.reduce((count, session) => count + (session.accountName === accountName ? 1 : 0), 0);
  }

  // Newest mtimeMs among an account's sessions, or null if it has none.
  // Sessions attributed to the synthetic "default" account (a plain `claude`
  // run with no CLAUDE_CONFIG_DIR override) are never counted here, since
  // "default" never appears as a rail entry in the first place — pre-existing
  // behavior, not a gap this introduces.
  function lastActiveFor(accountName: string): number | null {
    let latest: number | null = null;
    for (const session of sessions) {
      if (session.accountName !== accountName) continue;
      if (latest === null || session.mtimeMs > latest) latest = session.mtimeMs;
    }
    return latest;
  }

  function modeLabel(mode: AccountEntry['mode']): string {
    return mode === 'config_dir' ? 'OAuth login' : 'API key';
  }

  // Oldest mtimeMs among an account's sessions — complements lastActiveFor
  // to show how long an account has actually been in use.
  function firstActiveFor(accountName: string): number | null {
    let earliest: number | null = null;
    for (const session of sessions) {
      if (session.accountName !== accountName) continue;
      if (earliest === null || session.mtimeMs < earliest) earliest = session.mtimeMs;
    }
    return earliest;
  }

  function mostActiveProjectFor(accountName: string): { cwd: string; count: number } | null {
    const counts = new Map<string, number>();
    for (const session of sessions) {
      if (session.accountName !== accountName) continue;
      counts.set(session.cwd, (counts.get(session.cwd) ?? 0) + 1);
    }
    let best: { cwd: string; count: number } | null = null;
    for (const [cwd, count] of counts) {
      if (!best || count > best.count) best = { cwd, count };
    }
    return best;
  }

  // The last 14 days as small bars, like the week card in the Amanah app.
  // Shown only on the open account, so the list stays calm.
  function weekBarsHtml(counts: number[]): string {
    const max = Math.max(1, ...counts);
    const total = counts.reduce((sum, c) => sum + c, 0);
    const bars = counts.map((c, i) => `<i class="${c > 0 ? 'on' : ''}" style="height:${Math.max(10, (c / max) * 100).toFixed(0)}%;animation-delay:${i * 18}ms"></i>`).join('');
    return `<div class="week" aria-hidden="true">${bars}</div><div class="week-label">${total} in the last 14 days</div>`;
  }

  // In a narrow window the opened list floats over the sessions; picking an
  // account folds it again (without changing the remembered choice).
  function foldIfFloating(): void {
    if (!railCollapsed && window.innerWidth <= 640) railCollapsed = true;
  }

  function loadRailCollapsed(): boolean {
    // Your last choice wins; with none yet, start folded when the window is
    // narrow (the default window is), so the sessions get the room.
    try {
      const saved = localStorage.getItem('ao-rail-collapsed');
      if (saved === '1' || saved === '0') return saved === '1';
    } catch {
      // fall through to the width check
    }
    return window.innerWidth < 760;
  }

  // Each account gets its own avatar: its initials, on one of Amanah's soft
  // icon colours picked from its name, so the folded list still tells the
  // accounts apart at a glance. The same name always gets the same colour.
  function initialsFor(name: string): string {
    // "work-laptop" -> WL, "personal" -> P, "work2" -> W2
    const parts = name.split(/[\s._-]+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    const digit = name.match(/\d+$/);
    return (name[0] + (digit ? digit[0].slice(-1) : '')).toUpperCase();
  }

  function toneFor(name: string): number {
    let hash = 0;
    for (let i = 0; i < name.length; i += 1) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
    return hash % 5;
  }

  function accountAvatarHtml(acct: AccountEntry): string {
    const badge = acct.mode === 'api_env' ? `<span class="avatar-badge" title="API key">${icon('key', 11)}</span>` : '';
    return `<span class="avatar avatar-initials tone-${toneFor(acct.name)}">${initialsFor(acct.name)}${badge}</span>`;
  }

  function buildRailEntry(acct: AccountEntry): HTMLElement {
    const isActive = selectedAccount === acct.name;
    const entry = document.createElement('div');
    entry.className = `rail-entry tap${isActive ? ' active' : ''}`;
    entry.tabIndex = 0;
    entry.setAttribute('role', 'button');
    entry.setAttribute('aria-pressed', String(isActive));

    const top = document.createElement('div');
    top.className = 'rail-entry-top';

    entry.title = acct.email ? `${acct.name} · ${acct.email}` : acct.name;
    entry.setAttribute('aria-label', acct.name);
    const avatarHolder = document.createElement('span');
    avatarHolder.innerHTML = accountAvatarHtml(acct);
    const avatar = avatarHolder.firstElementChild as HTMLElement;

    const text = document.createElement('div');
    text.className = 'rail-entry-text';
    const nameEl = document.createElement('div');
    nameEl.className = 'rail-entry-name';
    nameEl.textContent = acct.name;
    nameEl.title = acct.email ? `${acct.name} · ${acct.email}` : acct.name;

    const statsEl = document.createElement('div');
    statsEl.className = 'rail-entry-stats';
    const count = sessionCountFor(acct.name);
    const lastActive = lastActiveFor(acct.name);
    // Short enough to fit the compact list; how the account signs in shows as
    // the key badge on its avatar and in the tooltip.
    statsEl.textContent = count === 0
      ? 'No sessions yet'
      : `${count} session${count === 1 ? '' : 's'} · ${relativeTime(lastActive!)}`;
    statsEl.title = `${modeLabel(acct.mode)} · ${statsEl.textContent}`;
    text.appendChild(nameEl);
    text.appendChild(statsEl);

    const actions = document.createElement('div');
    actions.className = 'rail-entry-actions';
    const startBtn = document.createElement('button');
    startBtn.className = 'round-btn tap';
    startBtn.innerHTML = icon('play', 20);
    startBtn.title = 'Start new session';
    startBtn.setAttribute('aria-label', `Start a new session as ${acct.name}`);
    startBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      void startNewSessionFor(acct.name);
    });
    const gearBtn = document.createElement('button');
    gearBtn.className = 'round-btn tap';
    gearBtn.innerHTML = icon('settings', 20);
    gearBtn.title = 'Account settings';
    gearBtn.setAttribute('aria-label', `Settings for ${acct.name}`);
    gearBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      openAccountSettingsPanel(acct.name);
    });
    actions.appendChild(startBtn);
    actions.appendChild(gearBtn);

    top.appendChild(avatar);
    top.appendChild(text);
    top.appendChild(actions);
    entry.appendChild(top);
    if (isActive && count > 0) entry.insertAdjacentHTML('beforeend', weekBarsHtml(computeSparkline(acct.name)));

    const open = () => {
      selectedAccount = acct.name;
      selectedFilePaths.clear();
      foldIfFloating();
      renderRail();
      renderLedger();
    };
    entry.addEventListener('click', open);
    entry.addEventListener('keydown', (event) => {
      if (event.target === entry && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault();
        open();
      }
    });

    return entry;
  }

  function renderRail(): void {
    railEl.textContent = '';
    railEl.classList.toggle('collapsed', railCollapsed);

    const head = document.createElement('div');
    head.className = 'rail-head';
    const foldBtn = document.createElement('button');
    foldBtn.className = 'round-btn tap rail-fold';
    foldBtn.innerHTML = icon(railCollapsed ? 'chevron-right' : 'chevron-left', 22);
    foldBtn.title = railCollapsed ? 'Show account names' : 'Fold the account list';
    foldBtn.setAttribute('aria-label', foldBtn.title);
    foldBtn.setAttribute('aria-expanded', String(!railCollapsed));
    foldBtn.addEventListener('click', () => {
      railCollapsed = !railCollapsed;
      try {
        localStorage.setItem('ao-rail-collapsed', railCollapsed ? '1' : '0');
      } catch {
        // best-effort persistence only
      }
      renderRail();
      railEl.querySelector<HTMLButtonElement>('.rail-fold')?.focus();
    });
    head.appendChild(foldBtn);
    railEl.appendChild(head);

    const allEntry = document.createElement('div');
    allEntry.className = `rail-entry tap${selectedAccount === null ? ' active' : ''}`;
    allEntry.tabIndex = 0;
    allEntry.setAttribute('role', 'button');
    allEntry.setAttribute('aria-pressed', String(selectedAccount === null));
    allEntry.title = 'All accounts';
    allEntry.setAttribute('aria-label', 'All accounts');
    allEntry.innerHTML = `
      <div class="rail-entry-top">
        <span class="avatar">${icon('layers', 22)}</span>
        <div class="rail-entry-text">
          <div class="rail-entry-name">All accounts</div>
          <div class="rail-entry-stats">${sessions.length} session${sessions.length === 1 ? '' : 's'}</div>
        </div>
      </div>
    `;
    const openAll = () => {
      selectedAccount = null;
      selectedFilePaths.clear();
      foldIfFloating();
      renderRail();
      renderLedger();
    };
    allEntry.addEventListener('click', openAll);
    allEntry.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openAll();
      }
    });
    railEl.appendChild(allEntry);

    const label = document.createElement('div');
    label.className = 'rail-section-label';
    label.textContent = 'Accounts';
    railEl.appendChild(label);

    for (const acct of accounts) {
      railEl.appendChild(buildRailEntry(acct));
    }

    const addRow = document.createElement('button');
    addRow.className = 'rail-add tap';
    addRow.style.background = 'transparent';
    addRow.style.font = 'inherit';
    addRow.innerHTML = `${icon('plus', 20)}<span>Add account</span>`;
    addRow.title = 'Add account';
    addRow.setAttribute('aria-label', 'Add account');
    addRow.addEventListener('click', () => openAddAccountPanel());
    railEl.appendChild(addRow);
  }

  function loadSortOrder(): SortOrder {
    try {
      const saved = localStorage.getItem('ao-sort-order');
      if (saved === 'recent' || saved === 'oldest' || saved === 'title' || saved === 'account') return saved;
    } catch {
      // localStorage can throw in locked-down contexts — recent stays the default.
    }
    return 'recent';
  }

  function sortSessions(list: SessionSummary[], order: SortOrder): SessionSummary[] {
    const sorted = [...list];
    switch (order) {
      case 'oldest':
        sorted.sort((a, b) => a.mtimeMs - b.mtimeMs);
        break;
      case 'title':
        sorted.sort((a, b) => (a.title ?? a.preview).localeCompare(b.title ?? b.preview, undefined, { sensitivity: 'base' }));
        break;
      case 'account':
        sorted.sort((a, b) => a.accountName.localeCompare(b.accountName) || b.mtimeMs - a.mtimeMs);
        break;
      case 'recent':
      default:
        sorted.sort((a, b) => b.mtimeMs - a.mtimeMs);
        break;
    }
    return sorted;
  }

  function matchesSearch(session: SessionSummary): boolean {
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    return (session.title ?? '').toLowerCase().includes(q)
      || (session.preview ?? '').toLowerCase().includes(q)
      || session.cwd.toLowerCase().includes(q)
      || session.accountName.toLowerCase().includes(q);
  }

  function buildSessionRow(session: SessionSummary): HTMLElement {
    const row = document.createElement('div');
    row.className = `session-row${pinnedSessions[session.sessionId] ? ' pinned' : ''}`;

    const selectCheckbox = document.createElement('input');
    selectCheckbox.type = 'checkbox';
    selectCheckbox.className = 'session-select';
    selectCheckbox.checked = selectedFilePaths.has(session.filePath);
    selectCheckbox.addEventListener('change', () => {
      if (selectCheckbox.checked) selectedFilePaths.add(session.filePath);
      else selectedFilePaths.delete(session.filePath);
      renderBulkToolbar();
      updateSelectAllState();
    });
    row.appendChild(selectCheckbox);

    const avatar = document.createElement('span');
    avatar.className = 'avatar';
    avatar.innerHTML = icon('terminal', 22);
    row.appendChild(avatar);

    const main = document.createElement('div');
    main.className = 'session-main';
    const titleLine = document.createElement('div');
    titleLine.className = 'session-title-line';
    if (pinnedSessions[session.sessionId]) {
      const pinMark = document.createElement('span');
      pinMark.className = 'pin-mark';
      pinMark.title = 'Pinned';
      pinMark.innerHTML = icon('star', 16);
      titleLine.appendChild(pinMark);
    }
    const titleEl = document.createElement('div');
    const titleText = session.title ?? session.preview;
    titleEl.className = `session-title${titleText ? '' : ' untitled'}`;
    titleEl.textContent = titleText || 'Untitled session';
    titleEl.title = titleEl.textContent;
    titleLine.appendChild(titleEl);
    main.appendChild(titleLine);
    if (session.title && session.preview) {
      const snippet = document.createElement('div');
      snippet.className = 'session-snippet';
      snippet.textContent = session.preview;
      main.appendChild(snippet);
    }

    const meta = document.createElement('div');
    meta.className = 'session-meta';
    const acctSpan = document.createElement('span');
    acctSpan.className = 'acct-pill';
    acctSpan.textContent = session.accountName;
    const cwdSpan = document.createElement('span');
    cwdSpan.className = 'cwd';
    cwdSpan.textContent = session.cwd;
    cwdSpan.title = session.cwd;
    const timestampEl = document.createElement('span');
    timestampEl.className = 'session-timestamp';
    timestampEl.textContent = relativeTime(session.mtimeMs);
    timestampEl.title = new Date(session.mtimeMs).toLocaleString();
    const sep = () => {
      const dot = document.createElement('span');
      dot.className = 'sep';
      dot.textContent = '·';
      return dot;
    };
    meta.appendChild(acctSpan);
    meta.appendChild(timestampEl);
    meta.appendChild(sep());
    meta.appendChild(cwdSpan);
    main.appendChild(meta);

    const actions = document.createElement('div');
    actions.className = 'session-actions';
    const pinButton = document.createElement('button');
    pinButton.className = `btn btn-icon pin-btn on-hover${pinnedSessions[session.sessionId] ? ' pinned' : ''}`;
    pinButton.innerHTML = icon(pinnedSessions[session.sessionId] ? 'star' : 'star-outline', 22);
    pinButton.title = pinnedSessions[session.sessionId] ? 'Unpin' : 'Pin';
    pinButton.setAttribute('aria-label', pinButton.title);
    pinButton.addEventListener('click', () => {
      void (async () => {
        const previousPinned = pinnedSessions;
        const nextPinned = !pinnedSessions[session.sessionId];
        pinnedSessions = { ...pinnedSessions, [session.sessionId]: nextPinned };
        try {
          await window.tinyAgent.setSessionPinned(session.sessionId, nextPinned);
          renderLedger();
        } catch (err) {
          // Roll back the optimistic pin so the star doesn't advertise a change
          // that never persisted, then re-render and report the failure.
          pinnedSessions = previousPinned;
          renderLedger();
          setBanner(bannerEl, errorText(err, 'Failed to update pin.'), true);
        }
      })();
    });
    actions.appendChild(pinButton);
    const select = document.createElement('select');
    select.title = 'Account to resume this session as';
    for (const acct of accounts) {
      // Mirrors resumeSession's own acceptance condition (accounts.ts) — an
      // api_env account has no interactive session to resume into, so never
      // offer it as a target here rather than let it round-trip to a banner.
      if (acct.mode !== 'config_dir' || !acct.config_dir_path) continue;
      const option = document.createElement('option');
      option.value = acct.name;
      option.textContent = acct.name;
      if (acct.name === session.accountName) option.selected = true;
      select.appendChild(option);
    }
    const resumeButton = document.createElement('button');
    resumeButton.className = 'btn btn-primary';
    resumeButton.innerHTML = `${icon('play', 20)}<span>Resume</span>`;
    resumeButton.addEventListener('click', () => {
      void (async () => {
        const targetAccount = select.value;
        resumeButton.disabled = true;
        setBanner(bannerEl, `Resuming under "${targetAccount}"…`);
        try {
          const result = await window.tinyAgent.resumeSession({
            filePath: session.filePath,
            sourceAccount: session.accountName,
            targetAccount,
            sessionId: session.sessionId,
            cwd: session.cwd,
          });
          setBanner(bannerEl, result.message ?? (result.ok ? `Resumed under "${targetAccount}".` : 'Failed to resume.'), !result.ok);
          if (result.ok) void refreshSessions();
        } catch (err) {
          setBanner(bannerEl, errorText(err, 'Failed to resume.'), true);
        } finally {
          resumeButton.disabled = false;
        }
      })();
    });
    const deleteButton = document.createElement('button');
    deleteButton.className = 'btn btn-danger btn-icon on-hover';
    deleteButton.innerHTML = icon('trash', 22);
    deleteButton.title = 'Delete this session';
    deleteButton.setAttribute('aria-label', 'Delete this session');
    deleteButton.addEventListener('click', () => {
      void (async () => {
        const proceed = await showModal({
          title: 'Delete this session?',
          body: `This cannot be undone.\n\n"${session.title ?? (session.preview || 'Untitled session')}"`,
          confirmLabel: 'Delete',
          danger: true,
        });
        if (!proceed) return;
        deleteButton.disabled = true;
        setBanner(bannerEl, 'Deleting session…');
        try {
          const result = await window.tinyAgent.deleteSession({ filePath: session.filePath, accountName: session.accountName });
          setBanner(bannerEl, result.message ?? (result.ok ? 'Session deleted.' : 'Failed to delete session.'), !result.ok);
          if (result.ok) void refreshSessions();
        } catch (err) {
          setBanner(bannerEl, errorText(err, 'Failed to delete session.'), true);
        } finally {
          deleteButton.disabled = false;
        }
      })();
    });
    // "Resume as" only matters when there's more than one account to pick
    // from; with one, the picker would just repeat the account pill.
    const resumeAs = document.createElement('label');
    resumeAs.className = 'resume-as on-hover';
    resumeAs.textContent = 'as';
    resumeAs.appendChild(select);
    if (select.options.length <= 1) resumeAs.style.display = 'none';
    actions.appendChild(resumeAs);
    actions.appendChild(resumeButton);
    actions.appendChild(deleteButton);

    row.appendChild(main);
    row.appendChild(actions);
    return row;
  }

  function renderBulkToolbar(): void {
    if (selectedFilePaths.size === 0) {
      bulkToolbarEl.classList.remove('visible');
      bulkToolbarEl.innerHTML = '';
      return;
    }
    bulkToolbarEl.classList.add('visible');
    bulkToolbarEl.innerHTML = `
      <span class="bulk-toolbar-count"></span>
      <select id="bulk-move-target"></select>
      <button class="btn btn-primary btn-sm" id="bulk-move"><span>Move</span></button>
      <button class="btn btn-danger btn-sm" id="bulk-delete">${icon('trash', 18)}<span>Delete</span></button>
      <button class="btn btn-icon" id="bulk-clear" title="Clear selection" aria-label="Clear selection">${icon('x', 22)}</button>
    `;
    bulkToolbarEl.querySelector<HTMLElement>('.bulk-toolbar-count')!.textContent =
      `${selectedFilePaths.size} selected`;

    const moveTargetSelect = bulkToolbarEl.querySelector<HTMLSelectElement>('#bulk-move-target')!;
    for (const acct of accounts) {
      if (acct.mode !== 'config_dir' || !acct.config_dir_path) continue;
      const option = document.createElement('option');
      option.value = acct.name;
      option.textContent = acct.name;
      moveTargetSelect.appendChild(option);
    }

    bulkToolbarEl.querySelector<HTMLButtonElement>('#bulk-clear')!.addEventListener('click', () => {
      selectedFilePaths.clear();
      renderLedger();
    });
    bulkToolbarEl.querySelector<HTMLButtonElement>('#bulk-delete')!.addEventListener('click', () => {
      void handleBulkDelete();
    });
    bulkToolbarEl.querySelector<HTMLButtonElement>('#bulk-move')!.addEventListener('click', () => {
      void handleBulkMove(moveTargetSelect.value);
    });
  }

  function updateSelectAllState(): void {
    const filteredCount = sessions.filter((session) =>
      (selectedAccount === null || session.accountName === selectedAccount)
      && matchesSearch(session)
      && (!showPinnedOnly || pinnedSessions[session.sessionId])).length;
    const selectedInView = sessions.filter((session) =>
      selectedFilePaths.has(session.filePath)
      && (selectedAccount === null || session.accountName === selectedAccount)
      && matchesSearch(session)
      && (!showPinnedOnly || pinnedSessions[session.sessionId])).length;
    selectAllCheckbox.checked = filteredCount > 0 && selectedInView === filteredCount;
    selectAllCheckbox.indeterminate = selectedInView > 0 && selectedInView < filteredCount;
  }

  async function handleBulkDelete(): Promise<void> {
    const count = selectedFilePaths.size;
    if (count === 0) return;
    const proceed = await showModal({
      title: `Delete ${count} session${count === 1 ? '' : 's'}?`,
      body: 'This cannot be undone.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!proceed) return;

    const targets = sessions
      .filter((s) => selectedFilePaths.has(s.filePath))
      .map((s) => ({ filePath: s.filePath, accountName: s.accountName }));
    setBanner(bannerEl, `Deleting ${targets.length} session${targets.length === 1 ? '' : 's'}…`);
    try {
      const result = await window.tinyAgent.deleteSessions(targets);
      setBanner(bannerEl, result.message, !result.ok);
      selectedFilePaths.clear();
      void refreshSessions();
    } catch (err) {
      setBanner(bannerEl, errorText(err, 'Failed to delete sessions.'), true);
    }
  }

  async function handleBulkMove(targetAccountName: string): Promise<void> {
    const count = selectedFilePaths.size;
    if (count === 0 || !targetAccountName) return;

    const targets = sessions
      .filter((s) => selectedFilePaths.has(s.filePath))
      .map((s) => ({ filePath: s.filePath, sourceAccountName: s.accountName }));
    setBanner(bannerEl, `Moving ${targets.length} session${targets.length === 1 ? '' : 's'} to "${targetAccountName}"…`);
    try {
      const result = await window.tinyAgent.moveSessions(targets, targetAccountName);
      setBanner(bannerEl, result.message, !result.ok);
      selectedFilePaths.clear();
      void refreshSessions();
    } catch (err) {
      setBanner(bannerEl, errorText(err, 'Failed to move sessions.'), true);
    }
  }

  // Group labels for "By day": Today, Yesterday, a weekday this week, else the date.
  function dayLabel(mtimeMs: number): string {
    const d = new Date(mtimeMs);
    const today = new Date();
    const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const days = Math.round((startOf(today) - startOf(d)) / 86400000);
    if (days <= 0) return 'Today';
    if (days === 1) return 'Yesterday';
    if (days < 7) return d.toLocaleDateString(undefined, { weekday: 'long' });
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
  }

  function folderName(cwd: string): string {
    const parts = cwd.split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 1] ?? cwd;
  }

  /** Splits the (already sorted) list into labelled groups, newest group first. */
  function groupSessions(list: SessionSummary[], by: 'folder' | 'day'): { label: string; title: string; items: SessionSummary[] }[] {
    const groups = new Map<string, { label: string; title: string; items: SessionSummary[]; newest: number }>();
    for (const session of list) {
      const key = by === 'folder' ? session.cwd.toLowerCase() : dayLabel(session.mtimeMs);
      let group = groups.get(key);
      if (!group) {
        group = {
          label: by === 'folder' ? folderName(session.cwd) : key,
          title: by === 'folder' ? session.cwd : key,
          items: [],
          newest: 0,
        };
        groups.set(key, group);
      }
      group.items.push(session);
      group.newest = Math.max(group.newest, session.mtimeMs);
    }
    return [...groups.values()].sort((a, b) => b.newest - a.newest);
  }

  function groupLabel(text: string, title: string): HTMLElement {
    const label = document.createElement('div');
    label.className = 'group-label';
    label.textContent = text;
    label.title = title;
    return label;
  }

  function renderLedger(): void {
    // Mini mode shows only pinned sessions, from every account.
    const mini = isMini();
    const filtered = sessions
      .filter((session) => mini
        ? Boolean(pinnedSessions[session.sessionId])
        : (selectedAccount === null || session.accountName === selectedAccount)
          && matchesSearch(session)
          && (!showPinnedOnly || pinnedSessions[session.sessionId]));
    // Pinned sessions always float to the top, as their own sorted group,
    // followed by the rest sorted the same way — not one flat sort, so
    // pinning is never overridden by whatever sort order is active.
    const pinned = sortSessions(filtered.filter((s) => pinnedSessions[s.sessionId]), sortOrder);
    const unpinned = sortSessions(filtered.filter((s) => !pinnedSessions[s.sessionId]), sortOrder);
    const sorted = [...pinned, ...unpinned];

    headingEl.textContent = selectedAccount === null ? 'All sessions' : selectedAccount;
    renderBulkToolbar();
    updateSelectAllState();

    listEl.textContent = '';
    if (sorted.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      const emptyTitle = document.createElement('div');
      emptyTitle.className = 'empty-state-title';
      const emptyHint = document.createElement('div');
      emptyHint.className = 'hint';
      if (mini) {
        emptyTitle.textContent = 'Nothing pinned yet';
        emptyHint.textContent = 'Pin sessions with the star in the full window, and they show up here.';
      } else if (sessions.length === 0) {
        emptyTitle.textContent = 'No sessions yet';
        emptyHint.textContent = 'Start one from an account on the left, and it will show up here.';
      } else {
        emptyTitle.textContent = 'Nothing matches';
        emptyHint.textContent = 'Try another search, or turn off the pinned-only filter.';
      }
      empty.appendChild(emptyTitle);
      empty.appendChild(emptyHint);
      listEl.appendChild(empty);
      return;
    }

    const animate = !hasAnimatedIn;
    hasAnimatedIn = true;
    listEl.classList.toggle('animate-in', animate);
    let index = 0;
    const addRow = (session: SessionSummary) => {
      const row = buildSessionRow(session);
      if (animate) row.style.setProperty('--i', String(Math.min(index, 12)));
      index += 1;
      listEl.appendChild(row);
    };
    const groupBy = mini ? 'none' : currentGroupBy();
    if (groupBy === 'none') {
      sorted.forEach(addRow);
    } else {
      // Pinned stay together on top; the rest are grouped.
      if (pinned.length > 0) {
        listEl.appendChild(groupLabel('Pinned', 'Pinned sessions'));
        pinned.forEach(addRow);
      }
      for (const group of groupSessions(unpinned, groupBy)) {
        listEl.appendChild(groupLabel(group.label, group.title));
        group.items.forEach(addRow);
      }
    }
    if (animate) window.setTimeout(() => listEl.classList.remove('animate-in'), 900);
  }

  async function startNewSessionFor(name: string): Promise<void> {
    if (!workingDirectoryByAccount[name]) {
      setBanner(bannerEl, `Set a working directory for "${name}" first.`, true);
      openAccountSettingsPanel(name);
      return;
    }
    setBanner(bannerEl, `Starting a new session under "${name}"…`);
    try {
      const result = await window.tinyAgent.startNewSession(name);
      setBanner(bannerEl, result.message ?? (result.ok ? `Started under "${name}".` : 'Failed to start session.'), !result.ok);
    } catch (err) {
      setBanner(bannerEl, errorText(err, 'Failed to start session.'), true);
    }
  }

  function openAccountSettingsPanel(name: string): void {
    const acct = accounts.find((a) => a.name === name);
    if (!acct) return;

    showPanel({
      title: name,
      render(body, close) {
        body.innerHTML = `
          <div class="panel-section">
            <div class="panel-section-title">Overview</div>
            <div class="hint">Mode: <strong id="panel-mode"></strong></div>
            ${acct.email ? '<div class="hint">Email: <strong id="panel-email"></strong></div>' : ''}
            ${acct.config_dir_path ? '<div class="hint">Config directory: <strong id="panel-config-dir" style="font-family: var(--font-mono); font-size: 11px;"></strong></div>' : ''}
            <div class="hint">Sessions: <strong id="panel-session-count"></strong></div>
            <div class="hint">First session: <strong id="panel-first-active"></strong></div>
            <div class="hint">Last active: <strong id="panel-last-active"></strong></div>
            <div class="hint" id="panel-most-active-wrap" style="display:none;">Most active in: <strong id="panel-most-active" style="font-family: var(--font-mono); font-size: 11px;"></strong></div>
          </div>
          <div class="panel-section">
            <div class="panel-section-title">Working directory</div>
            <p class="hint">Where "Start new session" launches a terminal for this account.</p>
            <div class="field">
              <input type="text" id="panel-working-dir" readonly placeholder="Not set" />
            </div>
            <button class="btn btn-ghost btn-sm" id="panel-working-dir-change">Change…</button>
          </div>
          <div class="panel-section">
            <div class="panel-section-title">Session start</div>
            <div class="field-row" style="align-items:center;">
              <label class="toggle danger" title="Launch new/resumed terminal sessions for this account with --dangerously-skip-permissions.">
                <input type="checkbox" id="panel-skip-permissions" ${skipPermissionsByAccount[name] ? 'checked' : ''} />
                <span class="track"></span><span class="knob"></span>
              </label>
              <span class="hint">Skip permissions (--dangerously-skip-permissions)</span>
            </div>
            <button class="btn btn-primary btn-sm" id="panel-start-session">${icon('play', 18)}<span>Start new session</span></button>
          </div>
          <div class="panel-section">
            <div class="panel-section-title">Danger zone</div>
            <button class="btn btn-danger btn-sm" id="panel-remove-account">${icon('trash', 18)}<span>Remove account</span></button>
          </div>
          <div class="banner" id="panel-banner"></div>
        `;

        body.querySelector<HTMLElement>('#panel-mode')!.textContent = modeLabel(acct.mode);
        if (acct.email) {
          body.querySelector<HTMLElement>('#panel-email')!.textContent = acct.email;
        }
        if (acct.config_dir_path) {
          const configDirEl = body.querySelector<HTMLElement>('#panel-config-dir')!;
          configDirEl.textContent = acct.config_dir_path;
          configDirEl.title = acct.config_dir_path;
        }
        const panelSessionCount = sessionCountFor(name);
        body.querySelector<HTMLElement>('#panel-session-count')!.textContent =
          `${panelSessionCount} session${panelSessionCount === 1 ? '' : 's'}`;
        const panelFirstActive = firstActiveFor(name);
        body.querySelector<HTMLElement>('#panel-first-active')!.textContent =
          panelFirstActive === null ? 'Never' : relativeTime(panelFirstActive);
        const panelLastActive = lastActiveFor(name);
        body.querySelector<HTMLElement>('#panel-last-active')!.textContent =
          panelLastActive === null ? 'Never' : relativeTime(panelLastActive);
        const panelMostActive = mostActiveProjectFor(name);
        if (panelMostActive) {
          const wrap = body.querySelector<HTMLElement>('#panel-most-active-wrap')!;
          wrap.style.display = '';
          const el = body.querySelector<HTMLElement>('#panel-most-active')!;
          el.textContent = `${panelMostActive.cwd} (${panelMostActive.count} session${panelMostActive.count === 1 ? '' : 's'})`;
          el.title = panelMostActive.cwd;
        }

        const panelBanner = body.querySelector<HTMLElement>('#panel-banner')!;
        const wdInput = body.querySelector<HTMLInputElement>('#panel-working-dir')!;
        wdInput.value = workingDirectoryByAccount[name] ?? '';

        body.querySelector<HTMLButtonElement>('#panel-working-dir-change')!.addEventListener('click', () => {
          void (async () => {
            try {
              const picked = await window.tinyAgent.pickWorkingDirectory();
              if (!picked) return;
              await window.tinyAgent.setAccountWorkingDirectory(name, picked);
              workingDirectoryByAccount = { ...workingDirectoryByAccount, [name]: picked };
              wdInput.value = picked;
              setBanner(panelBanner, 'Working directory updated.');
            } catch (err) {
              setBanner(panelBanner, errorText(err, 'Failed to update working directory.'), true);
            }
          })();
        });

        const skipCheckbox = body.querySelector<HTMLInputElement>('#panel-skip-permissions')!;
        skipCheckbox.addEventListener('change', () => {
          void (async () => {
            const enabling = skipCheckbox.checked;
            if (enabling) {
              const proceed = await showModal({
                title: 'Enable --dangerously-skip-permissions?',
                body: `Every new or resumed terminal session under "${name}" will run with ALL permission prompts disabled — file edits, bash commands, and every other tool use execute immediately, with no chance to review or decline.\n\nOnly enable this for an account you trust completely and use in a sandboxed or low-stakes environment.`,
                confirmLabel: 'Enable',
                danger: true,
              });
              if (!proceed) {
                skipCheckbox.checked = false;
                return;
              }
            }
            skipCheckbox.disabled = true;
            try {
              await window.tinyAgent.setDangerousSkipPermissions(name, enabling);
              skipPermissionsByAccount = { ...skipPermissionsByAccount, [name]: enabling };
              setBanner(panelBanner, enabling ? `"${name}" will now launch with --dangerously-skip-permissions.` : `"${name}" will launch normally again.`);
            } catch (err) {
              // Roll the checkbox back to the last known-persisted value so it
              // reflects what will actually happen on the next session launch.
              skipCheckbox.checked = !!skipPermissionsByAccount[name];
              setBanner(panelBanner, errorText(err, 'Failed to update skip-permissions setting.'), true);
            } finally {
              skipCheckbox.disabled = false;
            }
          })();
        });

        body.querySelector<HTMLButtonElement>('#panel-start-session')!.addEventListener('click', () => {
          void startNewSessionFor(name);
        });

        body.querySelector<HTMLButtonElement>('#panel-remove-account')!.addEventListener('click', () => {
          void (async () => {
            const keyLine = acct.mode === 'api_env' ? '\n\nThe stored API key for this account will also be deleted.' : '';
            const proceed = await showModal({
              title: `Remove "${name}"?`,
              body: `This unregisters it here — it'll disappear from the account rail and its sessions. Its local login and session history are NOT deleted, so adding it back later under the same name picks up right where it left off.${keyLine}`,
              confirmLabel: 'Remove',
              danger: true,
            });
            if (!proceed) return;
            setBanner(panelBanner, `Removing "${name}"…`);
            try {
              const result = await window.tinyAgent.removeAccount(name);
              if (result.ok) {
                setBanner(bannerEl, result.message ?? `Removed "${name}".`);
                close();
              } else {
                setBanner(panelBanner, result.message ?? 'Failed to remove account.', true);
              }
            } catch (err) {
              setBanner(panelBanner, errorText(err, 'Failed to remove account.'), true);
            }
          })();
        });
      },
    });
  }

  function openAddAccountPanel(): void {
    showPanel({
      title: 'Add an account',
      render(body, close) {
        body.innerHTML = `
          <p class="hint">Add via a raw Anthropic API key, or launch an interactive login for a Pro/Max subscription.</p>
          <div class="field">
            <label class="field-label" for="acct-name">Account name</label>
            <input type="text" id="acct-name" placeholder="e.g. primary" />
          </div>
          <div class="field">
            <label class="field-label" for="acct-key">Anthropic API key</label>
            <input type="password" id="acct-key" placeholder="Leave blank to use OAuth login instead" />
          </div>
          <button class="btn btn-primary" id="acct-submit-key">Add via API key</button>
          <button class="btn btn-ghost" id="acct-oauth">${icon('key', 18)}<span>Launch OAuth login (Pro/Max)</span></button>
          <div class="banner" id="acct-banner"></div>
        `;
        const nameInput = body.querySelector<HTMLInputElement>('#acct-name')!;
        const keyInput = body.querySelector<HTMLInputElement>('#acct-key')!;
        const banner = body.querySelector<HTMLElement>('#acct-banner')!;

        body.querySelector<HTMLButtonElement>('#acct-submit-key')!.addEventListener('click', () => {
          void (async () => {
            const name = nameInput.value.trim();
            const key = keyInput.value;
            if (!NAME_PATTERN.test(name)) {
              setBanner(banner, 'Account name must start with a letter/number and contain only letters, numbers, dots, dashes, underscores (max 64 chars).', true);
              return;
            }
            if (!key) {
              setBanner(banner, 'Enter an API key, or use "Launch OAuth login" instead.', true);
              return;
            }
            setBanner(banner, 'Submitting…');
            try {
              const result = await window.tinyAgent.submitApiKey(name, key);
              keyInput.value = '';
              setBanner(banner, result.message ?? (result.ok ? 'Account added.' : 'Failed to add account.'), !result.ok);
              if (result.ok) close();
            } catch (err) {
              setBanner(banner, errorText(err, 'Failed to add account.'), true);
            }
          })();
        });

        body.querySelector<HTMLButtonElement>('#acct-oauth')!.addEventListener('click', () => {
          void (async () => {
            const name = nameInput.value.trim();
            if (!NAME_PATTERN.test(name)) {
              setBanner(banner, 'Account name must start with a letter/number and contain only letters, numbers, dots, dashes, underscores (max 64 chars).', true);
              return;
            }
            const proceed = await showModal({
              title: 'Launch OAuth login?',
              body: 'A terminal window will open. Complete Anthropic\'s login in your browser, then type /exit in the terminal.\n\nThis step cannot be automated — the app will detect completion automatically once you finish.',
              confirmLabel: 'Launch',
            });
            if (!proceed) return;
            setBanner(banner, 'Waiting for login to complete in the opened terminal…');
            try {
              const result = await window.tinyAgent.launchOAuthLogin(name);
              if (!result.ok) setBanner(banner, result.message ?? 'Failed to launch login.', true);
              else close();
            } catch (err) {
              setBanner(banner, errorText(err, 'Failed to launch login.'), true);
            }
          })();
        });
      },
    });
  }

  async function refreshSessions(): Promise<void> {
    sessions = await window.tinyAgent.getSessions();
    // Defensive reconciliation: a selection built up before a resume/delete
    // (single or bulk) may reference sessions that no longer exist post-fetch.
    const stillPresent = new Set(sessions.map((s) => s.filePath));
    selectedFilePaths = new Set([...selectedFilePaths].filter((fp) => stillPresent.has(fp)));
    renderRail();
    renderLedger();
  }

  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value.trim();
    renderLedger();
  });

  pinnedFilterButton.addEventListener('click', () => {
    showPinnedOnly = !showPinnedOnly;
    pinnedFilterButton.classList.toggle('active', showPinnedOnly);
    renderLedger();
  });

  sortSelect.addEventListener('change', () => {
    sortOrder = sortSelect.value as SortOrder;
    try {
      localStorage.setItem('ao-sort-order', sortOrder);
    } catch {
      // best-effort persistence only
    }
    renderLedger();
  });

  selectAllCheckbox.addEventListener('change', () => {
    const filteredSessions = sessions.filter((session) =>
      (selectedAccount === null || session.accountName === selectedAccount)
      && matchesSearch(session)
      && (!showPinnedOnly || pinnedSessions[session.sessionId]));
    if (selectAllCheckbox.checked) {
      for (const session of filteredSessions) selectedFilePaths.add(session.filePath);
    } else {
      for (const session of filteredSessions) selectedFilePaths.delete(session.filePath);
    }
    renderLedger();
  });

  refreshButton.addEventListener('click', () => {
    selectedFilePaths.clear();
    void refreshSessions();
  });

  let scrollSettleTimer: number | undefined;
  listEl.addEventListener('scroll', () => {
    listEl.classList.add('is-scrolling');
    window.clearTimeout(scrollSettleTimer);
    scrollSettleTimer = window.setTimeout(() => listEl.classList.remove('is-scrolling'), 150);
  }, { passive: true });

  window.tinyAgent.onAccountsChanged((updated) => {
    accounts = updated;
    if (selectedAccount && !accounts.some((a) => a.name === selectedAccount)) selectedAccount = null;
    renderRail();
    renderLedger();
  });

  // Belt-and-suspenders re-sync, independent of the main-process push above:
  // OAuth login finishes in a detached terminal, so the natural moment to
  // notice a newly-added account is when the user alt-tabs back into this
  // window after completing it there.
  window.addEventListener('focus', () => {
    void (async () => {
      try {
        // Fetch accounts AND sessions together so both self-heal on focus. The
        // common flow is Start/Resume -> work in the external terminal (which
        // rewrites session .jsonl files on disk) -> alt-tab back here; sessions
        // are in fact the data most likely to have changed while unfocused.
        // Render once at the end rather than once per fetch.
        const [loadedAccounts, loadedSessions] = await Promise.all([
          window.tinyAgent.getAccounts(),
          window.tinyAgent.getSessions(),
        ]);
        accounts = loadedAccounts;
        sessions = loadedSessions;
        if (selectedAccount && !accounts.some((a) => a.name === selectedAccount)) selectedAccount = null;
        // Mirror refreshSessions()'s reconciliation: drop any selected paths
        // that no longer exist after the refetch.
        const stillPresent = new Set(sessions.map((s) => s.filePath));
        selectedFilePaths = new Set([...selectedFilePaths].filter((fp) => stillPresent.has(fp)));
        renderRail();
        renderLedger();
      } catch {
        // Best-effort background re-sync. The push-based 'accounts:changed'
        // event and the manual Refresh button remain as fallbacks, so a
        // transient focus-time fetch failure is swallowed rather than surfaced
        // as an alarming banner the user never asked for.
      }
    })();
  });

  window.setInterval(() => renderRail(), 30000);

  function renderLoadError(err: unknown): void {
    // Reuse the same dashed .empty-state block as the "no sessions" state for
    // visual consistency, but add a Retry action so a failed initial load is
    // recoverable in-place instead of a dead end that needs an app restart.
    railEl.textContent = '';
    const railError = document.createElement('div');
    railError.className = 'empty-state';
    railError.textContent = 'Could not load accounts.';
    railEl.appendChild(railError);

    listEl.textContent = '';
    const listError = document.createElement('div');
    listError.className = 'empty-state';
    const message = document.createElement('div');
    message.textContent = errorText(err, 'Something went wrong while loading.');
    const retry = document.createElement('button');
    retry.className = 'btn btn-ghost btn-sm';
    retry.style.marginTop = '14px';
    retry.innerHTML = `${icon('refresh', 18)}<span>Retry</span>`;
    retry.addEventListener('click', () => { void loadInitialData(); });
    listError.appendChild(message);
    listError.appendChild(retry);
    listEl.appendChild(listError);
  }

  async function loadInitialData(): Promise<void> {
    // Render the loading placeholders here (rather than once at mount) so the
    // Retry path re-enters the same loading -> loaded/error lifecycle.
    renderSkeletonRows(railEl, 2, 'rail-entry');
    renderSkeletonRows(listEl, 3, 'session-row');
    try {
      const [config, loadedAccounts, loadedSessions] = await Promise.all([
        window.tinyAgent.getConfig(),
        window.tinyAgent.getAccounts(),
        window.tinyAgent.getSessions(),
      ]);
      workingDirectoryByAccount = config.workingDirectoryByAccount;
      skipPermissionsByAccount = config.dangerouslySkipPermissions;
      pinnedSessions = config.pinnedSessions;
      accounts = loadedAccounts;
      sessions = loadedSessions;
      renderRail();
      renderLedger();
    } catch (err) {
      renderLoadError(err);
    }
  }

  // Settings changed how the list looks (grouping, mini mode): draw it again.
  window.addEventListener('ta-layout-changed', () => renderLedger());
  // A restored backup changed pins, folders and layout: load everything again.
  window.addEventListener('ta-data-changed', () => {
    railCollapsed = loadRailCollapsed();
    void loadInitialData();
  });

  void loadInitialData();
}
