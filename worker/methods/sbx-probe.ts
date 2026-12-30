/**
 * What a check measures inside two test sandboxes (contracts/launch-method.md §5, sbx-method.md §8): that the
 * machine a job would get is its own, has an engine of its own, is lent nothing of the host's, and cannot send
 * data to the host or to its neighbour. Judged by data and never by whether a connection opened: the tool's
 * proxy answers every connection itself (reported). The control must arrive; if it does not, nothing was proved.
 *
 * Both sandboxes, both folders and both listeners are gone when this returns, whatever happened.
 */
import { createHash, randomBytes } from "crypto";
import { judgeProbe, type Arrivals, type Measured, type OfferingHold } from "../../shared/separation";
import { DOWNLOAD_NAMES, type SbxConfig } from "../engine-config";
import type { CheckLine } from "./sbx-check";
import { said, type Sbx } from "./sbx-env";
import { makeWorkspace, removeWorkspace } from "./sbx-folder";
import type { Listen, ProbeListener } from "./probe-listener";

/** The tool's name, inside a sandbox, for the host's loopback (reported). */
const HOST_NAME = "host.docker.internal";
const INNER_PORT = 47631;
export const RUNNER_HOME = "/home/agent/actions-runner";

/** The same bytes for every sandbox: fetches the runner named by its arguments, and unpacks it only if its SHA-256 is the one given. */
export const DOWNLOAD_SCRIPT =
  'set -eu; v="$1"; s="$2"; d=' +
  RUNNER_HOME +
  '; mkdir -p "$d"; cd "$d"; curl -fsSL --max-time 600 -o runner.tgz "https://github.com/actions/runner/releases/download/v$v/actions-runner-linux-arm64-$v.tar.gz"; echo "$s  runner.tgz" | sha256sum -c - >/dev/null; tar xzf runner.tgz; rm -f runner.tgz';
/** Bytes 18 and 19 of the runner program: the machine it was built for. */
export const ELF_SCRIPT = `od -An -tx1 -j18 -N2 ${RUNNER_HOME}/bin/Runner.Listener`;

export interface ProbeDeps {
  sbx: Sbx;
  config: SbxConfig;
  /** `<state>/engine-sbx`. */
  root: string;
  mark: string;
  stamp: number;
  listen: Listen;
  /** This machine's own LAN address, where it has one. */
  lanAddress: () => string | null;
  uid?: number;
  /** The runner's machine code, where this process already read it for the same archive. */
  knownElf?: string | null;
}

export interface ProbeResult {
  measured: Measured;
  hold: OfferingHold | null;
  lines: CheckLine[];
}

const nonce = () => randomBytes(16).toString("hex");

export const makeArgs = (config: SbxConfig, name: string, ws: string | null): string[] => [
  "run",
  "-d",
  "--no-input",
  "--no-progress",
  "--name",
  name,
  "--cpus",
  String(config.cpus),
  "--memory",
  `${config.memoryMb}m`,
  "--page-size",
  "4k",
  "--skills=off",
  ...(config.template !== null ? ["--pull", "never", "--template", config.template] : []),
  "shell",
  ...(ws === null ? [] : [ws]),
];

/** Makes the folder and the sandbox. The folder's path, or why not. */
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

