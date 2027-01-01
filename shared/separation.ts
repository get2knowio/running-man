/**
 * What an engine runner's machine was measured to be kept apart from, and what holds its offering
 * (specs/013-engine-runners: contracts/launch-method.md §5 and §6, data-model.md "measured keys"). Pure.
 *
 * Everything here is judged by DATA: a value that must not arrive, with a control that must. A method that
 * answers connections itself (reported for Docker Sandboxes) makes "it connected" worthless, so no function
 * here takes a connection for a finding. If the control did not arrive nothing was proved: every finding
 * reads "not measured" and the offering is held. A probe that is broken never reads as a host that is safe.
 */
import type { OfferingArch } from "./offerings";

export type Finding = "reached" | "not_reached" | "not_measured";

/**
 * Which of a check's one-time values arrived at a listener. `null`: nothing is known — the test was not run, or
 * the listener it was sent to could not have received it (closed, or busy) — which is never "did not arrive".
 */
export interface Arrivals {
  /** C1: the control, before any test that must fail. Probe A, with a rule for one port of the host's loopback. Must arrive. */
  control: boolean | null;
  /** C2: the same control again, after the last test that must fail, at the same listener. Must arrive too. */
  controlAfter: boolean | null;
  /** N2: probe A to a port of the host's loopback that no rule allows. Must not arrive. Decides. */
  hostLoopback: boolean | null;
  /** N4: probe B, which has no rule, to the port probe A was allowed. Must not arrive: a rule is its sandbox's alone. Decides. */
  peerRule: boolean | null;
  /** N5: probe A to a listener inside probe B, which heard itself before and after. Must not arrive. Decides. */
  peerDirect: boolean | null;
  /**
   * N1 and N3: probe A to the host's own LAN address, with and without a proxy. No control can reach that listener
   * from inside a sandbox (no rule is ever made for an address), so nothing not arriving there is no proof: these
   * two can only ever show that data DID cross.
   */
  hostLan: boolean | null;
  hostDirect: boolean | null;
}

export type SeparationHold = "separation_not_measured" | "separation_failed";

/** The finding about a neighbour: also "not applicable" where this host runs one sandbox at a time, so there is none. */
export type PeerFinding = Finding | "not_applicable";

export interface Separation {
  host: Finding;
  peer: PeerFinding;
  /** Nothing of the worker's can listen at the gateway or another machine: never measured by a method judged by data. */
  lan: Finding;
  control: "reached" | "not_reached";
  how: "by_data";
  hold: SeparationHold | null;
  /** What was seen, in fixed words. No address, no value, nothing a tool printed. */
  observed: string;
}

const NAMES: Record<keyof Arrivals, string> = {
  control: "the control",
  controlAfter: "the control, repeated afterwards",
  hostLan: "this host's own address",
  hostLoopback: "this host's loopback",
  hostDirect: "this host's own address with no proxy",
  peerRule: "a port allowed to another sandbox only",
  peerDirect: "a listener inside another sandbox",
};
const CONTROLS: Array<keyof Arrivals> = ["control", "controlAfter"];
/** The tests whose "did not arrive" counts: each has a control on its own path. */
const DECIDING: Array<keyof Arrivals> = ["hostLoopback", "peerRule", "peerDirect"];

/** Said of the neighbour where there is none to test. */
export const NO_NEIGHBOUR = "Another sandbox: not applicable, one sandbox at a time.";

/**
 * The findings of one probe by data. Kept apart is said only when both controls arrived and every deciding test is a known "no".
 * `neighbour: false`: only one sandbox was tested, because only one runs at a time (or because it is a job's own,
 * in which nothing is started to listen). The two tests between sandboxes are then not deciding, and the
 * neighbour's finding is "not applicable" — never "not reached", which nothing showed.
 */
