/**
 * The host lifecycle as data (specs/009-host-setup/contracts/host-lifecycle.md): the steps of setup,
 * update and removal, their order, who carries each out, the results a step may report and every
 * reason one may refuse with, with its sentence. The command line follows it; `protocol/host-lifecycle/`
 * is generated from it, for an implementation in another language to be tested against.
 */

export const RESULTS = ["done", "already", "not_applicable", "warning", "refused", "failed"] as const;
export type StepResult = (typeof RESULTS)[number];
export const ENDS_PROCEDURE: readonly StepResult[] = ["refused", "failed"];

export type Procedure = "setup" | "update" | "remove";
export type Carrier = "script" | "worker";

export interface StepDefinition {
  /** `S1`, `U4`, `X9`: its place in the contract. */
  id: string;
  step: string;
  title: string;
  by: Carrier;
  refusals: readonly ReasonCode[];
}

/** What was measured, for a reason's sentence. Every value is text that was already scrubbed or holds no secret. */
export type Measured = Record<string, string | number | undefined>;

const said = (measured: Measured, key: string, otherwise = "unknown"): string => {
  const value = measured[key];
  return value === undefined || value === "" ? otherwise : String(value);
};

const REMOVAL_COMMAND = "sudo running-man-worker remove";
const BY_HAND = "docs/linux-worker.md has the way by hand";

