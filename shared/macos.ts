/**
 * macOS jobs in throwaway virtual machines (specs/005-macos-jobs): what the offering `macos/arm64/tart-vm` is
 * held by, in words; what a guest must have been measured to be; and the memory rule. Pure: the worker uses it
 * to say why it starts nothing, the server to decide. Nothing here reads a name or a label for meaning, and
 * nothing passes for lack of an answer: a value that was not measured holds the offering.
 */
import { MAX_MEASURED_KEYS, type OfferingHold } from "./separation";
import { MACOS_ARM64_TART, MACOS_GUEST_CEILING } from "./offerings";
import { evaluateNative, OFFERING_CHECK_TITLE, type Facts, type Verdict } from "./verification";

export const MACOS_OFFERING = MACOS_ARM64_TART;
/**
 * The most macOS guests one Mac runs at once: a constant of the method (FR-008), raised by no flag, file or server
 * value. One number, in shared/offerings.ts, for the worker that reports a maximum and the server that reads one.
 */
export const GUEST_CEILING = MACOS_GUEST_CEILING;
/** Left for the owner's own session by the memory rule (research R6). */
export const RESERVE_BYTES = 4 * 1024 ** 3;
/** Free disk a guest must find, for each guest allowed (research R4; provisional until the acceptance measures it). */
export const DISK_PER_GUEST_BYTES = 20 * 1024 ** 3;
/** How long a guest may take to answer before the start is given up (FR-017). */
export const READY_BOUND_MS = 90_000;
/** No job is started on a test of the block older than this, by a clock that only goes forward (three starts of a test guest make one test). */
export const PROBE_MAX_AGE_MS = 60 * 60_000;
/** A check makes the test again once the last one is this old, where no guest of this Mac holds a runner then. */
export const PROBE_AGAIN_MS = 30 * 60_000;
/**
 * Once the last test is this old the kind's places are closed until a new one is made: no new guest is started,
 * the guests without a job are retired by the server and the running ones finish. A test guest is never started
 * beside a guest that holds a runner, so this is what makes room for the test before the bound above.
 */
export const PROBE_CLOSE_MS = 45 * 60_000;
/** The most of the Mac's own IPv4 addresses one test tries. More than that are counted and said, never left out in silence. */
export const PROBE_OWN_ADDRESSES = 8;
/** The local image guests are cloned from, where the owner names no other. */
export const DEFAULT_MACOS_IMAGE = "running-man-macos";
/** The first eight bytes of a thin 64-bit ARM64 Mach-O program, as `xxd -p` prints them. */
export const MACHO_ARM64_MAGIC = "cffaedfe0c000001";

/**
 * The standing constraint (FR-027), shown where the offering is turned on and at the head of its documentation.
 * The reading of the licence is the Mac owner's, as they reported it; it is not interpreted further here.
 */
export const PERMITTED_USE = [
  "macOS guests on this Mac are for your OWN development and testing only.",
  "The licence under which macOS runs in a virtual machine was reported by the Mac's owner as allowing up to two",
  "additional instances, for development, testing during development, macOS Server, or personal non-commercial use,",
  'and as not allowing "service bureau, time-sharing" or similar use. Serving other parties\' jobs is outside this feature.',
  "That reading is yours to make: Running Man accepts no licence for you and does not interpret it.",
] as const;

/** What turning the offering on implies of the isolating network tool, said before the owner is asked to do anything. */
export const SOFTNET_NOTE = [
  "Every guest runs on Softnet with the Mac blocked (`--net-softnet --net-softnet-block=@host`), never on the default network.",
  "Softnet itself needs root to make its network. Its own README says it needs either the SUID bit set on its program or a",
  "passwordless sudo rule for it, which effectively gives that one program root privileges (it says it drops them once it has",
  "started), and that it shortens the lease time of the Mac's built-in DHCP server to 600 seconds. Whichever of the two it is,",
  "it is yours to set up and to judge. Running Man never installs Softnet or Tart, never runs that set-up, never uses sudo on",
  "the Mac, and never changes a setting of it.",
] as const;

export type MacosHoldCode =
  | "licence_not_acknowledged"
  | "label_collision"
  | "tart_missing"
  | "softnet_missing"
  | "image_missing"
  | "image_changed"
  | "limit_zero"
  | "disk_low"
  | "memory_insufficient"
  | "test_pending"
  | "host_block_not_measured"
  | "host_reachable_from_guest"
  | "guest_dns_unavailable"
  | "github_unreachable"
  | "guest_start_failed"
  | "guest_unreachable"
  | "guest_not_measured"
  | "guest_not_macos"
  | "guest_not_arm64"
  | "guest_translated"
  | "guest_not_vm"
  | "guest_is_host"
  | "guest_host_share"
  | "runner_binary_missing"
  | "runner_binary_not_arm64";