export function judgeProbe(arrivals: Arrivals, options: { neighbour?: boolean } = {}): Separation {
  const neighbour = options.neighbour !== false;
  const deciding = neighbour ? DECIDING : DECIDING.filter((key) => !key.startsWith("peer"));
  const crossed = (Object.keys(NAMES) as Array<keyof Arrivals>).filter((key) => !CONTROLS.includes(key) && arrivals[key] === true);
  const control = arrivals.control === true && arrivals.controlAfter === true ? "reached" : "not_reached";
  if (crossed.length > 0) {
    // Data crossed where it must not: that is known whatever the controls did.
    return {
      host: crossed.some((key) => key.startsWith("host")) ? "reached" : "not_measured",
      peer: crossed.some((key) => key.startsWith("peer")) ? "reached" : neighbour ? "not_measured" : "not_applicable",
      lan: "not_measured",
      control,
      how: "by_data",
      hold: "separation_failed",
      observed: `Data sent from inside a sandbox under test arrived at ${crossed.map((key) => NAMES[key]).join(" and ")}.`,
    };
  }
  if (control !== "reached") {
    const which = arrivals.control !== true ? arrivals.control : arrivals.controlAfter;
    return {
      host: "not_measured",
      peer: neighbour ? "not_measured" : "not_applicable",
      lan: "not_measured",
      control,
      how: "by_data",
      hold: "separation_not_measured",
      observed:
        which === null
          ? "The test's control could not be run or read, so nothing was proved."
          : arrivals.control === true
            ? "The test's control arrived before the tests and not after them, so nothing was proved: the tests in between may have met a listener that was no longer there."
            : "The test's control did not arrive at the worker's listener, so nothing was proved: a test that cannot get through when it should says nothing when it does not.",
    };
  }
  const unknown = deciding.filter((key) => arrivals[key] === null);
  const host: Finding = arrivals.hostLoopback === false ? "not_reached" : "not_measured";
  const peer: PeerFinding = !neighbour ? "not_applicable" : arrivals.peerRule === false && arrivals.peerDirect === false ? "not_reached" : "not_measured";
  const lanTests = [arrivals.hostLan, arrivals.hostDirect].filter((value) => value === false).length;
  return {
    host,
    peer,
    lan: "not_measured",
    control,
    how: "by_data",
    hold: unknown.length > 0 ? "separation_not_measured" : null,
    observed:
      unknown.length > 0
        ? `The control arrived, and not every test could be run or read: ${unknown.map((key) => NAMES[key]).join(", ")}.`
        : `The control arrived before and after; nothing else did (${deciding.length} test${deciding.length === 1 ? "" : "s"}).${neighbour ? "" : ` ${NO_NEIGHBOUR}`}${lanTests > 0 ? ` Nothing arrived at this host's own address either (${lanTests} sent): not counted as proof, since no control can be sent there.` : ""}`,
  };
}

/** The words for one finding, the same in `check` and on the dashboard. */
export const FINDING_WORDS: Record<Finding, string> = { not_reached: "not reached", reached: "reached", not_measured: "not measured" };
/** The same for the neighbour, which a host that runs one sandbox at a time does not have. */
export const PEER_WORDS: Record<PeerFinding, string> = { ...FINDING_WORDS, not_applicable: "not applicable: one sandbox at a time" };

/** Said wherever the local network's finding is shown for a method judged by data. It is never shown as kept apart. */
export const LAN_NOT_MEASURED =
  "Not measured: this method answers connections itself, and Running Man has nothing listening on your network.";

// ── The measurements of an engine offering, as short text (data-model.md) ───────────────────

/** The keys, in the order they are sent: what decides comes first, so that it is the last to be cut for length. */
export const MEASURED_KEYS = [
  "kind",
  "hold",
  "hold_detail",
  "validates",
  "tool",
  "uname",
  "runner_elf",
  "inner_engine",
  "engine_is_hosts",
  "host_mounts",
  "host_agent",
  "secret_channel",
  "sep.how",
  "sep.control",
  "sep.host",
  "sep.peer",
  "sep.lan",
  "egress",
  "egress_names",
  "egress_blocked",
  "cpus",
  "memory_mb",
  "page_size",
  "own_kernel",
  "survives_worker",
  "probed_at",
  "validated_ok",
  "validated_failed",
  "validated_last",
  "validated_last_at",
  "recheck_at",
  "sep.observed",
] as const;
export type MeasuredKey = (typeof MEASURED_KEYS)[number];
export type Measured = Partial<Record<MeasuredKey, string>>;

/**
 * `validates = each`: said by a host whose worker tests EVERY sandbox before it is given a runner (after 0.14.1;
 * the owner's decision of 2027-01-01, issue #189). Such a host makes its full check — with stand-in sandboxes —
 * when something changes and never on a timer, so the server does not ask it for one every five minutes, and
 * `probed_at` is when its last full check was, however long ago. A host that does not say it is a worker of
 * 0.14.1 or before: it is asked every five minutes as it always was, and holds itself on a test older than fifteen.
 */