/** One function per reason, taking what was measured (contract §5). The identifiers are stable; the sentences are the product's wording. */
export const REASONS = {
  unsupported_os: (m: Measured) => `This is ${said(m, "os")}. A runner host is Linux or macOS.`,
  unsupported_arch: (m: Measured) => `This machine reports ${said(m, "arch")}. A runner host is x64 or ARM64.`,
  not_apple_silicon: (m: Measured) => `This Mac is not Apple Silicon (${said(m, "measured")}). A Mac host needs it.`,
  translated: (m: Measured) => `This terminal runs under translation (${said(m, "measured")}). Open a native one.`,
  cpu_too_old: (m: Measured) => `This processor (${said(m, "model")}) lacks ${said(m, "flags")}. The worker needs them.`,
  no_service_manager: () => `No systemd was found (/run/systemd/system). The worker can be run by hand: ${BY_HAND}.`,
  engine_missing: () =>
    "No container engine was found (`docker` is not on the PATH). Install Docker Engine first; Running Man does not install it.",
  engine_not_answering: (m: Measured) => `\`docker info\` did not answer: ${said(m, "message")}.`,
  release_not_found: (m: Measured) => `There is no release v${said(m, "version")} of Running Man. The one-line setup needs a published release.`,
  asset_missing: (m: Measured) => `Release v${said(m, "version")} has no worker for this machine (${said(m, "asset")}).`,
  download_failed: (m: Measured) => `Could not download ${said(m, "asset")}: ${said(m, "message")}.`,
  no_route_to_release: () => `This machine cannot reach GitHub's release downloads. ${BY_HAND}.`,
  checksum_mismatch: (m: Measured) =>
    `${said(m, "asset")} does not match SHA256SUMS of v${said(m, "version")}. Nothing was run. The download was deleted.`,
  checksum_missing: (m: Measured) => `SHA256SUMS of v${said(m, "version")} does not list ${said(m, "asset")}.`,
  server_checksum_mismatch: (m: Measured) =>
    `${said(m, "asset")} of v${said(m, "version")} is not the one this server was built with. Nothing was run. The download was deleted.`,
  not_runnable: (m: Measured) => `The verified worker does not run on this machine: ${said(m, "message")}.`,
  wrong_version: (m: Measured) => `The worker says it is ${said(m, "actual")}, not ${said(m, "expected")}.`,
  credential_refused: (m: Measured) =>
    `This machine is paired as ${said(m, "host")}, and the server no longer accepts that pairing. Remove it first: \`${REMOVAL_COMMAND}\`.`,
  other_worker_running: (m: Measured) => `A worker that this command did not install is running here (${said(m, "pid")}). Stop it first.`,
  privileges_unavailable: (m: Measured) => `This needs administrator rights and there is no \`sudo\`. As root, run: ${said(m, "command")}`,
  privileges_declined: () => "Administrator rights were not given. Nothing was changed.",
  account_exists: (m: Measured) =>
    `An account named ${said(m, "name")} exists and was not created by setup. Choose another with \`--account <name>\`.`,
  engine_group_missing: (m: Measured) =>
    `There is no \`docker\` group, or the engine's socket is not its (${said(m, "measured")}). Setup does not change the engine's configuration.`,
  busy: (m: Measured) => `A runner is busy on this host (${said(m, "job", "a job")}). Drain the host first, or wait.`,
  drain_unsupported: () =>
    "This server is older and cannot drain a host for an update. Nothing was changed. Without `--drain`, `update --wait` switches when the host holds no runner: drain it in the dashboard first and resume it afterwards.",
  drain_refused: (m: Measured) => `The server did not take the update: ${said(m, "message")} Nothing was changed.`,
  cannot_sign: (m: Measured) => `macOS will not run the worker and it could not be signed here: ${said(m, "message")}.`,
  engine_denied: (m: Measured) => `The account ${said(m, "name")} cannot use the container engine: ${said(m, "message")}.`,
  engine_remote: (m: Measured) => `The container engine is not on this machine (${said(m, "measured")}). A runner host uses a local engine.`,
  engine_not_native: (m: Measured) =>
    `The container engine does not run ${said(m, "arch")} natively (${said(m, "measured")}). Runners are never emulated.`,
  nothing_offered: () => "This machine and its engine cannot run a runner natively, so there is nothing to offer.",
  code_missing: () => "No pairing code was given. Ask for a command in the dashboard.",
  // Not a step's refusal: said before any step, and before anything is sent (contract §2.1).
  code_as_argument: () =>
    [
      "A pairing code is never accepted on a command line. Nothing was sent to the server and nothing was paired.",
      "An argument can be read by other users of this machine while the command runs, and is kept in the shell's history. Treat the code as exposed: ask the dashboard for a new command, which makes the old code stop working.",
      "Then give the new code one of these ways:",
      `  running-man-worker pair               asks for the code and does not show it`,
      `  running-man-worker pair --code-stdin  reads the code from standard input`,
      `  running-man-worker setup              installs the worker as a service and pairs it; it takes the code the same two ways`,
    ].join("\n"),
  pairing_invalid: (m: Measured) => said(m, "message", "This pairing code is not valid. Ask for a new command in the dashboard."),
  pairing_expired: (m: Measured) => said(m, "message", "This pairing code has expired. Ask for a new command in the dashboard."),
  pairing_used: (m: Measured) => said(m, "message", "This pairing code has already been used. Ask for a new command in the dashboard."),
  machine_already_paired: (m: Measured) => said(m, "message", "This machine is already paired. Revoke that host in the dashboard first."),
  host_ceiling: (m: Measured) => said(m, "message", "The server has as many hosts as it allows."),
  name_taken: (m: Measured) => said(m, "message", "Another host has that name."),
  label_taken: (m: Measured) => said(m, "message", "Another host has that label."),
  server_unreachable: (m: Measured) => `Could not reach ${said(m, "url", "the server")}: ${said(m, "message")}.`,
  credential_store_unusable: (m: Measured) => said(m, "message", "The login Keychain cannot be used."),
  limits_exceed_measurement: (m: Measured) => said(m, "message", "These limits exceed what the machine measured."),
  service_install_failed: (m: Measured) => `The service could not be installed: ${said(m, "message")}.`,
  layout_not_managed: () => "This worker was installed by hand. Run the setup command once: it keeps the pairing.",
  service_not_managed: () => "This worker was installed by hand. Run the setup command once: it keeps the pairing.",
  program_not_writable: (m: Measured) => `The worker cannot replace its own program (${said(m, "path")}, owned by ${said(m, "owner")}).`,
  update_in_progress: (m: Measured) => `An update to ${said(m, "version")} is in progress on this host.`,
  already_current: (m: Measured) => `This host already runs ${said(m, "version")}.`,
  // Only for an instruction from the server: on the machine, naming a version with `--to` is asking for it.
  downgrade_refused: (m: Measured) =>
    `This host runs ${said(m, "running")}, and ${said(m, "version")} is older. An older version is installed only when it is asked for as one.`,
  // The floor is a constant of a release (`UPDATE_FLOOR`), or what the server's release says in `hello`: the higher of the two the worker knows.
  below_floor: (m: Measured) =>
    `${said(m, "version")} is below ${said(m, "floor")}, the lowest version a host may be moved to: a release that fixes a vulnerability in the worker set that floor. Update to ${said(m, "floor")} or later.`,
  // `--drain` hands the update to the running service, which fetches from the release itself: carried files would be verified and thrown away.
  drain_with_from: () =>
    "`--drain` and `--from` cannot be used together: with `--drain` the running service fetches the version from the release itself, so the carried files would be verified and thrown away. Nothing was changed. On a host that cannot fetch the release: drain it in the dashboard, run `update --from <directory> --wait`, and resume it afterwards.",
  no_space: (m: Measured) => `Not enough space in ${said(m, "path")} for the new version.`,
  credential_unreadable: () => "The new worker could not read the pairing.",
  refused_by_server: () => "The server did not accept the new worker.",
  busy_declined: () => "A job is running and removal was not confirmed. Nothing was changed.",
} as const satisfies Record<string, (measured: Measured) => string>;

