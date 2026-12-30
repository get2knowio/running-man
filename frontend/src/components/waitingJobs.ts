/** How a list of waiting jobs is grouped, bounded and remembered as hidden. No rendering. */
import type { JobView } from '../../../shared/cloud-view'

/** The most rows shown before "N more"; the rest open in place, in a region that scrolls by itself. */
export const ROWS_SHOWN = 5
export const HIDDEN_KEY = 'running-man.hidden-waiting'

/** Jobs that ask the same thing: one repository, one workflow, one set of labels. */
export interface JobGroup {
  /** Stable over reloads and over the order and letter case of the labels: what a hidden finding is stored by. */
  key: string
  jobs: number
  /** The job that has waited longest: its wait, its link and its hosts stand for the group. */
  oldest: JobView
  /** The job queued last. */
  newest: JobView
}

/** FNV-1a, as eight hex digits: short, stable, and no secret. */
function hash(text: string): string {
  let value = 0x811c9dc5
  for (let index = 0; index < text.length; index++) {
    value ^= text.charCodeAt(index)
    value = Math.imul(value, 0x01000193)
  }
  return (value >>> 0).toString(16).padStart(8, '0')
}

export const askKey = (job: Pick<JobView, 'repository' | 'workflowName' | 'labels'>): string =>
  hash([job.repository, job.workflowName ?? '', [...new Set(job.labels.map((label) => label.toLowerCase()))].sort().join(',')].join('\n'))

/** Identical asks as one row, the longest wait first. */
export function groupJobs(jobs: readonly JobView[]): JobGroup[] {
  const groups = new Map<string, JobGroup>()
  for (const job of jobs) {
    const key = askKey(job)
    const group = groups.get(key)
    if (!group) groups.set(key, { key, jobs: 1, oldest: job, newest: job })
    else {
      group.jobs += 1
      if (job.waitedMs > group.oldest.waitedMs) group.oldest = job
      if (job.waitedMs < group.newest.waitedMs) group.newest = job
    }
  }
  return [...groups.values()].sort((a, b) => b.oldest.waitedMs - a.oldest.waitedMs)
}
