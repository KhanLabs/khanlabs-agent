/**
 * Shared in-app modal + slide-over panel, replacing every native OS
 * confirm() dialog in the app (unstyled, breaks out of the design entirely)
 * with something themed and consistent. Both fully tear down their DOM on
 * close rather than being hidden/reused — simpler lifecycle, no risk of a
 * stale listener firing on a dialog nobody can see.
 */

interface ModalOptions {
  title: string;
  body: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Styles the confirm button as destructive and defaults focus to Cancel instead. */
  danger?: boolean;
}

function showModal(options: ModalOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const root = document.getElementById('modal-root')!;
    const scrim = document.createElement('div');
    scrim.className = 'modal-scrim';
    const card = document.createElement('div');
    card.className = 'modal-card';

    const titleEl = document.createElement('h3');
    titleEl.className = 'modal-title';
    titleEl.textContent = options.title;

    const bodyEl = document.createElement('p');
    bodyEl.className = 'modal-body';
    bodyEl.textContent = options.body;

    const actions = document.createElement('div');
    actions.className = 'modal-actions';
    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'btn btn-ghost';
    cancelBtn.textContent = options.cancelLabel ?? 'Cancel';
    const confirmBtn = document.createElement('button');
    confirmBtn.className = `btn ${options.danger ? 'btn-danger' : 'btn-primary'}`;
    confirmBtn.textContent = options.confirmLabel ?? 'Confirm';
    actions.appendChild(cancelBtn);
    actions.appendChild(confirmBtn);

    card.appendChild(titleEl);
    card.appendChild(bodyEl);
    card.appendChild(actions);
    scrim.appendChild(card);
    root.appendChild(scrim);

    function cleanup(result: boolean): void {
      document.removeEventListener('keydown', onKeydown);
      scrim.remove();
      resolve(result);
    }
    function onKeydown(event: KeyboardEvent): void {
      if (event.key === 'Escape') cleanup(false);
    }
    scrim.addEventListener('mousedown', (event) => {
      if (event.target === scrim) cleanup(false);
    });
    cancelBtn.addEventListener('click', () => cleanup(false));
    confirmBtn.addEventListener('click', () => cleanup(true));
    document.addEventListener('keydown', onKeydown);

    requestAnimationFrame(() => {
      scrim.classList.add('open');
      (options.danger ? cancelBtn : confirmBtn).focus();
    });
  });
}

interface PanelOptions {
  title: string;
  /** Builds the panel's content into `body`; call `close()` when done (e.g. after a form submits). */
  render: (body: HTMLElement, close: () => void) => void;
}

interface PanelHandle {
  close: () => void;
}

function showPanel(options: PanelOptions): PanelHandle {
  const root = document.getElementById('panel-root')!;
  const scrim = document.createElement('div');
  scrim.className = 'panel-scrim';
  const panel = document.createElement('div');
  panel.className = 'panel';

  const header = document.createElement('div');
  header.className = 'panel-header';
  const titleEl = document.createElement('h3');
  titleEl.textContent = options.title;
  const closeBtn = document.createElement('button');
  closeBtn.className = 'btn btn-icon panel-close';
  closeBtn.innerHTML = icon('x', 22);
  closeBtn.title = 'Close';
  closeBtn.setAttribute('aria-label', 'Close');
  header.appendChild(titleEl);
  header.appendChild(closeBtn);

  const body = document.createElement('div');
  body.className = 'panel-body';

  panel.appendChild(header);
  panel.appendChild(body);
  scrim.appendChild(panel);
  root.appendChild(scrim);

  function close(): void {
    document.removeEventListener('keydown', onKeydown);
    scrim.remove();
  }
  function onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') close();
  }
  scrim.addEventListener('mousedown', (event) => {
    if (event.target === scrim) close();
  });
  closeBtn.addEventListener('click', close);
  document.addEventListener('keydown', onKeydown);

  options.render(body, close);

  requestAnimationFrame(() => scrim.classList.add('open'));

  return { close };
}
