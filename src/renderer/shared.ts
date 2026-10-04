/**
 * Small helpers shared by the ledger view — previously duplicated
 * independently in the old accounts.ts/sessions.ts tab files.
 */

function setBanner(el: HTMLElement, text: string, isError = false): void {
  if (!text) {
    el.classList.remove('visible');
    return;
  }
  el.className = `banner visible ${isError ? 'error' : 'info'}`;
  el.innerHTML = `${icon(isError ? 'alert' : 'info', 15)}<span></span>`;
  el.querySelector('span')!.textContent = text;
}

function renderSkeletonRows(container: HTMLElement, count: number, className: string): void {
  container.textContent = '';
  for (let i = 0; i < count; i += 1) {
    const row = document.createElement('div');
    row.className = `${className} skeleton-row`;
    row.innerHTML = `<div class="skeleton-bar" style="max-width: ${86 - i * 10}%"></div>`;
    container.appendChild(row);
  }
}