/** One sentence and one thing to do for each hold: the same on the Mac and on the dashboard. The operator runs the command; the worker changes nothing for them. */
export const MACOS_HOLDS: Record<MacosHoldCode, { sentence: string; fix: string }> = {
  licence_not_acknowledged: {
    sentence: "macOS guests are turned on for this Mac, but it was not acknowledged there that they are for the owner's own development and testing only.",
    fix: "On the Mac, after reading what it shows: `running-man-worker macos enable --acknowledge-own-use`.",
  },
  tart_missing: {
    sentence: "Tart does not answer at the path recorded for this Mac.",
    fix: "Install or repair Tart yourself, as Tart's own documentation says (https://tart.run), then on the Mac: `running-man-worker macos enable`, which records where it is. Running Man does not install it.",
  },
  softnet_missing: {
    sentence: "Softnet, the tool that keeps a guest away from the Mac's own network, does not answer in the directory recorded for this Mac. No guest is started without it.",
    fix: "Install it yourself, as Softnet's own README says; the root rights it needs are yours to give, and docs/macos-jobs.md says what that grants. Then on the Mac: `running-man-worker macos enable`. Running Man does not install it.",
  },
  image_missing: {
    sentence: "The local image that guests are cloned from is not on this Mac.",
    fix: "Prepare it as docs/macos-jobs.md says (`tart clone <the pinned reference> running-man-macos`, then set a DNS server in it), then on the Mac: `running-man-worker macos enable`.",
  },
  image_changed: {
    sentence: "The local image is not the one that was pinned when macOS guests were turned on: its digest differs.",
    fix: "If you replaced or changed it on purpose, pin it as it is now, on the Mac: `running-man-worker macos enable`. If you did not, look at what changed it before you do.",
  },
  limit_zero: {
    sentence: "This Mac allows no macOS guest yet: the maximum of this kind is 0 until its owner sets one.",
    fix: "On the Mac: `running-man-worker limit --offering macos/arm64/tart-vm 1` (2 at most).",
  },
  disk_low: {
    sentence: "The Mac has less free disk than the guests allowed here need (20 GB for each).",
    fix: "Free disk space on the Mac (`df -h ~/.tart` shows it). It is looked at again within a few minutes by itself.",
  },
  memory_insufficient: {
    sentence: "The Mac has not the memory for a guest beside what the container engine may take and the reserve kept for its owner.",
    fix: "Lower the container engine's memory limit, or bound each Linux runner (`running-man-worker resources --memory <size>`); `running-man-worker macos status` on the Mac shows the sum.",
  },
  test_pending: {
    sentence: "Nothing is wrong: the test that a guest cannot reach this Mac is due, and a test guest is never started beside a guest that holds a runner. No new guest is started until the test has been made.",
    fix: "Nothing to do. Guests without a job are retired, running jobs finish first, then the worker makes the test at its next check and this kind opens again by itself.",
  },
  host_block_not_measured: {
    sentence: "It has not been measured that a guest cannot reach this Mac: the test did not get as far as proving anything. Not measured is not the same as safe, so no guest is started.",
    fix: "On the Mac: `running-man-worker macos status --probe` makes a test now and says which step did not succeed. The running worker makes its own test again within a few minutes by itself, and a guest is started only on that one.",
  },
  host_reachable_from_guest: {
    sentence: "Something sent from inside a test guest reached this Mac, although the Mac is blocked for guests.",
    fix: "Do not use this kind on this Mac until that is understood: `running-man-worker macos status --probe` there says what arrived. Check that Softnet is current and its set-up complete.",
  },
  guest_dns_unavailable: {
    sentence: "A test guest could not resolve github.com: with the Mac blocked, a guest needs a public DNS server set in the image.",
    fix: "Start the image once by hand, set its DNS servers (`networksetup -setdnsservers <service> <servers>`), shut it down, then on the Mac: `running-man-worker macos enable` to pin it as it is now.",
  },
  github_unreachable: {
    sentence: "A test guest resolved github.com and could not reach it.",
    fix: "Check the Mac's own connection to GitHub; on the Mac: `running-man-worker macos status --probe`. It is looked at again within a few minutes by itself.",
  },
  label_collision: {
    sentence: "A host carries a label that is kept for a kind of runner. Its ordinary runners are registered with that label, so a job asking for a macOS guest by it could be given a Linux container. No macOS guest is started on any host while one does.",
    fix: "On the dashboard, drain the host named below, then edit it: take the label out of its extra labels, or give the host another label of its own. `macOS`, `tart-vm` and the other labels Running Man or GitHub give a meaning to are kept.",
  },
  guest_start_failed: {
    sentence: "A guest could not be cloned or started on this Mac.",
    fix: "On the Mac: `running-man-worker macos status --probe` says what Tart answered. Somebody must be logged in there with the login keychain unlocked.",
  },
  guest_unreachable: {
    sentence: "A guest was started and did not answer within 90 seconds.",
    fix: "The image may lack Tart's guest agent, or the Mac is too busy; on the Mac: `running-man-worker macos status --probe`.",
  },
  guest_not_measured: {
    sentence: "What a guest is was not measured from inside it, so nothing is registered for it.",
    fix: "On the Mac: `running-man-worker macos status --probe` says which measurement is missing.",
  },
  guest_not_macos: {
    sentence: "The guest does not report macOS on a Darwin kernel.",
    fix: "Use a macOS image; on the Mac: `running-man-worker macos enable` after replacing it.",
  },
  guest_not_arm64: {
    sentence: "The guest does not report an ARM64 machine.",
    fix: "Use an Apple Silicon macOS image: an Intel or translated guest is never substituted.",
  },
  guest_translated: {
    sentence: "The measurement inside the guest ran as a translated process.",
    fix: "Use an image whose programs are native ARM64.",
  },
  guest_not_vm: {
    sentence: "What answered as the guest does not report that it runs in a virtual machine.",
    fix: "Nothing is started outside a guest. On the Mac: `running-man-worker macos status --probe`; report what it shows.",
  },
  guest_is_host: {
    sentence: "What answered as the guest has the hardware identity of the Mac itself, or none.",
    fix: "Nothing is started in the owner's own session. On the Mac: `running-man-worker macos status --probe`; report what it shows.",
  },
  guest_host_share: {
    sentence: "A folder of the Mac is shared into the guest.",
    fix: "Nothing of the Mac may be given to a guest. Remove the share from the image's settings; Running Man starts a guest with none.",
  },
  runner_binary_missing: {
    sentence: "The Actions runner program was not found in the guest (`~/actions-runner/bin/Runner.Listener`).",
    fix: "Use the base image, which carries it, or install the runner in your image; then on the Mac: `running-man-worker macos enable`.",
  },
  runner_binary_not_arm64: {
    sentence: "The Actions runner program in the guest is not a thin ARM64 program: it would register as another architecture.",
    fix: "Install the osx-arm64 runner in the image; then on the Mac: `running-man-worker macos enable`.",
  },
};

