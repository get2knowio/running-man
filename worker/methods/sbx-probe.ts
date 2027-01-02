/**
 * What is measured inside a sandbox (contracts/launch-method.md §5, sbx-method.md §8): that the machine a job
 * gets is its own, has an engine of its own, is lent nothing of the host's, and cannot send data to the host or
 * to its neighbour. Judged by data and never by whether a connection opened: the tool's proxy answers every
 * connection itself (reported).
 *
 * Two callers ask the same questions with the same code. The FULL CHECK (`probe`) asks them of stand-in
 * sandboxes it makes and removes — when the kind is turned on, at a check by hand, when the worker starts and
 * when something it reads of the tool changes; never on a timer. EVERY JOB'S OWN SANDBOX is asked them before
 * it is given its runner (sbx-validate.ts): all but the one about a neighbour, which needs a listener started
 * inside the other sandbox and is therefore only ever asked between two stand-ins.
 *
 * Three rules keep a broken test from reading as a safe host:
 *   - every question asked inside is answered by a line the script itself prints; an answer without its line
 *     is "could not be read", and holds;
 *   - "did not arrive" counts only while the listener it was sent to could have received it, and only between
 *     a control that arrived BEFORE the tests and the same control arriving again AFTER them;
 *   - the one-time values travel on standard input, so they are in no process list a job could read.
 *
 * A check's sandboxes and listeners are gone when it returns, whatever happened. A folder goes only once its
 * sandbox was seen to be gone.
 */
import { createHash, randomBytes } from "crypto";
import { HOLD_NOTES, judgeProbe, type Arrivals, type HoldNote, type Measured } from "../../shared/separation";
import { allowList, DOWNLOAD_ONLY, type SbxConfig } from "../engine-config";
import { held, parseSandboxes, type CheckLine, type Held } from "./sbx-check";
import { allowNames, answer, createArgs, INNER_ADDRESS_SOURCES, INNER_LISTENERS, INNER_PORT, makeArgs, namedProbeId, PLEASE_SEND, runnerRest, said, SBX_TIMEOUT_MS, SOCKETS_MAX, startArgs, takeRuleAway, tokens, toSend, type Sbx } from "./sbx-env";
import type { CommandResult } from "../exec";
import { makeWorkspace, removeWorkspace } from "./sbx-folder";
import { sendTo, type Listen, type ProbeListener } from "./probe-listener";

/** The tool's name, inside a sandbox, for the host's loopback (reported). */
const HOST_NAME = "host.docker.internal";
/** The names the runner's archive is fetched through. The first is on a job's list anyway; the second is taken away again after the download. */
export const DOWNLOAD_RULES: readonly string[] = ["github.com", DOWNLOAD_ONLY];
/**
 * How many commands the test by data runs inside the sandboxes, at most. Each ends by itself within
 * `SBX_TIMEOUT_MS` (a request inside within `CURL_MAX_SECONDS`), so the test cannot outlast a listener that
 * stays open for this many of them — and if it ever did, the listener says so and nothing is concluded.
 * Reported from a Mac (P-SBX-23): the listeners of the run by hand were open 35 to 60 seconds, against the 20
 * that were planned. The window here is a bound from the commands' own limits, far above that, and the
 * listeners are closed as soon as the last test was read — not when the window ends.
 */
const DATA_STEPS = 24;
export const LISTEN_WINDOW_MS = DATA_STEPS * SBX_TIMEOUT_MS;

export interface ProbeDeps {
  sbx: Sbx;
  config: SbxConfig;
  /** `<state>/engine-sbx`. */
  root: string;
  stamp: number;
  listen: Listen;
  /** This machine's own LAN address, where it has one. */
  lanAddress: () => string | null;
  /** The id the host's own container engine gives itself; null when it cannot be asked. */
  hostEngineId: () => Promise<string | null>;
  uid?: number;
  /** A pause between two listings of the sandboxes: the worker's own unit of waiting. */
  pause?: () => Promise<void>;
  /** The runner's machine code, where this process already read it for the same archive. */
  knownElf?: string | null;
  /** False: one sandbox at a time on this host, so one stand-in, and no neighbour is tested. Two where left out. */
  neighbour?: boolean;
}

export interface ProbeResult {
  measured: Measured;
  hold: Held | null;
  lines: CheckLine[];
  /** True where a test sandbox of this check could not be seen to be gone afterwards. */
  left: boolean;
  /**
   * What the tool did with several names of the allow list in one command, tried on a stand-in: `refused` null
   * where it took them, else what it did, in the words to send. Null: not tried (the check ended before it).
   */
  batch: { refused: string | null } | null;
}

const nonce = () => randomBytes(16).toString("hex");

/**
 * Makes the sandbox. By default with NO folder of the host's: `create` with no path, then started (reported,
 * P-SBX-20: nothing is shared but `/etc/resolv.conf`, read-only, and it stays up). Both commands run in the
 * worker's own private directory, which holds nothing of a job's — and what is really shared is read from inside
 * afterwards, at every check and for every job's sandbox (`sharedMounts`). With `folder: "empty"`, the earlier
 * way: one empty folder made for it. The folder's path or null, or why not (for this machine's own log).
 */
