import { afterEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import ConnectionNotice from './ConnectionNotice'
import { fakeTab } from '../test/connection'

afterEach(cleanup)

describe('the notice above every page', () => {
  it('says nothing while the server answers', () => {
    const { connection } = fakeTab()
    const { container } = render(<ConnectionNotice connection={connection} />)
    expect(container).toBeEmptyDOMElement()
    expect(document.documentElement.dataset.connection).toBe('live')
  })

  it('signed out: says so, plainly, with a button that loads the page again', () => {
    const before = fakeTab()
    before.connection.signedOut('proxy')
    // Back from the one reload, still signed out.
    const { tab, connection } = fakeTab(before.tab.kept, before.tab.now() + 1_000)
    render(<ConnectionNotice connection={connection} />)
    act(() => connection.signedOut('proxy'))
    const notice = screen.getByRole('alert')
    expect(notice).toHaveTextContent('You have been signed out. Sign in again to continue.')
    expect(document.documentElement.dataset.connection).toBe('signed-out')
    expect(tab.went).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Sign in again' }))
    expect(tab.went).toEqual(['reload'])
  })

  it('signed out with input that is not saved: says why the page was left as it is', () => {
    const { tab, connection } = fakeTab()
    tab.unsaved = true
    render(<ConnectionNotice connection={connection} />)
    act(() => connection.signedOut('proxy'))
    expect(screen.getByRole('alert')).toHaveTextContent(/You have been signed out\. Sign in again to continue\. This page was not loaded again by itself, because it holds input that is not saved/)
    expect(tab.went).toEqual([])
  })

  it('not reaching the server: a quiet mark with the time of the last good read, gone when the server answers', () => {
    const { tab, connection } = fakeTab()
    render(<ConnectionNotice connection={connection} />)
    act(() => connection.good())
    const read = new Date(tab.now()).toLocaleTimeString()
    tab.advance(90_000)
    act(() => connection.unreachable())
    const mark = screen.getByRole('status')
    expect(mark).toHaveTextContent(`Not reaching the server — retrying. Last read at ${read}.`)
    expect(screen.queryByRole('button')).toBeNull()
    expect(document.documentElement.dataset.connection).toBe('unreachable')
    act(() => connection.good())
    expect(screen.queryByRole('status')).toBeNull()
    expect(document.documentElement.dataset.connection).toBe('live')
  })

  it('not reaching the server before anything was read says that too', () => {
    const { connection } = fakeTab()
    render(<ConnectionNotice connection={connection} />)
    act(() => connection.unreachable())
    expect(screen.getByRole('status')).toHaveTextContent('Not reaching the server — retrying. Nothing has been read yet.')
  })
})