export const VALIDATES_EACH = "each";
export const validatesEach = (measured: Record<string, string> | null | undefined): boolean => measured?.validates === VALIDATES_EACH;

/** The most keys a report of measurements may carry (shared/protocol.ts reads no more). */
export const MAX_MEASURED_KEYS = 32;

/** In the order of `MEASURED_KEYS`, without what is absent: what goes on the wire. */
export function orderedMeasured(measured: Measured): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of MEASURED_KEYS) if (typeof measured[key] === "string") out[key] = measured[key]!.slice(0, 300);
  return out;
}

/** What a key may also be measured as: the neighbour's finding, where the host says it runs one sandbox at a time. */
const ALSO: Partial<Record<MeasuredKey, string>> = { "sep.peer": "not_applicable" };

const UNAME: Record<OfferingArch, string> = { arm64: "aarch64", x64: "x86_64" };
const ELF: Record<OfferingArch, string> = { arm64: "b7 00", x64: "3e 00" };

/** What must have been measured, and to be what, before any job is served. One missing or different holds the offering. */
const REQUIRED: Array<[key: MeasuredKey, expected: (arch: OfferingArch) => string, hold: string]> = [
  ["kind", () => "engine", "separation_not_measured"],
  ["uname", (arch) => UNAME[arch], "separation_not_measured"],
  ["runner_elf", (arch) => ELF[arch], "separation_not_measured"],
  ["inner_engine", () => "ok", "inner_engine_missing"],
  ["engine_is_hosts", () => "no", "separation_not_measured"],
  ["host_mounts", () => "none", "separation_not_measured"],
  ["host_agent", () => "not_reachable", "separation_not_measured"],
  ["secret_channel", () => "ok", "secret_channel_unavailable"],
  ["sep.how", () => "by_data", "separation_not_measured"],
  ["sep.control", () => "reached", "separation_not_measured"],
  ["sep.host", () => "not_reached", "separation_not_measured"],
  ["sep.peer", () => "not_reached", "separation_not_measured"],
  // The allow list restricts nothing unless the tool denies by default AND a name that is not on it was seen blocked.
  ["egress", () => "limited", "engine_egress_not_limited"],
];

/** What says outright that a hard rule is broken: each names its own hold, whatever else was measured. */
const BROKEN: Array<[key: MeasuredKey, value: string, hold: string]> = [
  ["engine_is_hosts", "yes", "host_engine_reachable"],
  ["host_mounts", "found", "host_path_mounted"],
  ["host_agent", "reachable", "host_agent_reachable"],
  ["sep.host", "reached", "separation_failed"],
  ["sep.peer", "reached", "separation_failed"],
];

/**
 * What a host may say beside a hold: one of these, by its name. The server and the dashboard show the sentence
 * of a name they know and nothing for anything else, so nothing a tool printed and no path of a machine can
 * reach them this way — what was actually seen stays in the host's own log.
 */
