/**
 * Writes `protocol/host-lifecycle/`: the host lifecycle contract in a form a program reads
 * (specs/009-host-setup/contracts/host-lifecycle.md). Steps, reason codes with their sentences,
 * constants, the asset each measured machine takes, the limits proposed from a measurement, the
 * command lines refused for holding a pairing code, and the scenarios — what each procedure
 * reports, step by step, on a given machine.
 *
 * Any implementation of the worker's lifecycle commands, in any language, is held to these files.
 * The TypeScript worker is, in `tests/integration/host-lifecycle.test.ts`.
 *
 *   bun scripts/lifecycle-vectors.ts          writes the files
 *   bun scripts/lifecycle-vectors.ts --check  fails when a file is not what this would write
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { LIFECYCLE, REASONS, RESULTS, ROLLBACK_CAUSES, sentenceTemplate, STEPS, type Procedure, type ReasonCode, type StepResult } from "../shared/lifecycle";
import { evaluateMacos, GUEST_CEILING, holdOfVerdict, MACHO_ARM64_MAGIC, MACOS_HOLDS, MACOS_KEYS, MACOS_NOTES, MACOS_OFFERING, MACOS_REPORT_KEYS, macosHold, type MacosHoldCode } from "../shared/macos";
import { PROPOSAL, propose } from "../shared/proposal";
import { assetFor, BASELINE_FLAGS, RELEASE_FILES, type MeasuredMachine } from "../shared/release";
import type { Facts } from "../shared/verification";

const GIB = 1024 ** 3;
export const DIRECTORY = join(import.meta.dir, "..", "protocol", "host-lifecycle");

type Expected = [step: string, result: StepResult, code?: ReasonCode];
export interface Scenario {
  procedure: Procedure;
  /** What the machine is and holds before the command. */
  given: string[];
  /** The command line, after the program's name. The pairing token is never part of it. */
  command: string[];
  /** Whether a pairing token arrives on standard input. */
  token: boolean;
  exit: 0 | 1 | 2;
  steps: Expected[];
  /** What is true of the machine afterwards. */
  after: string[];
}

const ALL_SETUP = (overrides: Record<string, StepResult> = {}): Expected[] =>
  STEPS.setup.map((step) => [step.step, overrides[step.step] ?? "done"] as Expected);
const until = (steps: Expected[], step: string, code: ReasonCode): Expected[] => [...steps.slice(0, steps.findIndex(([name]) => name === step)), [step, "refused", code]];
const UPDATE_OK: Expected[] = STEPS.update.filter((step) => step.by === "worker" && !["confirm", "rollback"].includes(step.step)).map((step) => [step.step, "done"] as Expected);
const REMOVE_OK: Expected[] = STEPS.remove.map((step) => [step.step, "done"] as Expected);

