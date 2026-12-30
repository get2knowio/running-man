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
 * Which of a check's nonces arrived at a listener. `null`: that test was not run (its listener was not
 * opened, or the step before it failed) — which is never "did not arrive".
 */
export interface Arrivals {
  /** C1: the control. Probe A, with a rule for one port of the host's loopback, by the tool's name for it. Must arrive. */
  control: boolean | null;
  /** N1: probe A to the host's own LAN address, before any rule. Must not arrive. */
  hostLan: boolean | null;
  /** N2: probe A to the host's loopback by the tool's name for it, before any rule. Must not arrive. */
  hostLoopback: boolean | null;
  /** N3: probe A to the host's LAN address with no proxy in its environment. Must not arrive. */
  hostDirect: boolean | null;
  /** N4: probe B, which has no rule, to the port probe A was allowed. Must not arrive: a rule is its sandbox's alone. */
  peerRule: boolean | null;
  /** N5: probe A to a listener inside probe B. Must not arrive. Null also where that listener was not heard to work. */
  peerDirect: boolean | null;
}

export type SeparationHold = "separation_not_measured" | "separation_failed";

export interface Separation {
  host: Finding;
  peer: Finding;
  /** Nothing of the worker's can listen at the gateway or another machine: never measured by a method judged by data. */
  lan: Finding;
  control: "reached" | "not_reached";
  how: "by_data";
  hold: SeparationHold | null;
  /** What was seen, in words. No address, no nonce. */
  observed: string;
}

const NAMES: Record<keyof Arrivals, string> = {
  control: "the control",
  hostLan: "this host's own address",
  hostLoopback: "this host's loopback",
  hostDirect: "this host's own address with no proxy",
  peerRule: "a port allowed to another sandbox only",
  peerDirect: "a listener inside another sandbox",
};

/**
 * The findings of one probe by data. `lanTried` false: the operator's setting keeps the worker from listening
 * on the host's LAN address, so the host is judged by its loopback alone and the words say so.
 */
export function judgeProbe(arrivals: Arrivals, lanTried = true): Separation {
  const crossed = (Object.keys(NAMES) as Array<keyof Arrivals>).filter((key) => key !== "control" && arrivals[key] === true);
  if (crossed.length > 0) {
    // Data crossed where it must not: that is known whatever the control did.
    const host = crossed.some((key) => key.startsWith("host")) ? "reached" : "not_measured";
    const peer = crossed.some((key) => key.startsWith("peer")) ? "reached" : "not_measured";
    return {
      host,
      peer,
      lan: "not_measured",
      control: arrivals.control === true ? "reached" : "not_reached",
      how: "by_data",
      hold: "separation_failed",
      observed: `Data sent from inside a test sandbox arrived at ${crossed.map((key) => NAMES[key]).join(" and ")}.`,
    };
  }
  if (arrivals.control !== true) {
    return {
      host: "not_measured",
      peer: "not_measured",
      lan: "not_measured",
      control: "not_reached",
      how: "by_data",
      hold: "separation_not_measured",
      observed:
        arrivals.control === null
          ? "The test's control was not run, so nothing was proved."
          : "The test's control did not arrive at the worker's listener, so nothing was proved: a test that cannot get through when it should says nothing when it does not.",
    };
  }
  const hostTests: Array<keyof Arrivals> = lanTried ? ["hostLan", "hostLoopback", "hostDirect"] : ["hostLoopback"];
  const peerTests: Array<keyof Arrivals> = ["peerRule", "peerDirect"];
  const unrun = [...hostTests, ...peerTests].filter((key) => arrivals[key] === null);
  const host: Finding = hostTests.every((key) => arrivals[key] === false) ? "not_reached" : "not_measured";
  const peer: Finding = peerTests.every((key) => arrivals[key] === false) ? "not_reached" : "not_measured";
  return {
    host,
    peer,
    lan: "not_measured",
    control: "reached",
    how: "by_data",
    hold: unrun.length > 0 ? "separation_not_measured" : null,
    observed:
      unrun.length > 0
        ? `The control arrived, and not every test could be run: ${unrun.map((key) => NAMES[key]).join(", ")}.`
        : `The control arrived; nothing else did (${hostTests.length + peerTests.length} tests).${lanTried ? "" : " This host's own LAN address was not tried: the worker is set not to listen there."}`,
  };
}

/** The words for one finding, the same in `check` and on the dashboard. */
export const FINDING_WORDS: Record<Finding, string> = { not_reached: "not reached", reached: "reached", not_measured: "not measured" };

/** Said wherever the local network's finding is shown for a method judged by data. It is never shown as kept apart. */
export const LAN_NOT_MEASURED =
  "Not measured: this method answers connections itself, and Running Man has nothing listening on your network. Reported once, by hand, in the proof.";

