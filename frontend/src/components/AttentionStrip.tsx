import type { AttentionEntry } from '../../../shared/snapshot'

/** Where an entry's line is on the page. */
const anchor = (entry: AttentionEntry): string =>
  entry.kind === 'host' ? `#host-${entry.ref}-row` : entry.kind === 'budget' || entry.kind === 'switch' ? '#cloud-tiles' : entry.kind === 'revocation' ? '#recovery-title' : entry.kind === 'scale_set' ? `#scale-set-${entry.ref}` : `#target-${entry.ref}`

const Entries = ({ entries, after = '' }: { entries: AttentionEntry[]; after?: string }) => (
  <ul>
    {entries.map((entry, index) => (
      <li key={`${entry.kind}:${entry.ref}:${index}`}><a href={anchor(entry)}>{entry.name}</a>: {entry.line}{after}</li>
    ))}
  </ul>
)

/**
 * Everything that needs a look anywhere, in one strip under the header; one quiet line when nothing does.
 * A job that waits behind a slot its own scale set holds with a running job (#302) is said all the same, under
 * the strip or beside "Nothing needs a look.": it is not counted, and it does not turn the strip amber.
 */
export default function AttentionStrip({ entries }: { entries: AttentionEntry[] }) {
  const look = entries.filter((entry) => !entry.quiet)
  const quiet = entries.filter((entry) => entry.quiet)
  return (
    <>
      {look.length > 0 && (
        <div className="attention" role="status" aria-label="What needs a look">
          <strong className="attention-count">{look.length === 1 ? '1 thing needs a look' : `${look.length} things need a look`}</strong>
          <Entries entries={look} />
        </div>
      )}
      {look.length === 0 && quiet.length === 0 && <p className="attention attention-none" role="status">Nothing needs a look.</p>}
      {quiet.length > 0 && (
        <div className="attention-quiet" role="status" aria-label="Waiting, with nothing to look at">
          {look.length === 0 && <span>Nothing needs a look.</span>}
          <Entries entries={quiet} after=", behind a job of its own scale set" />
        </div>
      )}
    </>
  )
}
