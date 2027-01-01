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

/** The one word among an entry's own values that is one of these; null when there is none, or more than one. */
const oneOf = (fields: Record<string, unknown>, words: readonly string[]): string | null => {
  const found = new Set(Object.values(fields).filter((value): value is string => typeof value === "string" && words.includes(value)));
  return found.size === 1 ? [...found][0]! : null;
};
const strings = (value: unknown): string[] | null => (Array.isArray(value) && value.every((entry) => typeof entry === "string") ? (value as string[]) : null);

/**
 * `sbx policy ls --format json`, as REPORTED from a Mac running 0.57.0 with nothing of ours on it (not seen by
 * this project): `{"rules":[…]}`, three entries —
 *
 *   resource_type "filesystem:read",  allow, resources ["**"], actions ["fs:mount:read"]
 *   resource_type "filesystem:write", allow, resources ["**"], actions ["fs:mount:read","fs:mount:write"]
 *   resource_type "network",          deny,  resources ["**"], actions ["net:connect:tcp","net:connect:udp"]
 *
 * each with scope "global", applies_to "all", status "active". There is no `type`, `kind` or `sandbox` field.
 *
 * What is read, and nothing else:
 *  - the sort, from `resource_type`: what stands before its first ":" — `network` or `filesystem`;
 *  - allow or deny: the name of that field was not reported, only its value, so it is the one value of the entry
 *    that is exactly "allow" or "deny" (none, or both, is "cannot be read");
 *  - for all sandboxes: `scope` "global" and `applies_to` "all";
 *  - for ONE sandbox, as REPORTED 2027-01-01 from the first real jobs (sbx 0.57.0; not seen by this project):
 *    `scope` and `applies_to` both `"sandbox:<name>"`, and the plain name in `sandbox_id`. Until that report
 *    this release looked for the plain name in `applies_to` — a form nobody had seen — so every rule of a
 *    job's own sandbox counted as somebody else's, and held the kind while that sandbox had its rules
 *    (`ownSandboxOf`, below, says exactly what is accepted now). Any other scope is unknown, and counts as
 *    not ours;
 *  - `status`: only "active" makes a deny count. An allow counts whatever its status — one that is not in
 *    force now may be put in force without the worker hearing of it.
 */
export interface PolicyRead {
  /** A network rule, for all sandboxes, in force, that denies every destination by TCP and by UDP. */
  denies: boolean;
  /** Network rules that allow and are not recognisably one of this host's own sandboxes. */
  foreign: number;
  /** Entries whose sort, or whose allow/deny, could not be read. */
  unread: number;
  /** Filesystem entries: recorded, never judged. */
  filesystem: string[];
  count: number;
}
/**
 * The sandbox a network rule is for, when that is one sandbox and every field that names it says the same:
 *
 *   reported:  scope "sandbox:<name>", applies_to "sandbox:<name>", sandbox_id "<name>"
 *   older:     scope "sandbox",        applies_to "<name>"            (assumed before any report; still read)
 *
 * The name is `sandbox_id` where there is one, else `applies_to` without its `sandbox:`. Then `scope` must be
 * "sandbox" or `sandbox:<that name>`, `applies_to` must be that name with or without the prefix, and a
 * `sandbox_id` or `sandbox` field that is there must be that name exactly. Null for anything else — a rule for
 * all, a scope of another sort, two fields that name two sandboxes: such a rule is never taken for one sandbox's.
 */
export function ownSandboxOf(fields: Record<string, unknown>): string | null {
  const { scope, applies_to: applies, sandbox_id: id, sandbox } = fields;
  if (typeof scope !== "string" || typeof applies !== "string") return null;
  if (id !== undefined && typeof id !== "string") return null;
  if (sandbox !== undefined && typeof sandbox !== "string") return null;
  const name = id ?? (applies.startsWith("sandbox:") ? applies.slice("sandbox:".length) : applies);
  if (name === "" || name === "all" || name.includes(":")) return null;
  if (scope !== "sandbox" && scope !== `sandbox:${name}`) return null;
  if (applies !== name && applies !== `sandbox:${name}`) return null;
  if (sandbox !== undefined && sandbox !== name) return null;
  return name;
}

