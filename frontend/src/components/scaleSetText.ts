import type { ScaleSetView } from '../../../shared/snapshot'

/**
 * Why no runner can be started for a scale set now, in the words a host's own row uses for the same thing: the
 * host that offers its kind is drained for an update of its worker (or restarting on it), or the kind is held there.
 */
export const noHostText = (set: Pick<ScaleSetView, 'noHostBecause'>): string =>
  set.noHostBecause === 'updating' ? 'no host: draining for an update' : set.noHostBecause === 'held' ? 'no host: its kind is held' : 'no host'

/**
 * How several organizations' scale sets of one kind share the free slots, under the rule in force
 * (`SCALE_SET_OFFER`, which the server says with every scale set). One paragraph for each rule: the row's "More"
 * must never describe a rule that is not the one in force (issue #301: under the default it described the turns
 * of `one_at_a_time`).
 */
export const SHARING_TEXT: Record<ScaleSetView['sharing']['rule'], string> = {
  all:
    'Where several organizations have a scale set of the same kind they share the free slots: every one of them is told of every free slot at once, and nothing takes turns. So when the slots are full or nearly so, two organizations can each be given a job for the same slot. One runs; the other waits here, assigned, and is started first when a slot of its kind frees, before any standing runner, the longest waiting first. If none frees for about five minutes GitHub takes that job back and queues it again (reported from a run with one organization, not verified with two).',
  one_at_a_time:
    'SCALE_SET_OFFER=one_at_a_time is set, which is not the default. Where several organizations have a scale set of the same kind they share the free slots: a free slot is never promised to two of them at once. While there are at least as many free slots as organizations, each has one on offer all the time; when there are fewer, the free slots go round in turns (about ten seconds each unless set otherwise), and an organization that already has a job assigned is started for first. Stricter and slower than the default, with known gaps: see docs/scale-sets.md.',
  turns:
    'SCALE_SET_OFFER=turns is set, which is not the default. Where several organizations have a scale set of the same kind, each free slot is offered to one of them for the length of a turn (about ten seconds unless set otherwise) and then to the next; an organization that already has a job assigned is started for first. The next organization is told as its turn begins, so for a moment two can have been told of the same slot.',
  all_then_turns:
    'SCALE_SET_OFFER=all_then_turns is set, which is not the default. Where several organizations have a scale set of the same kind, every one of them is told of every free slot at once while there is room. Once the slots are contested (none is free, or a job is assigned and has no slot) they go round in turns instead, and are offered to everybody again after a whole round in which nobody used one.',
}
