import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { cloudView, destinationView, fakeCloudApi, NOW } from '../test/fixtures'
import UsageSourceForm from './UsageSourceForm'

afterEach(cleanup)

const usage = cloudView().githubUsage

describe('the usage source form', () => {
  it('never shows a stored token: only that there is one, who saved it, and what GitHub reports it may do', () => {
    render(<UsageSourceForm view={cloudView({ githubUsage: { ...usage, via: 'token', tokenConfigured: true, tokenScopes: 'read:org', tokenSavedBy: 'bob', tokenSavedAt: NOW } })} api={fakeCloudApi().api} onSaved={vi.fn()} />)
    const field = screen.getByLabelText(/^Replace the token/)
    expect(field).toHaveValue('')
    expect(field).toHaveAttribute('type', 'password')
    expect(field).toHaveAttribute('autocomplete', 'off')
    const form = screen.getByRole('form', { name: "GitHub's figures" })
    expect(form).toHaveTextContent('A token is stored, saved by bob')
    expect(form).toHaveTextContent('GitHub reports it may: read:org.')
  })

  it('says so when GitHub did not report what a token may do', () => {
    render(<UsageSourceForm view={cloudView({ githubUsage: { ...usage, via: 'token', tokenConfigured: true, tokenScopes: null } })} api={fakeCloudApi().api} onSaved={vi.fn()} />)
    expect(screen.getByRole('form', { name: "GitHub's figures" })).toHaveTextContent('GitHub reports it may: not stated by GitHub.')
  })

  it('keeping the stored token sends no token at all', async () => {
    const fake = fakeCloudApi()
    render(<UsageSourceForm view={cloudView({ githubUsage: { ...usage, via: 'token', tokenConfigured: true, excludedSkus: ['Actions macOS'] } })} api={fake.api} onSaved={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Save usage source' }))
    await waitFor(() => expect(fake.called('setGithubUsage')).toEqual([[{ via: 'token', excludedSkus: ['Actions macOS'] }]]))
  })

  it('choosing "not at all" says GitHub is not asked', async () => {
    const fake = fakeCloudApi()
    render(<UsageSourceForm view={cloudView({ githubUsage: { ...usage, via: 'installation' } })} api={fake.api} onSaved={vi.fn()} />)
    fireEvent.click(screen.getByLabelText('not at all: estimates only'))
    fireEvent.click(screen.getByRole('button', { name: 'Save usage source' }))
    expect(await screen.findByText('GitHub is not asked for figures.')).toBeInTheDocument()
    expect(fake.called('setGithubUsage')[0]![0]).toMatchObject({ via: 'none' })
  })

  it('offers a credential form only for a usage address and a figures form only for figures entered by hand', () => {
    render(
      <UsageSourceForm
        view={cloudView({ destinations: [destinationView(), destinationView({ id: 'a', name: 'Addressed', kind: 'provider', usageSource: 'http_json', usageUrl: 'https://usage.example.com/a', credential: { configured: true, savedBy: 'alice', savedAt: NOW } }), destinationView({ id: 'm', name: 'Manual', kind: 'provider', usageSource: 'manual' }), destinationView({ id: 'n', name: 'Nothing', kind: 'provider', usageSource: 'none' })] })}
        api={fakeCloudApi().api}
        onSaved={vi.fn()}
      />
    )
    expect(screen.getAllByRole('form').map((form) => form.getAttribute('aria-label'))).toEqual(["GitHub's figures", 'Credential for Addressed', 'Figures for Manual'])
    const credential = screen.getByRole('form', { name: 'Credential for Addressed' })
    expect(credential).toHaveTextContent('A credential is stored, saved by alice')
    expect(credential).toHaveTextContent('It is never shown again.')
    expect(within(credential).getByRole('button', { name: 'Try and store credential' })).toBeDisabled()
  })
})
