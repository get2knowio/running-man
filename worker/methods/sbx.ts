/**
 * The launch method `sbx-sandbox` (013, increment B): an engine runner in a Docker Sandboxes sandbox — a small
 * virtual machine with a container engine of its own — on an Apple Silicon Mac. It exists so that a job that
 * builds or runs containers needs neither the host's engine socket nor a privileged container: it is given
 * neither, ever. specs/013-engine-runners/contracts/sbx-method.md is the list of what this may run.
 *
 * What it must keep:
 *   - the one-job configuration goes to the sandbox on standard input and nowhere else;
 *   - every sandbox is new, is given no folder of the host's (or, by a switch, an empty one of its own), is
 *     seen from inside to share nothing else, and is removed;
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
import { HOLD_NOTES, holdOf, orderedMeasured, type Measured } from "../../shared/separation";
import type { CommandResult } from "../exec";
import { evaluateEngineKind, parseFacts, type Facts } from "../../shared/verification";
import { createDocker, HOME_WRITABLE_MARK } from "../docker";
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
import { held, parseSandboxes, staticCheck, type CheckLine, type Held, type StaticCheck } from "./sbx-check";
import { answer, createSbx, NAMED_PROBE_ID, namedProbeId, runnerOfRest, runnerRest, said, SANDBOX_NAME, SCRIPTS, tokens, type Sbx } from "./sbx-env";
import { listWorkspaces, removeWorkspace } from "./sbx-folder";
import { DOWNLOAD_RULES, elfOf, makeSandbox, probe, sharedMounts } from "./sbx-probe";

/** The same bytes for every job; it holds no secret (worker/methods/sbx-env.ts `SCRIPTS.launcher`). */
export const LAUNCHER = SCRIPTS.launcher.script;

/** A probe is not made more often than this by the server's asking. `running-man-worker check` always makes one. */
export const PROBE_EVERY_MS = 5 * 60_000;
/**
 * The oldest a probe may be for a job to be started on what it found: fifteen minutes. The server asks for a
 * check of this kind every five, so three in a row must have been missed before a host is held for this — and
 * then it is: what a test found last week says nothing about the installation as it is now.
 */
export const PROBE_MAX_AGE_MS = 15 * 60_000;
/** What is read without making a sandbox is read again this often for a report; at a launch, always. */
const STATIC_EVERY_MS = 60_000;
/** A test sandbox or its folder older than this was cut short, and is removed. Younger, it may be a check's that somebody is running by hand. */
const PROBE_STALE_MS = 5 * 60_000;
/** The same for the sandbox a template is made in, which downloads the runner first. */
const TEMPLATE_STALE_MS = 30 * 60_000;
/** A sandbox of this host's that is not a runner's: a test's, or the one a template is made in. */
const OWN_REST = /^(probe-(\d{1,16})-[ab]|template-(\d{1,16}))$/;
/** When such a sandbox was begun and how long it may take; null for a runner's. The stand-in a check names as a runner's is a test's. */
const ownOf = (rest: string): { stamp: number; staleMs: number } | null => {
  const own = OWN_REST.exec(rest);
  if (own) return { stamp: Number(own[2] ?? own[3]), staleMs: own[2] !== undefined ? PROBE_STALE_MS : TEMPLATE_STALE_MS };
  const named = NAMED_PROBE_ID.exec(runnerOfRest(rest) ?? "");
  return named ? { stamp: Number(named[1]), staleMs: PROBE_STALE_MS } : null;
};
const FAILURES_HOLD = 3;

/** The mark on everything this pairing makes: eight characters from the host's id, plain enough for any name. */
export const markOf = (hostId: string): string => createHash("sha256").update(hostId).digest("hex").slice(0, 8);
/**
 * A runner's sandbox: the host's mark, then the runner's id in hexadecimal (`runnerRest`), because the tool
 * refuses a name with an underscore (reported 2027-01-01) and an id may hold one anywhere. 44 characters for an
 * id of the server's (16 after `rnr_`). The id is read back from the name with `runnerOfRest`.
 */
export const sandboxName = (mark: string, runnerId: string): string => `rm-${mark}-${runnerRest(runnerId)}`;

/** This machine's first IPv4 address that is not loopback: where a neighbour on the network would reach it. */
export function lanAddress(): string | null {
  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses ?? []) if (address.family === "IPv4" && !address.internal) return address.address;
  }
  return null;
}

export interface SbxMeasurement extends Measurement {
  lines: CheckLine[];
  hold: Held | null;
}