export const SCENARIOS: Record<string, Scenario> = {
  "setup.fresh-linux-x64": {
    procedure: "setup",
    given: ["linux", "x64", "systemd", "engine", "user:operator", "sudo"],
    command: ["setup", "--code-stdin"],
    token: true,
    exit: 0,
    steps: ALL_SETUP({ fetch: "not_applicable" }),
    after: ["account", "program", "paired-as-account", "unit-enabled", "unit-active", "escalations:1", "operator-home-untouched"],
  },
  "setup.as-root": {
    procedure: "setup",
    given: ["linux", "x64", "systemd", "engine", "user:root"],
    command: ["setup", "--code-stdin"],
    token: true,
    exit: 0,
    steps: ALL_SETUP({ fetch: "not_applicable", privileges: "already" }),
    after: ["account", "program", "paired-as-account", "unit-enabled", "unit-active", "escalations:0"],
  },
  "setup.second-run": {
    procedure: "setup",
    given: ["linux", "x64", "systemd", "engine", "user:operator", "sudo", "managed-host"],
    command: ["setup"],
    token: false,
    exit: 0,
    steps: ALL_SETUP({ fetch: "already", verify: "already", existing: "already", account: "already", program: "already", pair: "already", defaults: "already", service: "already" }),
    after: ["account", "program", "paired-as-account", "unit-enabled", "unit-active", "hosts:1"],
  },
  "setup.adopt": {
    procedure: "setup",
    given: ["linux", "x64", "systemd", "engine", "user:operator", "sudo", "paired-by-hand"],
    command: ["setup"],
    token: false,
    exit: 0,
    steps: ALL_SETUP({ fetch: "not_applicable", pair: "already" }),
    after: ["account", "program", "paired-as-account", "unit-active", "hosts:1", "operator-home-untouched"],
  },
  "setup.fresh-macos-arm64": {
    procedure: "setup",
    given: ["macos", "arm64", "engine", "user:operator"],
    command: ["setup", "--code-stdin"],
    token: true,
    exit: 0,
    steps: ALL_SETUP({ fetch: "not_applicable", privileges: "not_applicable", account: "not_applicable" }),
    after: ["program", "login-service", "escalations:0"],
  },
  "setup.refused.code-missing": {
    procedure: "setup",
    given: ["linux", "x64", "systemd", "engine", "user:root"],
    command: ["setup"],
    token: false,
    exit: 2,
    steps: until(ALL_SETUP({ fetch: "not_applicable", privileges: "already" }), "pair", "code_missing"),
    after: ["nothing-installed", "hosts:0"],
  },
  "setup.refused.privileges-declined": {
    procedure: "setup",
    given: ["linux", "x64", "systemd", "engine", "user:operator", "sudo-declines"],
    command: ["setup", "--code-stdin"],
    token: true,
    exit: 2,
    steps: until(ALL_SETUP({ fetch: "not_applicable" }), "privileges", "privileges_declined"),
    after: ["nothing-installed", "hosts:0"],
  },
  "setup.refused.no-sudo": {
    procedure: "setup",
    given: ["linux", "x64", "systemd", "engine", "user:operator"],
    command: ["setup", "--code-stdin"],
    token: true,
    exit: 2,
    steps: until(ALL_SETUP({ fetch: "not_applicable" }), "privileges", "privileges_unavailable"),
    after: ["nothing-installed", "hosts:0", "escalations:0"],
  },
  "setup.refused.account-exists": {
    procedure: "setup",
    given: ["linux", "x64", "systemd", "engine", "user:root", "account-of-that-name"],
    command: ["setup", "--code-stdin"],
    token: true,
    exit: 2,
    steps: until(ALL_SETUP({ fetch: "not_applicable", privileges: "already" }), "account", "account_exists"),
    after: ["hosts:0"],
  },
  "setup.refused.limits": {
    procedure: "setup",
    given: ["linux", "x64", "systemd", "engine", "user:root"],
    command: ["setup", "--code-stdin", "--max", "4", "--cpus", "64"],
    token: true,
    exit: 2,
    steps: [...until(ALL_SETUP({ fetch: "not_applicable", privileges: "already" }), "pair", "code_missing").slice(0, -1), ["defaults", "refused", "limits_exceed_measurement"]],
    after: ["nothing-installed", "hosts:0"],
  },
  "setup.refused.adopt-busy": {
    procedure: "setup",
    given: ["linux", "x64", "systemd", "engine", "user:operator", "sudo", "paired-by-hand", "runner-running"],
    command: ["setup"],
    token: false,
    exit: 2,
    steps: until(ALL_SETUP({ fetch: "not_applicable" }), "program", "busy"),
    after: ["nothing-installed", "hosts:1", "runner-kept", "pairing-in-operator-home"],
  },
  "setup.refused.unit-by-hand": {
    procedure: "setup",
    given: ["linux", "x64", "systemd", "engine", "user:operator", "sudo", "unit-by-hand"],
    command: ["setup", "--code-stdin"],
    token: true,
    exit: 2,
    steps: until(ALL_SETUP({ fetch: "not_applicable" }), "existing", "other_worker_running"),
    after: ["unit-by-hand-kept", "hosts:0", "escalations:0"],
  },
  "update.ok": {
    procedure: "update",
    given: ["linux", "x64", "managed-host", "user:service", "release:next"],
    command: ["update", "--to", "<next>", "--sha256", "<sha256 of the next worker>", "--from", "<release>"],
    token: false,
    exit: 0,
    steps: UPDATE_OK,
    after: ["current:next", "known-good:this", "restart-requested"],
  },
  "update.refused.checksum": {
    procedure: "update",
    given: ["linux", "x64", "managed-host", "user:service", "release:tampered"],
    command: ["update", "--to", "<next>", "--from", "<release>"],
    token: false,
    exit: 2,
    steps: [["able", "done"], ["fetch", "done"], ["verify", "refused", "checksum_mismatch"]],
    after: ["current:this", "known-good:this", "nothing-staged"],
  },
  "update.refused.server-checksum": {
    procedure: "update",
    given: ["linux", "x64", "managed-host", "user:service", "release:next"],
    command: ["update", "--to", "<next>", "--sha256", "0000000000000000000000000000000000000000000000000000000000000000", "--from", "<release>"],
    token: false,
    exit: 2,
    steps: [["able", "done"], ["fetch", "done"], ["verify", "refused", "server_checksum_mismatch"]],
    after: ["current:this", "known-good:this", "nothing-staged"],
  },
  "update.refused.not-managed": {
    procedure: "update",
    given: ["linux", "x64", "paired-by-hand", "user:operator"],
    command: ["update", "--to", "<next>"],
    token: false,
    exit: 2,
    steps: [["able", "refused", "layout_not_managed"]],
    after: [],
  },
  "update.refused.drain-with-from": {
    procedure: "update",
    given: ["linux", "x64", "managed-host", "user:service", "release:next"],
    command: ["update", "--to", "<next>", "--from", "<release>", "--drain"],
    token: false,
    exit: 2,
    steps: [["able", "refused", "drain_with_from"]],
    after: ["current:this", "known-good:this", "nothing-staged", "requests:0"],
  },
  "update.refused.below-floor": {
    procedure: "update",
    given: ["linux", "x64", "managed-host", "user:service", "release:next", "floor:above-next"],
    command: ["update", "--to", "<next>", "--from", "<release>"],
    token: false,
    exit: 2,
    steps: [["able", "refused", "below_floor"]],
    after: ["current:this", "known-good:this", "nothing-staged"],
  },
  "update.never-switched": {
    procedure: "update",
    given: ["linux", "x64", "managed-host", "user:service", "switch-cut-short"],
    command: ["update", "guard"],
    token: false,
    exit: 0,
    steps: [],
    after: ["current:this", "known-good:this", "record:never-switched"],
  },
  "remove.ok": {
    procedure: "remove",
    given: ["linux", "x64", "managed-host", "user:operator", "sudo"],
    command: ["remove"],
    token: false,
    exit: 0,
    steps: REMOVE_OK,
    after: ["nothing-installed", "hosts:0", "engine-group-kept", "escalations:1"],
  },
  "remove.again": {
    procedure: "remove",
    given: ["linux", "x64", "systemd", "engine", "user:root"],
    command: ["remove"],
    token: false,
    exit: 0,
    steps: [["drain", "not_applicable"], ["unpair", "not_applicable"], ["stop", "already"], ["containers", "already"], ["service", "already"], ["credential", "already"], ["files", "already"], ["account", "already"], ["report", "done"]],
    after: ["nothing-installed"],
  },
  "remove.refused.runner-running-server-not-asked": {
    procedure: "remove",
    given: ["linux", "x64", "managed-host", "user:root", "revoked-at-server", "runner-running"],
    command: ["remove"],
    token: false,
    exit: 2,
    steps: [["drain", "refused", "busy_declined"]],
    after: ["program", "paired-as-account", "unit-enabled", "unit-active", "runner-kept"],
  },
  "remove.server-not-asked": {
    procedure: "remove",
    given: ["linux", "x64", "managed-host", "user:root", "revoked-at-server"],
    command: ["remove"],
    token: false,
    exit: 0,
    steps: [["drain", "not_applicable"], ["unpair", "not_applicable"], ["stop", "done"], ["containers", "done"], ["service", "done"], ["credential", "done"], ["files", "done"], ["account", "done"], ["report", "warning"]],
    after: ["nothing-installed"],
  },
};

