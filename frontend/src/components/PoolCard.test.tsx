import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import PoolCard from './PoolCard'
import { apiFetch } from '../api/client'
import { usePoolStatus } from '../hooks/usePoolStatus'
import type { Pool } from '../hooks/usePools'

vi.mock('../api/client', () => ({ apiFetch: vi.fn() }))
vi.mock('../hooks/usePoolStatus', () => ({ usePoolStatus: vi.fn() }))

const pool: Pool = {
  id: 'pool-1',
  name: 'Test Pool',
  target_type: 'org',
  target: 'acme',
  runner_url: 'https://github.com/acme',
  runner_name_prefix: 'runner',
  runner_labels: '',
  runner_group: '',
  runner_image: 'image:latest',
  desired_count: 2,
  runner_workdir: '/work',
  disable_update: false,
  docker_host: null,
  docker_tls_ca_path: null,
  docker_tls_cert_path: null,
  docker_tls_key_path: null,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
}

beforeEach(() => {
  vi.mocked(apiFetch).mockReset()
  vi.mocked(apiFetch).mockResolvedValue({ message: 'Deprovisioned' })
  vi.mocked(usePoolStatus).mockReturnValue({ status: null, error: null })
})

afterEach(() => {
  cleanup()
})

describe('PoolCard deprovision', () => {
  // Regression guard for #6: deprovision() used to issue its own DELETE
  // fetch on top of calling onDelete() (which also deletes), so the pool
  // definition got a second delete attempt that 404'd. Confirming exactly
  // one apiFetch call and exactly one onDelete call locks that fix in.
  it('results in exactly one delete-equivalent call, not two', async () => {
    const onDelete = vi.fn().mockResolvedValue(undefined)
    render(<PoolCard pool={pool} onDelete={onDelete} />)

    fireEvent.click(screen.getByRole('button', { name: 'Deprovision' }))

    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Deprovision' }))

    await waitFor(() => expect(onDelete).toHaveBeenCalledTimes(1))

    expect(apiFetch).toHaveBeenCalledTimes(1)
    expect(apiFetch).toHaveBeenCalledWith('/api/pools/pool-1/deprovision', { method: 'POST' })
  })
})