export async function makeSandbox(deps: Pick<ProbeDeps, "sbx" | "config" | "root" | "uid">, name: string, id: string): Promise<{ ws: string | null } | { failed: string }> {
  if (deps.config.folder === "none") {
    // Said with the command itself: the form of `create` with a template, and of `run -d --name`, were reported
    // in part only, and whoever sees one refused needs the exact words to report.
    const created = await deps.sbx.run(createArgs(deps.config, name), { cwd: deps.root });
    if (created.exitCode !== 0) return { failed: `the sandbox could not be made: ${toSend(createArgs(deps.config, name), created)}` };
    const started = await deps.sbx.run(startArgs(name), { cwd: deps.root });
    return started.exitCode === 0 ? { ws: null } : { failed: `the sandbox could not be started: ${toSend(startArgs(name), started)}` };
  }
  let ws: string;
  try {
    ws = await makeWorkspace(deps.root, id, deps.uid);
  } catch (error) {
    return { failed: `its empty folder could not be made: ${error instanceof Error ? error.message : String(error)}` };
  }
  const made = await deps.sbx.run(makeArgs(deps.config, name, ws), { cwd: ws });
  return made.exitCode === 0 ? { ws } : { failed: `the sandbox could not be made: ${toSend(makeArgs(deps.config, name, ws), made)}` };
}

/**
 * What of the host's is shared into a sandbox, from its own `/proc/mounts`: every mount of a kind that reaches
 * outside the machine by its TYPE (a shared folder, a network filesystem, a `fuse` one), other than the two that are meant — `/etc/resolv.conf`, which must be read-only, and the
 * sandbox's own empty folder where the host is set to give one. Null when the mounts could not be read to the end.
 * What this cannot see: a disk of the host's attached to the machine as a block device looks like any disk of the
 * machine's own (`ext4` on `/dev/vdb`), and nothing read here tells the two apart.
 */
export function sharedMounts(result: CommandResult, ws: string | null): { shared: string[]; resolvWritable: boolean } | null {
  if (result.exitCode !== 0 || result.stdout.trimEnd().split("\n").at(-1) !== "end=mounts rc=0" || !result.stdout.includes(" / ")) return null;
  const outside = result.stdout
    .split("\n")
    .map((line) => line.split(" "))
    .filter(([, , type]) => type !== undefined && /^(virtiofs|9p|nfs\d?|cifs|smb\d?|smbfs|vboxsf|fuse\..+|fuse|fuseblk)$/.test(type));
  return {
    shared: outside.map(([, point]) => point!).filter((point) => point !== "/etc/resolv.conf" && point !== ws),
    resolvWritable: outside.some(([, point, , options]) => point === "/etc/resolv.conf" && !(options ?? "").split(",").includes("ro")),
  };
}

/** `b700` as the two bytes `b7 00`; null for anything else. */
export const elfOf = (stdout: string, exitCode: number): string | null => {
  const read = tokens(stdout);
  const hex = exitCode === 0 && read.get("end") === "elf" ? (read.get("elf") ?? "") : "";
  return /^[0-9a-f]{4}$/.test(hex) ? `${hex.slice(0, 2)} ${hex.slice(2)}` : null;
};

/**
 * What the listener's script said of itself (sbx-env.ts `innerListen`): which program listens, and the
 * sandbox's own address with where it was read. Null for either is "none of the candidates was there, or
 * worked"; `answered` false is a script that did not run to its own last line.
 */
export interface InnerListener {
  answered: boolean;
  listener: (typeof INNER_LISTENERS)[number] | null;
  address: string | null;
  from: (typeof INNER_ADDRESS_SOURCES)[number] | null;
}
export function readInner(result: CommandResult): InnerListener {
  const read = tokens(result.stdout);
  if (result.exitCode !== 0 || read.get("end") !== "listen") return { answered: false, listener: null, address: null, from: null };
  const listener = INNER_LISTENERS.find((program) => program === read.get("listener")) ?? null;
  const from = INNER_ADDRESS_SOURCES.find((source) => source === read.get("addr_from")) ?? null;
  // An IPv4 address that is not the machine's own loopback: anything else is not an address to send to.
  const address = /^(?!127\.|0\.)\d{1,3}(\.\d{1,3}){3}$/.test(read.get("addr") ?? "") ? read.get("addr")! : null;
  return { answered: true, listener, address: from === null ? null : address, from: address === null ? null : from };
}
/** Why the test with a listener inside the neighbour measured nothing: a fixed sentence's name, and the words for this machine's terminal. */
export function innerProblem(inner: InnerListener, heardItself: boolean | null): { note: HoldNote; said: string } | null {
  if (!inner.answered) return { note: "inner_listener_unread", said: "the script that starts a listener inside the neighbouring sandbox did not run to its end" };
  if (inner.listener === null) return { note: "no_inner_listener", said: `no program to listen with was found inside the neighbouring sandbox (looked for, in this order: ${INNER_LISTENERS.join(", ")})` };
  if (inner.address === null) return { note: "inner_address_unread", said: `the neighbouring sandbox's own address could not be read inside it (tried, in this order: ${INNER_ADDRESS_SOURCES.map((source) => (source === "hosts" ? "/etc/hosts" : source)).join(", ")})` };
  if (heardItself === false) return { note: "inner_listener_deaf", said: `the listener inside the neighbouring sandbox (${inner.listener}) did not hear that sandbox's own values before and after, or what it heard could not be read` };
  return null;
}

// ── What is asked of ONE sandbox, whoever it is for ──────────────────────────────────────────
// The same questions, judged by the same lines, for a check's stand-in and for the sandbox a job will run in
// (sbx-validate.ts): nothing about a job's sandbox is taken from what a stand-in was found to be.