/**
 * What the words of a scenario's `given` and `after` mean. A scenario uses no word that is not here,
 * and another implementation's harness needs nothing but this to set a machine up and to look at it.
 */
export const GLOSSARY: { given: Record<string, string>; after: Record<string, string>; command: Record<string, string> } = {
  given: {
    linux: "The machine runs Linux (`uname -s` says `Linux`).",
    macos: "The machine runs macOS on Apple Silicon, in a native terminal.",
    x64: "`uname -m` says `x86_64`; the processor's flags include the baseline flags and `avx2`.",
    arm64: "`uname -m` says `arm64` (macOS) or `aarch64` (Linux).",
    systemd: "`/run/systemd/system` is a directory: systemd is the service manager.",
    engine: "`docker` is on the PATH; the engine is local, native, and answers root and members of the `docker` group; the `docker` group exists.",
    "user:operator": "The command is typed by an ordinary user (uid 1000) who is not in the `docker` group.",
    "user:root": "The command is typed by the administrator (uid 0).",
    "user:service": "The command is run as the service account, as the service itself would.",
    sudo: "`sudo` is installed and gives this user rights when asked.",
    "sudo-declines": "`sudo` is installed and refuses this user.",
    "account-of-that-name": "An account named `running-man` exists that setup did not create: its home is `/home/running-man`.",
    "managed-host": "Setup has already been run here, as the administrator, with a code the server accepted: the machine is a paired, managed host whose service is running.",
    "paired-by-hand": "The typing user ran `pair` before, and may use the engine: the pairing is in that user's own configuration directory, and nothing else of Running Man is installed.",
    "unit-by-hand": "A unit file of the service's name exists that setup did not write, and the service it defines is active; there is no install record, and no pairing in the typing user's home.",
    "runner-running": "The engine holds one running container that carries Running Man's labels.",
    "revoked-at-server": "The server has revoked this host: it refuses the host's credential.",
    "release:next": "A directory holds the next version's worker for this machine and a `SHA256SUMS` that lists it.",
    "release:tampered": "As `release:next`, but the worker's bytes are not the ones `SHA256SUMS` lists.",
    "floor:above-next": "The release of the worker that runs the command sets a version floor for updates that is above the next version.",
    "switch-cut-short": "The update record in the service account's state directory says a switch to the next version began (`state` is `switched`); `current` and `known-good` were never moved, and the next version is not installed.",
  },
  after: {
    account: "The service account `running-man` exists and is a member of the `docker` group.",
    program: "`current/running-man-worker` exists under the program root.",
    "paired-as-account": "A pairing is stored in the service account's configuration directory.",
    "pairing-in-operator-home": "The pairing made by hand is still in the typing user's configuration directory.",
    "unit-enabled": "The service's unit is enabled.",
    "unit-active": "The service is active.",
    "unit-by-hand-kept": "The unit file holds the bytes it held before, the service is still active, and no command of the service manager was run.",
    "login-service": "The login item's property list exists in the user's `Library/LaunchAgents`.",
    "operator-home-untouched": "The typing user's configuration directory holds no pairing.",
    "nothing-installed": "There is no program root, no unit file, and no account that setup would have made.",
    "nothing-staged": "No staging directory and no directory of the next version exist under the program root.",
    "engine-group-kept": "The `docker` group still exists.",
    "restart-requested": "The file that asks the service to start again is in the service account's state directory.",
    "runner-kept": "The container of `runner-running` is still there: nothing stopped or removed it.",
    "current:this": "`current` points at this version.",
    "current:next": "`current` points at the next version.",
    "known-good:this": "`known-good` points at this version.",
    "record:never-switched": "The update record has ended: `state` is `rolled_back` and `cause` is `never_switched`. The new version was never started, and nothing was put back.",
    "requests:<n>": "The command sent exactly n requests, counting those to the server and those to a release.",
    "hosts:<n>": "The server lists exactly n hosts.",
    "escalations:<n>": "The command started itself through `sudo` exactly n times.",
  },
  command: {
    "<next>": "The version after this one.",
    "<release>": "The directory of `release:next` or `release:tampered`.",
    "<sha256 of the next worker>": "The SHA-256, in hexadecimal, of the next version's worker for this machine.",
  },
};

