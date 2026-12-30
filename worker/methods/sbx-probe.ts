/**
 * What a check measures inside two test sandboxes (contracts/launch-method.md §5, sbx-method.md §8): that the
 * machine a job would get is its own, has an engine of its own, is lent nothing of the host's, and cannot send
 * data to the host or to its neighbour. Judged by data and never by whether a connection opened: the tool's
 * proxy answers every connection itself (reported).
 *
 * Three rules keep a broken test from reading as a safe host:
 *   - every question asked inside is answered by a line the script itself prints; an answer without its line
 *     is "could not be read", and holds;
 *   - "did not arrive" counts only while the listener it was sent to could have received it, and only between
 *     a control that arrived BEFORE the tests and the same control arriving again AFTER them;
 *   - the one-time values travel on standard input, so they are in no process list a job could read.
 *
 * Both sandboxes and both listeners are gone when this returns, whatever happened. A folder goes only once its
 * sandbox was seen to be gone.
 */
import { createHash, randomBytes } from "crypto";
import { judgeProbe, type Arrivals, type Measured } from "../../shared/separation";
import type { SbxConfig } from "../engine-config";
import { held, parseSandboxes, type CheckLine, type Held } from "./sbx-check";
import { INNER_PORT, makeArgs, said, SBX_TIMEOUT_MS, tokens, type Sbx } from "./sbx-env";
import { makeWorkspace, removeWorkspace } from "./sbx-folder";
import { sendTo, type Listen, type ProbeListener } from "./probe-listener";

/** The tool's name, inside a sandbox, for the host's loopback (reported). */
const HOST_NAME = "host.docker.internal";
/** The names the runner's archive is fetched through: both are on a job's own list in any case. */
export const DOWNLOAD_RULES: readonly string[] = ["github.com", "release-assets.githubusercontent.com"];
/**
 * How many commands the test by data runs inside the sandboxes, at most. Each ends by itself within
 * `SBX_TIMEOUT_MS` (a request inside within `CURL_MAX_SECONDS`), so the test cannot outlast a listener that
 * stays open for this many of them — and if it ever did, the listener says so and nothing is concluded.
 */
const DATA_STEPS = 16;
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
  /** The runner's machine code, where this process already read it for the same archive. */
  knownElf?: string | null;
}

export interface ProbeResult {
  measured: Measured;
  hold: Held | null;
  lines: CheckLine[];
}

const nonce = () => randomBytes(16).toString("hex");

/** Makes the folder and the sandbox. The folder's path, or why not (for this machine's own log). */
export async function makeSandbox(deps: Pick<ProbeDeps, "sbx" | "config" | "root" | "uid">, name: string, id: string): Promise<{ ws: string | null } | { failed: string }> {
  let ws: string | null = null;
  try {
    // Made in every case: the child's working directory is this folder, so the account's own is never the one shared.
    ws = await makeWorkspace(deps.root, id, deps.uid);
  } catch (error) {
    return { failed: `its empty folder could not be made: ${error instanceof Error ? error.message : String(error)}` };
  }
  const made = await deps.sbx.run(makeArgs(deps.config, name, deps.config.folder === "none" ? null : ws), { cwd: ws });
  return made.exitCode === 0 ? { ws } : { failed: `the sandbox could not be made: ${said(made)}` };
}

/** `b700` as the two bytes `b7 00`; null for anything else. */
export const elfOf = (stdout: string, exitCode: number): string | null => {
  const read = tokens(stdout);
  const hex = exitCode === 0 && read.get("end") === "elf" ? (read.get("elf") ?? "") : "";
  return /^[0-9a-f]{4}$/.test(hex) ? `${hex.slice(0, 2)} ${hex.slice(2)}` : null;
};

