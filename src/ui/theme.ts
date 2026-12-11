// Light / dark theme. The choice lives on <html data-theme> and in
// localStorage; with no stored choice the OS preference decides. index.html
// applies the stored choice inline before first paint, so there is no flash.

export type Theme = 'light' | 'dark';

const STORAGE_KEY = 'breakframe:theme';
const darkQuery = matchMedia('(prefers-color-scheme: dark)');

function storedTheme(): Theme | null {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value === 'light' || value === 'dark' ? value : null;
  } catch {
    return null;
  }
}

export function currentTheme(): Theme {
  return storedTheme() ?? (darkQuery.matches ? 'dark' : 'light');
}

function apply(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', theme);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#121316' : '#F2EEE9');
  for (const toggle of toggles) syncToggle(toggle, theme);
}

export function setTheme(theme: Theme) {
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // Storage unavailable: the theme still applies for this page.
  }
  apply(theme);
}

const toggles = new Set<HTMLButtonElement>();

function syncToggle(button: HTMLButtonElement, theme: Theme) {
  const dark = theme === 'dark';
  button.setAttribute('aria-pressed', String(dark));
  button.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
  button.title = dark ? 'Light mode' : 'Dark mode';
}

const ICONS =
  '<svg class="theme-icon-moon" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16.5 12.2A6.8 6.8 0 0 1 7.8 3.5a6.8 6.8 0 1 0 8.7 8.7z"/></svg>' +
  '<svg class="theme-icon-sun" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="10" cy="10" r="3.6"/><path d="M10 1.8v2M10 16.2v2M1.8 10h2M16.2 10h2M4.2 4.2l1.4 1.4M14.4 14.4l1.4 1.4M4.2 15.8l1.4-1.4M14.4 5.6l1.4-1.4"/></svg>';

/** Wires a toggle button (creating its icons) and keeps it in sync. */
export function mountThemeToggle(button: HTMLButtonElement) {
  button.type = 'button';
  button.classList.add('theme-toggle');
  if (!button.querySelector('svg')) button.innerHTML = ICONS;
  toggles.add(button);
  syncToggle(button, currentTheme());
  button.addEventListener('click', () => setTheme(currentTheme() === 'dark' ? 'light' : 'dark'));
  return button;
}

/** A small fixed toggle for routes without the studio header. */
export function mountFloatingThemeToggle() {
  const button = document.createElement('button');
  button.className = 'theme-toggle-floating';
  document.body.append(button);
  return mountThemeToggle(button);
}

export function initTheme() {
  apply(currentTheme());
  darkQuery.addEventListener('change', () => {
    if (!storedTheme()) apply(currentTheme());
  });
}