export type ReasonCode = keyof typeof REASONS;
export const REASON_CODES = Object.keys(REASONS) as ReasonCode[];
export const isReasonCode = (value: unknown): value is ReasonCode => typeof value === "string" && value in REASONS;
export const sentence = (code: ReasonCode, measured: Measured = {}): string => REASONS[code](measured);

/** What a sentence is built from, for the machine-readable form: the placeholders named in angle brackets. */
export function sentenceTemplate(code: ReasonCode): { template: string; placeholders: string[] } {
  const placeholders: string[] = [];
  const template = REASONS[code](
    new Proxy({} as Measured, {
      get: (_, key) => {
        if (typeof key !== "string") return undefined;
        if (!placeholders.includes(key)) placeholders.push(key);
        return `<${key}>`;
      },
    })
  );
  return { template, placeholders };
}

const FETCH: readonly ReasonCode[] = ["release_not_found", "asset_missing", "download_failed", "no_route_to_release"];
const VERIFY: readonly ReasonCode[] = ["server_checksum_mismatch", "checksum_mismatch", "checksum_missing"];

export const STEPS: Record<Procedure, readonly StepDefinition[]> = {
  setup: [
    { id: "S1", step: "platform", title: "Platform", by: "script", refusals: ["unsupported_os", "unsupported_arch", "not_apple_silicon", "translated", "cpu_too_old", "no_service_manager"] },
    { id: "S2", step: "engine", title: "Engine", by: "script", refusals: ["engine_missing", "engine_not_answering"] },
    { id: "S3", step: "fetch", title: "Fetch", by: "script", refusals: FETCH },
    { id: "S4", step: "verify", title: "Checksum", by: "script", refusals: VERIFY },
    { id: "S5", step: "runnable", title: "Runs here", by: "script", refusals: ["not_runnable", "wrong_version"] },
    { id: "S6", step: "existing", title: "Existing install", by: "worker", refusals: ["other_worker_running"] },
    { id: "S7", step: "privileges", title: "Administrator rights", by: "worker", refusals: ["privileges_unavailable", "privileges_declined"] },
    { id: "S8", step: "account", title: "Service account", by: "worker", refusals: ["account_exists", "engine_group_missing"] },
    { id: "S9", step: "program", title: "Program", by: "worker", refusals: ["busy", "cannot_sign"] },
    { id: "S10", step: "offer", title: "Offer", by: "worker", refusals: ["engine_denied", "engine_remote", "engine_not_native", "nothing_offered"] },
    {
      id: "S11",
      step: "pair",
      title: "Pair",
      by: "worker",
      refusals: ["credential_refused", "code_missing", "pairing_invalid", "pairing_expired", "pairing_used", "machine_already_paired", "host_ceiling", "name_taken", "label_taken", "server_unreachable", "credential_store_unusable"],
    },
    { id: "S12", step: "defaults", title: "Limits", by: "worker", refusals: ["limits_exceed_measurement"] },
    { id: "S13", step: "service", title: "Service", by: "worker", refusals: ["service_install_failed"] },
    { id: "S14", step: "contact", title: "Contact", by: "worker", refusals: [] },
  ],
  update: [
    { id: "U1", step: "able", title: "Able to update", by: "worker", refusals: ["drain_with_from", "drain_unsupported", "layout_not_managed", "service_not_managed", "program_not_writable", "update_in_progress", "already_current", "downgrade_refused", "below_floor"] },
    { id: "U2", step: "fetch", title: "Fetch", by: "worker", refusals: [...FETCH, "cpu_too_old", "no_space"] },
    { id: "U3", step: "verify", title: "Checksum", by: "worker", refusals: VERIFY },
    { id: "U4", step: "selftest", title: "Self-test", by: "worker", refusals: ["not_runnable", "wrong_version", "credential_unreadable", "refused_by_server", "server_unreachable"] },
    { id: "U5", step: "quiesce", title: "No runner held", by: "worker", refusals: ["busy", "drain_unsupported", "drain_refused"] },
    { id: "U6", step: "switch", title: "Switch", by: "worker", refusals: [] },
    { id: "U7", step: "restart", title: "Restart", by: "worker", refusals: [] },
    { id: "U8", step: "confirm", title: "Confirm", by: "worker", refusals: [] },
    { id: "U9", step: "rollback", title: "Roll back", by: "worker", refusals: [] },
  ],
  remove: [
    { id: "X1", step: "drain", title: "Drain", by: "worker", refusals: ["privileges_unavailable", "privileges_declined", "busy_declined"] },
    { id: "X2", step: "unpair", title: "Unpair", by: "worker", refusals: [] },
    { id: "X3", step: "stop", title: "Stop the service", by: "worker", refusals: [] },
    { id: "X4", step: "containers", title: "Containers", by: "worker", refusals: [] },
    { id: "X5", step: "service", title: "Service", by: "worker", refusals: [] },
    { id: "X6", step: "credential", title: "Credential", by: "worker", refusals: [] },
    { id: "X7", step: "files", title: "Files", by: "worker", refusals: [] },
    { id: "X8", step: "account", title: "Service account", by: "worker", refusals: [] },
    { id: "X9", step: "report", title: "Report", by: "worker", refusals: [] },
  ],
};

