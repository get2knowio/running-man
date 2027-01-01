import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import Topbar from './Topbar'
import { snapshot } from '../test/fixtures'
import { WithState } from '../test/WithState'
import { applyTheme, storedTheme, THEME_KEY } from '../theme'

const show = () => render(<WithState initial={snapshot()}><Topbar /></WithState>)

describe('Topbar', () => {
  beforeEach(() => { localStorage.clear(); delete document.documentElement.dataset.theme })
  afterEach(() => { cleanup(); localStorage.clear(); delete document.documentElement.dataset.theme })

  it('shows the runner and the name, and the mark is not read aloud', () => {
    show()
    const home = screen.getByRole('link', { name: 'Running Man dashboard' })
    expect(home).toHaveTextContent('Running Man')
    const mark = home.querySelector('svg.brand-mark')!
    expect(mark).toHaveAttribute('aria-hidden', 'true')
    expect(mark).toHaveAttribute('shape-rendering', 'crispEdges')
  })

  it('is dark until the reader chooses, whatever the system prefers', () => {
    expect(storedTheme()).toBe('dark')
    show()
    expect(screen.getByRole('button', { name: 'Light theme' })).toHaveAttribute('aria-pressed', 'false')
    expect(document.documentElement.dataset.theme).toBeUndefined()
  })

  it('changes the theme with one button that has a name and no text, and keeps the choice', () => {
    show()
    const toggle = screen.getByRole('button', { name: 'Light theme' })
    expect(toggle.textContent).toBe('')
    fireEvent.click(toggle)
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(localStorage.getItem(THEME_KEY)).toBe('light')
    expect(storedTheme()).toBe('light')
    fireEvent.click(screen.getByRole('button', { name: 'Dark theme' }))
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(localStorage.getItem(THEME_KEY)).toBe('dark')
  })

  it('starts in the theme that was kept', () => {
    localStorage.setItem(THEME_KEY, 'light')
    applyTheme(storedTheme())
    show()
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(screen.getByRole('button', { name: 'Dark theme' })).toHaveAttribute('aria-pressed', 'true')
  })
})
