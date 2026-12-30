/**
 * What is read of a Docker Sandboxes installation before any sandbox is made (contracts/sbx-method.md §3):
 * that the tool is the one recorded, answers this account, and is set so that a job cannot be lent anything of
 * the owner's. Every line is read from the tool; none is changed by the worker. Whatever cannot be read holds
 * the offering — an answer that could not be understood is never taken for the safe one.
 */
import { constants } from "fs";
import { access, lstat, realpath, stat } from "fs/promises";
import { HOLD_NOTES, type HoldNote, type OfferingHold } from "../../shared/separation";
import { MIN_SBX_VERSION, type SbxConfig } from "../engine-config";
import { said, type Sbx } from "./sbx-env";
import { looseAbove } from "./sbx-folder";

export interface CheckLine {
  what: string;
  ok: boolean;
  /** For this machine's own terminal: may hold what a tool printed. Never sent to the server. */
  observed: string;
}

/**
 * A hold as the worker knows it. `detail` is a fixed sentence (or nothing) and `note` its name: the name is
 * all the server is sent beside the code. `local` is what was actually seen — a tool's words, a path — and
 * stays in this machine's log and terminal.
 */
export interface Held extends OfferingHold {
  note: HoldNote | null;
  local: string | null;
}
export const held = (code: string, note: HoldNote | null, local: string | null = null): Held => ({
  code,
  note,
  detail: note === null ? null : HOLD_NOTES[note],
  local: local === null ? null : local.replace(/\s+/g, " ").slice(0, 300),
});

export interface StaticCheck {
  /** The first thing that holds the offering; null when nothing read here does. */
  hold: Held | null;
  /** `sbx <version>`, once the tool has said it. */
  tool: string | null;
  /** What the policy itself says: deny by default, something else, or not read. */
  egress: "limited" | "not_limited" | "not_measured";
  lines: CheckLine[];
}

const newer = (a: string, b: string): number => {
  const [x, y] = [a.split(".").map(Number), b.split(".").map(Number)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
};

const json = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};
/**
 * A list the tool printed, bare or under one of these keys. Null for anything else — also for no output at all:
 * a tool that printed nothing has not said "none", and is never read as if it had.
 */
export const listOf = (stdout: string, ...keys: string[]): unknown[] | null => {
  const value = json(stdout.trim());
  if (Array.isArray(value)) return value;
  if (typeof value !== "object" || value === null) return null;
  for (const key of keys) if (Array.isArray((value as Record<string, unknown>)[key])) return (value as Record<string, unknown[]>)[key]!;
  return null;
};
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const record = (value: unknown): Record<string, unknown> | null => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

/**
 * How many credentials `secret ls --json` lists, of every sort it names: `secrets`, `custom_secrets`,
 * `shadowed_services`, and `env_only_count`. Null unless all four are there as reported — also for no output.
 */
export function storedCount(stdout: string): number | null {
  const read = record(json(stdout.trim()));
  if (read === null) return null;
  // A key this release was not told of may be where a credential is listed: it is not read as "none".
  if (Object.keys(read).some((key) => !["secrets", "custom_secrets", "shadowed_services", "env_only_count"].includes(key))) return null;
  const lists = [read.secrets, read.custom_secrets, read.shadowed_services];
  const count = read.env_only_count;
  if (!lists.every((list) => Array.isArray(list)) || typeof count !== "number" || !Number.isInteger(count) || count < 0) return null;
  return lists.reduce((sum: number, list) => sum + (list as unknown[]).length, 0) + count;
}

const RUNNING = ["running", "up", "active"];
const NOT_RUNNING = ["stopped", "exited", "created", "paused", "dead", "terminated", "removing"];

/**
 * The sandboxes the tool lists, by name and whether each is running: true, false, or null where the tool used a
 * word this release does not know — which is never read as "stopped". Null for the whole: it could not be read.
 */
export function parseSandboxes(stdout: string): Array<{ name: string; running: boolean | null }> | null {
  const list = listOf(stdout, "sandboxes", "items");
  if (list === null) return null;
  const out: Array<{ name: string; running: boolean | null }> = [];
  for (const entry of list) {
    const fields = record(entry);
    const name = fields ? text(fields.name) || text(fields.Name) : "";
    if (!fields || !name) return null;
    const state = (text(fields.status) || text(fields.state) || text(fields.Status) || text(fields.State)).toLowerCase();
    out.push({ name, running: RUNNING.includes(state) ? true : NOT_RUNNING.includes(state) ? false : null });
  }
  return out;
}