export const stepOf = (procedure: Procedure, step: string): StepDefinition & { index: number; of: number } => {
  const steps = STEPS[procedure];
  const index = steps.findIndex((candidate) => candidate.step === step);
  if (index < 0) throw new Error(`The contract has no step "${step}" in ${procedure}.`);
  return { ...steps[index]!, index: index + 1, of: procedure === "update" ? 7 : steps.length };
};

/**
 * How an update that was recorded as switching ended without being confirmed. `never_switched` is the one that is
 * no roll-back: the new program was never started and the host never left the version it had.
 */
export const ROLLBACK_CAUSES = ["did_not_start", "no_contact", "credential_unreadable", "refused_by_server", "by_hand", "never_switched"] as const;
export type RollbackCause = (typeof ROLLBACK_CAUSES)[number];

/** One record per step (contract §1). No record ever holds the pairing code or the host credential. */
export interface StepRecord {
  procedure: Procedure;
  step: string;
  index: number;
  of: number;
  result: StepResult;
  code?: ReasonCode;
  detail: string;
  /** What the step created or altered, as `kind:path-or-name`. */
  changed: string[];
}

/** The line a person reads: `[ 4/14] Checksum: done — …`. */
export function stepLine(record: StepRecord): string {
  const width = String(record.of).length;
  const title = STEPS[record.procedure].find((step) => step.step === record.step)?.title ?? record.step;
  const result = record.result.replace("_", " ") + (record.code ? ` [${record.code}]` : "");
  return `[${String(record.index).padStart(width)}/${record.of}] ${title}: ${result}${record.detail ? ` — ${record.detail}` : ""}`;
}

/** Exit codes of the command line (contract §1): 0, 2 refused, 1 failed. */
export const exitCodeOf = (records: readonly Pick<StepRecord, "result">[]): 0 | 1 | 2 =>
  records.some((record) => record.result === "failed") ? 1 : records.some((record) => record.result === "refused") ? 2 : 0;

/** Timings and places every implementation shares (contract §3, worker-cli "Files"). */
export const LIFECYCLE = {
  guardMaxStarts: 3,
  guardRollbackAfterMs: 5 * 60_000,
  selfRollbackAfterMs: 3 * 60_000,
  contactWaitMs: 60_000,
  keptVersions: 2,
  updateRecordKeptMs: 7 * 24 * 60 * 60_000,
  account: "running-man",
  engineGroup: "docker",
  unitName: "running-man-worker.service",
  linux: {
    programRoot: "/opt/running-man",
    accountHome: "/var/lib/running-man",
    unitPath: "/etc/systemd/system/running-man-worker.service",
    binLink: "/usr/local/bin/running-man-worker",
  },
  macos: { programRoot: "~/Library/Application Support/running-man" },
  program: "running-man-worker",
} as const;

/** Said before administrator rights are asked for, in the guides and in the dashboard (FR-037). */
export const ROOT_EQUIVALENCE = (account: string): string =>
  `The worker runs as a user of its own, \`${account}\`, which is added to the \`docker\` group. ` +
  "Anyone who can use Docker on a machine can take control of it. Use this machine for runners only.";

/** What the checks prove (contracts/release-assets.md §4): the sentence the dialog and the guides carry. */
export const TRUST_SENTENCE =
  "The command checks the setup script, and the script checks the release's checksums, against values this server was built with; " +
  "the worker is then checked against those checksums. A download that was altered, or a release changed after this server was built, is refused. " +
  "It does not show that the release was built correctly in the first place; its build provenance can be checked by hand (`gh attestation verify`).";
