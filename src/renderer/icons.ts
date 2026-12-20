const ICON_PATHS: Record<string, string> = {
  key: '<circle cx="7.5" cy="15.5" r="3.5"/><path d="M10.5 12.5 20 3M16 6l2.5 2.5"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 3v6h-6"/>',
  trash: '<path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6 7l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13"/>',
  play: '<path d="M8 5v14l11-7z" fill="currentColor" stroke="none"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 8h.01M11.5 12H12v5h.5"/>',
  alert: '<circle cx="12" cy="12" r="9"/><path d="M12 7v6M12 16h.01"/>',
  settings: '<path d="M4 6h8"/><circle cx="15.5" cy="6" r="2.5"/><path d="M10.5 12h8"/><circle cx="7.5" cy="12" r="2.5"/><path d="M4 18h8"/><circle cx="15.5" cy="18" r="2.5"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m20 20-4.3-4.3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  'win-min': '<path d="M5 12h14"/>',
  'win-max': '<rect x="5.5" y="5.5" width="13" height="13" rx="2.5"/>',
  'win-restore': '<rect x="5" y="8.5" width="10.5" height="10.5" rx="2"/><path d="M8.5 5.5h8a2 2 0 0 1 2 2v8"/>',
  'win-close': '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M3 12h2M19 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
  star: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
};

function icon(name: string, size = 16): string {
  const paths = ICON_PATHS[name] ?? '';
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}