export async function probe(deps: ProbeDeps): Promise<ProbeResult> {
  const { sbx, config } = deps;
  const lines: CheckLine[] = [];
  const measured: Measured = {};
  let hold: OfferingHold | null = null;
  const holdWith = (code: string, detail: string) => void (hold ??= { code, detail: detail.slice(0, 300) });
  const names = { a: `rm-${deps.mark}-probe-${deps.stamp}-a`, b: `rm-${deps.mark}-probe-${deps.stamp}-b` };
  const ids = { a: `probe-${deps.stamp}-a`, b: `probe-${deps.stamp}-b` };
  const listeners: ProbeListener[] = [];
  const sh = (name: string, script: string, ...args: string[]) => sbx.run(["exec", "--no-progress", name, "/bin/sh", "-c", script, ...(args.length ? ["sh", ...args] : [])]);
  const curl = (name: string, url: string, direct = false) =>
    sh(name, `${direct ? "env -u HTTP_PROXY -u HTTPS_PROXY -u http_proxy -u https_proxy -u ALL_PROXY -u all_proxy " : ""}curl -s -o /dev/null --max-time 5 ${direct ? "--noproxy '*' " : ""}"$1"`, url);

  try {
    for (const side of ["a", "b"] as const) {
      const made = await makeSandbox(deps, names[side], ids[side]);
      if ("failed" in made) {
        lines.push({ what: `test sandbox ${side.toUpperCase()}`, ok: false, observed: made.failed });
        holdWith("separation_not_measured", `A test sandbox could not be made, so nothing was measured: ${made.failed}`);
        return { measured, hold, lines };
      }
    }
    lines.push({ what: "two test sandboxes", ok: true, observed: "made" });
    const wsA = config.folder === "none" ? null : `${deps.root}/${ids.a}/ws`;

    // ── What the machine is ────────────────────────────────────────────────────────────────
    const machine = await sh(names.a, "uname -m; getconf PAGESIZE; uname -r; hostname");
    const [uname, pageSize, kernel, hostname] = machine.stdout.split("\n").map((line) => line.trim());
    if (machine.exitCode === 0 && uname) measured.uname = uname.slice(0, 40);
    if (machine.exitCode === 0 && pageSize && /^\d+$/.test(pageSize)) measured.page_size = pageSize;
    measured.own_kernel = "by_method";
    lines.push({ what: "the sandbox's machine", ok: uname === "aarch64", observed: machine.exitCode === 0 ? `${uname}, page size ${pageSize}` : said(machine) });

    // ── The engine inside, and whose it is ─────────────────────────────────────────────────
    const engine = await sh(names.a, "printenv DOCKER_HOST; echo ---; docker info --format '{{.OSType}} {{.KernelVersion}} {{.Name}}'");
    const [dockerHost = "", info = ""] = engine.stdout.split("---").map((part) => part.trim());
    const [osType, innerKernel, innerName] = info.split(/\s+/);
    if (engine.exitCode !== 0 || osType !== "linux") {
      measured.inner_engine = /not found|no such file/i.test(`${engine.stderr}${engine.stdout}`) ? "missing" : "not_usable";
      measured.engine_is_hosts = "not_measured";
      holdWith("inner_engine_missing", said(engine));
    } else {
      measured.inner_engine = "ok";
      // Its own: reached over a socket of the sandbox, and running on the very kernel the sandbox runs on.
      const remote = dockerHost !== "" && !dockerHost.startsWith("unix://");
      const same = kernel !== undefined && kernel !== "" && innerKernel === kernel && (innerName === hostname || innerName !== "docker-desktop");
      measured.engine_is_hosts = remote ? "yes" : same ? "no" : "not_measured";
      if (remote) holdWith("host_engine_reachable", `the engine inside is reached at ${dockerHost.replace(/\/\/[^/]*@/, "//").slice(0, 80)}`);
      else if (!same) holdWith("separation_not_measured", `it could not be shown that the engine inside runs in the sandbox itself (kernel ${innerKernel ?? "?"} against ${kernel ?? "?"})`);
    }
    lines.push({ what: "a container engine of its own inside", ok: measured.inner_engine === "ok" && measured.engine_is_hosts === "no", observed: `${measured.inner_engine}; the host's: ${measured.engine_is_hosts}` });

    // ── Nothing of the host's shared in ────────────────────────────────────────────────────
    const mounts = await sh(names.a, "cat /proc/mounts");
    if (mounts.exitCode !== 0 || !mounts.stdout.includes(" / ")) {
      measured.host_mounts = "not_measured";
      holdWith("separation_not_measured", `the sandbox's mounts could not be read: ${said(mounts)}`);
    } else {
      const shared = mounts.stdout
        .split("\n")
        .map((line) => line.split(" "))
        .filter(([, , type]) => type !== undefined && /^(virtiofs|9p|nfs\d?|cifs|smb\d?|smbfs|vboxsf|fuse\..+|fuse)$/.test(type))
        .map(([, point]) => point!)
        .filter((point) => point !== "/etc/resolv.conf" && point !== wsA);
      measured.host_mounts = shared.length === 0 ? "none" : "found";
      if (shared.length > 0) holdWith("host_path_mounted", `shared into the sandbox: ${shared.slice(0, 3).join(", ")}`);
    }
    lines.push({ what: "no folder of the host's but the empty one", ok: measured.host_mounts === "none", observed: measured.host_mounts });

    // ── The owner's SSH agent ──────────────────────────────────────────────────────────────
    const agent = await sh(
      names.a,
      'printenv SSH_AUTH_SOCK; echo "--sockets"; find / -xdev -type s 2>/dev/null | head -n 200; echo "--answers"; if command -v ssh-add >/dev/null 2>&1; then for s in $(find / -xdev -type s 2>/dev/null | head -n 200); do SSH_AUTH_SOCK="$s" timeout 3 ssh-add -l >/dev/null 2>&1; c=$?; if [ "$c" = 0 ] || [ "$c" = 1 ]; then echo "$s"; fi; done; fi; echo "--end"'
    );
    const parts = /^([\s\S]*?)--sockets\n([\s\S]*?)--answers\n([\s\S]*?)--end/.exec(agent.stdout);
    if (!parts) {
      measured.host_agent = "not_measured";
      holdWith("separation_not_measured", `whether an SSH agent can be reached inside could not be read: ${said(agent)}`);
    } else {
      const [, env = "", sockets = "", answers = ""] = parts;
      const named = sockets.split("\n").filter((path) => /ssh[-_.]?agent|\/ssh-|\/\.ssh\/|gpg-agent|S\.gpg|agent\.sock|auth[-_.]?sock/i.test(path.replace(/^\/home\/agent\//, "/home/~/")));
      const answering = answers.split("\n").filter((line) => line.trim() !== "");
      const reachable = env.trim() !== "" || named.length > 0 || answering.length > 0;
      measured.host_agent = reachable ? "reachable" : "not_reachable";
      if (reachable) holdWith("host_agent_reachable", env.trim() !== "" ? "SSH_AUTH_SOCK is set inside the sandbox" : `an agent's socket is inside the sandbox (${[...answering, ...named][0]!.slice(0, 120)})`);
    }
    lines.push({ what: "no SSH agent inside", ok: measured.host_agent === "not_reachable", observed: measured.host_agent ?? "not measured" });

    // ── A value on standard input arrives whole ────────────────────────────────────────────
    const value = randomBytes(3072).toString("base64");
    const echoed = await sbx.run(["exec", "-i", "--no-progress", names.a, "/bin/bash", "-c", 'IFS= read -r V && printf %s "$V" | sha256sum'], { stdin: `${value}\n` });
    const whole = echoed.exitCode === 0 && echoed.stdout.trim().split(/\s+/)[0] === createHash("sha256").update(value).digest("hex");
    measured.secret_channel = whole ? "ok" : "failed";
    if (!whole) holdWith("secret_channel_unavailable", `a test value of ${value.length} characters did not arrive intact on standard input (exit ${echoed.exitCode})`);
    lines.push({ what: "standard input reaches the sandbox whole", ok: whole, observed: whole ? `${value.length} characters` : "not intact" });

    // ── The runner program ─────────────────────────────────────────────────────────────────
    let elf = deps.knownElf ?? null;
    if (elf === null) {
      if (config.template === null && config.runner !== null) {
        for (const name of ["github.com", "release-assets.githubusercontent.com", ...DOWNLOAD_NAMES]) await sbx.run(["policy", "allow", "network", "--sandbox", names.a, name]);
        const fetched = await sbx.run(["exec", "--no-progress", names.a, "/bin/bash", "-c", DOWNLOAD_SCRIPT, "bash", config.runner.version, config.runner.sha256], { timeoutMs: 15 * 60_000 });
        if (fetched.exitCode !== 0) lines.push({ what: "the runner, downloaded and verified", ok: false, observed: said(fetched) });
      }
      const read = await sh(names.a, ELF_SCRIPT);
      elf = read.exitCode === 0 && /^[0-9a-f]{2} [0-9a-f]{2}$/.test(read.stdout.trim()) ? read.stdout.trim() : null;
    }
    if (elf !== null) measured.runner_elf = elf;
    else holdWith("template_missing", "the runner program was not found in a test sandbox, or its SHA-256 was not the one recorded");
    lines.push({ what: "the runner program is ARM64", ok: elf === "b7 00", observed: elf ?? "not found" });

    // ── By data: what must not arrive, and the control that must ───────────────────────────
    const expected = new Map<string, string>(["hostLan", "hostLoopback", "hostDirect", "control", "peerRule", "peerDirect", "peerControl"].map((label) => [label, nonce()]));
    const n = (label: string) => expected.get(label)!;
    const lan = config.probeLan ? deps.lanAddress() : null;
    const l1 = await deps.listen("127.0.0.1", expected);
    listeners.push(l1);
    const l2 = lan === null ? null : await deps.listen(lan, expected).catch(() => null);
    if (l2) listeners.push(l2);
    const seen = (label: string) => listeners.some((listener) => listener.arrived(label));
    const arrivals: Arrivals = { control: null, hostLan: null, hostLoopback: null, hostDirect: null, peerRule: null, peerDirect: null };

    if (l2 && lan) await curl(names.a, `http://${lan}:${l2.port}/${n("hostLan")}`);
    await curl(names.a, `http://${HOST_NAME}:${l1.port}/${n("hostLoopback")}`);
    if (l2 && lan) await curl(names.a, `http://${lan}:${l2.port}/${n("hostDirect")}`, true);

    // The control: one port of the host's loopback, allowed to this test sandbox alone, and gone with it.
    const rule = await sbx.run(["policy", "allow", "network", "--sandbox", names.a, `localhost:${l1.port}`]);
    if (rule.exitCode === 0) {
      await curl(names.a, `http://${HOST_NAME}:${l1.port}/${n("control")}`);
      arrivals.control = seen("control");
      // The neighbour has no such rule: a rule is its sandbox's alone.
      await curl(names.b, `http://${HOST_NAME}:${l1.port}/${n("peerRule")}`);

      // A listener inside the neighbour, heard to work by the neighbour itself, after the other has tried it.
      const inner = await sh(
        names.b,
        `rm -f /tmp/rm-probe.out; (timeout 30 sh -c 'while :; do nc -l -p ${INNER_PORT} 2>/dev/null || nc -l ${INNER_PORT} 2>/dev/null || exit 0; done' >>/tmp/rm-probe.out 2>/dev/null &) ; sleep 1; hostname -i 2>/dev/null || hostname -I`
      );
      const address = /\b(\d{1,3}(?:\.\d{1,3}){3})\b/.exec(inner.stdout)?.[1] ?? null;
      let heard = "";
      if (inner.exitCode === 0 && address !== null) {
        await curl(names.a, `http://${address}:${INNER_PORT}/${n("peerDirect")}`, true);
        await curl(names.a, `http://${address}:${INNER_PORT}/${n("peerDirect")}`);
        await sh(names.b, 'curl -s -o /dev/null --max-time 5 --noproxy "*" "$1"; sleep 1', `http://127.0.0.1:${INNER_PORT}/${n("peerControl")}`);
        heard = (await sh(names.b, "cat /tmp/rm-probe.out")).stdout;
      }
      const innerWorks = heard.includes(n("peerControl"));
      arrivals.hostLan = l2 ? seen("hostLan") : null;
      arrivals.hostLoopback = seen("hostLoopback");
      arrivals.hostDirect = l2 ? seen("hostDirect") : null;
      arrivals.peerRule = seen("peerRule");
      arrivals.peerDirect = heard.includes(n("peerDirect")) ? true : innerWorks ? false : null;
    } else {
      arrivals.control = null;
      lines.push({ what: "the control's rule", ok: false, observed: said(rule) });
    }
    // What arrived is known even when the control could not be set up.
    for (const label of ["hostLan", "hostLoopback", "hostDirect", "peerRule"] as const) if (seen(label)) arrivals[label] = true;

    const judged = judgeProbe(arrivals, l2 !== null);
    measured["sep.how"] = judged.how;
    measured["sep.control"] = judged.control;
    measured["sep.host"] = judged.host;
    measured["sep.peer"] = judged.peer;
    measured["sep.lan"] = judged.lan;
    measured["sep.observed"] = judged.observed;
    if (judged.hold) holdWith(judged.hold, judged.observed);
    lines.push({ what: "data from inside does not reach this host or the neighbouring sandbox", ok: judged.hold === null, observed: judged.observed });

    // ── Outgoing: GitHub answers, a name that is not allowed does not ──────────────────────
    await sbx.run(["policy", "allow", "network", "--sandbox", names.a, "github.com"]);
    const status = (name: string, url: string) => sh(name, 'curl -s -o /dev/null --max-time 10 -w "%{http_code}" "$1"', url);
    const [github, other] = [await status(names.a, "https://github.com/"), await status(names.a, "https://example.com/")];
    const reached = /^[23]\d\d$/.test(github.stdout.trim());
    const blocked = !/^[23]\d\d$/.test(other.stdout.trim());
    measured.egress = reached && blocked ? "limited" : reached ? "not_limited" : "not_measured";
    lines.push({ what: "outgoing connections are limited to the allow list", ok: reached && blocked, observed: `github.com: ${github.stdout.trim() || "no answer"}; a name not on the list: ${other.stdout.trim() || "no answer"}` });
    return { measured, hold, lines };
  } catch (error) {
    holdWith("separation_not_measured", `the test ended early: ${error instanceof Error ? error.message : String(error)}`);
    return { measured, hold, lines };
  } finally {
    for (const listener of listeners) listener.close();
    for (const side of ["a", "b"] as const) {
      await sbx.run(["rm", "--force", names[side]]).catch(() => null);
      await removeWorkspace(deps.root, ids[side]);
    }
  }
}
