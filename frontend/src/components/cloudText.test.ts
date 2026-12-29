import { describe, expect, it } from 'vitest'
import { eventText, warningText } from './cloudText'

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

  it('says of a budget reached only by counting every repository that nothing was switched for it, and that the operator decides', () => {
    const base = { code: 'over_budget' as const, budget: 'total', name: null, figureMicros: 75_000, budgetMicros: 60_000, basis: 'estimate' as const, acted: false, canAct: true }
    const text = warningText({ ...base, sinceCounting: NOW })
    expect(text).toMatch(/^\$0\.08 of \$0\.06: the total budget is reached \(estimate\)\. It was reached when every repository served began to be counted, at .*; for that alone Running Man does not switch back this month\. Nothing was switched: switch back yourself if new jobs should return to your own runners\. Figures lag: this is not a cap\.$/)
    // Without it the sentence is what it was.
    expect(warningText(base)).toBe('$0.08 of $0.06: the total budget is reached (estimate). Nothing was switched. Figures lag: this is not a cap.')
  })

  it('puts the moment counting widened in the change record, with what the total was and became', () => {
    const event = { id: 1, at: NOW, type: 'counting_widened', cause: 'system' as const, by: null, detail: { period: '2023-11', repositories: 3, beforeMicros: 25_000, afterMicros: 75_000, heldBudgets: ['total'] } }
    expect(eventText(event, String)).toBe("Every repository served is counted from here on (3), where one was before: this month's total went from $0.03 to $0.08 without more being spent. A budget this alone reached is not acted on this month")
    expect(eventText({ ...event, detail: { ...event.detail, beforeMicros: null, afterMicros: null, heldBudgets: [] } }, String)).toBe(
      'Every repository served is counted from here on (3), where one was before'
    )
  })
})
