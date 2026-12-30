/**
 * The launch method `sbx-sandbox` (013, increment B): an engine runner in a Docker Sandboxes sandbox — a small
 * virtual machine with a container engine of its own — on an Apple Silicon Mac. It exists so that a job that
 * builds or runs containers needs neither the host's engine socket nor a privileged container: it is given
 * neither, ever. specs/013-engine-runners/contracts/sbx-method.md is the list of what this may run.
 *
 * What it must keep:
 *   - the one-job configuration goes to the sandbox on standard input and nowhere else;
 *   - every sandbox is new, is given an empty folder of its own, and is removed with that folder;
 *   - no setting of the installation is ever changed: where one is unsafe the offering is HELD, with the
 *     command its owner can run, and nothing is started;
 *   - nothing is concluded from an exit code, and nothing about separation from a connection that opened.
 *
 * The facts this is built on were reported from one Mac, by hand, and not observed by this project; several
 * were not measured at all. So every gate is measured here, at each check, and an offering whose gates were
 * not all measured true serves no job.
 */
import { createHash } from "crypto";
import { networkInterfaces } from "os";
import { LINUX_ARM64_SBX, parseOffering, SBX_METHOD } from "../../shared/offerings";
import { RUNNER_ID_PATTERN } from "../../shared/labels";
import { engineHoldText } from "../../shared/reasons";
import { holdOf, orderedMeasured, type Measured, type OfferingHold } from "../../shared/separation";
import { evaluateEngineKind, parseFacts, type Facts } from "../../shared/verification";
import {
  allowList,
  blockedSummary,
  engineRoot,
  noteBlocked,
  parseBlockedLog,
  readBlocked,
  readSbxConfig,
  type SbxConfig,
} from "../engine-config";
import type { Instance, LaunchMethod, Measurement, MethodContext, MethodFactory, Offered } from "../method";
import { listen as realListen, type Listen } from "./probe-listener";
import { parseSandboxes, staticCheck, type CheckLine, type StaticCheck } from "./sbx-check";
import { createSbx, said, type Sbx } from "./sbx-env";
import { listWorkspaces, removeWorkspace } from "./sbx-folder";
import { DOWNLOAD_SCRIPT, ELF_SCRIPT, makeSandbox, probe, RUNNER_HOME } from "./sbx-probe";

/**
 * The same bytes for every job; it holds no secret. The configuration is read from standard input into the
 * runner's own environment and is in no argument, no file and no log.
 */
export const LAUNCHER = `unset GH_TOKEN GITHUB_TOKEN SSH_AUTH_SOCK; export DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1; IFS= read -r ACTIONS_RUNNER_INPUT_JITCONFIG && export ACTIONS_RUNNER_INPUT_JITCONFIG && exec ${RUNNER_HOME}/run.sh`;

/** A probe is not made more often than this by the server's asking. `running-man-worker check` always makes one. */
export const PROBE_EVERY_MS = 5 * 60_000;
/** What is read without making a sandbox is read again this often. */
const STATIC_EVERY_MS = 60_000;
/** A test sandbox older than this was cut short, and is removed. */
const PROBE_STALE_MS = 5 * 60_000;
const FAILURES_HOLD = 3;

/** The mark on everything this pairing makes: eight characters from the host's id, plain enough for any name. */
export const markOf = (hostId: string): string => createHash("sha256").update(hostId).digest("hex").slice(0, 8);
export const sandboxName = (mark: string, runnerId: string): string => `rm-${mark}-${runnerId}`;

/** This machine's first IPv4 address that is not loopback: where a neighbour on the network would reach it. */
export function lanAddress(): string | null {
  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses ?? []) if (address.family === "IPv4" && !address.internal) return address.address;
  }
  return null;
}

export interface SbxMeasurement extends Measurement {
  lines: CheckLine[];
  hold: OfferingHold | null;
}

export interface SbxOptions {
  listen?: Listen;
  lanAddress?: () => string | null;
  /** The worker's account, where a test has another. */
  uid?: number;
  /** Always make a probe at a check: `running-man-worker check`, which is asked for by a person. */
  probeAlways?: boolean;
}

