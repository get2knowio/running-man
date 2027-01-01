import { describe, expect, it } from 'vitest'
import { eventText, incompleteLines, missingText, warningText } from './cloudText'
import { formatTime } from './format'

const NOW = 1_700_000_000_000

describe('warnings and the change record, with several repositories served', () => {
  it('names the repositories whose jobs a destination is not picking up, and those whose observation is behind', () => {
    expect(warningText({ code: 'not_picking_up', destinationId: 'd', name: 'Provider A', waitedMs: 900_000, jobs: 2, repositories: ['octo/private-repo', 'acme/web'] })).toBe(
      'Provider A is on, and 2 jobs have waited 15 minutes for it (in octo/private-repo, acme/web). Nothing was switched.'
    )
    expect(warningText({ code: 'not_picking_up', destinationId: 'd', name: 'Provider A', waitedMs: 900_000, jobs: 1 })).toBe('Provider A is on, and a job has waited 15 minutes for it. Nothing was switched.')
    expect(warningText({ code: 'observation_behind', since: NOW, repositories: ['acme/api'] })).toMatch(/^Jobs of acme\/api have not been looked at fully since /)
    expect(warningText({ code: 'observation_behind', since: NOW })).toMatch(/^Jobs have not been looked at fully since /)
  })

  it('says of a budget reached only by counting every repository how much of the figure that is, at what figure it switches back, and that the operator decides', () => {
    const base = { code: 'over_budget' as const, budget: 'total', name: null, figureMicros: 75_000, budgetMicros: 60_000, basis: 'estimate' as const, acted: false, canAct: true }
    const text = warningText({ ...base, sinceCounting: NOW, heldExcessMicros: 50_000, heldUntilMicros: 110_000 })
    expect(text).toMatch(/^\$0\.08 of \$0\.06: the total budget is reached \(estimate\)\. It was reached because every repository served is counted since .*: \$0\.05 of the figure had been spent in the other repositories before they were counted\. Nothing was switched for that alone\. Running Man switches back when the figure reaches \$0\.11, or at once if you change this budget\. Switch back yourself if new jobs should return to your own runners now\. Figures lag: this is not a cap\.$/)
    // Never "does not switch back this month": the hold has an end, and it is named.
    expect(text).not.toContain('this month')
    // While each repository is still being looked at for the first time, the amount is said to be provisional.
    expect(warningText({ ...base, sinceCounting: NOW, heldExcessMicros: 50_000, heldUntilMicros: 110_000, holdSettling: true })).toContain('(still being worked out, while each repository is looked at for the first time)')
    // Without it the sentence is what it was.
    expect(warningText(base)).toBe('$0.08 of $0.06: the total budget is reached (estimate). Nothing was switched. Figures lag: this is not a cap.')
    // Nothing can act without a connected repository or the permission: said, not "nothing was switched" alone.
    expect(warningText({ ...base, canAct: false })).toBe('$0.08 of $0.06: the total budget is reached (estimate). Running Man cannot change the variable (its repository is not connected, or the permission is missing), so nothing was switched. Figures lag: this is not a cap.')
  })

  it('a repository not being looked at says since when, where the server has a time for it', () => {
    const since = Date.UTC(2026, 0, 2, 3, 4)
    expect(missingText({ kind: 'not_looked_at', repository: 'acme/api', reason: 'installation_suspended', since })).toBe(
      `acme/api is not being looked at since ${formatTime(since)}: the installation of the App on its account is suspended. Whatever runs in it now is not counted.`
    )
    expect(warningText({ code: 'not_looked_at', repositories: [{ repository: 'acme/api', reason: 'installation_unreachable', since }, { repository: 'octo/private-repo', reason: 'app_not_installed' }] })).toContain(
      `acme/api (since ${formatTime(since)}: the installation of the App on its account does not answer), octo/private-repo (its GitHub App is not installed)`
    )
  })

  it('names the repositories that are not being looked at, each with why', () => {
    expect(warningText({ code: 'not_looked_at', repositories: [{ repository: 'octo/private-repo', reason: 'app_not_installed' }] })).toBe(
      'Not being looked at: octo/private-repo (its GitHub App is not installed). Jobs waiting there are not listed, and whatever runs there is in no estimate: totals are a lower bound until it is looked at again.'
    )
    expect(warningText({ code: 'not_looked_at', repositories: [{ repository: 'acme/api', reason: 'installation_suspended' }, { repository: 'acme/web', reason: 'installation_unreachable' }] })).toContain(
      'acme/api (the installation of the App on its account is suspended), acme/web (the installation of the App on its account does not answer)'
    )
  })

  it('says each thing that is not in a total in words, an unknown destination included', () => {
    expect(incompleteLines([{ kind: 'not_looked_at', repository: 'acme/api', reason: 'being_removed' }], ['Provider A'])).toEqual([
      'Provider A: its spend is unknown, so it is not in the total.',
      'acme/api is not being looked at: its account is being removed. Whatever runs in it now is not counted.',
    ])
    expect(missingText({ kind: 'account_not_read', destinationId: 'd', name: 'GitHub-hosted', readFor: null, accounts: ['acme'], repositories: ['acme/api'], jobs: 1, minutes: 6, valueMicros: 30_000 })).toBe(
      'GitHub-hosted: GitHub’s figures were read for an account that is no longer connected. 6 minutes observed in acme/api are not in the figure (about $0.03 at the rate you declared).'
    )
  })

  it('puts the moment counting widened in the change record, with what the total was and became and what each held budget waits for', () => {
    const event = { id: 1, at: NOW, type: 'counting_widened', cause: 'system' as const, by: null, detail: { period: '2023-11', repositories: 3, beforeMicros: 25_000, afterMicros: 75_000, heldBudgets: ['total', 'dst_p'], heldExcessMicros: [50_000, 50_000], heldUntilMicros: [110_000, 120_000], afterFirstLook: true } }
    const names = (id: string) => (id === 'dst_p' ? 'Provider A' : id)
    expect(eventText(event, names)).toBe(
      "Every repository served is counted from here on (3), where one was before: this month's total went from $0.03 to $0.08 without more being spent. Reached by that alone, so its switch-back waits: the total budget until the figure reaches $0.11; the budget of Provider A until the figure reaches $0.12, or until the budget is changed"
    )
    expect(eventText({ ...event, detail: { ...event.detail, beforeMicros: null, afterMicros: null, heldBudgets: [], heldExcessMicros: [], heldUntilMicros: [] } }, names)).toBe(
      'Every repository served is counted from here on (3), where one was before'
    )
    // A record written before every repository had been looked at completely says so.
    expect(eventText({ ...event, detail: { ...event.detail, heldBudgets: [], afterFirstLook: false, repositoriesNotLookedAt: 2 } }, names)).toMatch(/\. Written before 2 of them had been looked at completely$/)
    // A record of the commit before, which named the budgets and no figure: the budget is named all the same.
    expect(eventText({ ...event, detail: { period: '2023-11', repositories: 3, beforeMicros: 25_000, afterMicros: 75_000, heldBudgets: ['total'] } }, names)).toMatch(/so its switch-back waits: the total budget, or until the budget is changed$/)
    expect(eventText({ id: 2, at: NOW, type: 'counting_hold_released', cause: 'operator', by: 'alice', detail: { budget: 'total', period: '2023-11', reason: 'budget_changed' } }, names)).toBe(
      'The total budget was changed: its switch-back no longer waits on what counting every repository added, by alice'
    )
  })
})
