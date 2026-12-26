/** What the switch is and is not. Shown beside it in every state (FR-021). */
export default function CloudLimits({ variableName }: { variableName: string }) {
  return (
    <div className="message message-info message-flush" role="note" aria-label="Limits of the switch">
      This is a routing switch, <strong>not a security boundary</strong>.
      <ul>
        <li>A change affects only jobs queued afterwards. Jobs already queued or running stay where they are.</li>
        <li>A workflow can name a cloud label directly, whatever the switch says.</li>
        <li>Pull requests from forks do not receive the variable and use the workflow's own fallback.</li>
        <li>Running Man cannot move, cancel or re-run a job.</li>
        <li>
          An organization variable named <code>{variableName}</code> would take over when the repository's is removed, and Running Man cannot see it.
        </li>
      </ul>
    </div>
  )
}