// ── The measurements of an engine offering, as short text (data-model.md) ───────────────────

/** The keys, in the order they are sent: what decides comes first, so that it is the last to be cut for length. */
export const MEASURED_KEYS = [
  "kind",
  "hold",
  "hold_detail",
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
  "sep.observed",
] as const;
export type MeasuredKey = (typeof MEASURED_KEYS)[number];
export type Measured = Partial<Record<MeasuredKey, string>>;

/** The most keys a report of measurements may carry (shared/protocol.ts reads no more). */
export const MAX_MEASURED_KEYS = 32;

/** In the order of `MEASURED_KEYS`, without what is absent: what goes on the wire. */
export function orderedMeasured(measured: Measured): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of MEASURED_KEYS) if (typeof measured[key] === "string") out[key] = measured[key]!.slice(0, 300);
  return out;
}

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
];

/** What says outright that a hard rule is broken: each names its own hold, whatever else was measured. */
const BROKEN: Array<[key: MeasuredKey, value: string, hold: string]> = [
  ["engine_is_hosts", "yes", "host_engine_reachable"],
  ["host_mounts", "found", "host_path_mounted"],
  ["host_agent", "reachable", "host_agent_reachable"],
  ["sep.host", "reached", "separation_failed"],
  ["sep.peer", "reached", "separation_failed"],
];

export interface OfferingHold {
  code: string;
  detail: string | null;
}

/**
 * Why an engine offering may not serve a job now, from its measurements alone; null when it may. The worker says
 * its own reason in `hold`; whoever reads the measurements — the server, at every poll, check and claim — also
 * requires each gate to have been measured true, and holds on anything missing. Never the other way round: no
 * value here is taken for safe because it is absent.
 */
export function holdOf(measured: Record<string, string> | null | undefined, arch: OfferingArch): OfferingHold | null {
  if (!measured || Object.keys(measured).length === 0) return { code: "separation_not_measured", detail: "The host has sent no measurements of this kind yet." };
  if (measured.hold) return { code: measured.hold.slice(0, 60), detail: measured.hold_detail?.slice(0, 300) ?? null };
  for (const [key, value, hold] of BROKEN) if (measured[key] === value) return { code: hold, detail: `${key} = ${value}` };
  const missing = REQUIRED.filter(([key, expected]) => measured[key] !== expected(arch));
  if (missing.length === 0) return null;
  const [, , hold] = missing[0]!;
  return {
    code: hold,
    detail: `Not measured as required: ${missing.map(([key, expected]) => `${key} = ${measured[key] ?? "nothing"} (needed: ${expected(arch)})`).join("; ")}`.slice(0, 300),
  };
}

/** What the dashboard shows of an engine offering (data-model.md "Dashboard snapshot"). */
export interface EngineView {
  tool: string | null;
  ownKernel: "measured" | "by_method" | null;
  separation: { host: Finding; lan: Finding; peer: Finding };
  hostAgent: "not_reachable" | "reachable" | "not_measured";
  innerEngine: "ok" | "missing" | "not_usable" | "not_measured";
  observed: string | null;
  egress: "limited" | "not_limited" | "not_measured";
  egressNames: number | null;
  /** Connections of the last jobs that were blocked, by kind: never a name a job chose. */
  egressBlocked: { logStorage: number; actionsService: number; other: number } | null;
  machine: { cpus: number | null; memoryMb: number | null };
  survivesWorker: boolean | null;
  /** When the probe was made, by the host's clock; null when none has been. */
  measuredAt: number | null;
  hold: { code: string; sentence: string; fix: string; detail: string | null } | null;
}

const finding = (value: string | undefined): Finding => (value === "reached" || value === "not_reached" ? value : "not_measured");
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
  if (blocked.logStorage > 0) parts.push(plural(blocked.logStorage, "GitHub's log storage"));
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
    separation: { host: finding(measured["sep.host"]), lan: finding(measured["sep.lan"]), peer: finding(measured["sep.peer"]) },
    hostAgent: one(measured.host_agent, ["not_reachable", "reachable", "not_measured"] as const, "not_measured"),
    innerEngine: one(measured.inner_engine, ["ok", "missing", "not_usable", "not_measured"] as const, "not_measured"),
    observed: measured["sep.observed"] ?? null,
    egress: one(measured.egress, ["limited", "not_limited", "not_measured"] as const, "not_measured"),
    egressNames: count(measured.egress_names),
    egressBlocked: parseBlocked(measured.egress_blocked),
    machine: { cpus: count(measured.cpus), memoryMb: count(measured.memory_mb) },
    survivesWorker: measured.survives_worker === "yes" ? true : measured.survives_worker === "no" ? false : null,
    measuredAt: measured.probed_at !== undefined && /^\d{10,15}$/.test(measured.probed_at) ? Number(measured.probed_at) : null,
    hold,
  };
}