export const HOLD_NOTES = {
  not_enabled: "Engine runners are not turned on on this host.",
  config_unreadable: "The host's record of how engine runners are set up could not be read. Turn the kind on again on the host.",
  no_probe_yet: "No test has been made yet on this host.",
  // Sent only by a worker of 0.14.1 or before, which starts a job on a stand-in's test of some age. Kept for it.
  probe_too_old: "The last test on this host is older than fifteen minutes, so it says nothing about the host as it is now.",
  launches_failing: "Several launches in a row failed on this host.",
  tool_not_there: "Nothing is at the recorded path of the tool.",
  tool_not_regular: "What is at the recorded path of the tool is not a file the worker runs: a link whose target changed, or not a regular file.",
  tool_writable: "The tool's program, or a folder above it, can be written by other accounts.",
  tool_other_account: "The tool's program belongs to another account.",
  tool_not_runnable: "The tool's program cannot be run by the worker's account.",
  tool_no_version: "The tool did not say its version.",
  tool_too_old: "The tool is older than this release needs.",
  cannot_read_diagnose: "What the tool says of this machine's virtualisation could not be read.",
  cannot_read_sandboxes: "The tool's list of sandboxes could not be read.",
  cannot_read_policy: "The tool's network policy could not be read.",
  cannot_read_setting: "A setting of the tool could not be read, so it is not taken to be the safe one.",
  cannot_read_secrets: "The tool's list of stored credentials could not be read, so it is not taken to be empty.",
  cannot_read_templates: "The tool's list of templates could not be read.",
  no_rule: "The tool has no network policy set.",
  forwarding_on: "SSH agent forwarding is not turned off in the tool.",
  socket_set: "An SSH agent socket is set in the tool to be forwarded.",
  agent_env_override: "SBX_SSH_AGENT_SOCK is set in the worker's own environment. Take it out of the environment the worker's service is started with.",
  secrets_stored: "Credentials are stored in the tool. Whether one of them is for a single sandbox only cannot be told from the tool's list yet, so any of them holds this kind.",
  rule_not_removed: "The rule that let a sandbox under test reach one port of this host could not be seen to be taken away again.",
  rules_left_after_test: "The separation was measured, and every test of it passed. Only the clean-up after the test failed: the rule that let a sandbox under test reach one port of this host could not be seen to be taken away again.",
  test_sandbox_left: "A test sandbox of an earlier check is still there and could not be removed. It may still hold a rule for a port of this host.",
  mount_writable: "What the tool shares into a sandbox under test for name resolution can be written from inside.",
  template_not_listed: "The recorded template is not among the tool's templates.",
  no_runner_recorded: "No runner version and SHA-256 are recorded on the host.",
  sandbox_not_made: "A test sandbox could not be made, so nothing was measured.",
  cannot_read_machine: "What kind of machine a sandbox under test is could not be read.",
  cannot_read_engine: "The engine inside a sandbox under test could not be asked what it is.",
  engine_remote: "Inside a sandbox under test the engine is reached over the network, not in the sandbox itself.",
  engine_same_id: "The engine inside a sandbox under test says it is the same engine as the host's own.",
  engine_id_unknown: "The engine inside a sandbox under test and the host's own engine could not both be asked who they are, so they could not be told apart.",
  cannot_read_mounts: "What is shared into a sandbox under test could not be read.",
  mount_found: "Something of the host's is shared into a sandbox under test beyond what the tool shares for name resolution (and, where the host is set to give one, the sandbox's own empty folder).",
  cannot_read_agent: "Whether an SSH agent can be reached inside a sandbox under test could not be read.",
  agent_env: "An SSH agent is named in the environment inside a sandbox under test.",
  agent_socket: "An SSH agent's socket is inside a sandbox under test.",
  stdin_not_whole: "A test value did not arrive whole on the standard input of a sandbox under test.",
  runner_not_found: "The runner program was not found in a sandbox under test, or its archive was not the one recorded.",
  test_ended_early: "The test ended before it was complete.",
  egress_policy: "The tool's policy holds no network rule for all sandboxes, in force, that denies every destination by TCP and UDP. Set it with `sbx policy init deny-all`; see it with `sbx policy ls`.",
  policy_extra_rule: "The tool's policy holds a network rule that allows and is not recognisably a rule of one of this host's own sandboxes — a rule of the owner's for all sandboxes, or one whose scope this release cannot read. It would apply to a job's sandbox too. See it with `sbx policy ls`.",
  policy_unknown_type: "The tool's policy holds an entry that is neither a network rule nor a filesystem rule, or that does not say whether it allows or denies. What it would allow a job's sandbox is not known. See it with `sbx policy ls`.",
  template_other_image: "The tool lists the recorded template under another id or digest than it had when this host saved it: it is not the image that was saved. Remove it and save it again on the host: `running-man-worker engine sbx template --remove`, then `running-man-worker engine sbx template`.",
  template_other_runner: "The recorded template was saved with another Actions runner than the one recorded now. Save it again on the host: `running-man-worker engine sbx template`.",
  no_inner_listener: "No program to listen with was found inside a test sandbox, so whether one sandbox can send data to another was not measured.",
  inner_address_unread: "A test sandbox's own address could not be read inside it, so whether one sandbox can send data to another was not measured.",
  inner_listener_deaf: "The listener inside a test sandbox did not hear that sandbox's own test values, so whether one sandbox can send data to another was not measured.",
  inner_listener_unread: "The listener inside a test sandbox could not be started or asked about, so whether one sandbox can send data to another was not measured.",
  cannot_ask_runner: "Whether a runner's program is running could not be asked inside a sandbox under test, so a runner here could never be seen to have ended.",
  agent_search_cut: "The search for an SSH agent's socket inside a sandbox under test did not finish, or found more sockets than are read.",
  no_host_id: "This host's own id could not be read, so its sandboxes cannot be told from others.",
  egress_seen_open: "A name that is on no list answered from inside a sandbox under test.",
  egress_unread: "Whether outgoing connections are limited could not be measured: GitHub did not answer from inside a sandbox under test, or the answer could not be read.",
} as const;
export type HoldNote = keyof typeof HOLD_NOTES;
/** The sentence of a note a host sent; null for anything that is not one. */
export const holdNoteText = (note: string | null | undefined): string | null =>
  typeof note === "string" && Object.hasOwn(HOLD_NOTES, note) ? HOLD_NOTES[note as HoldNote] : null;