export function createSbxMethod(context: MethodContext, options: SbxOptions = {}): LaunchMethod {
  const home = context.home;
  const mark = markOf(context.hostId ?? "");
  const prefix = `rm-${mark}-`;
  const root = home === undefined ? null : engineRoot(home);
  const onMac = context.platform.name === "darwin" && context.processArch === "arm64";

  let lastStatic: { at: number; result: StaticCheck; path: string } | null = null;
  let lastProbe: { at: number; measured: Measured; hold: OfferingHold | null; key: string } | null = null;
  /** The policy's own answer, from the last time all of §3 was read. */
  let policyEgress: StaticCheck["egress"] = "not_measured";
  let knownElf: { sha: string; elf: string } | null = null;
  let failures = 0;
  /** Sandboxes this process is making now: their folders are not leftovers. */
  const making = new Set<string>();
  let heldSaid: string | null = null;

  const config = async (): Promise<SbxConfig | null | { problem: string }> => {
    if (!onMac || home === undefined) return null;
    const stored = await readSbxConfig(home);
    return stored.state === "absent" ? null : stored.state === "unreadable" ? { problem: stored.problem } : stored.config;
  };
  const tool = (set: SbxConfig): Sbx => createSbx(context.runner, set.sbxPath, context.signal);
  const keyOf = (set: SbxConfig) => JSON.stringify([set.sbxPath, set.template, set.runner, set.folder, set.cpus, set.memoryMb]);

  /** Everything known of the offering now, as the server is told it. */
  async function measuredNow(set: SbxConfig, fixed: StaticCheck, found: typeof lastProbe): Promise<{ measured: Measured; hold: OfferingHold | null }> {
    const measured: Measured = { kind: "engine", ...(found?.measured ?? {}) };
    if (fixed.tool) measured.tool = fixed.tool;
    measured.cpus = String(set.cpus);
    measured.memory_mb = String(set.memoryMb);
    measured.egress_names = String(allowList(set).length);
    const probed = found?.measured.egress;
    measured.egress = policyEgress === "limited" && probed === "limited" ? "limited" : policyEgress === "not_limited" || probed === "not_limited" ? "not_limited" : "not_measured";
    const blocked = blockedSummary(await readBlocked(home!).catch(() => []));
    if (blocked) measured.egress_blocked = blocked;
    // Nothing here has seen a job outlive a restart of the worker on this machine.
    measured.survives_worker = "not_measured";
    if (found) measured.probed_at = String(found.at);
    const hold: OfferingHold | null =
      fixed.hold ??
      found?.hold ??
      (failures >= FAILURES_HOLD ? { code: "launches_failing", detail: `${failures} launches in a row failed` } : null) ??
      (found ? null : { code: "separation_not_measured", detail: "No test has been made yet on this host." }) ??
      // Whatever is still missing holds as well: the same rule the server applies to what it is sent.
      holdOf({ ...orderedMeasured(measured) }, "arm64");
    if (hold) {
      measured.hold = hold.code;
      if (hold.detail) measured.hold_detail = hold.detail;
    }
    return { measured, hold };
  }

  async function readStatic(set: SbxConfig, scope: "full" | "light"): Promise<StaticCheck> {
    const result = await staticCheck(tool(set), set, scope);
    if (scope === "full") policyEgress = result.egress;
    lastStatic = { at: context.now(), result, path: set.sbxPath };
    return result;
  }

  const sayHold = (hold: OfferingHold | null) => {
    const said = hold?.code ?? "";
    if (said === heldSaid) return;
    heldSaid = said;
    if (hold === null) return context.log("Engine runners (sbx-sandbox): every gate was measured true.");
    const { sentence, fix } = engineHoldText(hold.code);
    context.log(`Engine runners (sbx-sandbox) are held (${hold.code}): ${sentence} ${fix}${hold.detail ? ` Observed: ${hold.detail}` : ""}`);
  };

  /** The sandboxes of this pairing that the tool lists. Null when it cannot be asked. */
  async function ours(set: SbxConfig): Promise<Array<{ name: string; rest: string; running: boolean }> | null> {
    const listed = await tool(set).run(["ls", "--json"]);
    const all = listed.exitCode === 0 ? parseSandboxes(listed.stdout) : null;
    return all === null ? null : all.filter((entry) => entry.name.startsWith(prefix)).map((entry) => ({ ...entry, rest: entry.name.slice(prefix.length) }));
  }

  const facts = async (imageRef: string, set: SbxConfig | null, measured: Measured, errors: Facts["errors"]): Promise<Facts> => {
    const host = await context.platform.measureHost(context.runner, context.processArch, errors);
    return {
      ...parseFacts({}),
      host,
      // An engine runner uses no image of the host's engine. The name is the one this check was asked with; the
      // id names what a sandbox is made from, so that a change of it is seen as a change.
      image: { ref: imageRef, present: true, id: set === null ? null : `sbx:${set.template ?? "stock"}:${set.runner?.version ?? "none"}`, repoDigests: [], os: "linux", architecture: "arm64", pullError: null },
      errors,
      measured: orderedMeasured(measured),
    };
  };

  const method: LaunchMethod = {
    method: SBX_METHOD,

    runs: (offering) => onMac && offering.os === "linux" && offering.arch === "arm64" && offering.method === SBX_METHOD,

    /** Offered only where its owner turned it on; then always present, held or not, with what was measured. */
    async offerings(): Promise<Offered[] | null> {
      const set = await config();
      if (set === null) return [];
      const base = { os: "linux", arch: "arm64", method: SBX_METHOD, max: 0 } as const;
      if ("problem" in set) return [{ ...base, evidence: { kind: "engine", hold: "engine_tool_missing", hold_detail: set.problem.slice(0, 300) } }];
      const fresh = lastStatic !== null && lastStatic.path === set.sbxPath && context.now() - lastStatic.at < STATIC_EVERY_MS;
      const fixed = fresh ? lastStatic!.result : await readStatic(set, "light");
      const { measured, hold } = await measuredNow(set, fixed, lastProbe?.key === keyOf(set) ? lastProbe : null);
      sayHold(hold);
      return [{ ...base, evidence: orderedMeasured(measured) }];
    },

    async measure({ offering, imageRef, purpose }): Promise<SbxMeasurement> {
      const key = offering ?? LINUX_ARM64_SBX;
      const errors: Facts["errors"] = [];
      const set = await config();
      if (set === null || "problem" in set) {
        const hold = { code: "engine_tool_missing", detail: set === null ? "Engine runners are not turned on on this host." : set.problem };
        const measured: Measured = { kind: "engine", hold: hold.code, hold_detail: hold.detail.slice(0, 300) };
        const measuredFacts = await facts(imageRef, null, measured, errors);
        return { offering: key, facts: measuredFacts, verdict: evaluateEngineKind("arm64", measuredFacts), lines: [], hold };
      }
      const lines: CheckLine[] = [];
      const fixed = await readStatic(set, purpose === "check" ? "full" : "light");
      lines.push(...fixed.lines);
      let found = lastProbe?.key === keyOf(set) ? lastProbe : null;
      // A probe is made at a check only, and only when nothing read from the tool already holds the offering:
      // no sandbox is made while, say, the owner's SSH agent would be forwarded into it.
      if (purpose === "check" && fixed.hold === null && root !== null && (options.probeAlways || found === null || context.now() - found.at >= PROBE_EVERY_MS)) {
        const stamp = context.now();
        making.add(`probe-${stamp}-a`).add(`probe-${stamp}-b`);
        try {
          const result = await probe({
            sbx: tool(set),
            config: set,
            root,
            mark,
            stamp,
            listen: options.listen ?? realListen,
            lanAddress: options.lanAddress ?? lanAddress,
            uid: options.uid,
            knownElf: knownElf !== null && knownElf.sha === (set.runner?.sha256 ?? set.template ?? "") ? knownElf.elf : null,
          });
          lines.push(...result.lines);
          if (result.measured.runner_elf) knownElf = { sha: set.runner?.sha256 ?? set.template ?? "", elf: result.measured.runner_elf };
          found = lastProbe = { at: stamp, measured: result.measured, hold: result.hold, key: keyOf(set) };
          if (result.hold === null) failures = 0;
        } finally {
          making.delete(`probe-${stamp}-a`);
          making.delete(`probe-${stamp}-b`);
        }
      }
      const { measured, hold } = await measuredNow(set, fixed, found);
      const measuredFacts = await facts(imageRef, set, measured, errors);
      return { offering: key, facts: measuredFacts, verdict: evaluateEngineKind("arm64", measuredFacts), lines, hold };
    },

    async checked(_imageRef, measurement) {
      sayHold((measurement as SbxMeasurement).hold);
    },

    /** Test sandboxes cut short, and folders whose sandbox is gone. A runner's sandbox is for the reconciliation to decide. */
    async sweep() {
      const set = await config();
      if (set === null || "problem" in set || root === null) return;
      const here = await ours(set);
      if (here === null) return;
      for (const sandbox of here) {
        const stamp = /^probe-(\d{1,16})-[ab]$/.exec(sandbox.rest)?.[1];
        if (stamp === undefined || making.has(sandbox.rest) || context.now() - Number(stamp) < PROBE_STALE_MS) continue;
        context.log(`Removing a test sandbox that was cut short: ${sandbox.name}.`);
        await tool(set).run(["rm", "--force", sandbox.name]);
      }
      const left = new Set((await ours(set))?.map((sandbox) => sandbox.rest) ?? here.map((sandbox) => sandbox.rest));
      for (const id of await listWorkspaces(root)) {
        if (left.has(id) || making.has(id)) continue;
        const gone = await removeWorkspace(root, id);
        context.log(gone.removed ? `Removed the folder of a sandbox that is gone: ${id}.` : `${id}: ${gone.detail}`);
      }
    },

    async place(reservations) {
      const set = await config();
      if (set === null || "problem" in set) return { refused: "engine runners are not turned on on this host" };
      const max = (await context.offeringMax?.(LINUX_ARM64_SBX)) ?? 0;
      const here = await method.list();
      if (here === null) return { refused: "the sandboxes already here cannot be counted" };
      const taken = new Set([...here.map((instance) => instance.runnerId), ...(reservations.held() as string[])]);
      if (taken.size >= max) {
        return { refused: `this host allows at most ${max} engine runner(s) at once (\`running-man-worker limit --offering ${LINUX_ARM64_SBX} <n>\`)` };
      }
      const placement = `slot-${context.now()}-${taken.size}`;
      reservations.hold(placement);
      return { placement };
    },

    /** Before the claim: the folder, the sandbox, its allow list, and the runner in it. Nothing is registered for a sandbox that cannot be made. */
    async ready({ runner, measurement, stopped }) {
      const set = await config();
      if (set === null || "problem" in set || root === null) return "engine runners are not turned on on this host";
      if ((measurement as SbxMeasurement).hold !== null) return `held: ${(measurement as SbxMeasurement).hold!.code}`;
      const sbx = tool(set);
      const name = sandboxName(mark, runner.id);
      making.add(runner.id);
      const fail = (why: string) => {
        failures += 1;
        return why;
      };
      try {
        const made = await makeSandbox({ sbx, config: set, root, uid: options.uid }, name, runner.id);
        if ("failed" in made) return fail(made.failed);
        for (const allowed of allowList(set)) {
          if (stopped.aborted) return "stopped before it was ready";
          const rule = await sbx.run(["policy", "allow", "network", "--sandbox", name, allowed]);
          if (rule.exitCode !== 0) return fail(`${allowed} could not be allowed for the sandbox: ${said(rule)}`);
        }
        if (set.template === null) {
          if (set.runner === null) return fail("no runner version and SHA-256 are recorded");
          const fetched = await sbx.run(["exec", "--no-progress", name, "/bin/bash", "-c", DOWNLOAD_SCRIPT, "bash", set.runner.version, set.runner.sha256], { timeoutMs: 15 * 60_000, signal: stopped });
          if (fetched.exitCode !== 0) return fail(`the runner could not be downloaded and verified: ${said(fetched)}`);
        }
        // The program that will run, read where it will run: never taken from the name of an image or a template.
        const elf = await sbx.run(["exec", "--no-progress", name, "/bin/sh", "-c", ELF_SCRIPT]);
        if (elf.exitCode !== 0 || elf.stdout.trim() !== "b7 00") return fail(`the runner program in the sandbox is not ARM64 (${elf.exitCode === 0 ? elf.stdout.trim().slice(0, 20) : said(elf)})`);
        return null;
      } finally {
        making.delete(runner.id);
      }
    },

    prepare: async () => null,

    async run({ runner, jitConfig }) {
      const set = await config();
      if (set === null || "problem" in set) return { exitCode: 125, neverStarted: "engine runners are not turned on on this host" };
      const sbx = tool(set);
      const name = sandboxName(mark, runner.id);
      // The one place the configuration goes: the child's standard input, then closed. No time limit: a job's length.
      const session = await sbx.run(["exec", "-i", "--no-progress", name, "/bin/bash", "-c", LAUNCHER], { stdin: `${jitConfig}\n`, timeoutMs: null });
      if (session.exitCode === 125 || session.exitCode === 127) {
        failures += 1;
        const clean = (text: string) => text.split(jitConfig).join("[removed]");
        // What the tool printed may repeat what it was given: the configuration is taken out here, before the
        // loop's own guard sees the text at all, and before it is cut to length (a cut could leave a part of it).
        const why = `the runner could not be started in its sandbox: ${said({ ...session, stdout: clean(session.stdout), stderr: clean(session.stderr) })}`;
        context.log(`${runner.name}: ${why}`);
        return { exitCode: session.exitCode, neverStarted: why };
      }
      failures = 0;
      // The session returning is not yet the runner having ended: confirmed where the runner is.
      await method.wait(name);
      await keepBlocked(set, name, runner.id);
      // What the session ended with, as it is. Nothing reads a job's result from it: GitHub says that.
      return { exitCode: session.exitCode, neverStarted: null };
    },

    async list(runnerId) {
      const set = await config();
      if (set === null) return [];
      if ("problem" in set) return null;
      const here = await ours(set);
      if (here === null) return null;
      return here
        .filter((sandbox) => RUNNER_ID_PATTERN.test(sandbox.rest) && (runnerId === undefined || sandbox.rest === runnerId))
        .map((sandbox): Instance => ({ runnerId: sandbox.rest, containerId: sandbox.name, state: sandbox.running ? "running" : "exited", exitCode: null, hostLabel: null }));
    },

    async remove(runnerId) {
      if (!RUNNER_ID_PATTERN.test(runnerId)) return { removed: false, detail: "not a runner's id" };
      const set = await config();
      if (set === null || "problem" in set || root === null) return { removed: true };
      const name = sandboxName(mark, runnerId);
      const here = await ours(set);
      if (here === null) return { removed: false, detail: "the sandboxes here cannot be listed" };
      if (here.some((sandbox) => sandbox.name === name)) {
        // By its exact name, and only that one. Its rules go with it.
        const gone = await tool(set).run(["rm", "--force", name]);
        const after = await ours(set);
        if (after === null || after.some((sandbox) => sandbox.name === name)) return { removed: false, detail: `the sandbox could not be removed: ${said(gone)}` };
      }
      return removeWorkspace(root, runnerId);
    },

    async removeInstance(instanceId) {
      const set = await config();
      if (set === null || "problem" in set || !instanceId.startsWith(prefix) || !RUNNER_ID_PATTERN.test(instanceId.slice(prefix.length))) return;
      await tool(set).run(["rm", "--force", instanceId]);
    },

    /** Until no runner program is left in it, or it is gone. There is no exit code to be had afterwards: 0 says only "ended". */
    async wait(instanceId) {
      const set = await config();
      if (set === null || "problem" in set || !instanceId.startsWith(prefix)) return null;
      for (;;) {
        if (context.signal.aborted) return null;
        const here = await ours(set);
        if (here === null) return null;
        if (!here.some((sandbox) => sandbox.name === instanceId && sandbox.running)) return 0;
        const alive = await tool(set).run(["exec", "--no-progress", instanceId, "/bin/sh", "-c", "pgrep -f Runner.Listener"]);
        // `pgrep` says 1 for "none". Anything else is not an answer, and is asked again.
        if (alive.exitCode === 1 && alive.stdout.trim() === "") return 0;
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            context.signal.removeEventListener("abort", done);
            resolve();
          };
          const timer = setTimeout(done, context.delayMs * 5);
          context.signal.addEventListener("abort", done);
        });
      }
    },

    async job(instanceId) {
      const set = await config();
      if (set === null || "problem" in set || !instanceId.startsWith(prefix)) return "unknown";
      const listed = await tool(set).run(["exec", "--no-progress", instanceId, "/bin/sh", "-c", "ps -eo args"]);
      if (listed.exitCode !== 0 || !listed.stdout.trim()) return "unknown";
      return listed.stdout.includes("Runner.Worker") ? "running" : "none";
    },
  };

  /** What this job's sandbox was not allowed to reach, kept on this machine before the sandbox goes. */
  async function keepBlocked(set: SbxConfig, name: string, runnerId: string): Promise<void> {
    if (home === undefined) return;
    const log = await tool(set).run(["policy", "log", name, "--type", "network", "--json"]).catch(() => null);
    const names = log && log.exitCode === 0 ? parseBlockedLog(log.stdout) : null;
    if (names === null) return;
    await noteBlocked(home, { runnerId, at: context.now(), names }).catch(() => {});
  }

  return method;
}

export const sbxSandbox: MethodFactory = (context) => createSbxMethod(context);
/** Whether an offering key is this method's. */
export const isSbxOffering = (key: string): boolean => parseOffering(key)?.method === SBX_METHOD;