export function readPolicy(stdout: string, mark: string): PolicyRead | null {
  const rules = record(json(stdout.trim()))?.rules;
  if (!Array.isArray(rules)) return null;
  // Every sandbox this host makes — a runner's, a check's stand-ins, the one a template is built in — is named so.
  const ours = new RegExp(`^rm-${mark}-[A-Za-z0-9_-]{1,80}$`);
  const read: PolicyRead = { denies: false, foreign: 0, unread: 0, filesystem: [], count: rules.length };
  for (const rule of rules) {
    const fields = record(rule);
    const sort = fields === null ? "" : text(fields.resource_type).split(":")[0]!;
    if (fields === null || (sort !== "network" && sort !== "filesystem")) {
      read.unread += 1;
      continue;
    }
    const decision = oneOf(fields, ["allow", "deny"]);
    const resources = strings(fields.resources);
    if (sort === "filesystem") {
      // Not interpreted. Only words the worker itself knows are shown; a path the tool lists is counted.
      const access = /^filesystem:(read|write)$/.exec(text(fields.resource_type))?.[1] ?? "access of a sort not shown";
      read.filesystem.push(`${access}: ${decision ?? "allow or deny not read"}, ${resources === null ? "its resources not read" : resources.length === 1 && resources[0] === "**" ? "every path (`**`)" : `${resources.length} path(s)`}`);
      continue;
    }
    if (decision === null) {
      read.unread += 1;
      continue;
    }
    const all = fields.scope === "global" && fields.applies_to === "all";
    if (decision === "deny") {
      const actions = strings(fields.actions) ?? [];
      // Recognised by what it is, not by what it is called. Any other deny widens nothing and is passed over.
      if (all && fields.status === "active" && resources?.length === 1 && resources[0] === "**" && actions.includes("net:connect:tcp") && actions.includes("net:connect:udp")) read.denies = true;
      continue;
    }
    // A rule of a sandbox that is not this host's, or for all sandboxes, would apply where a job runs or was put
    // there by somebody else: it counts, and holds. A rule of one of this host's own sandboxes is its allow list.
    const one = all ? null : ownSandboxOf(fields);
    if (one === null || !ours.test(one)) read.foreign += 1;
  }
  return read;
}

/**
 * `sbx template ls --format json`, as REPORTED (0.57.0): a bare list of
 * `{id, repository, tag, digest, flavor, created_at, size}` — no `name`, no `reference`; `repository` fully
 * qualified ("docker.io/library/sandbox-kit-assembled"). Null for anything else: an object, an entry without a
 * `repository` and a `tag`, no output.
 */
export interface ListedTemplate {
  repository: string;
  tag: string;
  id: string | null;
  digest: string | null;
}
const IMAGE_ID = /^[A-Za-z0-9:._-]{1,128}$/;
export function parseTemplates(stdout: string): ListedTemplate[] | null {
  const list = json(stdout.trim());
  if (!Array.isArray(list)) return null;
  const out: ListedTemplate[] = [];
  for (const entry of list) {
    const fields = record(entry);
    if (fields === null || typeof fields.repository !== "string" || fields.repository === "" || typeof fields.tag !== "string" || fields.tag === "") return null;
    const safe = (value: unknown) => (typeof value === "string" && IMAGE_ID.test(value) ? value : null);
    out.push({ repository: fields.repository, tag: fields.tag, id: safe(fields.id), digest: safe(fields.digest) });
  }
  return out;
}
/** `repository:tag`, for a terminal: only if both are plain names — never free text of the tool's. */
export const shownTemplate = (entry: ListedTemplate): string => (/^[a-z0-9][a-z0-9._/-]{0,120}$/.test(entry.repository) && /^[A-Za-z0-9._-]{1,100}$/.test(entry.tag) ? `${entry.repository}:${entry.tag}` : "(an entry whose name is not shown)");
/**
 * What a template name is looked for as. A name without a "/" — the worker's own `running-man-runner:<x.y.z>`
 * — is the repository `<name>` or `docker.io/library/<name>`, and no other prefix; a name with a "/" is that
 * repository as written. The tag is the one written, exactly. A name without a tag is looked for under no tag:
 * it matches nothing, and holds.
 */