/**
 * The program at the recorded path, as it is now. The path is the one the owner's shell resolved — it may be a
 * link a package manager keeps pointing at its newest version — so what it leads to is looked at again at every
 * check: a regular file, runnable, the worker's or the system's, that nobody else can write, under no folder
 * that anybody at all may write.
 */
export async function toolProblem(path: string, uid: number = process.getuid?.() ?? -1): Promise<HoldNote | null> {
  const link = await lstat(path).catch(() => null);
  if (!link) return "tool_not_there";
  const real = await realpath(path).catch(() => null);
  const file = real === null ? null : await stat(real).catch(() => null);
  if (real === null || !file) return "tool_not_there";
  if (!file.isFile()) return "tool_not_regular";
  for (const owner of [link.uid, file.uid]) if (owner !== 0 && owner !== uid) return "tool_other_account";
  if ((file.mode & 0o022) !== 0) return "tool_writable";
  for (const at of new Set([path, real])) if ((await looseAbove(at, uid)) !== null) return "tool_writable";
  return (await access(real, constants.X_OK).then(() => true, () => false)) ? null : "tool_not_runnable";
}

/**
 * `light`: what can turn unsafe between a check and a launch, read without making anything — the tool itself,
 * the network policy, the two SSH-agent settings and the stored credentials. Otherwise everything of §3.
 */