export const isMacosHoldCode = (code: string): code is MacosHoldCode => Object.hasOwn(MACOS_HOLDS, code);

/** The sentence and the fix of a hold; a code this release does not know is still said, with what to run. */
export function macosHoldText(code: string): { sentence: string; fix: string } {
  if (isMacosHoldCode(code)) return MACOS_HOLDS[code];
  return { sentence: `The Mac holds this kind of runner (${code.slice(0, 60)}).`, fix: "On the Mac: `running-man-worker macos status` says why." };
}

/** Why an offering serves nothing now: a code, and what was seen. The shape every held kind uses. */
export type { OfferingHold } from "./separation";

// ── What is measured, as short text ─────────────────────────────────────────────────────────

/** The keys, in the order they are sent: what decides comes first, so that it is the last to be cut for length. */
export const MACOS_KEYS = [
  "hold",
  "hold_detail",
  "sep.how",
  "sep.control",
  "sep.host",
  "sep.own",
  "sep.v6",
  "sep.udp53",
  "dns",
  "github",
  "tart",
  "image",
  "image_memory_mb",
  "guests_running",
  "disk_free_gb",
  "disk_needed_gb",
  "memory",
  "guest.version",
  "guest.runner_version",
  "probed_at",
  "sep.observed",
  "guest.name",
  "guest.product",
  "guest.uname_s",
  "guest.uname_m",
  "guest.arm64",
  "guest.translated",
  "guest.vmm",
  "guest.hw",
  "host.hw",
  "guest.shares",
  "guest.runner_magic",
] as const;
export type MacosKey = (typeof MACOS_KEYS)[number];

/**
 * Checked where this file is compiled: a report carries at most `MAX_MEASURED_KEYS` keys, and whatever is past
 * that is cut by whoever reads it. A key added here without one taken away does not build.
 */
type UpTo<N extends number, A extends unknown[] = []> = A["length"] extends N ? A["length"] : A["length"] | UpTo<N, [...A, unknown]>;
export const MACOS_KEYS_FIT: (typeof MACOS_KEYS)["length"] extends UpTo<typeof MAX_MEASURED_KEYS> ? true : never = true;
export type MacosMeasured = Partial<Record<MacosKey, string>>;