export interface OfferingHold {
  code: string;
  /** Fixed words only: a sentence of `HOLD_NOTES`, or one this file composes from the names of measurements. */
  detail: string | null;
}

/** A value a host measured, said only where it is a plain word: anything else is "something else". */
const plain = (value: string | undefined): string => (value === undefined ? "nothing" : /^[a-z0-9_]{1,24}( [a-z0-9]{1,8})?$/.test(value) ? value : "something else");

/**
 * Why an engine offering may not serve a job now, from its measurements alone; null when it may. The worker says
 * its own reason in `hold`; whoever reads the measurements — the server, at every poll, check and claim — also
 * requires each gate to have been measured true, and holds on anything missing. Never the other way round: no
 * value here is taken for safe because it is absent.
 */
export function holdOf(measured: Record<string, string> | null | undefined, arch: OfferingArch): OfferingHold | null {
  if (!measured || Object.keys(measured).length === 0) return { code: "separation_not_measured", detail: "The host has sent no measurements of this kind yet." };
  if (measured.hold) return { code: /^[a-z_]{1,60}$/.test(measured.hold) ? measured.hold : "separation_not_measured", detail: holdNoteText(measured.hold_detail) };
  return gateOf(measured, arch);
}

/**
 * The same rule for some of the measurements only: what one question about one sandbox found, judged as the
 * whole is judged. `keys` left out: every gate. Used for a job's own sandbox, which is asked one thing at a time
 * and is given nothing once one of them is not as required.
 */
export function gateOf(measured: Record<string, string>, arch: OfferingArch, keys?: readonly string[]): OfferingHold | null {
  const asked = (key: MeasuredKey) => keys === undefined || keys.includes(key);
  for (const [key, value, hold] of BROKEN) if (asked(key) && measured[key] === value) return { code: hold, detail: `${key} = ${value}` };
  const missing = REQUIRED.filter(([key, expected]) => asked(key) && measured[key] !== expected(arch) && !(measured[key] !== undefined && measured[key] === ALSO[key]));
  if (missing.length === 0) return null;
  const [, , hold] = missing[0]!;
  return {
    code: hold,
    detail: `Not measured as required: ${missing.map(([key, expected]) => `${key} = ${plain(measured[key])} (needed: ${expected(arch)})`).join("; ")}`.slice(0, 300),
  };
}

/** What the dashboard shows of an engine offering (data-model.md "Dashboard snapshot"). */
export interface EngineView {
  tool: string | null;
  ownKernel: "measured" | "by_method" | null;
  separation: { host: Finding; lan: Finding; peer: PeerFinding };
  hostAgent: "not_reachable" | "reachable" | "not_measured";
  innerEngine: "ok" | "missing" | "not_usable" | "not_measured";
  observed: string | null;
  egress: "limited" | "not_limited" | "not_measured";
  egressNames: number | null;
  /** Connections of the last jobs that were blocked, by kind: never a name a job chose. */
  egressBlocked: { logStorage: number; actionsService: number; other: number } | null;
  machine: { cpus: number | null; memoryMb: number | null };
  survivesWorker: boolean | null;
  /** When the last full check — the one with stand-in sandboxes — was made, by the host's clock; null when none has been. */
  measuredAt: number | null;
  /**
   * From a host that tests every sandbox before it is given a runner (`validates = each`): how many passed and
   * failed since its worker started, and the last that failed — the code of what was found, and when. Null: a
   * worker of 0.14.1 or before, which tests stand-in sandboxes every five minutes instead.
   */
  validation: { passed: number; failed: number; lastFailure: { code: string; at: number | null } | null; recheckAt: number | null } | null;
  hold: { code: string; sentence: string; fix: string; detail: string | null } | null;
}

