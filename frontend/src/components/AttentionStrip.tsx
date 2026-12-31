import type { AttentionEntry } from '../../../shared/snapshot'

/** Where an entry's line is on the page. */
const anchor = (entry: AttentionEntry): string =>
  entry.kind === 'host' ? `#host-${entry.ref}-row` : entry.kind === 'budget' || entry.kind === 'switch' ? '#cloud-tiles' : entry.kind === 'revocation' ? '#recovery-title' : entry.kind === 'scale_set' ? `#scale-set-${entry.ref}` : `#target-${entry.ref}`

/** Everything that needs a look anywhere, in one strip under the header; one quiet line when nothing does. */
export default function AttentionStrip({ entries }: { entries: AttentionEntry[] }) {
  if (entries.length === 0) return <p className="attention attention-none" role="status">Nothing needs a look.</p>
  return (
    <div className="attention" role="status" aria-label="What needs a look">
      <strong className="attention-count">{entries.length === 1 ? '1 thing needs a look' : `${entries.length} things need a look`}</strong>
      <ul>
        {entries.map((entry, index) => (
          <li key={`${entry.kind}:${entry.ref}:${index}`}><a href={anchor(entry)}>{entry.name}</a>: {entry.line}</li>
        ))}
      </ul>
    </div>
  )
}
