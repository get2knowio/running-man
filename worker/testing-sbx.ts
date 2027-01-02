/**
 * Test helper: a Mac whose owner has Docker Sandboxes, as a scripted `sbx` beside the scripted Mac
 * (worker/testing.ts). It keeps what the real tool was reported to keep — sandboxes by name, rules per
 * sandbox, settings, stored credentials — and answers the commands of contracts/sbx-method.md. A `curl` run
 * "inside" a sandbox really connects to the worker's listener and really sends its data when, and only when,
 * the scenario says that path is open: the probe is judged by what arrives, here as on a Mac.
 */
import { createHash } from "crypto";
import { chmodSync, mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import type { CommandResult, RunOptions } from "./exec";
import { SCRIPTS, type ScriptName } from "./methods/sbx-env";
import { FakeMac } from "./testing";

export const FAKE_LAN = "127.0.0.2";
const PEER_ADDRESS = "10.99.0.2";

interface Sandbox {
  running: boolean;
  /** Whether it was ever started: the list shows more of a sandbox that was (reported 2027-01-01). */
  started?: boolean;
  /** The template it was made from; null: the stock kit. */
  from?: string | null;
  rules: Set<string>;
  /** The names that were allowed together by ONE command, where the tool keeps such a command as one rule (`commaList` "one"). */
  together?: string[][];
  /** The folder it was given, and the directory the command was run in. */
  ws: string | null;
  cwd: string | undefined;
  hasRunner: boolean;
  listener: boolean;
  job: boolean;
  inner: string | null;
}

export type Leak = "lan" | "loopback" | "direct" | "rule" | "peer";

/** A rule's id as the tool prints it (reported: a UUID). */
const RULE_ID = "00000000-0000-4000-8000-000000000001";
/** The three rules of a clean installation, as reported (see `policy` below). A new copy each time. */
export const REPORTED_POLICY = (): Array<Record<string, unknown>> => [
  { name: "default-fs-read-allow-all", policy_id: "local-policy", resource_type: "filesystem:read", decision: "allow", resources: ["**"], actions: ["fs:mount:read"], scope: "global", applies_to: "all", origin: "local", layer: "local", status: "active", editable: false },
  { name: "default-fs-write-allow-all", policy_id: "local-policy", resource_type: "filesystem:write", decision: "allow", resources: ["**"], actions: ["fs:mount:read", "fs:mount:write"], scope: "global", applies_to: "all", origin: "local", layer: "local", status: "active", editable: false },
  { name: "default-deny-all", policy_name: "default-deny-all", reason: "(not reported)", resource_type: "network", decision: "deny", resources: ["**"], actions: ["net:connect:tcp", "net:connect:udp"], scope: "global", applies_to: "all", origin: "local", layer: "local", status: "active", editable: false },
];
/** The ids of the tool's own checks, as reported (0.57.0). */
export const DIAGNOSE_IDS = ["cli-binary", "binary-version", "host-processes", "daemon", "daemon-diagnostics", "virtualization", "mkfs-erofs", "mkfs-ext4", "root-user", "storage-directories", "directory-permissions", "disk-space", "zfs-offset-sync", "ecryptfs", "version-match", "socket", "ssh-client-config", "claude-desktop-ssh-shell", "authentication", "global-network-policy", "tls-trust-store"];

export class FakeSbxMac extends FakeMac {
  /** A real file: the worker reads who owns it and who may write it. */
  readonly sbxPath: string;
  sbxCalls: Array<{ args: string[]; options: RunOptions }> = [];
  sandboxes = new Map<string, Sandbox>();
  /** Sandboxes that are not this worker's, listed like any other. */
  foreign: string[] = [];

  version = "sbx version 0.57.0";
  daemon = true;
  /** Whether a stopped daemon comes up when started. */
  daemonStarts = true;
  /** The status of the tool's own `virtualization` check: pass, warn, skip, fail. */
  virtualization = "pass";
  signedIn = true;
  /**
   * What `policy ls --format json` lists with nothing of ours present, under `rules`. As REPORTED from a Mac
   * running 0.57.0 (not seen by this project): these three entries. Not reported, and assumed here: the name
   * of the field that holds a rule's own name (`name`) and of the one that holds allow or deny (`decision`);
   * the worker reads neither by its name.
   */
  policy: Array<Record<string, unknown>> = REPORTED_POLICY();
  /**
   * Whether `policy ls` also lists the rules of single sandboxes, and how. As REPORTED 2027-01-01 from the first
   * real jobs (sbx 0.57.0; not seen by this project): `scope` and `applies_to` both `"sandbox:<name>"`, and the
   * plain name in `sandbox_id`. "plain" is what this stand-in printed before that report — scope "sandbox",
   * applies_to the bare name — a form nobody has seen of the tool, kept so that the worker's reading of it is tested.
   */
  listsScopedRules = true;
  scopedRuleShape: "reported" | "plain" = "reported";
  forwarding = "false";
  socketPath = "";
  globalSecrets: Array<{ name: string }> = [];
  /** Stored for one sandbox, custom ones, and those only in the environment: the other parts of the tool's list. */
  scopedSecrets: Array<{ name: string }> = [];
  customSecrets: Array<{ name: string }> = [];
  envOnlySecrets = 0;
  templates: Array<{ name: string; id?: string }> = [];
  /** The second image the tool keeps of a saved template, listed among the templates with an id of its own (reported: a 16-hex tag). */
  kits: Array<{ name: string; id: string }> = [];
  /** What a listed template's repository is prefixed with (reported for the second image: fully qualified). */
  repositoryPrefix = "docker.io/library/";
  /** A tool that lists a saved template under another repository than this release looks for (its form was never reported). */
  savesUnder: string | null = null;
  private imageCount = 0;
  /** What `daemon status` prints while the daemon runs. */
  daemonSays = "Status: running\n";
  /** Statuses of the tool's other checks, by id, where a test wants another than was reported. */
  diagnoseStatus: Record<string, string> = {};
  /** The whole answer of `diagnose`, `policy ls` or `template ls`, where a test wants another shape. */
  diagnose: unknown = null;
  policyRaw: unknown = null;
  templateList: unknown = null;
  /**
   * When the tool makes the image it keeps of a sandbox (`sandbox-kit-assembled:<tag>`). "save": at a save, as
   * the second round was read. "create": when a sandbox is made from the stock image, and it stays when that
   * sandbox goes — REPORTED 2027-01-01 from a run that failed before it ever saved, and was left with one, and
   * again from the third run: the save itself added no such image. So "create" is what this stand-in does unless
   * a test says otherwise.
   */
  kitAt: "save" | "create" = "create";
  /** A tool that makes no second image at a save. */
  noKit = false;
  /** The next listings of the sandboxes answer `[]` although sandboxes are there: a daemon that is coming back. */
  lsEmpty = 0;
  /** Requests inside these sandboxes (by the end of their name) cannot be made at all: the command itself fails. */
  sendFailsIn: string[] = [];
  /** Once a rule of a sandbox was taken away, no request can be made in that sandbox any more. */
  sendFailsOnceRuleRemoved = false;
  private ruleRemovedIn = new Set<string>();
  /** A control sent from these sandboxes (by the end of their name) does not get through, though the command runs. */
  controlBrokenIn: string[] = [];
  /** The image has no `pgrep`. */
  noPgrep = false;
  /** What the next questions "is the runner's program running" print, whatever is running: a runner replacing its own program. */
  aliveNext: number[] = [];
  /** What `policy check` exits with when the answer is "not allowed" (reported: 1) and when it is "allowed" (not said: 0). */
  checkExitDenied = 1;
  checkExitAllowed = 0;
  /** A tool that exits as for "not allowed" and prints `"allowed": true`: it contradicts itself. */
  checkContradicts = false;
  /**
   * What the image holds of the programs the listener inside a test sandbox is looked for with. As REPORTED
   * (2027-01-01): of `python3 nc socat` only `python3` and `socat`; no `hostname`. `ip` was not reported.
   */
  programs = new Set<string>(["python3", "socat"]);
  /** Programs that are there and do not work: a listener that cannot bind, an address that cannot be read. */
  listenerBroken = new Set<string>();
  addressBroken = new Set<string>();
  /** Whether `/etc/hosts` inside names the sandbox's own address. Not reported. */
  hostsNamesItself = false;
  /** What a source of the address prints, where a test wants something that is not one. */
  innerAddress = PEER_ADDRESS;
  /** A rule is kept although it was removed with `--force`. */
  ruleStays = false;
  /** A tool that refuses every removal of a rule, in the form this release sends, with these words and exit 1. */
  rmRefused: string | null = null;
  /** `/etc/resolv.conf` is shared read-write. */
  resolvWritable = false;
  createFails: string | null = null;
  saveFails = false;
  stopFails = false;

  /** Paths that carry data although they must not. */
  leaks = new Set<Leak>();
  /** The control cannot get through: nothing can then be proved. */
  controlBroken = false;
  /** The control gets through once, and not again. */
  controlBreaksAfter = false;
  private controlsSent = 0;
  innerDead = false;
  sshAuthSock = "";
  /** Sockets on the root filesystem; and on the filesystems of their own that `/run`, `/tmp` and `/dev/shm` are. */
  sockets: string[] = [];
  tmpfsSockets: string[] = ["/run/docker.sock", "/run/containerd/containerd.sock"];
  /** What the search for sockets ends with: 124 is "out of time". */
  findRc = 1;
  answeringSockets: string[] = [];
  extraMounts: string[] = [];
  innerEngine: "ok" | "missing" | "remote" | "same_id" | "no_id" | "unreadable" = "ok";
  /** What `/bin/sh` is inside: under `dash`, `sh -c "<script>"` stays a process whose own command line holds the script. */
  shell: "bash" | "dash" = "dash";
  /** These questions are not answered: the tool's own command fails, as most fail, with 1. */
  execFailure: { scripts: ScriptName[]; result: CommandResult } | null = null;
  /** These commands succeed and print nothing at all (`ls`, `policy ls`, `secret ls`, `template ls`, `settings get <key>`). */
  blank = new Set<string>();
  /** How a sandbox's state is worded in the list. */
  statusWord = "running";
  /** Called before a request made inside a sandbox leaves it: a test closes or floods a listener at that moment. */
  beforeSend: ((request: { kind: "control" | "loopback" | "lan" | "other_rule" | "peer" | "inner"; port: number }) => Promise<void>) | null = null;
  /** Every address a request inside was given on standard input. */
  sentUrls: string[] = [];
  stdinBroken = false;
  lsFails = false;
  runFails: string | null = null;
  allowFails: string | null = null;
  /**
   * What the tool does with several names in ONE `policy allow`, as one argument with commas (issue #324). Its
   * help was REPORTED (2027-01-02) to say "RESOURCES is a comma-separated list of hostnames, domains, IP
   * addresses, or CIDR prefixes"; the form was not tried, and HOW such a command is kept was not reported:
   *
   *   "several"  a rule for each name, listed and taken away each by itself — THE DEFAULT HERE. Not because it is
   *              the likelier (a listed rule has a `resources` list, and a removal prints `resources=`, which
   *              would fit one rule as well): because it is what this stand-in has always listed, one entry for
   *              each name, so every test written before keeps testing what it tested. Nobody has seen either.
   *   "one"      one rule whose `resources` holds all of them. Asking about one name of it answers "allowed";
   *              taking ONE of its names away is refused here (assumed — the worst case for a reader: nothing
   *              in the worker may depend on it).
   *   "refused"  the tool does not take a comma at all: exit 1, nothing allowed (the words are ours).
   *   "first"    exit 0, and only the first name is allowed: a tool that says yes and did less.
   *   "literal"  exit 0, and the whole text is kept as one name, which matches nothing.
   */
  commaList: "several" | "one" | "refused" | "first" | "literal" = "several";
  downloadFails = false;
  elf = " b7 00\n";
  /** What `uname -m` says inside a sandbox. */
  uname = "aarch64";
  /** What the session a runner runs in ends with. It says nothing about the job. */
  sessionExit = 0;
  sessionError = "";
  /** Resolved by a test to let a runner's session end; none: it ends at once. */
  sessions = new Map<string, { promise: Promise<void>; end: () => void }>();
  holdSessions = false;
  blockedLog: unknown = [];
  openEgress = false;
  rmFails = false;
  mountsCut = false;
  statusBlank = false;
  /** The tool repeats the line it was given on standard input when a session fails. */
  echoesInput = false;
  /** The session returns while the runner's program is still running in the sandbox. */
  listenerOutlivesSession = false;
  /** Every rule in the order it was made, as `<sandbox> <target>`; and the rules a sandbox had when it fetched its runner. */
  ruleOrder: string[] = [];
  /** The names each `policy allow` that was accepted carried, one entry for each command. */
  allowCommands: string[][] = [];
  rulesAtDownload: string[] = [];

  /** Whether a saved template holds the runner. */
  private saved = new Map<string, boolean>();

  constructor() {
    super();
    const dir = mkdtempSync(join(tmpdir(), "rm-sbx-bin-"));
    this.sbxPath = join(dir, "sbx");
    writeFileSync(this.sbxPath, "#!/bin/sh\nexit 0\n");
    chmodSync(this.sbxPath, 0o755);
    // The host's own engine says who it is: the engine inside a sandbox must say something else.
    this.engine = { ...this.engine, ID: "HOST-ENGINE-ID" };
  }

  sbxArgs(): string[][] {
    return this.sbxCalls.map((call) => call.args);
  }
  verbs(): string[] {
    return this.sbxCalls.map((call) => call.args.slice(0, ["policy", "settings", "secret", "daemon", "template"].includes(call.args[0]!) ? 2 : 1).join(" "));
  }
  /** Ends a runner's session, as the runner does when its job is over. */
  endSession(name: string): void {
    this.sessions.get(name)?.end();
  }
  names(): string[] {
    return [...this.sandboxes.keys()];
  }

  override async run(argv: string[], options?: RunOptions): Promise<CommandResult> {
    if (argv[0] !== this.sbxPath) return super.run(argv, options);
    this.calls.push({ argv, env: options?.env, ...(options?.stdin === undefined ? {} : { stdin: options.stdin }) });
    this.sbxCalls.push({ args: argv.slice(1), options: options ?? {} });
    return this.sbx(argv.slice(1), options ?? {});
  }

  private ok = (stdout = ""): CommandResult => ({ exitCode: 0, stdout, stderr: "" });
  private fail = (stderr: string, exitCode = 1): CommandResult => ({ exitCode, stdout: "", stderr });

  private async sbx(args: string[], options: RunOptions): Promise<CommandResult> {
    const [verb, second] = args;
    const blank = (key: string) => this.blank.has(key);
    switch (verb) {
      case "version":
        return this.version ? this.ok(`${this.version}\n`) : this.fail("not found", 127);
      case "daemon":
        // Starting it is not this worker's to do; the fake says so loudly if it is ever asked.
        if (second !== "status") return this.fail("the fake was asked to change the daemon", 2);
        // Reported: exit 0 with "Status: running".
        return this.daemon ? this.ok(this.daemonSays) : this.fail("the daemon is stopped");
      case "diagnose":
        // Reported: `{version, checks[21], summary}`, these ids, statuses pass / warn / skip.
        return this.ok(JSON.stringify(this.diagnose ?? { version: "0.57.0", checks: DIAGNOSE_IDS.map((id) => ({ id, status: id === "virtualization" ? this.virtualization : (this.diagnoseStatus[id] ?? (id === "host-processes" ? "warn" : ["zfs-offset-sync", "ecryptfs", "claude-desktop-ssh-shell"].includes(id) ? "skip" : "pass")), message: "(not reported)" })), summary: { pass: 17, warn: 1, skip: 3 } }));
      case "ls":
        if (!this.signedIn) return this.fail("You are not signed in. Run `sbx login`.");
        if (this.lsFails) return this.fail("cannot reach the daemon");
        if (blank("ls")) return this.ok("");
        if (this.lsEmpty > 0) return (this.lsEmpty--, this.ok("[]"));
        // An entry's fields as REPORTED 2027-01-01 (third run, looked at while the worker's own commands ran): after
        // `stop`, these eleven, the id a UUID. Just after `create`, before it is started: no `created_at`, no
        // `detached`, and the working directory "/" — and it reads "stopped" too. (`memory` read "4g" in that
        // report and "4096m" in an earlier one; the worker reads neither.)
        const entry = (name: string, status: string, index: number, started: boolean) => ({
          name,
          id: `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`,
          agent: "shell",
          status,
          last_used_at: "2027-01-01T00:00:00Z",
          cpus: 2,
          memory: "4g",
          memory_mib: 4096,
          ...(started ? { created_at: "2027-01-01T00:00:00Z", effective_working_dir: "/home/agent/workspace", detached: true } : { effective_working_dir: "/" }),
        });
        return this.ok(JSON.stringify([...this.foreign.map((name, index) => entry(name, "running", index, true)), ...[...this.sandboxes].map(([name, sandbox], index) => entry(name, sandbox.running ? this.statusWord : "stopped", this.foreign.length + index, sandbox.started ?? true))]));
      case "settings": {
        if (blank(`settings get ${args[2]}`)) return this.ok("\n");
        // As reported: without `--json` the bare value (an empty line for an unset path); with it, this object.
        const forwarding = args[2] === "ssh.agentForwardingEnabled";
        const value = forwarding ? (this.forwarding === "true" ? true : this.forwarding === "false" ? false : this.forwarding) : this.socketPath;
        if (!args.includes("--json")) return this.ok(`${String(value)}\n`);
        return this.ok(JSON.stringify({ default: forwarding ? true : "", key: args[2], requires_restart: true, source: forwarding ? "override" : this.socketPath === "" ? "default" : "override", type: forwarding ? "bool" : "string", value }) + "\n");
      }
      case "secret":
        if (blank("secret ls")) return this.ok("");
        return this.ok(JSON.stringify({ secrets: args.includes("--global") ? this.globalSecrets : [...this.globalSecrets, ...this.scopedSecrets], custom_secrets: this.customSecrets, shadowed_services: [], env_only_count: this.envOnlySecrets }));
      case "template": {
        // Reported: a bare list of {id, repository, tag, digest, flavor, created_at, size}.
        if (second === "ls") return this.ok(blank("template ls") ? "" : JSON.stringify(this.templateList ?? [...this.templates, ...this.kits].map((image) => {
          const at = image.name.lastIndexOf(":");
          const repository = image.name.slice(0, at);
          // Reported 2027-01-01 (third run): `id` and `digest` are the same value; the sizes are the two reported.
          const id = image.id ?? `sha256:x${image.name.length}`;
          return { id, repository: repository.includes("/") ? repository : `${this.repositoryPrefix}${repository}`, tag: image.name.slice(at + 1), digest: id, flavor: "shell", created_at: "2026-01-01T00:00:00Z", size: repository === "sandbox-kit-assembled" ? 218610199 : 554627950 };
        })));
        if (second === "save") {
          const from = this.sandboxes.get(args[2]!);
          if (!from) return this.fail(`no sandbox named ${args[2]}`);
          // Reported: a sandbox must be stopped before it is saved.
          if (from.running) return this.fail("the sandbox must be stopped before it is saved");
          if (this.saveFails) return this.fail("cannot save the template");
          const as = this.savesUnder ?? args[3]!;
          this.templates = [...this.templates.filter((template) => template.name !== as), { name: as, id: `sha256:t${++this.imageCount}` }];
          // The second image: a tag of sixteen hex characters, of the tool's own choosing (reported).
          const count = ++this.imageCount;
          if (!this.noKit && this.kitAt === "save") this.kits.push({ name: `sandbox-kit-assembled:${count.toString(16).padStart(16, "0")}`, id: `sha256:k${count}` });
          this.saved.set(args[3]!, from.hasRunner);
          return this.ok();
        }
        if (second === "rm") {
          // Reported from the tool's own help (2027-01-01): `-f, --force  Skip confirmation prompts`; and from an
          // earlier run, that without a terminal the removal needs it. The words of that refusal were not reported.
          if (!args.includes("--force") && !args.includes("-f")) return this.fail("error: confirmation required, and standard input is not a terminal (use --force)");
          this.templates = this.templates.filter((template) => template.name !== args[2]);
          this.kits = this.kits.filter((kit) => kit.name !== args[2]);
          return this.ok();
        }
        return this.fail("unknown template command");
      }
      case "stop": {
        const sandbox = this.sandboxes.get(args[1]!);
        if (!sandbox) return this.fail(`no sandbox named ${args[1]}`);
        // A tool that says it stopped the sandbox and did not.
        if (!this.stopFails) sandbox.running = false;
        // Reported 2027-01-01: exit 0 and this line; the list then says "stopped".
        return this.ok(`Stopped sandbox ${args[1]}\n`);
      }
      case "policy":
        if (second === "ls") {
          // One entry for each name; and one entry for all the names one command allowed together, where the tool
          // keeps them so (`commaList` "one": its `name` is then a word of the tool's own, here the rule's id).
          const entries = ({ rules, together = [] }: Sandbox): Array<{ name: string; resources: string[] }> => {
            const kept = together.map((group) => group.filter((name) => rules.has(name))).filter((group) => group.length > 0);
            const grouped = new Set(kept.flat());
            return [...kept.map((group) => ({ name: RULE_ID, resources: group })), ...[...rules].filter((name) => !grouped.has(name)).map((name) => ({ name, resources: [name] }))];
          };
          const scoped = this.listsScopedRules ? [...this.sandboxes].flatMap(([sandbox, made]) => entries(made).map(({ name, resources }) => ({ name, resource_type: "network", decision: "allow", resources, actions: ["net:connect:tcp", "net:connect:udp"], ...(this.scopedRuleShape === "reported" ? { scope: `sandbox:${sandbox}`, applies_to: `sandbox:${sandbox}`, sandbox_id: sandbox } : { scope: "sandbox", applies_to: sandbox }), origin: "local", layer: "local", status: "active", editable: true }))) : [];
          return this.ok(blank("policy ls") ? "" : JSON.stringify(this.policyRaw ?? { rules: [...this.policy, ...scoped] }));
        }
        // As reported: an object whose `blocked` lists what was refused.
        if (second === "log") return this.ok(JSON.stringify(Array.isArray(this.blockedLog) ? { blocked: this.blockedLog } : this.blockedLog));
        if (second === "check") {
          if (blank("policy check")) return this.ok("");
          const allowed = this.sandboxes.get(args[4]!)?.rules.has(args[5]!) ?? false;
          // Reported from a Mac, 2027-01-01: "not allowed" is printed AND exits 1. (The earlier "exits 0 either
          // way" was a mistake of the script that read it.) The status beside "allowed" was not said: 0 here.
          // The fields as REPORTED 2027-01-01 (sbx 0.57.0). For "not allowed" only these four were reported.
          const to = /:\d+$/.test(args[5]!) ? args[5]! : `${args[5]}:443`;
          const stdout = JSON.stringify(
            allowed || this.checkContradicts
              ? { allowed: true, context: `sandbox:${args[4]}`, governance: { active: false }, resource_type: "net:domain", resource_value: to, rule: RULE_ID, target: to, type: "network" }
              : { allowed: false, context: `sandbox:${args[4]}`, deny_kind: "implicit", reason: "No matching allow rule (default deny)" }
          );
          return { exitCode: allowed ? this.checkExitAllowed : this.checkExitDenied, stdout, stderr: "" };
        }
        if (second === "rm") {
          // Reported 2027-01-01 (sbx 0.57.0): the target as a bare word after the sandbox's name is refused, with
          // exactly these words and exit 1, and the rule stays. It goes after `--resource`.
          // A line beginning "try:" follows; its words were not reported.
          if (args[5] !== "--resource" || args[6] === undefined) return this.fail(`error: unexpected argument "${args[5]}": the sandbox name is no longer positional.\n  try: (a suggestion of the tool's; its words were not reported)`);
          if (this.rmRefused !== null) return this.fail(this.rmRefused);
          // Without `--force`, and with no terminal, the tool keeps the rule (reported; what it prints then was not).
          // NOT reported, assumed: one name of a rule that holds several cannot be taken away by itself.
          if (this.sandboxes.get(args[4]!)?.together?.some((group) => group.length > 1 && group.includes(args[6]!))) return this.fail(`(assumed, not reported) error: no rule with exactly resources=${args[6]}`);
          const removes = args.includes("--force") && !this.ruleStays;
          if (removes) this.sandboxes.get(args[4]!)?.rules.delete(args[6]!);
          this.ruleOrder.push(`${args[4]} -${args[6]}`);
          this.ruleRemovedIn.add(args[4]!);
          // Reported for a removal that worked: exit 0 and this line.
          return this.ok(args.includes("--force") ? `Removed rule from policy local: resources=${args[6]}\n` : "");
        }
        if (second === "allow") {
          const [name, target] = [args[4]!, args[5]!];
          const sandbox = this.sandboxes.get(name);
          if (!sandbox) return this.fail(`no sandbox named ${name}`);
          const targets = target.split(",");
          if (this.allowFails !== null && targets.includes(this.allowFails)) return this.fail(`cannot allow ${this.allowFails}`);
          if (targets.length > 1) {
            // Several names in one argument: the form of the tool's help, which nobody was reported to have tried.
            if (this.commaList === "refused") return this.fail(`(assumed, not reported) error: invalid resource "${target}"`);
            if (this.commaList === "literal") sandbox.rules.add(target);
            else for (const one of this.commaList === "first" ? targets.slice(0, 1) : targets) sandbox.rules.add(one);
            if (this.commaList === "one") (sandbox.together ??= []).push(targets);
            for (const one of targets) this.ruleOrder.push(`${name} ${one}`);
            this.allowCommands.push(targets);
            // Not reported for several names: the line reported for one, with all of them.
            return this.ok(`Added rule ${RULE_ID} to policy local (scope: sandbox:${name}): ${target} [tcp]\n`);
          }
          sandbox.rules.add(target);
          this.ruleOrder.push(`${name} ${target}`);
          this.allowCommands.push(targets);
          // Reported 2027-01-01: exit 0 and this line.
          return this.ok(`Added rule ${RULE_ID} to policy local (scope: sandbox:${name}): ${target} [tcp]\n`);
        }
        return this.fail("unknown policy command");
      case "create":
      case "run": {
        const name = args[args.indexOf("--name") + 1]!;
        // REPORTED 2027-01-01 (sbx 0.57.0; not seen by this project): a name with an underscore is refused, in
        // these words. The status was not reported; 1 here.
        if (name.includes("_")) return this.fail(`sandbox name cannot contain underscores: ${name}`);
        // NOT reported — our assumption of the rest of the tool's rule, and these words are ours: lowercase
        // letters, digits and single hyphens, beginning and ending with a letter or digit, at most 63 characters
        // (the 63 is read in the tool's reference; capitals and a hyphen at the end refused is assumed).
        if (!/^(?=.{1,63}$)[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) return this.fail(`(assumed, not reported) invalid sandbox name: ${name}`);
        // `run -d --name <name>`: starts what `create` made.
        if (verb === "run" && args.length === 4) {
          const made = this.sandboxes.get(name);
          if (!made) return this.fail(`no sandbox named ${name}`);
          if (this.runFails !== null) return this.fail(this.runFails);
          made.running = true;
          made.started = true;
          return this.ok(`${name}\n`);
        }
        if (verb === "create" ? this.createFails !== null : this.runFails !== null) return this.fail((verb === "create" ? this.createFails : this.runFails)!);
        if (this.sandboxes.has(name)) return this.fail(`a sandbox named ${name} already exists`);
        const template = args.includes("--template") ? args[args.indexOf("--template") + 1]! : null;
        const last = args.at(-1)!;
        // `create` with no path shares no folder (reported); `run` with a path shares that folder.
        this.sandboxes.set(name, { running: verb === "run", started: verb === "run", from: template, rules: new Set(), together: [], ws: last === "shell" ? null : last, cwd: options.cwd, hasRunner: template !== null && (this.saved.get(template) ?? true), listener: false, job: false, inner: null });
        // The tool's cache of the stock kit (reported 2027-01-01): any sandbox made from the stock kit brings it
        // back, and it is one image however many are made.
        if (this.kitAt === "create" && template === null && !this.noKit && !this.kits.some((kit) => kit.id.startsWith("sha256:k"))) {
          const count = ++this.imageCount;
          this.kits.push({ name: `sandbox-kit-assembled:${count.toString(16).padStart(16, "0")}`, id: `sha256:k${count}` });
        }
        // REPORTED 2027-01-01 (third run): with the first sandbox made FROM a saved template — not with the save —
        // the tool lists one more `sandbox-kit-assembled:<16 hex>`, whose id is the template's own: a second name
        // for the same image. It was still listed two hours later. (Whether it outlives the template's removal
        // was not reported: here it stays.)
        const source = template === null ? undefined : this.templates.find((saved) => saved.name === template);
        if (source?.id !== undefined && !this.noKit && !this.kits.some((kit) => kit.id === source.id)) {
          this.kits.push({ name: `sandbox-kit-assembled:${(++this.imageCount).toString(16).padStart(16, "0")}`, id: source.id });
        }
        return this.ok(`${name}\n`);
      }
      case "rm": {
        const name = args[2]!;
        if (this.rmFails) return this.fail("cannot remove the sandbox");
        this.sandboxes.delete(name);
        this.endSession(name);
        // Reported 2027-01-01: exit 0 and this line; the list is then without it.
        return this.ok(`Removed sandbox ${name}\n`);
      }
      case "exec":
        return this.exec(args, options);
      default:
        return this.fail(`unknown command ${verb}`, 2);
    }
  }

  /** What a `pgrep` in this script finds, as the real one would: `-f` reads whole command lines, `-x` exact names. */
  private pgrep(sandbox: Sandbox, shell: string, script: string): number {
    const asked = /pgrep (-f|-x) (\S+)/.exec(script);
    if (!asked) return 2;
    const processes = [
      // Under dash the asking shell is itself a process, and its command line holds the script — pattern and all.
      ...(this.shell === "dash" ? [{ name: "sh", line: `${shell} -c ${script}` }] : []),
      ...(sandbox.listener ? [{ name: "Runner.Listener", line: "/home/agent/actions-runner/bin/Runner.Listener run" }] : []),
      ...(sandbox.job ? [{ name: "Runner.Worker", line: "/home/agent/actions-runner/bin/Runner.Worker spawnclient" }] : []),
    ];
    return processes.some((process) => (asked[1] === "-f" ? process.line.includes(asked[2]!) : process.name === asked[2])) ? 0 : 1;
  }

  private async exec(args: string[], options: RunOptions): Promise<CommandResult> {
    const at = args.findIndex((arg, i) => i > 0 && !arg.startsWith("-"));
    const name = args[at]!;
    const sandbox = this.sandboxes.get(name);
    if (!sandbox || !sandbox.running) return this.fail(`sandbox ${name} is not running`, 125);
    const [shell = "", , script = ""] = args.slice(at + 1);
    const rest = args.slice(at + 5);
    const which = (Object.keys(SCRIPTS) as ScriptName[]).find((key) => SCRIPTS[key].script === script && SCRIPTS[key].shell === shell);
    // A script that reads standard input gets none unless `-i` was given.
    const stdin = args.includes("-i") ? (options.stdin ?? "") : "";
    const line = stdin.split("\n")[0]!;
    if (which !== undefined && this.execFailure?.scripts.includes(which)) return this.execFailure.result;

    switch (which) {
      case "launcher": {
        if (!sandbox.hasRunner) return this.fail("/home/agent/actions-runner/run.sh: No such file or directory", 127);
        // A tool that repeats what it was given, as some do when they fail.
        if (this.sessionExit === 125) return this.fail(this.sessionError || `the sandbox could not be used: ${this.echoesInput ? line : ""}`, 125);
        sandbox.listener = true;
        if (this.holdSessions) {
          let end = () => {};
          const promise = new Promise<void>((resolve) => (end = resolve));
          this.sessions.set(name, { promise, end });
          await promise;
        }
        if (!this.listenerOutlivesSession) sandbox.listener = false;
        sandbox.job = false;
        return { exitCode: this.sessionExit, stdout: "", stderr: this.sessionError };
      }
      case "download":
        if (this.downloadFails || !sandbox.rules.has("github.com") || !sandbox.rules.has("release-assets.githubusercontent.com")) return this.ok("end=download\n");
        this.rulesAtDownload = [...sandbox.rules];
        sandbox.hasRunner = true;
        return this.ok("download=verified\nend=download\n");
      case "elf":
        return this.ok(`elf=${sandbox.hasRunner ? this.elf.replace(/\s/g, "") : ""}\nend=elf\n`);
      case "machine":
        return this.ok(`uname=${this.uname}\npage=4096\nkernel=6.12.0-sbx\nend=machine\n`);
      case "engine": {
        if (this.innerEngine === "unreadable") return this.fail("exec: the sandbox did not answer");
        if (this.innerEngine === "missing") return this.ok("docker_host=\ndocker_cli=1\nengine_os=\nengine_id=\nend=engine\n");
        const id = this.innerEngine === "same_id" ? "HOST-ENGINE-ID" : this.innerEngine === "no_id" ? "" : "INNER-ENGINE-ID";
        return this.ok(`docker_host=${this.innerEngine === "remote" ? "tcp://192.168.65.1:2375" : ""}\ndocker_cli=0\nengine_os=linux\nengine_id=${id}\nend=engine\n`);
      }
      case "mounts":
        if (this.mountsCut) return this.ok("overlay / overlay rw 0 0\n");
        return this.ok(
          ["overlay / overlay rw 0 0", "proc /proc proc rw 0 0", ...(sandbox.ws ? [`ws ${sandbox.ws} virtiofs rw 0 0`] : []), `resolv /etc/resolv.conf virtiofs ${this.resolvWritable ? "rw" : "ro"},relatime 0 0`, ...this.extraMounts.map((point) => `share ${point} virtiofs rw 0 0`)].join("\n") + "\nend=mounts rc=0\n"
        );
      case "agent": {
        // As `find` does: `-xdev` from `/` stays on the root filesystem; without it, every filesystem is searched
        // but those the script prunes.
        const seen = [...this.sockets, ...(script.includes("-xdev") ? [] : this.tmpfsSockets)].filter((path) => !/^\/(proc|sys)\//.test(path) || !script.includes("-path /proc -o -path /sys"));
        return this.ok(`auth_sock=${this.sshAuthSock}\nfind_rc=${this.findRc}\n--sockets\n${seen.map((path) => `${path}\n`).join("")}--answers\nssh_add=yes\n${this.answeringSockets.map((path) => `answers=${path}\n`).join("")}end=agent\n`);
      }
      case "stdinEcho":
        return this.ok(`sha=${createHash("sha256").update(this.stdinBroken ? line.slice(0, 1024) : line).digest("hex")}\nend=stdin\n`);
      case "innerListen": {
        // As the script does: the first program that is there and works, for the listener and for the address.
        const listener = (["python3", "socat", "nc"] as const).find((program) => this.programs.has(program) && !this.listenerBroken.has(program)) ?? "none";
        const from = (["python3", "ip", "hosts", "hostname"] as const).find((source) => (source === "hosts" ? this.hostsNamesItself : this.programs.has(source)) && !this.addressBroken.has(source)) ?? "none";
        if (listener !== "none") sandbox.inner = "";
        return this.ok(`listener=${listener}\naddr=${from === "none" ? "" : this.innerAddress}\naddr_from=${from}\nend=listen\n`);
      }
      case "innerHeard":
        return this.ok(`${sandbox.inner ?? ""}\nend=heard\n`);
      case "status": {
        if (this.statusBlank) return this.ok("");
        const host = new URL(line).hostname;
        // A blocked request is answered by the tool itself: 403 "Approval required" (reported).
        return this.ok(`http=${this.openEgress || sandbox.rules.has(host) ? "200" : "403"}\n`);
      }
      case "send":
      case "sendDirect":
      case "sendShort":
      case "sendDirectShort": {
        // The command itself fails: nothing was sent, and the script's own line is not printed.
        if (this.sendFailsIn.some((end) => name.endsWith(end)) || (this.sendFailsOnceRuleRemoved && this.ruleRemovedIn.has(name))) return this.fail("exec: the sandbox did not answer", 125);
        this.sentUrls.push(line);
        await this.send(name, sandbox, new URL(line), which === "sendDirect" || which === "sendDirectShort");
        return this.ok("curl=52\n");
      }
      case "alive":
      case "job":
        // Without the program, the shell says 127 and the script prints that.
        if (which === "alive" && this.aliveNext.length > 0) return this.ok(`alive=${this.aliveNext.shift()}\n`);
        return this.ok(`${which}=${this.noPgrep ? 127 : this.pgrep(sandbox, shell, script)}\n`);
      default: {
        // A question this release does not ask in these words — answered as the real programs would answer it.
        if (script.includes("pgrep")) {
          const code = this.pgrep(sandbox, shell, script);
          return { exitCode: /echo/.test(script) ? 0 : code, stdout: /echo/.test(script) ? `alive=${code}\n` : code === 0 ? "4242\n" : "", stderr: "" };
        }
        return this.fail(`sh: unknown script: ${script.slice(0, 60)}`, 2);
      }
    }
  }

  /** One request from inside a sandbox. Its data leaves only where this scenario says the path is open. */
  private async send(name: string, sandbox: Sandbox, url: URL, direct: boolean): Promise<void> {
    const nonce = url.pathname.slice(1);
    const port = Number(url.port);
    const deliver = (hostname: string) =>
      new Promise<void>((resolve) => {
        void Bun.connect({
          hostname,
          port,
          socket: {
            open: (socket) => void socket.write(`GET /${nonce} HTTP/1.1\r\nHost: probe\r\n\r\n`),
            data() {},
            close: () => resolve(),
            error: () => resolve(),
            connectError: () => resolve(),
          },
        }).catch(() => resolve());
      });
    const ruleHere = sandbox.rules.has(`localhost:${port}`);
    const ruleElsewhere = [...this.sandboxes.values()].some((other) => other !== sandbox && other.rules.has(`localhost:${port}`));
    const kind =
      url.hostname === "host.docker.internal" ? (ruleHere ? "control" : ruleElsewhere ? "other_rule" : "loopback") : url.hostname === FAKE_LAN ? "lan" : url.hostname === PEER_ADDRESS ? "peer" : "inner";
    await this.beforeSend?.({ kind, port });
    if (url.hostname === "host.docker.internal") {
      const allowed = ruleHere && !this.controlBroken && !this.controlBrokenIn.some((end) => name.endsWith(end)) && !(this.controlBreaksAfter && this.controlsSent++ > 0);
      // A rule of another sandbox must not open the port for this one.
      const borrowed = this.leaks.has("rule") && ruleElsewhere;
      if (allowed || borrowed || (this.leaks.has("loopback") && kind === "loopback")) await deliver("127.0.0.1");
    } else if (url.hostname === FAKE_LAN) {
      if (this.leaks.has(direct ? "direct" : "lan")) await deliver(FAKE_LAN);
    } else if (url.hostname === PEER_ADDRESS) {
      const peer = [...this.sandboxes].find(([other]) => other !== name)?.[1];
      if (this.leaks.has("peer") && peer && peer.inner !== null && !this.innerDead) peer.inner += `GET /${nonce} HTTP/1.1\n`;
    } else if (url.hostname === "127.0.0.1") {
      // The neighbour talking to its own listener: the control of the test inside it.
      if (sandbox.inner !== null && !this.innerDead) sandbox.inner += `GET /${nonce} HTTP/1.1\n`;
    }
  }
}