/** The keys an offering's report carries: the host's side, and the last guest's versions. */
export const MACOS_REPORT_KEYS: readonly MacosKey[] = /* @__PURE__ */ MACOS_KEYS.slice(0, /* @__PURE__ */ MACOS_KEYS.indexOf("guest.name"));

/** In the order of `MACOS_KEYS`, without what is absent: what goes on the wire. */
export function orderedMacos(measured: MacosMeasured, keys: readonly MacosKey[] = MACOS_KEYS): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of keys) if (typeof measured[key] === "string") out[key] = measured[key]!.slice(0, 300);
  return out;
}

/**
 * Every sentence a Mac may send as the detail of a hold or as what its test observed (`hold_detail`,
 * `sep.observed`): the Mac sends the KEY, and whoever shows it says the sentence. Nothing a tool printed, no
 * path and no name of the owner's ever travels as a detail; that is in the worker's own log on the Mac.
 */
export const MACOS_NOTES = {
  no_measurements: "The Mac has sent no measurements of this kind yet.",
  config_unreadable: "What `running-man-worker macos enable` recorded on the Mac cannot be read. The worker's log on the Mac says which file.",
  tart_no_answer: "`tart --version` did not answer with a version at the recorded path.",
  softnet_not_runnable: "There is no runnable softnet in the directory recorded for it.",
  image_not_listed: "The image is not in `tart list`.",
  image_unreadable: "`tart get` could not read the image's settings, or said something this release does not know.",
  image_not_macos: "`tart get` does not say the image is a macOS image.",
  image_files_unreadable: "The image's files could not be read to compare it with the one that was pinned.",
  image_fingerprint_differs: "The image's fingerprint is not the one that was pinned.",
  disk_unmeasured: "The Mac's free disk could not be measured.",
  memory_unmeasured: "The Mac's memory could not be measured.",
  listing_unreadable: "`tart list` did not answer, or answered in a shape this release does not know.",
  clone_failed: "`tart clone` of a test guest failed. The worker's log on the Mac has what Tart said.",
  start_failed: "`tart run` of a test guest could not be started, or ended at once. The worker's log on the Mac has what Tart said.",
  no_answer: "A test guest was started and did not answer in time.",
  stopped: "The test was stopped before it was complete.",
  cannot_listen: "The worker could not listen on this Mac for the test.",
  listener_not_able: "The worker's listener could not have received a word during the whole test (it was closed, or had to turn a connection away), so a word that did not arrive proves nothing.",
  listener_deaf: "A word the worker sent to its own listener on this Mac did not arrive, so the listener proves nothing.",
  script_incomplete: "The test in the guest did not run to its end, or its answer could not be read.",
  not_sent: "With the Mac blocked, the test in the guest did not run to its end, had nothing to send with, or did not try the Mac's address, so nothing was proved.",
  not_live: "With the Mac blocked, the test guest's own network was not shown to work (github.com did not answer from it), so a word that did not arrive proves nothing.",
  gateway_not_ours: "The address the test guest has for its gateway is not an address of this Mac, so the worker could not listen where the word would arrive.",
  softnet_unreadable: "The softnet program could not be read, so it cannot be told which one a test was made with.",
  guests_present: "A guest of this Mac holds a runner now, so no test guest is started. Guests without a job are retired, and running jobs finish first.",
  test_under_way: "A test is being made now.",
  test_due: "The test is made at the Mac's next check, within a few minutes.",
  name_taken: "A virtual machine with the name the worker would give its guest is already on this Mac and is not the worker's. It was not touched, and no guest was made.",
  tool_timeout: "Tart did not answer within the time the worker gives it.",
  control_before_missing: "Before the test, a word sent from the test guest WITHOUT the block did not arrive: a test that cannot get through when it should proves nothing when it does not.",
  control_after_missing: "After the test, a word sent from the test guest WITHOUT the block did not arrive any more: the test could not be shown to have been able to see an arrival.",
  arrived_blocked: "A word sent from a test guest arrived at the worker although the Mac was blocked for it.",
  arrived_blocked_own: "A word sent from a test guest to one of the Mac's own addresses on its network arrived at the worker although the Mac was blocked for it.",
  arrived_blocked_v6: "A word sent from a test guest over IPv6 arrived at the worker although the Mac was blocked for it.",
  answered_blocked_udp53: "A question sent from a test guest over UDP to port 53 of its gateway address was answered although the Mac was blocked for it.",
  proved: "One TCP connection over IPv4 to the Mac at the guest's gateway address: the control arrived without the block, before and after; with the Mac blocked, after the guest's network was shown to work, the word did not.",
  probe_too_old: "The last test is too old to start a job on, and a new one could not be made yet.",
  no_probe_yet: "No test has been made since the worker started.",
  no_room_for_probe: "No test guest could be made now: the Mac is running as many virtual machines as it can.",
} as const;
export type MacosNote = keyof typeof MACOS_NOTES;
/** The sentence of a note a Mac sent; null for anything that is not one. */
export const macosNoteText = (note: string | null | undefined): string | null =>
  typeof note === "string" && Object.hasOwn(MACOS_NOTES, note) ? MACOS_NOTES[note as MacosNote] : null;

