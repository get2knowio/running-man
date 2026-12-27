export default function TrustedNotice() {
  return (
    <p className="message message-warning message-flush" role="note">
      This pilot is for trusted workflows only: a private repository with trusted contributors. A job runs in a
      disposable container on one of your hosts, which is not a hardened sandbox.
    </p>
  )
}