/**
 * Command lines that hold a pairing code, or any word after `pair` or `setup` (contract §2.1). Each is refused
 * before the command reads, measures, runs or sends anything, whatever the machine is and holds: exit 2, the
 * sentence of `code_as_argument` on standard error, nothing on standard output — no step record, with `--json`
 * too — and the argument never said back. The code is not spent: the server was not asked.
 */
export interface CodeAsArgument {
  name: string;
  /** The command line, after the program's name. `<pairing code>` stands for a code the server would accept. */
  command: string[];
  /** Whether an acceptable code also waits on standard input. It must not be read. */
  token: boolean;
  exit: 2;
  code: "code_as_argument";
  steps: [];
  after: string[];
}
const REFUSED_UNREAD = ["nothing-printed-but-the-sentence", "argument-not-repeated", "requests:0", "commands-run:0", "code-not-read", "not-paired", "hosts:0", "code-still-accepted"];
const asArgument = (name: string, command: string[], token = false): CodeAsArgument => ({ name, command, token, exit: 2, code: "code_as_argument", steps: [], after: REFUSED_UNREAD });
export const CODE_AS_ARGUMENT: CodeAsArgument[] = [
  asArgument("pair, the form of releases before 0.8.0", ["pair", "<pairing code>"]),
  asArgument("pair, the code after an option", ["pair", "--token-store", "file", "<pairing code>"]),
  asArgument("pair, with a code on standard input as well", ["pair", "--code-stdin", "<pairing code>"], true),
  asArgument("pair, a word that is not a code", ["pair", "a-word"]),
  asArgument("setup", ["setup", "<pairing code>"]),
  asArgument("setup, with a code on standard input as well", ["setup", "--code-stdin", "<pairing code>"], true),
  asArgument("setup, machine-readable", ["setup", "--json", "<pairing code>"]),
  asArgument("setup, a word that is not a code", ["setup", "a-word"]),
  asArgument("a code as an option's value", ["pair", "--ca-cert", "<pairing code>"]),
  asArgument("a code after another command", ["status", "<pairing code>"]),
];

