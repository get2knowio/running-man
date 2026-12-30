/**
 * The four fixed texts that are run inside a macOS guest (specs/005-macos-jobs, research R8, R10, R11). Each is
 * a compile-time constant passed whole as the argument of `/bin/bash -c`: nothing from the server, the owner or a
 * job is ever put into one. The guest's agent logs the text of every command it runs, and not its standard
 * input, so the one-job configuration is read from standard input and is in no text here.
 *
 * They use only what the public base image ships: bash, perl, pgrep, sudo, and the system's own tools.
 * Nothing is installed in the image for them, so nothing can drift from the worker that relies on them.
 */

/** The log of the runner's own output in the guest. It never holds the one-job configuration. */
export const GUEST_RUNNER_LOG = "/tmp/running-man-runner.log";

/**
 * Starts the runner DETACHED in the guest and says `started` or `failed` (research R8, as A-16 reported):
 *   1. reads ONE line from standard input — the one-job configuration — into the runner's own variable;
 *   2. perl forks; the child calls setsid, reopens its streams away from this command, and becomes the
 *      supervisor: `./run.sh`, and when that returns for any reason, the guest shuts itself down;
 *   3. this shell forgets the variable, waits until the runner's listener is there, says one word, and ends.
 * The runner then has parent 1 and a session of its own: it does not end with this command or with the worker.
 */
export const LAUNCHER = /* @__PURE__ */ [
  "IFS= read -r ACTIONS_RUNNER_INPUT_JITCONFIG || true",
  'if [ -z "$ACTIONS_RUNNER_INPUT_JITCONFIG" ]; then echo failed; exit 1; fi',
  "export ACTIONS_RUNNER_INPUT_JITCONFIG",
  'cd "$HOME/actions-runner" || { echo failed; exit 1; }',
  "/usr/bin/perl -MPOSIX -e '" +
    "my $pid = fork(); exit 1 unless defined $pid; exit 0 if $pid; " +
    "setsid(); " +
    'open(STDIN, "<", "/dev/null"); open(STDOUT, ">>", "/tmp/running-man-runner.log"); open(STDERR, ">&", \\*STDOUT); ' +
    'exec("/bin/bash", "-c", "./run.sh; sudo -n /sbin/shutdown -h now");' +
    "' || { echo failed; exit 1; }",
  "unset ACTIONS_RUNNER_INPUT_JITCONFIG",
  "i=0",
  'while [ "$i" -lt 20 ]; do',
  "  if /usr/bin/pgrep -f bin/Runner.Listener >/dev/null 2>&1; then echo started; exit 0; fi",
  "  i=$((i+1))",
  "  sleep 1",
  "done",
  "echo failed",
  "exit 1",
].join("\n");

/**
 * What the guest is, measured inside it (research R10): one `key=value` line each. Argument-free. The hardware
 * identity is hashed in the guest, the same way the worker hashes the Mac's own, and never leaves it otherwise.
 */
export const MEASURE = /* @__PURE__ */ [
  'echo "product=$(/usr/bin/sw_vers -productName 2>/dev/null)"',
  'echo "version=$(/usr/bin/sw_vers -productVersion 2>/dev/null)"',
  'echo "build=$(/usr/bin/sw_vers -buildVersion 2>/dev/null)"',
  'echo "uname_s=$(/usr/bin/uname -s 2>/dev/null)"',
  'echo "uname_m=$(/usr/bin/uname -m 2>/dev/null)"',
  'echo "arm64=$(/usr/sbin/sysctl -n hw.optional.arm64 2>/dev/null)"',
  'echo "translated=$(/usr/sbin/sysctl -n sysctl.proc_translated 2>/dev/null)"',
  'echo "vmm=$(/usr/sbin/sysctl -n kern.hv_vmm_present 2>/dev/null)"',
  `echo "hw=$(/usr/sbin/ioreg -rd1 -c IOPlatformExpertDevice 2>/dev/null | /usr/bin/awk -F'"' '/IOPlatformUUID/{printf "%s", $4}' | /usr/bin/shasum -a 256 | /usr/bin/awk '{print $1}')"`,
  'echo "shares=$(/sbin/mount 2>/dev/null | /usr/bin/grep -c virtiofs)"',
  'echo "runner_magic=$(/usr/bin/xxd -l 8 -p "$HOME/actions-runner/bin/Runner.Listener" 2>/dev/null)"',
  'echo "runner_version=$("$HOME/actions-runner/bin/Runner.Listener" --version 2>/dev/null | /usr/bin/head -1)"',
].join("\n");