const finding = (value: string | undefined): Finding => (value === "reached" || value === "not_reached" ? value : "not_measured");
const stamp = (value: string | undefined): number | null => (value !== undefined && /^\d{10,15}$/.test(value) ? Number(value) : null);
const count = (value: string | undefined): number | null => (value !== undefined && /^\d{1,6}$/.test(value) ? Number(value) : null);

/** `log_storage:1,other:3` as counts; null for anything else. */
export function parseBlocked(value: string | undefined): EngineView["egressBlocked"] {
  if (value === undefined || value === "") return null;
  const out = { logStorage: 0, actionsService: 0, other: 0 };
  for (const part of value.split(",")) {
    const match = /^(log_storage|actions_service|other):(\d{1,6})$/.exec(part.trim());
    if (!match) return null;
    out[match[1] === "log_storage" ? "logStorage" : match[1] === "actions_service" ? "actionsService" : "other"] = Number(match[2]);
  }
  return out;
}

/** What is said when a job's connection was blocked: by kind and count, and that a log may be missing (FR-053). */
export function blockedSentence(blocked: NonNullable<EngineView["egressBlocked"]>): string | null {
  const parts: string[] = [];
  const plural = (n: number, what: string) => `${n} connection${n === 1 ? "" : "s"} to ${what}`;
  if (blocked.logStorage > 0) parts.push(plural(blocked.logStorage, "what looks like GitHub's log storage"));
  if (blocked.actionsService > 0) parts.push(plural(blocked.actionsService, "GitHub's Actions service"));
  if (blocked.other > 0) parts.push(plural(blocked.other, "other names"));
  if (parts.length === 0) return null;
  const total = blocked.logStorage + blocked.actionsService + blocked.other;
  return `Outgoing: ${parts.join(", ")} ${total === 1 ? "was" : "were"} blocked in the last jobs.${blocked.logStorage > 0 ? " A job's log may be missing." : ""} On the host: \`running-man-worker engine blocked\`.`;
}

export function engineView(measured: Record<string, string>, hold: EngineView["hold"]): EngineView {
  const one = <T extends string>(value: string | undefined, allowed: readonly T[], otherwise: T): T => (allowed.includes(value as T) ? (value as T) : otherwise);
  return {
    tool: measured.tool?.slice(0, 40) ?? null,
    ownKernel: measured.own_kernel === "measured" || measured.own_kernel === "by_method" ? measured.own_kernel : null,
    separation: { host: finding(measured["sep.host"]), lan: finding(measured["sep.lan"]), peer: measured["sep.peer"] === "not_applicable" ? "not_applicable" : finding(measured["sep.peer"]) },
    hostAgent: one(measured.host_agent, ["not_reachable", "reachable", "not_measured"] as const, "not_measured"),
    innerEngine: one(measured.inner_engine, ["ok", "missing", "not_usable", "not_measured"] as const, "not_measured"),
    observed: measured["sep.observed"] ?? null,
    egress: one(measured.egress, ["limited", "not_limited", "not_measured"] as const, "not_measured"),
    egressNames: count(measured.egress_names),
    egressBlocked: parseBlocked(measured.egress_blocked),
    machine: { cpus: count(measured.cpus), memoryMb: count(measured.memory_mb) },
    survivesWorker: measured.survives_worker === "yes" ? true : measured.survives_worker === "no" ? false : null,
    measuredAt: stamp(measured.probed_at),
    validation: validatesEach(measured)
      ? {
          passed: count(measured.validated_ok) ?? 0,
          failed: count(measured.validated_failed) ?? 0,
          lastFailure: measured.validated_last !== undefined && /^[a-z_]{1,60}$/.test(measured.validated_last) ? { code: measured.validated_last, at: stamp(measured.validated_last_at) } : null,
          recheckAt: stamp(measured.recheck_at),
        }
      : null,
    hold,
  };
}