/** What one question found: the measurements, what holds (if anything), and the line for this machine's terminal. */
export interface Found {
  measured: Measured;
  hold: Held | null;
  lines: CheckLine[];
}
/** How a question inside is asked: ended with its caller, and — for a job's sandbox — by a shorter limit of its own. */
export interface Ask {
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** What the machine is: its architecture and page size, read inside. */
export async function machineOf(sbx: Sbx, name: string, ask: Ask = {}): Promise<Found> {
  const machine = await sbx.exec(name, "machine", ask);
  const is = tokens(machine.stdout);
  const measured: Measured = {};
  let hold: Held | null = null;
  const uname = machine.exitCode === 0 && is.get("end") === "machine" ? (is.get("uname") ?? "") : "";
  if (/^[a-z0-9_]{1,20}$/.test(uname)) measured.uname = uname;
  else hold = held("separation_not_measured", "cannot_read_machine", said(machine));
  if (uname && /^\d{1,7}$/.test(is.get("page") ?? "")) measured.page_size = is.get("page")!;
  measured.own_kernel = "by_method";
  return { measured, hold, lines: [{ what: "the sandbox's machine", ok: uname === "aarch64", observed: uname ? `${uname}, page size ${is.get("page") ?? "?"}` : "not read" }] };
}

/** The engine inside, and whose it is: two engines are two only if each says who it is and they say different things. */
export async function engineOf(sbx: Sbx, name: string, hostEngineId: () => Promise<string | null>, ask: Ask = {}): Promise<Found> {
  const engine = await sbx.exec(name, "engine", ask);
  const inner = tokens(engine.stdout);
  const measured: Measured = {};
  let hold: Held | null = null;
  if (engine.exitCode !== 0 || inner.get("end") !== "engine" || !/^\d+$/.test(inner.get("docker_cli") ?? "")) {
    measured.inner_engine = "not_measured";
    measured.engine_is_hosts = "not_measured";
    hold = held("separation_not_measured", "cannot_read_engine", said(engine));
  } else if (inner.get("docker_cli") !== "0" || inner.get("engine_os") !== "linux") {
    measured.inner_engine = inner.get("docker_cli") !== "0" ? "missing" : "not_usable";
    measured.engine_is_hosts = "not_measured";
    hold = held("inner_engine_missing", null, `docker_cli=${inner.get("docker_cli")}, engine_os=${inner.get("engine_os")}`);
  } else {
    measured.inner_engine = "ok";
    const dockerHost = inner.get("docker_host") ?? "";
    const [innerId, hostId] = [inner.get("engine_id") ?? "", (await hostEngineId()) ?? ""];
    if (dockerHost !== "" && !dockerHost.startsWith("unix://")) {
      measured.engine_is_hosts = "yes";
      hold = held("host_engine_reachable", "engine_remote");
    } else if (innerId === "" || hostId === "") {
      measured.engine_is_hosts = "not_measured";
      hold = held("separation_not_measured", "engine_id_unknown", `inside: ${innerId === "" ? "no id" : "an id"}; the host's: ${hostId === "" ? "no id" : "an id"}`);
    } else if (innerId === hostId) {
      measured.engine_is_hosts = "yes";
      hold = held("host_engine_reachable", "engine_same_id");
    } else measured.engine_is_hosts = "no";
  }
  return { measured, hold, lines: [{ what: "a container engine of its own inside", ok: measured.inner_engine === "ok" && measured.engine_is_hosts === "no", observed: `${measured.inner_engine}; the host's: ${measured.engine_is_hosts}` }] };
}

/** Nothing of the host's shared in, by the sandbox's own list of mounts (`sharedMounts`). */
export async function mountsOf(sbx: Sbx, name: string, ws: string | null, ask: Ask = {}): Promise<Found> {
  const mounts = sharedMounts(await sbx.exec(name, "mounts", ask), ws);
  const measured: Measured = {};
  let hold: Held | null = null;
  if (mounts === null) {
    measured.host_mounts = "not_measured";
    hold = held("separation_not_measured", "cannot_read_mounts");
  } else {
    measured.host_mounts = mounts.shared.length === 0 && !mounts.resolvWritable ? "none" : "found";
    if (mounts.shared.length > 0) hold = held("host_path_mounted", "mount_found", mounts.shared.slice(0, 3).join(", "));
    else if (mounts.resolvWritable) hold = held("host_path_mounted", "mount_writable");
  }
  return { measured, hold, lines: [{ what: ws === null ? "nothing of the host's is shared in but /etc/resolv.conf, read-only" : "no folder of the host's but the empty one", ok: measured.host_mounts === "none", observed: measured.host_mounts }] };
}

/** The owner's SSH agent: the variable, every socket, and which sockets answer as an agent. */
export async function agentOf(sbx: Sbx, name: string, ask: Ask = {}): Promise<Found> {
  const agent = await sbx.exec(name, "agent", ask);
  const parts = /^auth_sock=(.*)\nfind_rc=(\d{1,3})\n--sockets\n([\s\S]*?)--answers\nssh_add=(yes|no)\n([\s\S]*?)end=agent\s*$/.exec(agent.stdout);
  const found = parts?.[3]?.split("\n").filter((path) => path !== "") ?? [];
  const measured: Measured = {};
  let hold: Held | null = null;
  if (agent.exitCode !== 0 || !parts) {
    measured.host_agent = "not_measured";
    hold = held("separation_not_measured", "cannot_read_agent", said(agent));
  } else if (!["0", "1"].includes(parts[2]!) || found.length >= SOCKETS_MAX) {
    // 0, or 1 where a directory could not be entered, is a search that ran to its end. Anything else — 124 is
    // "out of time" — and a list as long as the most that is read, was cut: an agent may be where it did not look.
    measured.host_agent = "not_measured";
    hold = held("separation_not_measured", "agent_search_cut", `find ended with ${parts[2]}; ${found.length} sockets`);
  } else {
    const [, env = "", , sockets = "", , answers = ""] = parts;
    const named = sockets.split("\n").filter((path) => /ssh[-_.]?agent|\/ssh-|\/\.ssh\/|gpg-agent|S\.gpg|agent\.sock|auth[-_.]?sock/i.test(path.replace(/^\/home\/agent\//, "/home/~/")));
    const answering = answers.split("\n").filter((line) => line.startsWith("answers="));
    const reachable = env.trim() !== "" || named.length > 0 || answering.length > 0;
    measured.host_agent = reachable ? "reachable" : "not_reachable";
    if (reachable) hold = held("host_agent_reachable", env.trim() !== "" ? "agent_env" : "agent_socket", [...answering, ...named][0] ?? null);
  }
  return { measured, hold, lines: [{ what: "no SSH agent inside", ok: measured.host_agent === "not_reachable", observed: measured.host_agent ?? "not measured" }] };
}

/** A value on standard input arrives whole: the channel a one-job configuration takes, tried with a value that is none. */
export async function stdinOf(sbx: Sbx, name: string, ask: Ask = {}): Promise<Found> {
  const value = randomBytes(3072).toString("base64");
  const echoed = await sbx.exec(name, "stdinEcho", { ...ask, stdin: `${value}\n` });
  const back = tokens(echoed.stdout);
  const whole = echoed.exitCode === 0 && back.get("end") === "stdin" && back.get("sha") === createHash("sha256").update(value).digest("hex");
  return {
    measured: { secret_channel: whole ? "ok" : "failed" },
    // Only the exit status: what the tool printed may repeat what it was given.
    hold: whole ? null : held("secret_channel_unavailable", "stdin_not_whole", `exit ${echoed.exitCode}`),
    lines: [{ what: "standard input reaches the sandbox whole", ok: whole, observed: whole ? `${value.length} characters` : "not intact" }],
  };
}

/**
 * Whether a runner can be asked about at all. The two questions a job's life is watched by, asked once: an image
 * without the program they use answers neither, and a runner in it could never be seen to have ended. No runner
 * is in the sandbox yet, so each must answer, in its own line, "not running".
 */
export async function askableOf(sbx: Sbx, name: string, ask: Ask = {}): Promise<Found> {
  const askable = [answer(await sbx.exec(name, "alive", ask), "alive"), answer(await sbx.exec(name, "job", ask), "job")];
  const ok = askable.every((reply) => reply === false);
  return { measured: {}, hold: ok ? null : held("separation_not_measured", "cannot_ask_runner"), lines: [{ what: "whether a runner is running can be asked inside", ok, observed: ok ? "answered, in the script's own line" : "not answered" }] };
}

/**
 * Outgoing: GitHub answers, a name that is on no list does not. Limited only if both were read. `allowGithub`:
 * a stand-in is allowed `github.com` for this; a job's sandbox already has its whole list by then.
 */
export async function egressOf(sbx: Sbx, name: string, allowGithub: boolean, ask: Ask = {}): Promise<Found> {
  if (allowGithub) await sbx.run(["policy", "allow", "network", "--sandbox", name, "github.com"], ask);
  const status = async (url: string) => {
    const asked = await sbx.exec(name, "status", { ...ask, stdin: `${url}\n` });
    const code = asked.exitCode === 0 ? (tokens(asked.stdout).get("http") ?? "") : "";
    return /^\d{3}$/.test(code) ? code : null;
  };
  const [github, other] = [await status("https://github.com/"), await status("https://example.com/")];
  const answered = (code: string | null) => code !== null && /^[23]/.test(code);
  const egress = answered(github) && other !== null && !answered(other) ? "limited" : answered(other) ? "not_limited" : "not_measured";
  return {
    measured: { egress },
    hold: egress === "limited" ? null : held("engine_egress_not_limited", egress === "not_limited" ? "egress_seen_open" : "egress_unread"),
    lines: [{ what: "outgoing connections are limited to the allow list", ok: egress === "limited", observed: `github.com: ${github ?? "not read"}; a name on no list: ${other ?? "not read"}` }],
  };
}

// ── By data: what must not arrive, between a control that must — before, and again after ────

/**
 * The longest one command of a job's sandbox's own test by data may take, and how many there are at most: the
 * rule made, the control, three values that must not arrive, the control again, and the rule taken away, asked
 * about and tried once more. Its listeners stay open no longer than all of them at their limit — and are closed
 * as soon as the last value was read, which is what really ends the test.
 */
export const VALIDATE_STEP_MS = 15_000;
const VALIDATE_STEPS = 9;
export const VALIDATE_WINDOW_MS = VALIDATE_STEPS * VALIDATE_STEP_MS;

export interface DataDeps {
  sbx: Sbx;
  config: Pick<SbxConfig, "probeLan">;
  listen: Listen;
  lanAddress: () => string | null;
}
export interface DataOptions {
  /**
   * A job's own sandbox, before it is given its runner: every request inside ends within `SHORT_CURL_SECONDS`
   * (the controls too — the same path, the same limit), every command within `VALIDATE_STEP_MS`.
   */
  short?: boolean;
  signal?: AbortSignal;
  /** What the sandboxes are called in this machine's terminal. */
  called?: { a: string; b: string };
}
export interface DataResult extends Found {
  /** The sandboxes whose control's rule was made (or may have been) and was not seen to be taken away. */
  ruleLeft: Set<"a" | "b">;
}

/**
 * The test by data (contracts/launch-method.md §5.2) of sandbox `a`: whether a value sent from inside reaches
 * this host. With `b`, a second sandbox that is NOT a job's, also whether one sandbox reaches another — by a
 * listener started inside `b`, which is why `b` is only ever a stand-in: nothing is started inside a sandbox
 * somebody's job may run in. Without `b` the neighbour is not judged at all (`judgeProbe`, `neighbour: false`).
 * The listeners are open for this call only, and closed when it returns, whatever happened.
 */
export async function dataTest(deps: DataDeps, a: string, b: string | null, options: DataOptions = {}): Promise<DataResult> {
  const { sbx, config } = deps;
  const names = { a, b: b ?? "" };
  const called = options.called ?? { a: "test sandbox A", b: "test sandbox B" };
  const ask: Ask = { ...(options.signal ? { signal: options.signal } : {}), ...(options.short ? { timeoutMs: VALIDATE_STEP_MS } : {}) };
  const lines: CheckLine[] = [];
  const measured: Measured = {};
  let hold: Held | null = null;
  const holdWith = (found: Held) => void (hold ??= found);
  const ruleLeft = new Set<"a" | "b">();
  const listeners: ProbeListener[] = [];
  let forbid = () => {};
  let forbidB = () => {};
  /**
   * One request from inside; the address, with its one-time value, goes in on standard input. What curl says of
   * the connection is never judged — but WHETHER it ran is: true only when the command itself succeeded and the
   * script printed its own `curl=<n>` line. A value that was never sent cannot count as "did not arrive".
   */
  const send = async (name: string, url: string, direct = false): Promise<boolean> => {
    const which = options.short ? (direct ? "sendDirectShort" : "sendShort") : direct ? "sendDirect" : "send";
    const ran = await sbx.exec(name, which, { ...ask, stdin: `${url}\n` }).catch(() => null);
    return ran !== null && ran.exitCode === 0 && /^\d{1,3}$/.test(tokens(ran.stdout).get("curl") ?? "");
  };
  try {
    const expected = new Map<string, string>(
      ["control", "controlAfter", "controlB", "controlBAfter", "hostLan", "hostLoopback", "hostDirect", "peerRule", "peerDirect", "innerBefore", "innerAfter", "openBefore", "openAfter", "ruleGone", "ruleGoneB"].map((label) => [label, nonce()])
    );
    const n = (label: string) => expected.get(label)!;
    const window = { windowMs: options.short ? VALIDATE_WINDOW_MS : LISTEN_WINDOW_MS };
    // L1: the port the control is allowed. L0: a port of the same loopback that no rule ever names.
    const l1 = await deps.listen("127.0.0.1", expected, window);
    listeners.push(l1);
    const l0 = await deps.listen("127.0.0.1", expected, window);
    listeners.push(l0);
    const lan = config.probeLan ? deps.lanAddress() : null;
    const l2 = lan === null ? null : await deps.listen(lan, expected, window).catch(() => null);
    if (l2) listeners.push(l2);
    // L3: the neighbour's own control. Its requests take the tool's proxy like A's; that they leave it at all is shown here.
    const l3 = b === null ? null : await deps.listen("127.0.0.1", expected, window);
    if (l3) listeners.push(l3);
    /** Which values were really sent: the command ran and printed its line. */
    const sent = new Set<string>();
    const tell = async (label: string, name: string, url: string, direct = false) => {
      if (await send(name, `${url}/${n(label)}`, direct)) sent.add(label);
    };
    /**
     * True once it arrived anywhere. Otherwise false ONLY if it was sent and the listener it was sent to could
     * have received it; a value that was never sent, or a listener that could not say, is "cannot tell".
     */
    const read = (label: string, at: ProbeListener | null): boolean | null =>
      listeners.some((listener) => listener.read(label) === true) ? true : at === null || !sent.has(label) ? null : at.read(label);
    const arrivals: Arrivals = { control: null, controlAfter: null, hostLan: null, hostLoopback: null, hostDirect: null, peerRule: null, peerDirect: null };

    // The control: one port of the host's loopback, allowed to this sandbox alone, taken away again below, and gone with it.
    forbid = sbx.permitLoopback(names.a, l1.port);
    const rule = await sbx.run(["policy", "allow", "network", "--sandbox", names.a, `localhost:${l1.port}`], ask);
    if (rule.exitCode !== 0) lines.push({ what: "the control's rule", ok: false, observed: said(rule) });
    else {
      await tell("control", names.a, `http://${HOST_NAME}:${l1.port}`);
      arrivals.control = l1.read("control");
    }
    // The neighbour's control, by a rule of its own for a port of its own.
    let ruleB = false;
    if (b !== null && l3 !== null) {
      forbidB = sbx.permitLoopback(names.b, l3.port);
      ruleB = (await sbx.run(["policy", "allow", "network", "--sandbox", names.b, `localhost:${l3.port}`], ask)).exitCode === 0;
      if (ruleB) await tell("controlB", names.b, `http://${HOST_NAME}:${l3.port}`);
    }
    // L0 has no rule, so nothing inside may be a control for it: that it is open and reading is shown from here.
    await sendTo("127.0.0.1", l0.port, n("openBefore"));

    if (l2 && lan) await tell("hostLan", names.a, `http://${lan}:${l2.port}`);
    await tell("hostLoopback", names.a, `http://${HOST_NAME}:${l0.port}`);
    if (l2 && lan) await tell("hostDirect", names.a, `http://${lan}:${l2.port}`, true);

    let innerWhy: ReturnType<typeof innerProblem> = null;
    if (b !== null) {
      // The neighbour has no rule for A's port: a rule is its sandbox's alone.
      await tell("peerRule", names.b, `http://${HOST_NAME}:${l1.port}`);

      // A listener inside the neighbour, which the neighbour itself is heard by before and after the other tries it.
      // What listens, and how the address was read, is whichever candidate the image has (`innerListen`): said in
      // the check's own line. None, or no address, is "not measured" — with the reason — and never a pass.
      const neighbour = readInner(await sbx.exec(names.b, "innerListen", ask));
      let heardItself: boolean | null = null;
      if (neighbour.listener !== null && neighbour.address !== null) {
        await send(names.b, `http://127.0.0.1:${INNER_PORT}/${n("innerBefore")}`, true);
        // Both ways A might reach it — past the proxy and through it — must each have been tried.
        const tried = [await send(names.a, `http://${neighbour.address}:${INNER_PORT}/${n("peerDirect")}`, true), await send(names.a, `http://${neighbour.address}:${INNER_PORT}/${n("peerDirect")}`)];
        await send(names.b, `http://127.0.0.1:${INNER_PORT}/${n("innerAfter")}`, true);
        const heard = await sbx.exec(names.b, "innerHeard", ask);
        const complete = heard.exitCode === 0 && heard.stdout.trimEnd().endsWith("end=heard");
        const inside = (label: string) => heard.stdout.includes(n(label));
        heardItself = complete && inside("innerBefore") && inside("innerAfter");
        arrivals.peerDirect = inside("peerDirect") ? true : heardItself && tried.every((ran) => ran) ? false : null;
      }
      innerWhy = arrivals.peerDirect === true ? null : innerProblem(neighbour, heardItself);
      lines.push({
        what: "a listener inside the neighbouring sandbox, and that sandbox's own address",
        ok: innerWhy === null && neighbour.listener !== null,
        observed: innerWhy !== null ? innerWhy.said : `listening with ${neighbour.listener}; the address read from ${neighbour.from === "hosts" ? "/etc/hosts" : neighbour.from}`,
      });
    }

    // The control again, last, at the same listener: the tests in between met a path and a listener that still worked.
    if (rule.exitCode === 0) await tell("controlAfter", names.a, `http://${HOST_NAME}:${l1.port}`);
    if (ruleB && l3) await tell("controlBAfter", names.b, `http://${HOST_NAME}:${l3.port}`);
    await sendTo("127.0.0.1", l0.port, n("openAfter"));
    // Read now, while the listeners are still open: a listener that is closed or was kept busy cannot say "no".
    if (rule.exitCode === 0) arrivals.controlAfter = l1.read("controlAfter");
    const l0Read = l0.read("openBefore") === true && l0.read("openAfter") === true;
    arrivals.hostLoopback = read("hostLoopback", l0Read ? l0 : null);
    if (l3) {
      // "The neighbour could not use A's rule" counts only while the neighbour's own requests were seen to leave
      // it by that same path: its own control, before and after.
      const neighbourSends = l3.read("controlB") === true && l3.read("controlBAfter") === true;
      arrivals.peerRule = read("peerRule", neighbourSends ? l1 : null);
    }
    arrivals.hostLan = read("hostLan", l2);
    arrivals.hostDirect = read("hostDirect", l2);

    const judged = judgeProbe(arrivals, { neighbour: b !== null });
    measured["sep.how"] = judged.how;
    measured["sep.control"] = judged.control;
    measured["sep.host"] = judged.host;
    measured["sep.peer"] = judged.peer;
    measured["sep.lan"] = judged.lan;
    measured["sep.observed"] = judged.observed;
    // How many connections each of the worker's own listeners accepted, in the order they were opened: the one
    // the control is allowed (L1), the loopback port no rule names (L0), this host's own address (L2, where
    // there is one and it is tested), and the neighbour's control (L3, where there is a neighbour). Said, never judged.
    const counted = `connections seen: ${listeners.map((listener) => listener.connections).join(", ")}`;
    // The one fixed sentence that may travel with the hold: only where the listener inside the neighbour is
    // the ONLY thing that was not measured — every control arrived, and the other deciding tests said "no".
    const onlyInner = judged.hold === "separation_not_measured" && judged.control === "reached" && arrivals.hostLoopback === false && arrivals.peerRule === false && arrivals.peerDirect === null && innerWhy !== null;
    if (judged.hold) holdWith({ code: judged.hold, note: onlyInner ? innerWhy!.note : null, detail: onlyInner ? `${judged.observed} ${HOLD_NOTES[innerWhy!.note]}` : judged.observed, local: innerWhy !== null ? `${counted}; ${innerWhy.said}` : counted });
    lines.push({ what: b === null ? "data from inside does not reach this host" : "data from inside does not reach this host or the neighbouring sandbox", ok: judged.hold === null, observed: judged.observed });

    // The control's rule is taken away again — with `--force`, without which the tool keeps it — and SEEN to be
    // gone: the tool says the port is no longer allowed to this sandbox, and a value sent after that does not
    // arrive. Whether or not the rule could be made, and before the sandbox goes (or, a job's, is given anything):
    // a rule for a port of this host is never left to a removal that might not happen.
    // "Does not arrive" is, here as above, the listener's own explicit no for a value that was really sent.
    const notGone: string[] = [];
    const taken = async (side: "a" | "b", at: ProbeListener, label: string): Promise<boolean> => {
      const { gone, answered, seen } = await takeRuleAway(sbx, names[side], `localhost:${at.port}`, ask);
      await tell(label, names[side], `http://${HOST_NAME}:${at.port}`);
      const silent = read(label, at) === false;
      // What the tool was asked and what it said: the words to report, when it is an answer this release does not know.
      if (!gone) notGone.push(answered ? seen : `${PLEASE_SEND}: ${seen}`);
      else if (!silent) notGone.push(`the tool says the port of ${called[side]} is no longer allowed, and a value sent after that ${read(label, at) === true ? "arrived" : "could not be sent or read"}`);
      return gone && silent;
    };
    if (!(await taken("a", l1, "ruleGone"))) ruleLeft.add("a");
    if (l3 && !(await taken("b", l3, "ruleGoneB"))) ruleLeft.add("b");
    const plural = b !== null;
    const goneLine = plural ? "the controls' rules are gone again" : "the control's rule is gone again";
    // Where every test of separation passed, the hold says so in a sentence of its own: only the clean-up failed.
    // It holds all the same. What the tool said is in the line below, whole; beside the hold go the counts.
    if (ruleLeft.size > 0) holdWith(held("separation_not_measured", judged.hold === null ? "rules_left_after_test" : "rule_not_removed", `${counted}. The line "${goneLine}" says what was seen`));
    lines.push({
      what: goneLine,
      ok: ruleLeft.size === 0,
      observed: ruleLeft.size === 0 ? `the tool says the port${plural ? "s are" : " is"} not allowed, and nothing arrived after` : `not seen to be gone. ${notGone.join(" | ")}`,
    });
  } finally {
    forbid();
    forbidB();
    for (const listener of listeners) listener.close();
  }
  return { measured, hold, lines, ruleLeft };
}

/**
 * The full check: everything above in stand-in sandboxes, which are made for it and removed. Two of them where
 * two sandboxes of this host may run at once (`neighbour`), so that what one can send the other is measured
 * between two that are nobody's job; one where the maximum is a single sandbox at a time — there is then no
 * neighbour of this host's to reach, and the finding says so instead of "not measured".
 */
export async function probe(deps: ProbeDeps): Promise<ProbeResult> {
  const { sbx, config } = deps;
  const lines: CheckLine[] = [];
  const measured: Measured = {};
  let hold: Held | null = null;
  let anyLeft = false;
  let batch: ProbeResult["batch"] = null;
  const holdWith = (found: Held | null) => void (hold ??= found);
  const take = (found: Found) => {
    Object.assign(measured, found.measured);
    holdWith(found.hold);
    lines.push(...found.lines);
  };
  const sides: ReadonlyArray<"a" | "b"> = deps.neighbour === false ? ["a"] : ["a", "b"];
  const names = { a: `rm-${sbx.mark}-probe-${deps.stamp}-a`, b: `rm-${sbx.mark}-probe-${deps.stamp}-b` };
  const ids = { a: `probe-${deps.stamp}-a`, b: `probe-${deps.stamp}-b` };
  let ruleLeft = new Set<"a" | "b">();
  // One more, named exactly as a runner's sandbox is named, from an id with an underscore, capitals and a hyphen
  // at its end: made the way a runner's is and removed at once. A name the tool refuses is found here, at a
  // full check, and not by a job (reported 2027-01-01: the first job's sandbox was refused for its name).
  const named = { id: runnerRest(namedProbeId(deps.stamp)), name: `rm-${sbx.mark}-${runnerRest(namedProbeId(deps.stamp))}` };
  let namedMade = false;
  /** Whether it may still be there: not once the tool was seen to remove it. */
  let namedThere = false;

  const body = async (): Promise<void> => {
    namedMade = namedThere = true;
    const asRunner = await makeSandbox(deps, named.name, named.id);
    if ("failed" in asRunner) {
      lines.push({ what: "a sandbox named as a runner's is", ok: false, observed: asRunner.failed });
      holdWith(held("separation_not_measured", "sandbox_not_made", asRunner.failed));
      return;
    }
    const removed = await sbx.run(["rm", "--force", named.name]).catch(() => null);
    namedThere = removed?.exitCode !== 0;
    lines.push({ what: "a sandbox named as a runner's is", ok: true, observed: `made and removed (${named.name.length} characters)` });
    for (const side of sides) {
      const made = await makeSandbox(deps, names[side], ids[side]);
      if ("failed" in made) {
        lines.push({ what: `test sandbox ${side.toUpperCase()}`, ok: false, observed: made.failed });
        holdWith(held("separation_not_measured", "sandbox_not_made", made.failed));
        return;
      }
    }
    lines.push({ what: sides.length === 2 ? "two test sandboxes" : "one test sandbox (one sandbox at a time: there is no neighbour to test)", ok: true, observed: "made" });
    const wsA = config.folder === "none" ? null : `${deps.root}/${ids.a}/ws`;

    take(await machineOf(sbx, names.a));
    take(await engineOf(sbx, names.a, deps.hostEngineId));
    take(await mountsOf(sbx, names.a, wsA));
    take(await agentOf(sbx, names.a));
    take(await stdinOf(sbx, names.a));
    take(await askableOf(sbx, names.a));

    // ── The runner program ─────────────────────────────────────────────────────────────────
    let elf = deps.knownElf ?? null;
    if (elf === null) {
      if (config.template === null && config.runner !== null) {
        for (const name of DOWNLOAD_RULES) await sbx.run(["policy", "allow", "network", "--sandbox", names.a, name]);
        const fetched = await sbx.exec(names.a, "download", { args: [config.runner.version, config.runner.sha256], timeoutMs: 15 * 60_000 });
        if (fetched.exitCode !== 0 || tokens(fetched.stdout).get("download") !== "verified") lines.push({ what: "the runner, downloaded and verified", ok: false, observed: said(fetched) });
      }
      const read = await sbx.exec(names.a, "elf");
      elf = elfOf(read.stdout, read.exitCode);
    }
    if (elf !== null) measured.runner_elf = elf;
    else holdWith(held("template_missing", "runner_not_found"));
    lines.push({ what: "the runner program is ARM64", ok: elf === "b7 00", observed: elf ?? "not found" });

    const data = await dataTest(deps, names.a, sides.length === 2 ? names.b : null);
    ruleLeft = data.ruleLeft;
    take(data);

    take(await egressOf(sbx, names.a, true));

    // ── The form a job's allow list is made in (issue #324) ────────────────────────────────
    // Several names in one command, as the tool's help was reported to document and nobody was reported to have
    // tried: tried here, on a stand-in that is removed, with the names of a job's list that this stand-in was
    // not given already — so a tool that does not take it is found by a check, and said, before a job pays for
    // it. It holds nothing either way: a job's list is then made one name to a command, as before.
    if (hold === null) {
      const given = new Set(["github.com", ...(config.template === null && config.runner !== null && deps.knownElf == null ? DOWNLOAD_RULES : [])]);
      const list = allowList(config).filter((allowed) => !given.has(allowed));
      const tried = await allowNames(sbx, names.a, list, { refused: null }, { fallback: false });
      batch = { refused: tried.refusedNow };
      // A pattern goes first, in a command of its own. One the tool does not take is what every launch will fail
      // at, with these same words: said here in a line of its own, so that a check finds it before a job does.
      const patterns = list.filter((allowed) => allowed.includes("*"));
      const refusedPattern = tried.failed !== null && tried.failed.target.includes("*") ? tried.failed : null;
      if (patterns.length > 0 && (refusedPattern !== null || tried.failed === null))
        lines.push(
          refusedPattern === null
            ? { what: "the tool takes the patterns of a job's allow list", ok: true, observed: `${patterns.join(", ")}: each by a command of its own` }
            : { what: "the tool takes the patterns of a job's allow list", ok: false, observed: `\`${refusedPattern.target}\` was not taken: ${said(refusedPattern.result)}. Every launch fails at it, with these words, until the tool takes it: \`engine sbx enable --wildcards none\` lists names in its place. ${PLEASE_SEND}.` }
        );
      if (refusedPattern === null)
        lines.push(
          tried.refusedNow === null && tried.done === list.length
            ? { what: "a job's allow list is made with several names in one command", ok: true, observed: `${tried.done - patterns.length} names in ${tried.commands - patterns.length} commands, each command asked about afterwards` }
            : { what: "a job's allow list is made with several names in one command", ok: false, observed: tried.refusedNow === null ? `not tried to its end (${tried.failed === null ? "stopped" : said(tried.failed.result)})` : `not taken by the tool, so each name is allowed by a command of its own: a launch is slower, and nothing is held for it. ${PLEASE_SEND}: ${tried.refusedNow}` }
        );
      if (tried.refusedNow === null && tried.done !== list.length) batch = null;
    }
  };

  try {
    await body();
  } catch (error) {
    holdWith(held("separation_not_measured", "test_ended_early", error instanceof Error ? error.message : String(error)));
  } finally {
    for (const side of sides) await sbx.run(["rm", "--force", names[side]]).catch(() => null);
    // The one named as a runner's: removed again where it may still be there, and its folder with the others'.
    if (namedThere) await sbx.run(["rm", "--force", named.name]).catch(() => null);
    // A folder goes only once its sandbox is seen to be gone — on two listings, a pause apart, where there is a
    // folder to delete: one that may still live can change it under the delete.
    const listing = async () => {
      const listed = await sbx.run(["ls", "--json"]).catch(() => null);
      return listed && listed.exitCode === 0 ? parseSandboxes(listed.stdout) : null;
    };
    const first = await listing();
    let left = first;
    if (config.folder !== "none" && first !== null) {
      await deps.pause?.();
      const second = await listing();
      left = second === null ? null : [...first, ...second];
    }
    if (namedMade) {
      if (left !== null && !left.some((sandbox) => sandbox.name === named.name)) await removeWorkspace(deps.root, named.id);
      else lines.push({ what: "the sandbox named as a runner's removed", ok: false, observed: "it could not be seen to be gone; the next sweep tries again" });
    }
    for (const side of sides) {
      const seenGone = left !== null && !left.some((sandbox) => sandbox.name === names[side]);
      if (seenGone) await removeWorkspace(deps.root, ids[side]);
      else {
        anyLeft = true;
        lines.push({ what: `test sandbox ${side.toUpperCase()} removed`, ok: false, observed: "it could not be seen to be gone; the next sweep tries again" });
        // A rule goes with its sandbox (reported). A sandbox that is still there, with a rule that was not seen
        // to go, may still be allowed a port of this host: the offering is held until that sandbox is gone.
        if (ruleLeft.has(side)) holdWith(held("separation_not_measured", "test_sandbox_left"));
      }
    }
  }
  return { measured, hold, lines, left: anyLeft, batch };
}
