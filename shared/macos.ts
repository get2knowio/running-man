/**
 * macOS jobs in throwaway virtual machines (specs/005-macos-jobs): what the offering `macos/arm64/tart-vm` is
 * held by, in words; what a guest must have been measured to be; and the memory rule. Pure: the worker uses it
 * to say why it starts nothing, the server to decide. Nothing here reads a name or a label for meaning, and
 * nothing passes for lack of an answer: a value that was not measured holds the offering.
 */
import { MACOS_ARM64_TART } from "./offerings";
import { evaluateNative, OFFERING_CHECK_TITLE, type Facts, type Verdict } from "./verification";

export const MACOS_OFFERING = MACOS_ARM64_TART;
/** The most macOS guests one Mac runs at once: a constant of the method (FR-008), raised by no flag, file or server value. */
export const GUEST_CEILING = 2;
/** Left for the owner's own session by the memory rule (research R6). */
export const RESERVE_BYTES = 4 * 1024 ** 3;
/** Free disk a guest must find, for each guest allowed (research R4; provisional until the acceptance measures it). */
export const DISK_PER_GUEST_BYTES = 20 * 1024 ** 3;
/** How long a guest may take to answer before the start is given up (FR-017). */
export const READY_BOUND_MS = 90_000;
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
  "Softnet's own one-time set-up, which you run with your password, was reported to make its program root-owned and setuid",
  "(any process of your account can then run that one program as root), and running it to set the Mac's DHCP lease time to",
  "600 seconds. Running Man never installs Softnet or Tart, never runs that set-up, and never uses sudo on the Mac.",
] as const;

export type MacosHoldCode =
  | "licence_not_acknowledged"
  | "tart_missing"
  | "softnet_missing"
  | "image_missing"
  | "image_changed"
  | "limit_zero"
  | "disk_low"
  | "memory_insufficient"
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
    fix: "Install or repair Tart yourself (`brew install openai/tools/tart`), then on the Mac: `running-man-worker macos enable`, which records where it is. Running Man does not install it.",
  },
  softnet_missing: {
    sentence: "Softnet, the tool that keeps a guest away from the Mac's own network, does not answer in the directory recorded for this Mac. No guest is started without it.",
    fix: "Tart's Homebrew formula installs it; its one-time set-up is yours to run, and docs/macos-jobs.md says what that grants. Then on the Mac: `running-man-worker macos enable`. Running Man does not install it.",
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
    sentence: "The Mac has less free disk than one guest needs (20 GB for each guest allowed).",
    fix: "Free disk space on the Mac (`df -h ~/.tart` shows it). It is looked at again within a few minutes by itself.",
  },
  memory_insufficient: {
    sentence: "The Mac has not the memory for a guest beside what the container engine may take and the reserve kept for its owner.",
    fix: "Lower the container engine's memory limit, or bound each Linux runner (`running-man-worker resources --memory <size>`); `running-man-worker macos status` on the Mac shows the sum.",
  },
  host_block_not_measured: {
    sentence: "It has not been measured that a guest cannot reach this Mac: the test did not get as far as proving anything. Not measured is not the same as safe, so no guest is started.",
    fix: "On the Mac: `running-man-worker macos status --probe` runs the test again and says which step did not succeed. It is looked at again within a few minutes by itself.",
  },
  host_reachable_from_guest: {
    sentence: "A word sent from inside a test guest arrived at the worker on this Mac, although the Mac is blocked for guests.",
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
export interface OfferingHold {
  code: string;
  detail: string | null;
}

// ── What is measured, as short text ─────────────────────────────────────────────────────────

/** The keys, in the order they are sent: what decides comes first, so that it is the last to be cut for length. */
export const MACOS_KEYS = [
  "hold",
  "hold_detail",
  "sep.how",
  "sep.control",
  "sep.host",
  "dns",
  "github",
  "tart",
  "softnet",
  "image",
  "image_id",
  "image_memory_mb",
  "guests_running",
  "disk_free_gb",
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
export type MacosMeasured = Partial<Record<MacosKey, string>>;

/** The keys an offering's report carries (shared/protocol.ts reads twenty): the host's side, and the last guest's versions. */
export const MACOS_REPORT_KEYS: readonly MacosKey[] = /* @__PURE__ */ MACOS_KEYS.slice(0, /* @__PURE__ */ MACOS_KEYS.indexOf("guest.name"));

/** In the order of `MACOS_KEYS`, without what is absent: what goes on the wire. */
export function orderedMacos(measured: MacosMeasured, keys: readonly MacosKey[] = MACOS_KEYS): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of keys) if (typeof measured[key] === "string") out[key] = measured[key]!.slice(0, 300);
  return out;
}