const MACHINES: Array<{ name: string; measured: MeasuredMachine }> = [
  { name: "Linux x86-64 with AVX2", measured: { os: "Linux", arch: "x86_64", cpuFlags: [...BASELINE_FLAGS, "avx", "avx2"] } },
  { name: "Linux x86-64 without AVX2", measured: { os: "Linux", arch: "x86_64", cpuFlags: [...BASELINE_FLAGS] } },
  { name: "Linux x86-64 below the baseline", measured: { os: "Linux", arch: "x86_64", cpuFlags: ["sse2", "popcnt"] } },
  { name: "Linux x86-64, flags unreadable", measured: { os: "Linux", arch: "x86_64", cpuFlags: [] } },
  { name: "Linux ARM64 (aarch64)", measured: { os: "Linux", arch: "aarch64" } },
  { name: "Linux ARM64 (arm64)", measured: { os: "Linux", arch: "arm64" } },
  { name: "Linux RISC-V", measured: { os: "Linux", arch: "riscv64" } },
  { name: "macOS on Apple Silicon", measured: { os: "Darwin", arch: "arm64", appleSilicon: true, translated: false } },
  { name: "macOS, a translated terminal", measured: { os: "Darwin", arch: "x86_64", appleSilicon: true, translated: true } },
  { name: "macOS on Intel", measured: { os: "Darwin", arch: "x86_64", appleSilicon: false, translated: false } },
  { name: "FreeBSD", measured: { os: "FreeBSD", arch: "amd64" } },
];

const MEASUREMENTS = [
  [1, 1], [2, 2], [2, 4], [4, 8], [4, 16], [8, 16], [8, 32], [10, 16], [16, 64], [32, 128], [64, 256], [4, 0.5],
].map(([cpus, gib]) => ({ cpus: cpus!, memoryBytes: Math.round(gib! * GIB) }));

// ── The macOS-guest offering (specs/005-macos-jobs): what a Mac reports of it, and why it is declined ─────────