export interface SbxOptions {
  listen?: Listen;
  lanAddress?: () => string | null;
  /** The worker's account, where a test has another. */
  uid?: number;
  /** Where a name leads now, for `engine allow`: every address, or null when it cannot be looked up. */
  lookup?: (name: string) => Promise<string[] | null>;
  /** Always make a probe at a check: `running-man-worker check`, which is asked for by a person. */
  probeAlways?: boolean;
}

interface Probed {
  /** By the wall clock: what is shown as the time of the test. */
  at: number;
  /** By a clock that only goes forward: what its age is counted from. Setting the wall clock back cannot make a test young again. */
  mono: number;
  measured: Measured;
  hold: Held | null;
  key: string;
}

export function createSbxMethod(context: MethodContext, options: SbxOptions = {}): LaunchMethod {
  const home = context.home;
  const mark = markOf(context.hostId ?? "");
  const prefix = `rm-${mark}-`;
  const root = home === undefined ? null : engineRoot(home);
  const onMac = context.platform.name === "darwin" && context.processArch === "arm64";
  const mono = context.monotonic ?? (() => performance.now());

  let lastStatic: { at: number; result: StaticCheck; path: string } | null = null;
  let lastProbe: Probed | null = null;
  let knownElf: { sha: string; elf: string } | null = null;
  let failures = 0;
  /** Sandboxes this process is making now: their folders are not leftovers. */
  const making = new Set<string>();
  let heldSaid: string | null = null;

  const config = async (): Promise<SbxConfig | null | { problem: string }> => {
    if (!onMac || home === undefined) return null;
    const stored = await readSbxConfig(home);
    if (stored.state === "absent") return null;
    // Without this host's id there is no mark: a name made from nothing would be every unpaired worker's.
    if (!context.hostId) return { problem: HOLD_NOTES.no_host_id };
    return stored.state === "unreadable" ? { problem: stored.problem } : stored.config;
  };
  const tool = (set: SbxConfig): Sbx => createSbx(context.runner, { path: set.sbxPath, mark, root, template: set.template, ending: context.signal, log: context.log });
  const keyOf = (set: SbxConfig) => JSON.stringify([set.sbxPath, set.template, set.templateRunner, set.templateImage, set.runner, set.folder, set.cpus, set.memoryMb]);
  /** The last probe of these settings, if it is young enough to start a job on — by a clock that only goes forward. */
  const usable = (set: SbxConfig): Probed | "too_old" | null => {
    if (lastProbe === null || lastProbe.key !== keyOf(set)) return null;
    const age = mono() - lastProbe.mono;
    return age >= 0 && age < PROBE_MAX_AGE_MS ? lastProbe : "too_old";
  };

  /** Everything known of the offering now, as the server is told it. */
  async function measuredNow(set: SbxConfig, fixed: StaticCheck, probed: Probed | "too_old" | null): Promise<{ measured: Measured; hold: Held | null }> {
    const found = probed === "too_old" ? null : probed;
    const measured: Measured = { kind: "engine", ...(found?.measured ?? {}) };
    if (fixed.tool) measured.tool = fixed.tool;
    measured.cpus = String(set.cpus);
    measured.memory_mb = String(set.memoryMb);
    measured.egress_names = String(allowList(set).length);
    // Limited only when the policy read just now denies by default AND a name on no list was seen blocked in the test.
    const seen = found?.measured.egress;
    measured.egress = fixed.egress === "limited" && seen === "limited" ? "limited" : fixed.egress === "not_limited" || seen === "not_limited" ? "not_limited" : "not_measured";
    const blocked = blockedSummary(await readBlocked(home!).catch(() => []));
    if (blocked) measured.egress_blocked = blocked;
    // Nothing here has seen a job outlive a restart of the worker on this machine.
    measured.survives_worker = "not_measured";
    if (found) measured.probed_at = String(found.at);
    // Whatever is still missing holds as well: the same rule the server applies to what it is sent.
    const missing = () => {
      const rule = holdOf({ ...orderedMeasured(measured) }, "arm64");
      return rule === null ? null : { ...rule, note: null, local: null };
    };
    const hold: Held | null =
      fixed.hold ??
      found?.hold ??
      (failures >= FAILURES_HOLD ? held("launches_failing", "launches_failing", `${failures} launches in a row failed`) : null) ??
      (found ? null : held("separation_not_measured", probed === "too_old" ? "probe_too_old" : "no_probe_yet")) ??
      missing();
    if (hold) {
      measured.hold = hold.code;
      // The name of a fixed sentence, and nothing else: what was seen stays in this machine's log.
      if (hold.note) measured.hold_detail = hold.note;
    }
    return { measured, hold };
  }

  async function readStatic(set: SbxConfig, scope: "full" | "light"): Promise<StaticCheck> {
    const result = await staticCheck(tool(set), set, scope, context.env);
    lastStatic = { at: context.now(), result, path: set.sbxPath };
    return result;
  }

  const sayHold = (hold: Held | null) => {
    const now = hold === null ? "" : `${hold.code}:${hold.note ?? ""}`;
    if (now === heldSaid) return;
    heldSaid = now;
    if (hold === null) return context.log("Engine runners (sbx-sandbox): every gate was measured true.");
    const { sentence, fix } = engineHoldText(hold.code, hold.note);
    const observed = [hold.detail, hold.local].filter((part) => part).join(" ");
    context.log(`Engine runners (sbx-sandbox) are held (${hold.code}): ${sentence} ${fix}${observed ? ` Observed: ${observed}` : ""}`);
  };

  /** The sandboxes of this pairing that the tool lists. Null when it cannot be asked, or what it printed cannot be read. */
  async function ours(set: SbxConfig): Promise<Array<{ name: string; rest: string; running: boolean | null }> | null> {
    const listed = await tool(set).run(["ls", "--json"]);
    const all = listed.exitCode === 0 ? parseSandboxes(listed.stdout) : null;
    return all === null ? null : all.filter((entry) => entry.name.startsWith(prefix)).map((entry) => ({ ...entry, rest: entry.name.slice(prefix.length) }));
  }

  /** The id the host's own engine gives itself, for telling it from the one inside a sandbox. */
  const hostEngineId = async (): Promise<string | null> => {
    const info = await createDocker(context.runner).info().catch(() => null);
    if (!info || info.exitCode !== 0) return null;
    try {
      const id = (JSON.parse(info.stdout) as { ID?: unknown }).ID;
      return typeof id === "string" && id !== "" ? id : null;
    } catch {
      return null;
    }
  };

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

  /** A test's or a template's sandbox or folder that is young may be one a command run by hand is making right now, in another process. */
  const young = (rest: string): boolean => {
    const own = ownOf(rest);
    return own !== null && Math.abs(context.now() - own.stamp) < own.staleMs;
  };

  const sleep = () =>
    new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        context.signal.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, context.delayMs * 5);
      context.signal.addEventListener("abort", done);
    });

  const method: LaunchMethod = {
    method: SBX_METHOD,

    runs: (offering) => onMac && offering.os === "linux" && offering.arch === "arm64" && offering.method === SBX_METHOD,

    /** Offered only where its owner turned it on; then always present, held or not, with what was measured. */
    async offerings(): Promise<Offered[] | null> {
      const set = await config();
      if (set === null) return [];
      const base = { os: "linux", arch: "arm64", method: SBX_METHOD, max: 0 } as const;
      if ("problem" in set) {
        const unreadable = held("engine_tool_missing", "config_unreadable", set.problem);
        sayHold(unreadable);
        return [{ ...base, evidence: { kind: "engine", hold: unreadable.code, hold_detail: unreadable.note! } }];
      }
      const fresh = lastStatic !== null && lastStatic.path === set.sbxPath && context.now() - lastStatic.at < STATIC_EVERY_MS && context.now() >= lastStatic.at;
      const fixed = fresh ? lastStatic!.result : await readStatic(set, "light");
      const { measured, hold } = await measuredNow(set, fixed, usable(set));
      sayHold(hold);
      return [{ ...base, evidence: orderedMeasured(measured) }];
    },

    async measure({ offering, imageRef, purpose }): Promise<SbxMeasurement> {
      const key = offering ?? LINUX_ARM64_SBX;
      const errors: Facts["errors"] = [];
      const set = await config();
      if (set === null || "problem" in set) {
        const hold = set === null ? held("engine_tool_missing", "not_enabled") : held("engine_tool_missing", "config_unreadable", set.problem);
        const measured: Measured = { kind: "engine", hold: hold.code, hold_detail: hold.note! };
        const measuredFacts = await facts(imageRef, null, measured, errors);
        return { offering: key, facts: measuredFacts, verdict: evaluateEngineKind("arm64", measuredFacts), lines: [], hold };
      }
      const lines: CheckLine[] = [];
      // Read from the tool now, at a check and at every launch: nothing of it is carried over from an earlier look.
      const fixed = await readStatic(set, purpose === "check" ? "full" : "light");
      lines.push(...fixed.lines);
      let found = usable(set);
      // A probe is made at a check only, and only when nothing read from the tool already holds the offering:
      // no sandbox is made while, say, the owner's SSH agent would be forwarded into it.
      const due = found === null || found === "too_old" || mono() - found.mono >= PROBE_EVERY_MS;
      if (purpose === "check" && fixed.hold === null && root !== null && (options.probeAlways || due)) {
        const stamp = context.now();
        // A test sandbox of an earlier check that is still there may still be allowed a port of this host
        // (the control's rule goes with its sandbox). It is removed first, and seen to be gone, or nothing
        // is measured and the offering is held until it is.
        const stale = (list: Awaited<ReturnType<typeof ours>>) => list?.filter((sandbox) => ownOf(sandbox.rest) !== null && !making.has(sandbox.rest) && !young(sandbox.rest)) ?? null;
        const before = stale(await ours(set));
        for (const sandbox of before ?? []) await tool(set).run(["rm", "--force", sandbox.name]).catch(() => null);
        const still = before === null ? null : before.length === 0 ? [] : stale(await ours(set));
        if (still === null || still.length > 0) {
          const left = held("separation_not_measured", still === null ? "cannot_read_sandboxes" : "test_sandbox_left", still?.map((sandbox) => sandbox.name).join(", ") ?? null);
          found = lastProbe = { at: stamp, mono: mono(), measured: {}, hold: left, key: keyOf(set) };
          const now = await measuredNow(set, fixed, found);
          const leftFacts = await facts(imageRef, set, now.measured, errors);
          return { offering: key, facts: leftFacts, verdict: evaluateEngineKind("arm64", leftFacts), lines, hold: now.hold };
        }
        const named = runnerRest(namedProbeId(stamp));
        making.add(`probe-${stamp}-a`).add(`probe-${stamp}-b`).add(named);
        try {
          const result = await probe({
            sbx: tool(set),
            config: set,
            root,
            stamp,
            listen: options.listen ?? realListen,
            lanAddress: options.lanAddress ?? lanAddress,
            hostEngineId,
            uid: options.uid,
            pause: sleep,
            knownElf: knownElf !== null && knownElf.sha === (set.runner?.sha256 ?? set.template ?? "") ? knownElf.elf : null,
          });
          lines.push(...result.lines);
          if (result.measured.runner_elf) knownElf = { sha: set.runner?.sha256 ?? set.template ?? "", elf: result.measured.runner_elf };
          found = lastProbe = { at: stamp, mono: mono(), measured: result.measured, hold: result.hold, key: keyOf(set) };
          if (result.hold === null) failures = 0;
        } finally {
          making.delete(`probe-${stamp}-a`);
          making.delete(`probe-${stamp}-b`);
          making.delete(named);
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
        if (ownOf(sandbox.rest) === null || making.has(sandbox.rest) || young(sandbox.rest)) continue;
        context.log(`Removing a sandbox of this host's that was cut short: ${sandbox.name}.`);
        await tool(set).run(["rm", "--force", sandbox.name]);
      }
      // Folders go only against lists read after that — two of them, a pause apart: one listing that leaves a
      // sandbox out is what a daemon that is restarting prints as well, and a sandbox that may be alive can
      // change its folder under a delete.
      const folders = (await listWorkspaces(root)).filter((id) => !making.has(id) && !young(id));
      if (folders.length === 0) return;
      const after = await ours(set);
      if (after === null) return;
      await sleep();
      const again = await ours(set);
      if (again === null) return;
      const left = new Set([...after, ...again].map((sandbox) => sandbox.rest));
      for (const id of folders) {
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

    /**
     * Before the claim: the folder, the sandbox, the runner in it, and only then its allow list. Nothing is
     * registered for a sandbox that cannot be made. What it answers is sent to the server, so it is fixed words;
     * what a tool printed goes to this machine's log.
     */
    async ready({ runner, measurement, stopped }) {
      const set = await config();
      if (set === null || "problem" in set || root === null) return "engine runners are not turned on on this host";
      if ((measurement as SbxMeasurement).hold !== null) return `held: ${(measurement as SbxMeasurement).hold!.code}`;
      const sbx = tool(set);
      const name = sandboxName(mark, runner.id);
      // Its folder, and everything else kept by name, goes by the part of the name after the mark.
      const rest = runnerRest(runner.id);
      making.add(rest);
      const fail = (why: string, seen?: string) => {
        failures += 1;
        context.log(`${runner.name}: ${why}${seen ? ` (${seen})` : ""}`);
        return why;
      };
      const allow = async (names: readonly string[]): Promise<string | null> => {
        for (const allowed of names) {
          if (stopped.aborted) return "stopped before it was ready";
          const rule = await sbx.run(["policy", "allow", "network", "--sandbox", name, allowed]);
          if (rule.exitCode !== 0) return fail("a name of the allow list could not be allowed for the sandbox", `${allowed}: ${said(rule)}`);
        }
        return null;
      };
      try {
        if (!SANDBOX_NAME.test(name)) return fail("the runner's id gives no name a sandbox may have");
        const made = await makeSandbox({ sbx, config: set, root, uid: options.uid }, name, rest);
        if ("failed" in made) return fail("the sandbox could not be made", made.failed);
        // What is shared into THIS sandbox, read where the job will run: nothing of the host's but what is
        // meant. Not taken from the check's test sandboxes, and not from how the sandbox was asked for.
        const shared = sharedMounts(await sbx.exec(name, "mounts"), made.ws);
        if (shared === null) return fail("what is shared into the sandbox could not be read");
        if (shared.shared.length > 0 || shared.resolvWritable) return fail("something of the host's is shared into the sandbox that must not be", shared.shared.slice(0, 3).join(", "));
        const list = allowList(set);
        if (set.template === null) {
          if (set.runner === null) return fail("no runner version and SHA-256 are recorded");
          // The runner is fetched while the sandbox may reach only the two names it is fetched through — both
          // are on a job's list (the second by the owner's decision) — and before anything else is allowed.
          const first = await allow(DOWNLOAD_RULES);
          if (first !== null) return first;
          const fetched = await sbx.exec(name, "download", { args: [set.runner.version, set.runner.sha256], timeoutMs: 15 * 60_000, signal: stopped });
          if (fetched.exitCode !== 0 || tokens(fetched.stdout).get("download") !== "verified") return fail("the runner could not be downloaded, or its SHA-256 was not the one recorded", said(fetched));
        }
        // The program that will run, read where it will run: never taken from the name of an image or a template.
        const read = await sbx.exec(name, "elf");
        const elf = elfOf(read.stdout, read.exitCode);
        if (elf !== "b7 00") return fail("the runner program in the sandbox was not found, or is not ARM64", elf ?? said(read));
        return await allow(list.filter((allowed) => set.template !== null || !DOWNLOAD_RULES.includes(allowed)));
      } finally {
        making.delete(rest);
      }
    },

    prepare: async () => null,

    async run({ runner, jitConfig }) {
      const set = await config();
      if (set === null || "problem" in set) return { exitCode: 125, neverStarted: "engine runners are not turned on on this host" };
      const sbx = tool(set);
      const name = sandboxName(mark, runner.id);
      // The one place the configuration goes: the child's standard input, then closed. No time limit: a job's length.
      const session = await sbx.exec(name, "launcher", { stdin: `${jitConfig}\n`, timeoutMs: null });
      if (session.exitCode === 125 || session.exitCode === 127) {
        failures += 1;
        // The exit status and these words, and nothing the tool printed: it was given the configuration, and
        // may have repeated any part of it. No cut or search of its text is trusted to take all of it out.
        const why = `the runner could not be started in its sandbox (exit ${session.exitCode})`;
        context.log(`${runner.name}: ${why}`);
        return { exitCode: session.exitCode, neverStarted: why };
      }
      failures = 0;
      // Said by the fixed launcher (sbx-env.ts), and only looked for: nothing the session printed is repeated.
      if (session.stderr.includes(HOME_WRITABLE_MARK)) context.log(`Note: in the sandbox of ${runner.name}, the runner's home or its directory was writable by group or others and could not be changed. The runner was started all the same; a tool that refuses a home others can write to will fail there.`);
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
        // The id is read back from the name. The stand-in a check names as a runner's is no runner.
        .map((sandbox) => ({ ...sandbox, id: runnerOfRest(sandbox.rest) }))
        .filter((sandbox): sandbox is typeof sandbox & { id: string } => sandbox.id !== null && !NAMED_PROBE_ID.test(sandbox.id) && (runnerId === undefined || sandbox.id === runnerId))
        // A state the tool named in a word this release does not know counts as running: it holds its place.
        .map((sandbox): Instance => ({ runnerId: sandbox.id, containerId: sandbox.name, state: sandbox.running === false ? "exited" : "running", exitCode: null, hostLabel: null }));
    },

    async remove(runnerId) {
      if (!RUNNER_ID_PATTERN.test(runnerId)) return { removed: false, detail: "not a runner's id" };
      const set = await config();
      if (set === null || "problem" in set || root === null) return { removed: true };
      const name = sandboxName(mark, runnerId);
      // "Gone" is the name missing from TWO listings, a pause apart: one listing without it is also what a
      // daemon that is restarting prints. Whenever it is listed, it is removed by its exact name — its rules go
      // with it — and the count begins again. Nothing is deleted, and nothing is reported removed, before that.
      let absent = 0;
      let last: CommandResult | null = null;
      for (let look = 0; look < 5; look++) {
        const here = await ours(set);
        if (here === null) return { removed: false, detail: "the sandboxes here cannot be listed" };
        if (here.some((sandbox) => sandbox.name === name)) {
          absent = 0;
          last = await tool(set).run(["rm", "--force", name]);
        } else if (++absent >= 2) return removeWorkspace(root, runnerRest(runnerId));
        await sleep();
      }
      context.log(`${name} could not be removed${last ? `: ${said(last)}` : ""}`);
      // Its folder stays: a sandbox that may be alive can change it under a delete.
      return { removed: false, detail: "the sandbox could not be removed, so its folder was left as well" };
    },

    async removeInstance(instanceId) {
      const set = await config();
      if (set === null || "problem" in set || !instanceId.startsWith(prefix) || runnerOfRest(instanceId.slice(prefix.length)) === null) return;
      await tool(set).run(["rm", "--force", instanceId]);
    },

    /**
     * Until the runner's program is seen not to be running in it, or the sandbox is seen to be gone or stopped.
     * "Seen" means the script's own line: `alive=1` printed by a command that itself succeeded. A failing
     * command, another number, no output, a list that cannot be read — none of them is an answer, and all of
     * them mean: ask again. A runner is never taken for ended because a question about it failed.
     * There is no exit code to be had afterwards: 0 says only "ended".
     */
    async wait(instanceId) {
      const set = await config();
      if (set === null || "problem" in set || !instanceId.startsWith(prefix)) return null;
      // Nothing ends a runner on one reading. "Not running" is the script's own line read twice in a row, a
      // pause apart (one such line is also what a runner replacing its own program prints for a moment). "Gone"
      // is the sandbox missing from the list, or listed as stopped, twice in a row, a pause apart, AND the
      // question inside failing both times: a list that leaves a live sandbox out once — as a daemon that is
      // restarting was not ruled out to do — ends nothing, and a runner that still answers is never ended by a list.
      let [ended, gone] = [0, 0];
      for (;;) {
        if (context.signal.aborted) return null;
        const here = await ours(set).catch(() => null);
        if (here !== null) {
          const found = here.find((sandbox) => sandbox.name === instanceId);
          const alive = await tool(set).exec(instanceId, "alive").then((result) => answer(result, "alive"), () => null);
          ended = alive === false ? ended + 1 : 0;
          gone = (found === undefined || found.running === false) && alive === null ? gone + 1 : 0;
          if (ended >= 2 || gone >= 2) return 0;
        } else [ended, gone] = [0, 0];
        await sleep();
      }
    },

    async job(instanceId) {
      const set = await config();
      if (set === null || "problem" in set || !instanceId.startsWith(prefix)) return "unknown";
      const running = await tool(set).exec(instanceId, "job").then((result) => answer(result, "job"), () => null);
      return running === null ? "unknown" : running ? "running" : "none";
    },
  };

  /** What this job's sandbox was not allowed to reach, kept on this machine before the sandbox goes. */
  async function keepBlocked(set: SbxConfig, name: string, runnerId: string): Promise<void> {
    if (home === undefined) return;
    const log = await tool(set).run(["policy", "log", name, "--json"]).catch(() => null);
    const names = log && log.exitCode === 0 ? parseBlockedLog(log.stdout) : null;
    if (names === null) {
      context.log(`sbx: what ${name} was not allowed to reach could not be read; nothing is recorded for it`);
      return;
    }
    await noteBlocked(home, { runnerId, at: context.now(), names }).catch(() => {});
  }

  return method;
}

export const sbxSandbox: MethodFactory = (context) => createSbxMethod(context);
/** Whether an offering key is this method's. */
export const isSbxOffering = (key: string): boolean => parseOffering(key)?.method === SBX_METHOD;