/** A value a Mac measured, said only where it is a plain short word or number: anything else is "something else". */
const plain = (value: string | undefined): string => (value === undefined || value === "" ? "nothing" : /^[A-Za-z0-9._-]{1,24}$/.test(value) ? value : "something else");

/**
 * What one test by data found. Three starts of one test guest: WITHOUT the block (the control, before), WITH
 * it, and without it again (the control, after). Each of `before`, `blocked`, `after` is what the worker's
 * listener says of the word sent over TCP and IPv4 to the guest's gateway address in that start: true arrived,
 * false did not while the listener could have received it, null it cannot tell.
 */
export interface ProbeFindings {
  before: boolean | null;
  blocked: boolean | null;
  after: boolean | null;
  /**
   * In the blocked start the script ran to its end, had something to send with, and tried the gateway address
   * AFTER the guest's own network was shown to work: a word that is sent before the network is up does not
   * arrive either, and proves nothing.
   */
  sent: boolean;
  /** The worker's own word reached its listener on that address, before and after, in every start: the listener was reading. */
  listener: boolean;
  /**
   * The Mac's own addresses on its networks, tried the same way: whether any word arrived with the block, and
   * whether the controls for those addresses arrived (their own control: without it the finding is "not measured").
   */
  ownBlocked: boolean | null;
  ownControl: boolean;
  /** How many of the Mac's own addresses were NOT tried, because it has more than one test tries. */
  ownSkipped?: number;
  /** The same over IPv6, to the gateway the guest has for it: its own words, its own controls, its own listener. */
  v6?: { before: boolean | null; blocked: boolean | null; after: boolean | null; sent: boolean };
  /** A question over UDP to port 53 of the gateway address, as the guest saw it answered or not: in the controls and with the block. */
  udp53?: { before: string | undefined; blocked: string | undefined; after: string | undefined };
}

export type Finding = "reached" | "not_reached" | "not_measured";

/**
 * The findings of one test. Something that arrived although the Mac was blocked is known whatever else happened.
 * "Not reached" is said, of each way separately, only when it was really tried after the guest's network worked,
 * the listener could have received it the whole time, and its own control arrived both before and after:
 * otherwise the finding is "not measured". `host` is one TCP connection over IPv4 to the gateway address, and
 * nothing more; it is the one that must be "not reached" before a guest is started. "Reached" on any holds.
 */
export function judgeProbe(f: ProbeFindings): { host: Finding; own: Finding; v6: Finding; udp53: Finding; control: "reached" | "not_reached"; observed: MacosNote } {
  const control = f.before === true && f.after === true ? "reached" : "not_reached";
  const tried = f.sent && f.listener;
  const own: Finding = f.ownBlocked === true ? "reached" : f.ownBlocked === false && f.ownControl && (f.ownSkipped ?? 0) === 0 && tried ? "not_reached" : "not_measured";
  const v6: Finding = f.v6?.blocked === true ? "reached" : f.v6 && f.v6.blocked === false && f.v6.before === true && f.v6.after === true && f.v6.sent && tried ? "not_reached" : "not_measured";
  const u = f.udp53;
  const udp53: Finding = u?.blocked === "answered" ? "reached" : u && u.blocked === "silent" && u.before === "answered" && u.after === "answered" && f.sent ? "not_reached" : "not_measured";
  const host: Finding = f.blocked === true ? "reached" : tried && control === "reached" && f.blocked === false ? "not_reached" : "not_measured";
  const out = (observed: MacosNote) => ({ host, own, v6, udp53, control, observed }) as const;
  if (f.blocked === true) return out("arrived_blocked");
  if (own === "reached") return out("arrived_blocked_own");
  if (v6 === "reached") return out("arrived_blocked_v6");
  if (udp53 === "reached") return out("answered_blocked_udp53");
  if (!f.listener) return out("listener_deaf");
  if (f.before !== true) return out(f.before === null ? "listener_not_able" : "control_before_missing");
  if (!f.sent) return out("not_sent");
  if (f.blocked === null) return out("listener_not_able");
  if (f.after !== true) return out(f.after === null ? "listener_not_able" : "control_after_missing");
  return out("proved");
}