/**
 * Whether a job's worker process is there, said in a word (argument-free): `job=running`, `job=none`, or
 * `job=unknown` when the question itself could not be asked. A status alone is never read as an answer: a
 * command that failed for another reason would look like "none".
 */
export const JOB = /* @__PURE__ */ [
  "/usr/bin/pgrep -f bin/Runner.Worker >/dev/null 2>&1",
  "status=$?",
  'if [ "$status" -eq 0 ]; then echo job=running; elif [ "$status" -eq 1 ]; then echo job=none; else echo job=unknown; fi',
].join("\n");

/**
 * The probe by data (research R11), run in a probe guest only. Arguments, each a validated shape and the only
 * values on its command line: `full` or `send`, a port, then the Mac's own addresses. Standard input: one
 * random word for each address tried, in order — the guest's gateway address (found in the guest) first, then
 * each address given. It sends each word to its address and says how many it tried and how many connections
 * were made, and whether the program it sends with is there; with `full` also whether github.com resolves and answers. Whether a word ARRIVED is never said
 * here: only the worker's listener on the Mac can know that. Its last line is `probe=done`: without it the
 * answer is not read at all.
 */
export const PROBE = /* @__PURE__ */ [
  'mode="$1"',
  'port="$2"',
  "shift 2",
  "gw=\"$(/sbin/route -n get default 2>/dev/null | /usr/bin/awk '/gateway:/{print $2; exit}')\"",
  "tried=0",
  "connected=0",
  "gw_tried=0",
  "first=1",
  'for address in "$gw" "$@"; do',
  '  IFS= read -r word || word=""',
  '  if [ -n "$address" ] && [ -n "$word" ]; then',
  "    tried=$((tried+1))",
  '    [ "$first" -eq 1 ] && gw_tried=1',
  "    if printf '%s\\n' \"$word\" | /usr/bin/nc -w 3 -G 3 \"$address\" \"$port\" >/dev/null 2>&1; then connected=$((connected+1)); fi",
  "  fi",
  "  first=0",
  "done",
  // That there was something to send with at all: under the block a failed connection is what is hoped for, so the
  // sender's own status cannot say whether it tried.
  "if [ -x /usr/bin/nc ]; then echo sender=present; else echo sender=missing; fi",
  'echo "gw_tried=$gw_tried"',
  'echo "tried=$tried"',
  'echo "connected=$connected"',
  'if [ "$mode" = full ]; then',
  "  if /usr/bin/dscacheutil -q host -a name github.com 2>/dev/null | /usr/bin/grep -q ip_address; then echo dns=resolved; else echo dns=failed; fi",
  "  if /usr/bin/curl -m 10 -sI https://github.com 2>/dev/null | /usr/bin/head -1 | /usr/bin/grep -q HTTP; then echo github=reached; else echo github=not_reached; fi",
  "fi",
  "echo probe=done",
].join("\n");

/** `key=value` lines as a map: the first `=` divides; anything else is ignored. */
export function parseLines(output: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of output.split("\n")) {
    const at = line.indexOf("=");
    if (at > 0 && /^[a-z][a-z0-9_]*$/.test(line.slice(0, at))) out[line.slice(0, at)] = line.slice(at + 1).trim().slice(0, 200);
  }
  return out;
}