export const templateForms = (name: string): { repositories: string[]; tag: string | null } => {
  const at = name.lastIndexOf(":");
  const [repository, tag] = at > 0 && !name.slice(at).includes("/") ? [name.slice(0, at), name.slice(at + 1)] : [name, null];
  return { repositories: repository.includes("/") ? [repository] : [repository, `docker.io/library/${repository}`], tag };
};
export const findTemplate = (list: ListedTemplate[], name: string): ListedTemplate[] => {
  const { repositories, tag } = templateForms(name);
  return tag === null ? [] : list.filter((entry) => repositories.includes(entry.repository) && entry.tag === tag);
};
/** The second image the tool keeps of a saved template (reported: `docker.io/library/sandbox-kit-assembled`, a 16-hex tag). */
export const isKit = (entry: ListedTemplate): boolean => entry.repository === "sandbox-kit-assembled" || entry.repository === "docker.io/library/sandbox-kit-assembled";

/**
 * The line that counts the tool's own images. It is no finding: the tool makes such an image when a sandbox is
 * made (reported 2027-01-01: one with the first sandbox from the stock kit, one more with the first from a saved
 * template), so the line appearing is not "something read of the tool changed", and owes no full check.
 */
export const KITS_LINE = "second images of saved templates the tool keeps (counted, not judged)";

const RUNNING = ["running", "up", "active"];
export const NOT_RUNNING = ["stopped", "exited", "created", "paused", "dead", "terminated", "removing"];

/**
 * The sandboxes the tool lists, by name and whether each is running: true, false, or null where the tool used a
 * word this release does not know — which is never read as "stopped". Null for the whole: it could not be read.
 */