/** What the probe by data found: a word sent from a test guest to the worker's listener on the Mac. */
export interface ProbeFindings {
  /** The control: the same guest on the network WITHOUT the block must get its word through. Null: not run. */
  control: boolean | null;
  /** The word sent with the Mac blocked. Must not arrive. Null: not sent. */
  blocked: boolean | null;
}

export type Finding = "reached" | "not_reached" | "not_measured";

/**
 * The findings of one probe. A word that arrived although the Mac was blocked is known whatever the control did.
 * Without a control that arrived nothing was proved: the finding reads "not measured", never "not reached".
 */
export function judgeProbe(findings: ProbeFindings): { host: Finding; control: "reached" | "not_reached"; observed: string } {
  const control = findings.control === true ? "reached" : "not_reached";
  if (findings.blocked === true) return { host: "reached", control, observed: "A word sent from a test guest arrived at the worker although the Mac was blocked for it." };
  if (findings.blocked === null) return { host: "not_measured", control, observed: "The test guest did not send its word, so nothing was proved." };
  if (findings.control !== true) {
    return {
      host: "not_measured",
      control,
      observed:
        findings.control === null
          ? "The word did not arrive with the Mac blocked, and the control was not run: nothing was proved."
          : "The word did not arrive with the Mac blocked, and neither did the control without the block: a test that cannot get through when it should proves nothing when it does not.",
    };
  }
  return { host: "not_reached", control, observed: "The control arrived without the block; with the Mac blocked the word did not." };
}

const EMPTY_HASH = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

/** Each thing a guest must have been measured to be, in the order it is said. A value that is missing fails. */
const GUEST_CHECKS: Array<[code: MacosHoldCode, ok: (m: Record<string, string>) => boolean, observed: (m: Record<string, string>) => string]> = [
  ["guest_not_measured", (m) => typeof m["guest.name"] === "string" && m["guest.name"].length > 0, () => "no guest was measured"],
  ["guest_not_macos", (m) => m["guest.product"] === "macOS" && m["guest.uname_s"] === "Darwin" && /^\d+(\.\d+){0,2}/.test(m["guest.version"] ?? ""), (m) => `product=${m["guest.product"] ?? "unknown"} kernel=${m["guest.uname_s"] ?? "unknown"} version=${m["guest.version"] ?? "unknown"}`],
  ["guest_not_arm64", (m) => m["guest.uname_m"] === "arm64" && m["guest.arm64"] === "1", (m) => `uname -m=${m["guest.uname_m"] ?? "unknown"} hw.optional.arm64=${m["guest.arm64"] ?? "unknown"}`],
  ["guest_translated", (m) => m["guest.translated"] === "0", (m) => `sysctl.proc_translated=${m["guest.translated"] ?? "unknown"}`],
  ["guest_not_vm", (m) => m["guest.vmm"] === "1", (m) => `kern.hv_vmm_present=${m["guest.vmm"] ?? "unknown"}`],
  [
    "guest_is_host",
    (m) => /^[0-9a-f]{64}$/.test(m["guest.hw"] ?? "") && m["guest.hw"] !== EMPTY_HASH && /^[0-9a-f]{64}$/.test(m["host.hw"] ?? "") && m["guest.hw"] !== m["host.hw"],
    (m) => (m["guest.hw"] && m["guest.hw"] === m["host.hw"] ? "the guest's hardware identity is the Mac's own" : "a hardware identity was not measured on both sides"),
  ],
  ["guest_host_share", (m) => m["guest.shares"] === "0", (m) => `shared folders=${m["guest.shares"] ?? "unknown"}`],
  ["runner_binary_missing", (m) => typeof m["guest.runner_magic"] === "string" && m["guest.runner_magic"].length > 0, () => "the runner program could not be read"],
  ["runner_binary_not_arm64", (m) => m["guest.runner_magic"] === MACHO_ARM64_MAGIC, (m) => `first bytes=${m["guest.runner_magic"]}`],
];