/** What a Mac measured of the kind when nothing holds it: the block proved by data, GitHub reached from a guest. */
const MACOS_REPORT: Record<string, string> = {
  "sep.how": "by_data",
  "sep.control": "reached",
  "sep.host": "not_reached",
  "sep.own": "not_reached",
  "sep.v6": "not_measured",
  "sep.udp53": "not_reached",
  dns: "resolved",
  github: "reached",
  tart: "2.43.0",
  image: "running-man-macos",
  image_memory_mb: "8192",
  guests_running: "0",
  disk_free_gb: "200",
  disk_needed_gb: "40",
  memory: "16.0 + 8.0 + 4.0 = 28.0 of 64.0 GB",
  "guest.version": "15.5",
  "guest.runner_version": "2.330.0",
  probed_at: "1800000000000",
  "sep.observed": "proved",
};
/** What was measured inside the guest that is to run a job: native macOS ARM64, in a virtual machine that is not the Mac, with nothing of the Mac's shared into it. */
const MACOS_GUEST: Record<string, string> = {
  "guest.name": "running-man-rnr_0123456789abcdef",
  "guest.product": "macOS",
  "guest.uname_s": "Darwin",
  "guest.uname_m": "arm64",
  "guest.arm64": "1",
  "guest.translated": "0",
  "guest.vmm": "1",
  "guest.hw": "a".repeat(64),
  "host.hw": "b".repeat(64),
  "guest.shares": "0",
  "guest.runner_magic": MACHO_ARM64_MAGIC,
};
const MAC_HOST: Facts["host"] = { hwOptionalArm64: "1", unameM: "arm64", procTranslated: "0", processArch: "arm64", chip: "Apple M2", os: "darwin" };

export interface MacosCase {
  name: string;
  /** What is true of the Mac, in the words of `macos.json`'s `given`: how an implementation's own tests bring the case about. Empty: a case of the judgement alone. */
  given: string[];
  /** The Mac's side only (an offering's report, a check before any guest), or with what was measured in the guest (a claim). */
  guest: boolean;
  measured: Record<string, string>;
  host?: Facts["host"];
  errors?: Facts["errors"];
}

const without = (measured: Record<string, string>, ...keys: string[]) => Object.fromEntries(Object.entries(measured).filter(([key]) => !keys.includes(key)));
const report = (name: string, given: string[], measured: Record<string, string>): MacosCase => ({ name, given, guest: false, measured });
const claim = (name: string, change: Record<string, string>, drop: string[] = []): MacosCase => ({ name, given: [], guest: true, measured: without({ ...MACOS_REPORT, ...MACOS_GUEST, ...change }, ...drop) });
/** The Mac names its own reason: nothing of a test is said with it. */
const named = (code: MacosHoldCode, given: string[], more: Record<string, string> = {}): MacosCase => report(`decline.${code}`, given, { hold: code, tart: "2.43.0", image: "running-man-macos", ...more });

export const MACOS_GIVEN: Record<string, string> = {
  "enabled": "the owner turned macOS guests on and acknowledged what the guests are for; the image is the one that was pinned; the owner allows 2 guests",
  "tested": "the worker made its test with a test guest since it started",
  "not-acknowledged": "the owner has not acknowledged what the guests are for",
  "limit:0": "the owner allows 0 macOS guests",
  "tart-gone": "the recorded tart program does not answer",
  "softnet-gone": "the recorded softnet program is not there",
  "image-gone": "the recorded image is not in `tart list`",
  "image-changed": "the image's files are not the ones that were pinned",
  "disk-low": "the Mac has less free disk than one guest needs",
  "memory-low": "the Mac's memory does not hold a guest beside what is reserved",
  "mac-reached": "a word sent from the test guest to the Mac arrives although the Mac is blocked",
  "control-lost": "no word sent from the test guest arrives even without the block",
  "dns-fails": "names do not resolve in the test guest",
  "github-unreachable": "github.com does not answer from the test guest",
};