const EMPTY_HASH = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

/** Each thing a guest must have been measured to be, in the order it is said. A value that is missing fails. */
const GUEST_CHECKS: Array<[code: MacosHoldCode, ok: (m: Record<string, string>) => boolean, observed: (m: Record<string, string>) => string]> = [
  ["guest_not_measured", (m) => typeof m["guest.name"] === "string" && m["guest.name"].length > 0, () => "no guest was measured"],
  ["guest_not_macos", (m) => m["guest.product"] === "macOS" && m["guest.uname_s"] === "Darwin" && /^\d+(\.\d+){0,2}/.test(m["guest.version"] ?? ""), (m) => `product=${plain(m["guest.product"])} kernel=${plain(m["guest.uname_s"])} version=${plain(m["guest.version"])}`],
  ["guest_not_arm64", (m) => m["guest.uname_m"] === "arm64" && m["guest.arm64"] === "1", (m) => `uname -m=${plain(m["guest.uname_m"])} hw.optional.arm64=${plain(m["guest.arm64"])}`],
  ["guest_translated", (m) => m["guest.translated"] === "0", (m) => `sysctl.proc_translated=${plain(m["guest.translated"])}`],
  ["guest_not_vm", (m) => m["guest.vmm"] === "1", (m) => `kern.hv_vmm_present=${plain(m["guest.vmm"])}`],
  [
    "guest_is_host",
    (m) => /^[0-9a-f]{64}$/.test(m["guest.hw"] ?? "") && m["guest.hw"] !== EMPTY_HASH && /^[0-9a-f]{64}$/.test(m["host.hw"] ?? "") && m["guest.hw"] !== m["host.hw"],
    (m) => (m["guest.hw"] && m["guest.hw"] === m["host.hw"] ? "the guest's hardware identity is the Mac's own" : "a hardware identity was not measured on both sides"),
  ],
  ["guest_host_share", (m) => m["guest.shares"] === "0", (m) => `shared folders=${plain(m["guest.shares"])}`],
  ["runner_binary_missing", (m) => typeof m["guest.runner_magic"] === "string" && m["guest.runner_magic"].length > 0, () => "the runner program could not be read"],
  ["runner_binary_not_arm64", (m) => m["guest.runner_magic"] === MACHO_ARM64_MAGIC, (m) => `first bytes=${plain(m["guest.runner_magic"])}`],
];

/**
 * Why the offering may serve no job now, from its measurements alone; null when it may. The worker says its own
 * reason in `hold`; whoever reads the measurements — the server, at every report, check and claim — also requires
 * the block to have been proved by data and GitHub to answer from a guest. With `guest`, what was measured inside
 * the guest that will run the job (or the probe guest of a check) is required too.
 */
export function macosHold(measured: Record<string, string> | null | undefined, guest = false): OfferingHold | null {
  if (!measured || Object.keys(measured).length === 0) return { code: "host_block_not_measured", detail: MACOS_NOTES.no_measurements };
  const observed = macosNoteText(measured["sep.observed"]);
  // Said outright, whatever else was measured or held.
  for (const key of ["sep.host", "sep.own", "sep.v6", "sep.udp53"]) if (measured[key] === "reached") return { code: "host_reachable_from_guest", detail: observed };
  if (measured.hold) return { code: /^[a-z_]{1,60}$/.test(measured.hold) ? measured.hold : "host_block_not_measured", detail: detailOf(measured) };
  if (measured["sep.how"] !== "by_data" || measured["sep.control"] !== "reached" || measured["sep.host"] !== "not_reached") {
    // The guest's own network did not work under the block: what to do about THAT is the more useful thing to say.
    if (measured["sep.observed"] === "not_live" && measured["sep.control"] === "reached") {
      if (measured.dns === "failed") return { code: "guest_dns_unavailable", detail: "dns = failed" };
      if (measured.github === "not_reached") return { code: "github_unreachable", detail: "github = not_reached" };
    }
    return { code: "host_block_not_measured", detail: observed ?? `sep.control = ${plain(measured["sep.control"])}; sep.host = ${plain(measured["sep.host"])}` };
  }
  if (measured.dns !== "resolved") return { code: "guest_dns_unavailable", detail: `dns = ${plain(measured.dns)}` };
  if (measured.github !== "reached") return { code: "github_unreachable", detail: `github = ${plain(measured.github)}` };
  if (!guest) return null;
  for (const [code, ok, seen] of GUEST_CHECKS) if (!ok(measured)) return { code, detail: seen(measured) };
  return null;
}

/**
 * The detail of a hold the Mac names: the fixed sentence of its note and, for the two holds that are sums, the
 * figures the Mac measured — said only where each is the plain number it should be.
 */