/**
 * Why the offering may serve no job now, from its measurements alone; null when it may. The worker says its own
 * reason in `hold`; whoever reads the measurements — the server, at every report, check and claim — also requires
 * the block to have been proved by data and GitHub to answer from a guest. With `guest`, what was measured inside
 * the guest that will run the job (or the probe guest of a check) is required too.
 */
export function macosHold(measured: Record<string, string> | null | undefined, guest = false): OfferingHold | null {
  if (!measured || Object.keys(measured).length === 0) return { code: "host_block_not_measured", detail: "The Mac has sent no measurements of this kind yet." };
  // Said outright, whatever else was measured or held.
  if (measured["sep.host"] === "reached") return { code: "host_reachable_from_guest", detail: measured["sep.observed"]?.slice(0, 300) ?? null };
  if (measured.hold) return { code: measured.hold.slice(0, 60), detail: measured.hold_detail?.slice(0, 300) ?? null };
  if (measured["sep.how"] !== "by_data" || measured["sep.control"] !== "reached" || measured["sep.host"] !== "not_reached") {
    return { code: "host_block_not_measured", detail: measured["sep.observed"]?.slice(0, 300) ?? `sep.control = ${measured["sep.control"] ?? "nothing"}; sep.host = ${measured["sep.host"] ?? "nothing"}` };
  }
  if (measured.dns !== "resolved") return { code: "guest_dns_unavailable", detail: `dns = ${measured.dns ?? "nothing"}` };
  if (measured.github !== "reached") return { code: "github_unreachable", detail: `github = ${measured.github ?? "nothing"}` };
  if (!guest) return null;
  for (const [code, ok, observed] of GUEST_CHECKS) if (!ok(measured)) return { code, detail: observed(measured) };
  return null;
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
    const message = `The measurement of this kind of runner could not be completed (${error.message}).`;
    checks.push({ check: "offering", status: "fail", code: "check_incomplete", observed: error.message, message });
    reasons.push({ code: "check_incomplete", check: "offering", observed: error.message, message });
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
  const tools = [m.tart ? `Tart ${m.tart}` : null, m.softnet ? "Softnet found" : null].filter(Boolean);
  if (tools.length) lines.push(tools.join(" · "));
  if (m.image) lines.push(`Image ${m.image}${m.image_memory_mb && /^\d+$/.test(m.image_memory_mb) ? ` · ${gb(Number(m.image_memory_mb) * 1024 ** 2)} GB of memory for each guest` : ""}`);
  if (m["guest.version"]) lines.push(`Last guest measured: macOS ${m["guest.version"]}${m["guest.runner_version"] ? ` · runner ${m["guest.runner_version"]}` : ""}`);
  if (m.guests_running) lines.push(`Virtual machines running on the Mac: ${m.guests_running} of ${GUEST_CEILING} at most`);
  if (m.memory) lines.push(`Memory (engine + guests + one more + reserve): ${m.memory}`);
  if (m.disk_free_gb) lines.push(`Free disk: ${m.disk_free_gb} GB`);
  // "Not reached" is only ever said of a word that did not arrive while the control did.
  const proved = m["sep.how"] === "by_data" && m["sep.control"] === "reached" && m["sep.host"] === "not_reached";
  const host: Finding = m["sep.host"] === "reached" ? "reached" : proved ? "not_reached" : "not_measured";
  lines.push(`The Mac from a guest: ${FINDING_WORDS[host]}${proved ? ", proved by data (the control arrived)" : ""}`);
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