export const MACOS_CASES: MacosCase[] = [
  // What the Mac reports of the offering at every poll.
  report("report.offered", ["enabled", "tested"], without(MACOS_REPORT)),
  report("report.not-tested-yet", ["enabled"], without({ ...MACOS_REPORT, "sep.observed": "no_probe_yet" }, "sep.how", "sep.control", "sep.host", "sep.own", "sep.v6", "sep.udp53", "dns", "github", "probed_at", "guest.version", "guest.runner_version")),
  report("report.nothing-measured", [], {}),
  // Each reason the Mac itself names.
  named("licence_not_acknowledged", ["not-acknowledged"]),
  named("tart_missing", ["enabled", "tart-gone"], { hold_detail: "tart_no_answer" }),
  named("softnet_missing", ["enabled", "softnet-gone"], { hold_detail: "softnet_not_runnable" }),
  named("image_missing", ["enabled", "image-gone"], { hold_detail: "image_not_listed" }),
  named("image_changed", ["enabled", "image-changed"], { hold_detail: "image_fingerprint_differs" }),
  named("limit_zero", ["enabled", "limit:0"]),
  named("disk_low", ["enabled", "disk-low"], { disk_free_gb: "12", disk_needed_gb: "40" }),
  named("memory_insufficient", ["enabled", "memory-low"], { memory: "16.0 + 8.0 + 4.0 = 28.0 of 24.0 GB" }),
  named("test_pending", [], { hold_detail: "guests_present" }),
  named("guest_start_failed", [], { hold_detail: "start_failed" }),
  named("guest_unreachable", [], { hold_detail: "no_answer" }),
  // The server's own: said by the server where two hosts' labels collide, never by a Mac. Read like any other.
  named("label_collision", []),
  // What whoever reads the report requires besides: the block proved by data, and GitHub answering from a guest.
  report("decline.host_reachable_from_guest", ["enabled", "tested", "mac-reached"], { ...MACOS_REPORT, "sep.host": "reached", "sep.observed": "host_reached" }),
  report("decline.host_reachable_from_guest.own-address", [], { ...MACOS_REPORT, "sep.own": "reached", "sep.observed": "own_reached" }),
  report("decline.host_reachable_from_guest.whatever-else-is-said", [], { ...MACOS_REPORT, hold: "limit_zero", "sep.udp53": "reached" }),
  report("decline.host_block_not_measured.no-control", ["enabled", "tested", "control-lost"], { ...MACOS_REPORT, "sep.control": "not_reached", "sep.host": "not_measured", "sep.observed": "control_lost" }),
  report("decline.host_block_not_measured.not-by-data", [], { ...MACOS_REPORT, "sep.how": "by_configuration" }),
  report("decline.guest_dns_unavailable", ["enabled", "tested", "dns-fails"], { ...MACOS_REPORT, dns: "failed" }),
  report("decline.github_unreachable", ["enabled", "tested", "github-unreachable"], { ...MACOS_REPORT, github: "not_reached" }),
  // At a claim: what THIS guest was measured to be, from inside it.
  claim("claim.accepted", {}),
  claim("decline.guest_not_measured", {}, Object.keys(MACOS_GUEST)),
  claim("decline.guest_not_macos", { "guest.product": "Ubuntu", "guest.uname_s": "Linux" }),
  claim("decline.guest_not_arm64", { "guest.uname_m": "x86_64", "guest.arm64": "0" }),
  claim("decline.guest_translated", { "guest.translated": "1" }),
  claim("decline.guest_not_vm", { "guest.vmm": "0" }),
  claim("decline.guest_is_host", { "guest.hw": "b".repeat(64) }),
  claim("decline.guest_host_share", { "guest.shares": "1" }),
  claim("decline.runner_binary_missing", {}, ["guest.runner_magic"]),
  claim("decline.runner_binary_not_arm64", { "guest.runner_magic": "cffaedfe07000001" }),
  // The machine itself, and a measurement that could not be completed.
  { name: "decline.not-apple-silicon", given: [], guest: true, measured: { ...MACOS_REPORT, ...MACOS_GUEST }, host: { ...MAC_HOST, hwOptionalArm64: "0", unameM: "x86_64", processArch: "x64", chip: "Intel" } },
  { name: "decline.translated-worker", given: [], guest: true, measured: { ...MACOS_REPORT, ...MACOS_GUEST }, host: { ...MAC_HOST, procTranslated: "1", processArch: "x64" } },
  { name: "decline.check-incomplete", given: [], guest: true, measured: {}, errors: [{ check: "offering", message: "listing_unreadable" }] },
];

/** A case's facts as a worker sends them for this offering: no engine and no runner image is any part of it. */
export function macosFacts(entry: MacosCase): Facts {
  return {
    host: entry.host ?? MAC_HOST,
    engine: { contextName: null, endpoint: null, dockerHostEnv: null, osType: null, architecture: null, serverVersion: null },
    image: { ref: null, present: null, id: null, repoDigests: [], os: null, architecture: null, pullError: null },
    runnerBinary: { path: null, containerUnameM: null, elfMachine: null },
    errors: entry.errors ?? [],
    measured: entry.measured,
  };
}