function detailOf(measured: Record<string, string>): string | null {
  const parts: string[] = [];
  const note = macosNoteText(measured.hold_detail);
  if (note) parts.push(note);
  if (measured.hold === "memory_insufficient" && /^[0-9. +=ofGB]{1,60}$/.test(measured.memory ?? "")) parts.push(measured.memory!);
  if (measured.hold === "disk_low" && /^\d{1,6}$/.test(measured.disk_free_gb ?? "") && /^\d{1,4}$/.test(measured.disk_needed_gb ?? "")) {
    parts.push(`${measured.disk_free_gb} GB free on the Mac, ${measured.disk_needed_gb} GB needed for the guests allowed`);
  }
  return parts.length ? parts.join(" ") : null;
}

/**
 * The verdict on what a Mac measured for this offering, at a check and at a claim: the machine and the worker as
 * for any offering (Apple Silicon, a native worker), then the offering's own check. The container engine and the
 * runner image are no part of it. Any error at all fails it.
 */
export function evaluateMacos(facts: Facts, options: { guest?: boolean } = {}): Verdict {
  const machine = evaluateNative("arm64", { ...facts, errors: facts.errors.filter((entry) => entry.check === "host" || entry.check === "worker") });
  const checks = machine.checks.filter((entry) => entry.check === "host" || entry.check === "worker");
  const reasons = machine.reasons.filter((entry) => entry.check === "host" || entry.check === "worker");
  const error = facts.errors.find((entry) => entry.check !== "host" && entry.check !== "worker");
  const hold = error ? null : macosHold(facts.measured, options.guest ?? true);
  if (error) {
    // The worker sends a note's key as the message; anything else is not repeated.
    const said = macosNoteText(error.message) ?? "the Mac did not say why in words this release knows";
    const message = `The measurement of this kind of runner could not be completed (${said}).`;
    checks.push({ check: "offering", status: "fail", code: "check_incomplete", observed: said, message });
    reasons.push({ code: "check_incomplete", check: "offering", observed: said, message });
  } else if (hold === null) {
    checks.push({ check: "offering", status: "pass", code: null, observed: "the Mac blocked by data; the guest measured as native macOS ARM64 in a virtual machine", message: OFFERING_CHECK_TITLE });
  } else {
    const text = macosHoldText(hold.code);
    const observed = `hold=${hold.code}${hold.detail ? `: ${hold.detail}` : ""}`;
    const message = `${text.sentence} ${text.fix}`;
    checks.push({ check: "offering", status: "fail", code: "offering_held", observed, message });
    reasons.push({ code: "offering_held", check: "offering", observed, message });
  }
  return { pass: reasons.length === 0, checks, reasons };
}

/** The hold a failed verdict names, where it names one. */
export function holdOfVerdict(verdict: Verdict): string | null {
  const reason = verdict.reasons.find((entry) => entry.code === "offering_held");
  return reason ? (/^hold=([a-z0-9_]+)/.exec(reason.observed)?.[1] ?? null) : null;
}

const FINDING_WORDS: Record<Finding, string> = { not_reached: "not reached", reached: "reached", not_measured: "not measured" };