export async function probe(deps: ProbeDeps): Promise<ProbeResult> {
  const { sbx, config } = deps;
  const lines: CheckLine[] = [];
  const measured: Measured = {};
  let hold: Held | null = null;
  const holdWith = (found: Held) => void (hold ??= found);
  const names = { a: `rm-${sbx.mark}-probe-${deps.stamp}-a`, b: `rm-${sbx.mark}-probe-${deps.stamp}-b` };
  const ids = { a: `probe-${deps.stamp}-a`, b: `probe-${deps.stamp}-b` };
  const listeners: ProbeListener[] = [];
  let forbid = () => {};
  /** One request from inside; the address, with its one-time value, goes in on standard input. What curl says is never judged. */
  const send = (name: string, url: string, direct = false) => sbx.exec(name, direct ? "sendDirect" : "send", { stdin: `${url}\n` });

  try {
    for (const side of ["a", "b"] as const) {
      const made = await makeSandbox(deps, names[side], ids[side]);
      if ("failed" in made) {
        lines.push({ what: `test sandbox ${side.toUpperCase()}`, ok: false, observed: made.failed });
        holdWith(held("separation_not_measured", "sandbox_not_made", made.failed));
        return { measured, hold, lines };
      }
    }
    lines.push({ what: "two test sandboxes", ok: true, observed: "made" });
    const wsA = config.folder === "none" ? null : `${deps.root}/${ids.a}/ws`;

    // ── What the machine is ────────────────────────────────────────────────────────────────
    const machine = await sbx.exec(names.a, "machine");
    const is = tokens(machine.stdout);
    const uname = machine.exitCode === 0 && is.get("end") === "machine" ? (is.get("uname") ?? "") : "";
    if (/^[a-z0-9_]{1,20}$/.test(uname)) measured.uname = uname;
    else holdWith(held("separation_not_measured", "cannot_read_machine", said(machine)));
    if (uname && /^\d{1,7}$/.test(is.get("page") ?? "")) measured.page_size = is.get("page")!;
    measured.own_kernel = "by_method";
    lines.push({ what: "the sandbox's machine", ok: uname === "aarch64", observed: uname ? `${uname}, page size ${is.get("page") ?? "?"}` : "not read" });

    // ── The engine inside, and whose it is ─────────────────────────────────────────────────
    const engine = await sbx.exec(names.a, "engine");
    const inner = tokens(engine.stdout);
    if (engine.exitCode !== 0 || inner.get("end") !== "engine" || !/^\d+$/.test(inner.get("docker_cli") ?? "")) {
      measured.inner_engine = "not_measured";
      measured.engine_is_hosts = "not_measured";
      holdWith(held("separation_not_measured", "cannot_read_engine", said(engine)));
    } else if (inner.get("docker_cli") !== "0" || inner.get("engine_os") !== "linux") {
      measured.inner_engine = inner.get("docker_cli") !== "0" ? "missing" : "not_usable";
      measured.engine_is_hosts = "not_measured";
      holdWith(held("inner_engine_missing", null, `docker_cli=${inner.get("docker_cli")}, engine_os=${inner.get("engine_os")}`));
    } else {
      measured.inner_engine = "ok";
      const dockerHost = inner.get("docker_host") ?? "";
      const [innerId, hostId] = [inner.get("engine_id") ?? "", (await deps.hostEngineId()) ?? ""];
      if (dockerHost !== "" && !dockerHost.startsWith("unix://")) {
        measured.engine_is_hosts = "yes";
        holdWith(held("host_engine_reachable", "engine_remote"));
      } else if (innerId === "" || hostId === "") {
        // Two engines are two only if each says who it is and they say different things.
        measured.engine_is_hosts = "not_measured";
        holdWith(held("separation_not_measured", "engine_id_unknown", `inside: ${innerId === "" ? "no id" : "an id"}; the host's: ${hostId === "" ? "no id" : "an id"}`));
      } else if (innerId === hostId) {
        measured.engine_is_hosts = "yes";
        holdWith(held("host_engine_reachable", "engine_same_id"));
      } else measured.engine_is_hosts = "no";
    }
    lines.push({ what: "a container engine of its own inside", ok: measured.inner_engine === "ok" && measured.engine_is_hosts === "no", observed: `${measured.inner_engine}; the host's: ${measured.engine_is_hosts}` });

    // ── Nothing of the host's shared in ────────────────────────────────────────────────────
    const mounts = await sbx.exec(names.a, "mounts");
    if (mounts.exitCode !== 0 || mounts.stdout.trimEnd().split("\n").at(-1) !== "end=mounts rc=0" || !mounts.stdout.includes(" / ")) {
      measured.host_mounts = "not_measured";
      holdWith(held("separation_not_measured", "cannot_read_mounts", said(mounts)));
    } else {
      const shared = mounts.stdout
        .split("\n")
        .map((line) => line.split(" "))
        .filter(([, , type]) => type !== undefined && /^(virtiofs|9p|nfs\d?|cifs|smb\d?|smbfs|vboxsf|fuse\..+|fuse)$/.test(type))
        .map(([, point]) => point!)
        .filter((point) => point !== "/etc/resolv.conf" && point !== wsA);
      measured.host_mounts = shared.length === 0 ? "none" : "found";
      if (shared.length > 0) holdWith(held("host_path_mounted", "mount_found", shared.slice(0, 3).join(", ")));
    }
    lines.push({ what: "no folder of the host's but the empty one", ok: measured.host_mounts === "none", observed: measured.host_mounts });

    // ── The owner's SSH agent ──────────────────────────────────────────────────────────────
    const agent = await sbx.exec(names.a, "agent");
    const parts = /^auth_sock=(.*)\n--sockets\n([\s\S]*?)--answers\nssh_add=(yes|no)\n([\s\S]*?)end=agent\s*$/.exec(agent.stdout);
    if (agent.exitCode !== 0 || !parts) {
      measured.host_agent = "not_measured";
      holdWith(held("separation_not_measured", "cannot_read_agent", said(agent)));
    } else {
      const [, env = "", sockets = "", , answers = ""] = parts;
      const named = sockets.split("\n").filter((path) => /ssh[-_.]?agent|\/ssh-|\/\.ssh\/|gpg-agent|S\.gpg|agent\.sock|auth[-_.]?sock/i.test(path.replace(/^\/home\/agent\//, "/home/~/")));
      const answering = answers.split("\n").filter((line) => line.startsWith("answers="));
      const reachable = env.trim() !== "" || named.length > 0 || answering.length > 0;
      measured.host_agent = reachable ? "reachable" : "not_reachable";
      if (reachable) holdWith(held("host_agent_reachable", env.trim() !== "" ? "agent_env" : "agent_socket", [...answering, ...named][0] ?? null));
    }
    lines.push({ what: "no SSH agent inside", ok: measured.host_agent === "not_reachable", observed: measured.host_agent ?? "not measured" });

    // ── A value on standard input arrives whole ────────────────────────────────────────────
    const value = randomBytes(3072).toString("base64");
    const echoed = await sbx.exec(names.a, "stdinEcho", { stdin: `${value}\n` });
    const back = tokens(echoed.stdout);
    const whole = echoed.exitCode === 0 && back.get("end") === "stdin" && back.get("sha") === createHash("sha256").update(value).digest("hex");
    measured.secret_channel = whole ? "ok" : "failed";
    // Only the exit status: what the tool printed may repeat what it was given.
    if (!whole) holdWith(held("secret_channel_unavailable", "stdin_not_whole", `exit ${echoed.exitCode}`));
    lines.push({ what: "standard input reaches the sandbox whole", ok: whole, observed: whole ? `${value.length} characters` : "not intact" });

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

    // ── By data: what must not arrive, between a control that must — before, and again after ─
    const expected = new Map<string, string>(
      ["control", "controlAfter", "hostLan", "hostLoopback", "hostDirect", "peerRule", "peerDirect", "innerBefore", "innerAfter", "openBefore", "openAfter"].map((label) => [label, nonce()])
    );
    const n = (label: string) => expected.get(label)!;
    const window = { windowMs: LISTEN_WINDOW_MS };
    // L1: the port the control is allowed. L0: a port of the same loopback that no rule ever names.
    const l1 = await deps.listen("127.0.0.1", expected, window);
    listeners.push(l1);
    const l0 = await deps.listen("127.0.0.1", expected, window);
    listeners.push(l0);
    const lan = config.probeLan ? deps.lanAddress() : null;
    const l2 = lan === null ? null : await deps.listen(lan, expected, window).catch(() => null);
    if (l2) listeners.push(l2);
    /** True once it arrived anywhere; otherwise what the listener it was sent to can say — false only if it could have received it. */
    const read = (label: string, at: ProbeListener | null): boolean | null => (listeners.some((listener) => listener.read(label) === true) ? true : at === null ? null : at.read(label));
    const arrivals: Arrivals = { control: null, controlAfter: null, hostLan: null, hostLoopback: null, hostDirect: null, peerRule: null, peerDirect: null };

    // The control: one port of the host's loopback, allowed to this test sandbox alone, and gone with it.
    forbid = sbx.permitLoopback(names.a, l1.port);
    const rule = await sbx.run(["policy", "allow", "network", "--sandbox", names.a, `localhost:${l1.port}`]);
    if (rule.exitCode !== 0) lines.push({ what: "the control's rule", ok: false, observed: said(rule) });
    else {
      await send(names.a, `http://${HOST_NAME}:${l1.port}/${n("control")}`);
      arrivals.control = l1.read("control");
    }
    // L0 has no rule, so nothing inside may be a control for it: that it is open and reading is shown from here.
    await sendTo("127.0.0.1", l0.port, n("openBefore"));

    if (l2 && lan) await send(names.a, `http://${lan}:${l2.port}/${n("hostLan")}`);
    await send(names.a, `http://${HOST_NAME}:${l0.port}/${n("hostLoopback")}`);
    if (l2 && lan) await send(names.a, `http://${lan}:${l2.port}/${n("hostDirect")}`, true);
    // The neighbour has no rule: a rule is its sandbox's alone.
    await send(names.b, `http://${HOST_NAME}:${l1.port}/${n("peerRule")}`);

    // A listener inside the neighbour, which the neighbour itself is heard by before and after the other tries it.
    const listening = await sbx.exec(names.b, "innerListen");
    const address = listening.exitCode === 0 && tokens(listening.stdout).get("end") === "listen" ? (/^(\d{1,3}(?:\.\d{1,3}){3})\b/.exec(tokens(listening.stdout).get("addr") ?? "")?.[1] ?? null) : null;
    if (address !== null) {
      await send(names.b, `http://127.0.0.1:${INNER_PORT}/${n("innerBefore")}`, true);
      await send(names.a, `http://${address}:${INNER_PORT}/${n("peerDirect")}`, true);
      await send(names.a, `http://${address}:${INNER_PORT}/${n("peerDirect")}`);
      await send(names.b, `http://127.0.0.1:${INNER_PORT}/${n("innerAfter")}`, true);
      const heard = await sbx.exec(names.b, "innerHeard");
      const complete = heard.exitCode === 0 && heard.stdout.trimEnd().endsWith("end=heard");
      const inside = (label: string) => heard.stdout.includes(n(label));
      arrivals.peerDirect = inside("peerDirect") ? true : complete && inside("innerBefore") && inside("innerAfter") ? false : null;
    }

    // The control again, last, at the same listener: the tests in between met a path and a listener that still worked.
    if (rule.exitCode === 0) await send(names.a, `http://${HOST_NAME}:${l1.port}/${n("controlAfter")}`);
    await sendTo("127.0.0.1", l0.port, n("openAfter"));
    // Read now, while the listeners are still open: a listener that is closed or was kept busy cannot say "no".
    if (rule.exitCode === 0) arrivals.controlAfter = l1.read("controlAfter");
    const l0Read = l0.read("openBefore") === true && l0.read("openAfter") === true;
    arrivals.hostLoopback = read("hostLoopback", l0Read ? l0 : null);
    arrivals.peerRule = read("peerRule", l1);
    arrivals.hostLan = read("hostLan", l2);
    arrivals.hostDirect = read("hostDirect", l2);

    const judged = judgeProbe(arrivals);
    measured["sep.how"] = judged.how;
    measured["sep.control"] = judged.control;
    measured["sep.host"] = judged.host;
    measured["sep.peer"] = judged.peer;
    measured["sep.lan"] = judged.lan;
    measured["sep.observed"] = judged.observed;
    if (judged.hold) holdWith({ code: judged.hold, note: null, detail: judged.observed, local: `connections seen: ${listeners.map((listener) => listener.connections).join(", ")}` });
    lines.push({ what: "data from inside does not reach this host or the neighbouring sandbox", ok: judged.hold === null, observed: judged.observed });

    // ── Outgoing: GitHub answers, a name that is on no list does not ───────────────────────
    await sbx.run(["policy", "allow", "network", "--sandbox", names.a, "github.com"]);
    const status = async (url: string) => {
      const asked = await sbx.exec(names.a, "status", { stdin: `${url}\n` });
      const code = asked.exitCode === 0 ? (tokens(asked.stdout).get("http") ?? "") : "";
      return /^\d{3}$/.test(code) ? code : null;
    };
    const [github, other] = [await status("https://github.com/"), await status("https://example.com/")];
    const answered = (code: string | null) => code !== null && /^[23]/.test(code);
    // Limited only if both were read: GitHub answered, and the other was seen not to.
    measured.egress = answered(github) && other !== null && !answered(other) ? "limited" : answered(other) ? "not_limited" : "not_measured";
    if (measured.egress !== "limited") holdWith(held("engine_egress_not_limited", measured.egress === "not_limited" ? "egress_seen_open" : "egress_unread"));
    lines.push({ what: "outgoing connections are limited to the allow list", ok: measured.egress === "limited", observed: `github.com: ${github ?? "not read"}; a name on no list: ${other ?? "not read"}` });
    return { measured, hold, lines };
  } catch (error) {
    holdWith(held("separation_not_measured", "test_ended_early", error instanceof Error ? error.message : String(error)));
    return { measured, hold, lines };
  } finally {
    forbid();
    for (const listener of listeners) listener.close();
    for (const side of ["a", "b"] as const) await sbx.run(["rm", "--force", names[side]]).catch(() => null);
    // A folder goes only once its sandbox is seen to be gone: one that may still live can change it under the delete.
    const listed = await sbx.run(["ls", "--json"]).catch(() => null);
    const left = listed && listed.exitCode === 0 ? parseSandboxes(listed.stdout) : null;
    for (const side of ["a", "b"] as const) {
      if (left !== null && !left.some((sandbox) => sandbox.name === names[side])) await removeWorkspace(deps.root, ids[side]);
      else lines.push({ what: `test sandbox ${side.toUpperCase()} removed`, ok: false, observed: "it could not be seen to be gone, so its folder was left for the next sweep" });
    }
  }
}