export async function staticCheck(sbx: Sbx, config: SbxConfig, scope: "full" | "light", env: Record<string, string | undefined> = {}): Promise<StaticCheck> {
  const lines: CheckLine[] = [];
  let hold: Held | null = null;
  let tool: string | null = null;
  let egress: StaticCheck["egress"] = "not_measured";
  const note = (what: string, problem: Held | null, observed: string) => {
    lines.push({ what, ok: problem === null, observed });
    hold ??= problem;
    return problem === null;
  };
  const done = (): StaticCheck => ({ hold, tool, egress, lines });

  const fileProblem = await toolProblem(sbx.path);
  if (!note("the `sbx` program", fileProblem ? held("engine_tool_missing", fileProblem, sbx.path) : null, fileProblem ? `${sbx.path}: ${HOLD_NOTES[fileProblem]}` : sbx.path)) return done();

  const version = await sbx.run(["version"]);
  const found = version.exitCode === 0 ? (/(\d+\.\d+\.\d+)/.exec(version.stdout)?.[1] ?? null) : null;
  if (found === null) {
    note("its version", held("engine_tool_missing", "tool_no_version", said(version)), said(version));
    return done();
  }
  tool = `sbx ${found}`;
  if (!note("its version", newer(found, MIN_SBX_VERSION) < 0 ? held("engine_tool_too_old", "tool_too_old", `${found}; at least ${MIN_SBX_VERSION} is needed`) : null, found)) return done();

  if (scope === "full") {
    // Asked, and never started: a daemon this worker started would carry the worker's own environment.
    const daemon = await sbx.run(["daemon", "status"]);
    const up = daemon.exitCode === 0 && !/not running|stopped|inactive/i.test(daemon.stdout);
    if (!note("its daemon is running for this account", up ? null : held("engine_daemon_down", null, said(daemon)), up ? "running" : said(daemon))) return done();

    const diagnose = await sbx.run(["diagnose", "--format", "json"]);
    const checks = diagnose.exitCode === 0 || diagnose.stdout.trim() !== "" ? listOf(diagnose.stdout, "checks", "results") : null;
    const virtual = checks?.map(record).find((entry) => entry !== null && /virtuali[sz]ation/i.test(text(entry.id) || text(entry.name)));
    const verdict = virtual ? Object.values(virtual).filter((value) => typeof value === "string").join(" ").toLowerCase() : "";
    const supported = /\bsupported\b|\bok\b|\bpass(ed)?\b/.test(verdict) && !/unsupported|not supported|fail|unavailable/.test(verdict);
    if (!virtual) {
      if (!note("hardware virtualisation", held("engine_tool_not_usable", "cannot_read_diagnose", said(diagnose)), "not read")) return done();
    } else if (!note("hardware virtualisation", supported ? null : held("virtualisation_unavailable", null, verdict.slice(0, 200)), supported ? "supported" : verdict.slice(0, 80))) return done();

    const listed = await sbx.run(["ls", "--json"]);
    if (listed.exitCode !== 0 || parseSandboxes(listed.stdout) === null) {
      const signIn = listed.exitCode !== 0 && /log ?in|sign ?in|unauthori[sz]ed|not authenticated|401/i.test(`${listed.stderr} ${listed.stdout}`);
      note("signed in", signIn ? held("engine_sign_in_needed", null, said(listed)) : held("engine_tool_not_usable", "cannot_read_sandboxes", said(listed)), signIn ? "not signed in" : "the list of sandboxes could not be read");
      return done();
    }
    note("signed in", null, "sandboxes can be listed");
  }

  // The policy: read at every launch as well, because it is what makes the allow list mean anything.
  const policy = await sbx.run(["policy", "ls", "--format", "json"]);
  const rules = policy.exitCode === 0 ? listOf(policy.stdout, "rules", "policies") : null;
  const names = rules?.map((rule) => text(record(rule)?.name) || text(record(rule)?.id)) ?? null;
  // Outgoing connections are judged on NETWORK rules only. Reported from a Mac with nothing of ours on it: two
  // entries, `default-deny-all` (network, deny) and `local-policy` (filesystem, one allow to read and one to
  // write). Their JSON was not reported, so the sort of an entry is read from a `type` (or `kind`) field and,
  // where there is none, known only for those two reported names. An entry of any other sort, or of none this
  // release can read, is not passed over. Beside the deny-by-default rule a network rule must be one of this
  // host's own sandboxes — recognised by a `sandbox` field naming one — or say itself that it denies: the
  // owner's own "allow" for all sandboxes would apply to a job's sandbox as well.
  const ours = new RegExp(`^rm-${sbx.mark}-[A-Za-z0-9_-]{1,80}$`);
  const sortOf = (fields: Record<string, unknown>): "network" | "filesystem" | null => {
    const said = (text(fields.type) || text(fields.kind)).toLowerCase();
    if (said === "network" || said === "filesystem") return said;
    if (said !== "" || fields.type !== undefined || fields.kind !== undefined) return null;
    const name = text(fields.name) || text(fields.id);
    return name === "default-deny-all" ? "network" : name === "local-policy" ? "filesystem" : null;
  };
  let foreign = 0;
  let unread = 0;
  let denies = false;
  const filesystem: string[] = [];
  for (const rule of rules ?? []) {
    const fields = record(rule);
    if (fields === null) {
      foreign += 1;
      continue;
    }
    if (typeof fields.sandbox === "string" && ours.test(fields.sandbox)) continue;
    const name = text(fields.name) || text(fields.id);
    const sort = sortOf(fields);
    if (sort === "filesystem" && fields.sandbox === undefined) {
      // Not interpreted: what it lets a sandbox read or write of the host is measured from inside, by the mounts.
      const counts = Object.values(fields).filter((value) => Array.isArray(value)).reduce((sum: number, value) => sum + (value as unknown[]).length, 0);
      filesystem.push(`${/^[a-z0-9-]{1,40}$/.test(name) ? name : "(a name not shown)"}: filesystem, ${counts > 0 ? `${counts} entr${counts === 1 ? "y" : "ies"} listed` : "its entries not listed here"}`);
      continue;
    }
    if (sort === null) {
      unread += 1;
      continue;
    }
    if (sort === "network" && name === "default-deny-all" && fields.sandbox === undefined) {
      denies = true;
      continue;
    }
    const decision = (text(fields.decision) || text(fields.action) || text(fields.effect)).toLowerCase();
    if (sort === "network" && fields.sandbox === undefined && decision === "deny") continue;
    foreign += 1;
  }
  if (names === null || names.some((name) => name === "")) {
    if (!note("a network policy is set", held("engine_policy_not_set", "cannot_read_policy", said(policy)), "not read")) return done();
  } else if (names.length === 0) {
    if (!note("a network policy is set", held("engine_policy_not_set", "no_rule"), "none")) return done();
  } else {
    egress = denies && foreign === 0 && unread === 0 ? "limited" : "not_limited";
    if (!note("outgoing connections are denied by default", denies ? null : held("engine_egress_not_limited", "egress_policy"), denies ? "deny by default" : "a policy is set, and its network rule does not deny by default")) return done();
    if (!note("every entry of the policy is of a sort this release can read", unread === 0 ? null : held("engine_egress_not_limited", "policy_unknown_type", `${unread} entr${unread === 1 ? "y" : "ies"}`), unread === 0 ? "network and filesystem only" : `${unread} of another sort: \`sbx policy ls\``)) return done();
    if (!note("no network rule but that one, and those of this host's own sandboxes", foreign === 0 ? null : held("engine_egress_not_limited", "policy_extra_rule", `${foreign} other rule(s)`), foreign === 0 ? "none" : `${foreign} other network rule(s): \`sbx policy ls\``)) return done();
    // Recorded, never judged: the control for what of the host a sandbox can read or write is the list of what
    // is shared in, read inside a test sandbox and inside every job's sandbox.
    for (const line of filesystem) note("the filesystem policy (recorded, not interpreted)", null, line);
  }

  // The owner's SSH agent. On by default; a setting of the whole installation, which the worker never changes.
  // Read as the tool's own JSON (reported, P-SBX-18: `default`, `key`, `requires_restart`, `source`, `type`,
  // `value`), and only its explicit value counts: no output, or another shape, is not "off" and not "unset".
  // The setting takes effect at a restart of the daemon, so `false` here does not show that the RUNNING daemon
  // has it: it is necessary, and the test inside a sandbox (sbx-probe.ts, `host_agent`) is the proof.
  const setting = async (key: string): Promise<{ value: unknown; restart: boolean } | null> => {
    const asked = await sbx.run(["settings", "get", key, "--json"]);
    const read = asked.exitCode === 0 ? record(json(asked.stdout.trim())) : null;
    return read !== null && Object.hasOwn(read, "value") && (read.key === undefined || read.key === key) ? { value: read.value, restart: read.requires_restart === true } : null;
  };
  // A name the program contains and no document explains (reported). It is taken out of every child's
  // environment; that the worker's own environment has it at all means somebody set it for this account.
  const override = (env.SBX_SSH_AGENT_SOCK ?? "") !== "";
  note("no SSH agent socket is named in the worker's own environment", override ? held("host_agent_forwarded", "agent_env_override") : null, override ? "SBX_SSH_AGENT_SOCK is set" : "SBX_SSH_AGENT_SOCK is not set");
  const forwarding = await setting("ssh.agentForwardingEnabled");
  const off = forwarding !== null && (forwarding.value === false || forwarding.value === "false");
  const on = forwarding !== null && (forwarding.value === true || forwarding.value === "true");
  note(
    "SSH agent forwarding is set off",
    off ? null : held("host_agent_forwarded", on ? "forwarding_on" : "cannot_read_setting", forwarding === null ? "ssh.agentForwardingEnabled: not the shape the tool was reported to print" : null),
    off ? `false${forwarding!.restart ? " (the running daemon has it only since its last restart: the test inside a sandbox is what shows it)" : ""}` : on ? "true" : "not read"
  );
  const socket = await setting("ssh.agentSocketPath");
  const unset = socket !== null && socket.value === "";
  note(
    "no SSH agent socket is set to be forwarded",
    unset ? null : held("host_agent_forwarded", socket === null || typeof socket.value !== "string" ? "cannot_read_setting" : "socket_set"),
    unset ? "unset" : socket === null || typeof socket.value !== "string" ? "not read" : "set"
  );

  // Stored credentials: the tool's proxy would add them to a job's requests. Names and counts only, never a
  // value. The reported shape (P-SBX-19) is an object of three lists and a count, and was only ever seen empty —
  // so how a credential for all sandboxes differs in it from one scoped to a single sandbox is NOT known. Until
  // it is, anything stored at all holds the offering; and anything that is not that shape is "could not be read".
  let stored: number | null = 0;
  for (const listing of [["secret", "ls", "--global", "--json"], ["secret", "ls", "--json"]]) {
    const asked = await sbx.run(listing);
    const count = asked.exitCode === 0 ? storedCount(asked.stdout) : null;
    stored = stored === null || count === null ? null : stored + count;
  }
  note(
    "no credential is stored in the tool",
    stored === 0 ? null : held("host_credential_injectable", stored === null ? "cannot_read_secrets" : "secrets_stored", stored === null ? "not the shape the tool was reported to print" : `${stored} stored`),
    stored === null ? "not read" : `${stored} stored`
  );

  // A template of this worker's own holds the runner it was saved with: another runner recorded now is not in it.
  if (config.template !== null && /^running-man-runner:/.test(config.template)) {
    const same = config.runner !== null && config.templateRunner !== null && config.runner.version === config.templateRunner.version && config.runner.sha256 === config.templateRunner.sha256;
    note("the template holds the runner that is recorded", same ? null : held("template_missing", "template_other_runner"), same ? "the same version and SHA-256" : "another runner, or none recorded with it");
  }

  if (scope === "full") {
    if (config.template !== null) {
      const templates = await sbx.run(["template", "ls", "--format", "json"]);
      const list = templates.exitCode === 0 ? listOf(templates.stdout, "templates", "items") : null;
      const there = (list ?? []).some((entry) => [text(record(entry)?.name), text(record(entry)?.tag), text(record(entry)?.reference)].includes(config.template!));
      note("the runner's template is there", there ? null : held("template_missing", list === null ? "cannot_read_templates" : "template_not_listed", config.template), there ? config.template : list === null ? "not read" : "missing");
    } else {
      note("the runner to download is named", config.runner ? null : held("template_missing", "no_runner_recorded"), config.runner ? `${config.runner.version}, verified by SHA-256` : "missing");
    }
  }
  return done();
}
