/** Dark is the designed theme and the default; light is the reader's choice, kept in this browser. The system's setting is not followed. */
export type Theme = 'dark' | 'light'

/** Read by the line in index.html too, before the page is drawn: the same key. */
export const THEME_KEY = 'running-man-theme'

export function storedTheme(): Theme {
  try {
    return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark'
  } catch {
    return 'dark'
  }
}

export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme
}

export function chooseTheme(theme: Theme): void {
  applyTheme(theme)
  try {
    localStorage.setItem(THEME_KEY, theme)
  } catch {
    // Storage refused: the choice holds until the page is left.
  }
}