/** What the Mac measured of this kind, for its card: plain lines from the measurements, nothing concluded from a name. */
export function macosLines(measured: Record<string, string> | null | undefined): string[] {
  const m = measured ?? {};
  const lines: string[] = [];
  if (m.tart && /^\d+(\.\d+){1,2}$/.test(m.tart)) lines.push(`Tart ${m.tart}`);
  if (m.image && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(m.image)) lines.push(`Image ${m.image}${m.image_memory_mb && /^\d+$/.test(m.image_memory_mb) ? ` · ${gb(Number(m.image_memory_mb) * 1024 ** 2)} GB of memory for each guest` : ""}`);
  if (m["guest.version"]) lines.push(`Last guest measured: macOS ${plain(m["guest.version"])}${m["guest.runner_version"] ? ` · runner ${plain(m["guest.runner_version"])}` : ""}`);
  if (m.guests_running && /^\d{1,2}$/.test(m.guests_running)) lines.push(`Virtual machines running on the Mac: ${m.guests_running} of ${GUEST_CEILING} at most`);
  if (m.memory && /^[0-9. +=ofGB]{1,60}$/.test(m.memory)) lines.push(`Memory (engine + guests + one more + reserve): ${m.memory}`);
  if (m.disk_free_gb && /^\d{1,6}$/.test(m.disk_free_gb)) {
    lines.push(`Free disk on the Mac, where Tart keeps guests: ${m.disk_free_gb} GB${m.disk_needed_gb && /^\d{1,4}$/.test(m.disk_needed_gb) ? ` · ${m.disk_needed_gb} GB needed for the guests allowed` : ""}`);
  }
  // "Not reached" is only ever said of a word that did not arrive while the control did, and of exactly what was tried.
  const proved = m["sep.how"] === "by_data" && m["sep.control"] === "reached" && m["sep.host"] === "not_reached";
  const host: Finding = m["sep.host"] === "reached" ? "reached" : proved ? "not_reached" : "not_measured";
  lines.push(`TCP to the Mac at the guest's gateway address: ${FINDING_WORDS[host]}${proved ? " (one connection over IPv4 from a test guest, another clone of the image; the control arrived before and after)" : ""}`);
  if (m["sep.how"] === "by_data") {
    const of = (key: "sep.own" | "sep.v6" | "sep.udp53"): Finding => (m[key] === "reached" ? "reached" : proved && m[key] === "not_reached" ? "not_reached" : "not_measured");
    const skipped = /^not_measured:(\d{1,3})$/.exec(m["sep.own"] ?? "")?.[1];
    const own = of("sep.own");
    lines.push(
      `TCP to the Mac's own addresses on its networks: ${FINDING_WORDS[own]}${
        own !== "not_measured"
          ? ""
          : skipped
            ? ` (${skipped} of its addresses were not tried: one test tries ${PROBE_OWN_ADDRESSES})`
            : " (Softnet gives a guest no way to a private address even without the block, so there is no control to compare with, and silence proves nothing)"
      }`
    );
    const v6 = of("sep.v6");
    lines.push(`IPv6 to the Mac at the guest's gateway: ${FINDING_WORDS[v6]}${v6 === "not_measured" ? " (no control arrived over IPv6)" : ""}`);
    const udp = of("sep.udp53");
    lines.push(`UDP port 53 at the guest's gateway address: ${udp === "reached" ? "answered" : udp === "not_reached" ? "not answered with the block, answered without" : "not measured (not answered in the control either)"}`);
    lines.push("Not tested: other ports and protocols, the Mac by a public or VPN address, one guest from another");
  }
  if (m.probed_at && /^\d{10,15}$/.test(m.probed_at)) lines.push(`Tested at ${new Date(Number(m.probed_at)).toISOString().slice(0, 16).replace("T", " ")} UTC; tested again every ${PROBE_AGAIN_MS / 60_000} minutes while no guest holds a runner, and no guest is started on a test older than ${PROBE_MAX_AGE_MS / 60_000} minutes`);
  return lines;
}

// ── Memory (research R6) ─────────────────────────────────────────────────────────────────────

export interface MemoryTerms {
  /** `sysctl -n hw.memsize`. */
  physicalBytes: number;
  /** What the container engine's machine may take; 0 when no engine answers. */
  engineBytes: number;
  /** The CONFIGURED memory of each running guest of any owner. Never a resident size: reported as unreliable. */
  guestsBytes: readonly number[];
  /** The configured memory of the image a new guest is cloned from. */
  thisBytes: number;
}

/**
 * What the engine counts for in the rule: its machine's limit — or, where every Linux runner of this host is
 * bounded, the smaller of that and (the bound for each × the most runners the host allows), so that bounded
 * runners make room.
 */
export function engineShare(engineTotalBytes: number | null, perRunnerBytes: number | null, maxRunners: number): number {
  const total = engineTotalBytes ?? 0;
  return perRunnerBytes === null ? total : Math.min(total, perRunnerBytes * maxRunners);
}

const gb = (bytes: number) => {
  const value = Math.round((bytes / 1024 ** 3) * 10) / 10;
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
};

/** engine + guests + this + reserve ≤ physical. With the numbers, in the units a Mac's memory is sold in. */
export function memoryRule(terms: MemoryTerms): { ok: boolean; neededBytes: number; sum: string; refusal: string | null } {
  const guests = terms.guestsBytes.reduce((total, bytes) => total + bytes, 0);
  const needed = terms.engineBytes + guests + terms.thisBytes + RESERVE_BYTES;
  const sum = `${gb(terms.engineBytes)} + ${gb(guests)} + ${gb(terms.thisBytes)} + ${gb(RESERVE_BYTES)} = ${gb(needed)} of ${gb(terms.physicalBytes)} GB`;
  const ok = needed <= terms.physicalBytes;
  return {
    ok,
    neededBytes: needed,
    sum,
    refusal: ok
      ? null
      : `the Mac has not the memory for another guest: ${gb(needed)} GB needed of ${gb(terms.physicalBytes)} (container engine ${gb(terms.engineBytes)}, running guests ${gb(guests)}, this guest ${gb(terms.thisBytes)}, reserve ${gb(RESERVE_BYTES)})`,
  };
}