export function parseSandboxes(stdout: string): Array<{ name: string; running: boolean | null }> | null {
  // Reported: a bare list (`[]` with nothing there). An object around it was never seen, and is not read.
  const list = json(stdout.trim());
  if (!Array.isArray(list)) return null;
  const out: Array<{ name: string; running: boolean | null }> = [];
  for (const entry of list) {
    const fields = record(entry);
    const name = fields ? text(fields.name) : "";
    if (!fields || !name) return null;
    // REPORTED 2027-01-01: the field is `status`, and the words seen are "running" and "stopped" (also for a
    // sandbox just made). The other words listed were not seen: a word that is not listed is "cannot tell".
    const state = (text(fields.status) || text(fields.state)).toLowerCase();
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
    // Reported: exit 0 with "Status: running". It has to SAY that it runs; an exit status alone is not read as it.
    const up = daemon.exitCode === 0 && /\brunning\b/i.test(daemon.stdout) && !/not running|stopped|inactive/i.test(daemon.stdout);
    if (!note("its daemon is running for this account", up ? null : held("engine_daemon_down", null, said(daemon)), up ? "running" : said(daemon))) return done();

    // Reported (0.57.0): `{version, checks[21], summary}`, each check with an id and one of pass / warn / skip.
    // ONE of them is read: `virtualization`, by that exact id. The others say nothing the worker relies on —
    // the daemon, the sign-in and the network policy are each measured directly, above and below — so a warn or
    // a skip on any of them holds nothing. The name of the field that carries the status was not reported: it
    // is the one value of the entry that is one of the status words.
    const diagnose = await sbx.run(["diagnose", "--format", "json"]);
    const checks = record(json(diagnose.stdout.trim()))?.checks;
    const virtual = Array.isArray(checks) ? checks.map(record).filter((entry) => entry !== null && entry.id === "virtualization") : [];
    const verdict = virtual.length === 1 ? oneOf(virtual[0]!, ["pass", "warn", "skip", "fail", "error"]) : null;
    if (verdict === null) {
      if (!note("hardware virtualisation", held("engine_tool_not_usable", "cannot_read_diagnose", said(diagnose)), "not read")) return done();
    } else if (!note("hardware virtualisation", verdict === "pass" ? null : held("virtualisation_unavailable", null, verdict), verdict === "pass" ? "supported" : `the tool's own check says: ${verdict}`)) return done();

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
  // Outgoing connections are judged on NETWORK rules only (`readPolicy`, above, says what is read of an entry).
  // Beside the rule that denies everything, a network rule that allows must be one of this host's own
  // sandboxes: the owner's own "allow" for all sandboxes would apply to a job's sandbox as well.
  const read = policy.exitCode === 0 ? readPolicy(policy.stdout, sbx.mark) : null;
  if (read === null) {
    if (!note("a network policy is set", held("engine_policy_not_set", "cannot_read_policy", said(policy)), "not read")) return done();
  } else if (read.count === 0) {
    if (!note("a network policy is set", held("engine_policy_not_set", "no_rule"), "none")) return done();
  } else {
    const { denies, foreign, unread } = read;
    egress = denies && foreign === 0 && unread === 0 ? "limited" : "not_limited";
    if (!note("every entry of the policy can be read", unread === 0 ? null : held("engine_egress_not_limited", "policy_unknown_type", `${unread} entr${unread === 1 ? "y" : "ies"}`), unread === 0 ? "network and filesystem entries only, each saying allow or deny" : `${unread} of another sort, or not saying allow or deny: \`sbx policy ls\``)) return done();
    if (!note("outgoing connections are denied by default", denies ? null : held("engine_egress_not_limited", "egress_policy"), denies ? "a network rule for all sandboxes, in force, denies every destination" : "no network rule for all sandboxes, in force, denies every destination by TCP and UDP")) return done();
    if (!note("no network rule allows anything but those of this host's own sandboxes", foreign === 0 ? null : held("engine_egress_not_limited", "policy_extra_rule", `${foreign} other rule(s)`), foreign === 0 ? "none" : `${foreign} other network rule(s) that allow: \`sbx policy ls\``)) return done();
    // Recorded, never judged. The tool's default was reported to allow every path to read and to write: what a
    // sandbox really holds of this machine is therefore decided by what is shared INTO it, and that is the
    // control — the worker passes no folder, and reads the mounts inside a test sandbox and every job's sandbox.
    for (const line of read.filesystem) note("the filesystem policy (recorded, not interpreted)", null, line);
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
    const templates = await sbx.run(["template", "ls", "--format", "json"]);
    const list = templates.exitCode === 0 ? parseTemplates(templates.stdout) : null;
    if (config.template !== null) {
      const found = list === null ? [] : findTemplate(list, config.template);
      const forms = templateForms(config.template);
      const looked = `looked for ${forms.repositories.map((repository) => `${repository}:${forms.tag ?? "(no tag)"}`).join(" or ")}`;
      if (found.length !== 1) {
        note("the runner's template is there", held("template_missing", list === null ? "cannot_read_templates" : "template_not_listed", config.template), list === null ? "not read" : `${found.length === 0 ? "missing" : "listed more than once"}: ${looked}; listed: ${list.map(shownTemplate).join(", ") || "nothing"}`);
      } else {
        note("the runner's template is there", null, shownTemplate(found[0]!));
        // A template of the worker's own is the image it was seen to save: another image under the same name is not.
        const saved = /^running-man-runner:/.test(config.template) ? config.templateImage : null;
        if (saved !== null) {
          const same = saved.id === found[0]!.id && saved.digest === found[0]!.digest;
          note("the template is the image that was saved", same ? null : held("template_missing", "template_other_image"), same ? "the same id and digest" : "another id or digest than at the save: `running-man-worker engine sbx template --remove`, then save it again");
        }
      }
    } else {
      note("the runner to download is named", config.runner ? null : held("template_missing", "no_runner_recorded"), config.runner ? `${config.runner.version}, verified by SHA-256` : "missing");
    }
    // Images the tool keeps of saved templates. Counted, and never removed unless this host's own command made them.
    if (list !== null) {
      const kits = list.filter(isKit).length;
      if (kits > 0) note(KITS_LINE, null, `${kits}: \`sbx template ls\``);
    }
  }
  return done();
}