/** What each case must be judged as: the hold from the measurements alone, and the verdict on the whole facts. */
export function macosExpected(entry: MacosCase) {
  const verdict = evaluateMacos(macosFacts(entry), { guest: entry.guest });
  const hold = entry.errors?.length ? null : macosHold(entry.measured, entry.guest);
  return {
    hold,
    ...(hold ? { sentence: MACOS_HOLDS[hold.code as MacosHoldCode]?.sentence ?? null, fix: MACOS_HOLDS[hold.code as MacosHoldCode]?.fix ?? null } : {}),
    verdict: { pass: verdict.pass, reasons: verdict.reasons.map((reason) => ({ check: reason.check, code: reason.code })), held: holdOfVerdict(verdict) },
  };
}

export function files(): Record<string, unknown> {
  const out: Record<string, unknown> = {
    "steps.json": {
      results: RESULTS,
      exitCodes: { ok: 0, failed: 1, refused: 2 },
      procedures: Object.fromEntries((Object.keys(STEPS) as Procedure[]).map((procedure) => [procedure, STEPS[procedure]])),
    },
    "reasons.json": Object.fromEntries((Object.keys(REASONS) as ReasonCode[]).sort().map((code) => [code, sentenceTemplate(code)])),
    "constants.json": { lifecycle: LIFECYCLE, proposal: PROPOSAL, rollbackCauses: ROLLBACK_CAUSES, releaseFiles: RELEASE_FILES, baselineFlags: BASELINE_FLAGS },
    "glossary.json": GLOSSARY,
    "vectors/assets.json": MACHINES.map(({ name, measured }) => ({ name, measured, expect: assetFor(measured) })),
    "vectors/code-as-argument.json": CODE_AS_ARGUMENT,
    "vectors/proposal.json": MEASUREMENTS.map((measured) => ({ measured, expect: propose(measured) })),
    "macos.json": {
      offering: MACOS_OFFERING,
      ceiling: GUEST_CEILING,
      keys: MACOS_KEYS,
      reportKeys: MACOS_REPORT_KEYS,
      holds: Object.fromEntries((Object.keys(MACOS_HOLDS) as MacosHoldCode[]).sort().map((code) => [code, MACOS_HOLDS[code]])),
      notes: MACOS_NOTES,
      given: MACOS_GIVEN,
    },
    "vectors/macos-offering.json": MACOS_CASES.map((entry) => ({ name: entry.name, given: entry.given, guest: entry.guest, facts: macosFacts(entry), expect: macosExpected(entry) })),
  };
  for (const [name, scenario] of Object.entries(SCENARIOS)) {
    out[`vectors/${name}.json`] = { name, ...scenario, steps: scenario.steps.map(([step, result, code]) => ({ id: STEPS[scenario.procedure].find((entry) => entry.step === step)!.id, step, result, ...(code ? { code } : {}) })) };
  }
  return out;
}

const text = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/** The paths that are not what this would write, and files that should not be there. */
export function drift(directory = DIRECTORY): string[] {
  const wanted = files();
  const wrong = Object.keys(wanted).filter((name) => !existsSync(join(directory, name)) || readFileSync(join(directory, name), "utf8") !== text(wanted[name]));
  const present = existsSync(directory) ? [...readdirSync(directory).filter((name) => name.endsWith(".json")), ...(existsSync(join(directory, "vectors")) ? readdirSync(join(directory, "vectors")).map((name) => `vectors/${name}`) : [])] : [];
  return [...wrong, ...present.filter((name) => !(name in wanted)).map((name) => `${name} (not generated)`)];
}

if (import.meta.main) {
  if (process.argv.includes("--check")) {
    const wrong = drift();
    if (wrong.length > 0) {
      console.error(`protocol/host-lifecycle/ is not what shared/lifecycle.ts says. Run \`bun scripts/lifecycle-vectors.ts\`.\n${wrong.map((name) => `  ${name}`).join("\n")}`);
      process.exit(1);
    }
    console.log(`protocol/host-lifecycle/: ${Object.keys(files()).length} file(s), as generated.`);
  } else {
    mkdirSync(join(DIRECTORY, "vectors"), { recursive: true });
    const wanted = files();
    for (const [name, value] of Object.entries(wanted)) writeFileSync(join(DIRECTORY, name), text(value));
    console.log(`Wrote ${Object.keys(wanted).length} file(s) to protocol/host-lifecycle/.`);
  }
}
