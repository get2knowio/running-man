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
 * were not measured at all. So every gate is measured here, and an offering whose gates were not all measured
 * true serves no job.
 *
 * WHEN what is measured (the owner's decision of 2027-01-01, issue #189):
 *   - every job's own sandbox, after it is made and before it is given its runner (`ready`, sbx-validate.ts):
 *     one that fails is removed, was handed nothing, and holds the kind on this host;
 *   - a full check, with stand-in sandboxes made for it: when the kind is turned on, at `running-man-worker
 *     check`, when the worker starts, and when the settings, the tool's version or what is read of the tool
 *     changes — and never on a timer. It is what lifts a hold;
 *   - what is read of the tool without making anything (its program, version, daemon, settings, stored
 *     credentials, rules, the template): on a timer, and at every launch.
 */
import { createHash } from "crypto";
import { networkInterfaces } from "os";
import { LINUX_ARM64_SBX, parseOffering, SBX_METHOD } from "../../shared/offerings";
import { RUNNER_ID_PATTERN } from "../../shared/labels";
import { engineHoldText } from "../../shared/reasons";
import { HOLD_NOTES, holdOf, orderedMeasured, VALIDATES_EACH, type Measured } from "../../shared/separation";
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
  readCheckAsked,
  readSbxConfig,
  type SbxConfig,
} from "../engine-config";
import type { Instance, LaunchMethod, Measurement, MethodContext, MethodFactory, Offered } from "../method";
import { listen as realListen, type Listen } from "./probe-listener";
import { held, KITS_LINE, parseSandboxes, staticCheck, type CheckLine, type Held, type StaticCheck } from "./sbx-check";
import { allowNames, answer, createSbx, NAMED_PROBE_ID, namedProbeId, PLEASE_SEND, runnerOfRest, runnerRest, said, SANDBOX_NAME, SCRIPTS, tokens, type Allowed, type AllowMemory, type Sbx } from "./sbx-env";
import { listWorkspaces, removeWorkspace } from "./sbx-folder";
import { DOWNLOAD_RULES, elfOf, makeSandbox, probe } from "./sbx-probe";
import { validateBefore, validateOutgoing, type ValidateDeps } from "./sbx-validate";

/** The same bytes for every job; it holds no secret (worker/methods/sbx-env.ts `SCRIPTS.launcher`). */
export const LAUNCHER = SCRIPTS.launcher.script;

/**
 * What is read without making a sandbox — the tool's program and version, the policy, the two SSH-agent
 * settings, the stored credentials — is read again this often for a report; at a launch, always.
 */
export const STATIC_EVERY_MS = 60_000;
/**
 * The rest of what is read without making anything — the daemon, the tool's own diagnosis, the sign-in, the
 * template's id and digest — is read again this often: as often as it was while a check was asked for every
 * five minutes. Nothing is made for it. (There is no interval for the full check: it has none.)
 */
export const FULL_READ_EVERY_MS = 5 * 60_000;
/**
 * The one automatic full check of a hold (the owner's decision of 2027-01-01: "Yes to all"): a hold that began
 * with a sandbox that failed its validation, with launches that failed in a row, or with a test sandbox that was
 * left, is looked at again ONCE by a full check, no sooner than this long after it began, and only while the
 * kind's maximum is above 0. Not a timer: one check for one hold. If it does not pass, the hold stays until a
 * check is run by hand, the kind is turned on again, the worker starts again, or something read of the tool changes.
 */
export const RECHECK_AFTER_MS = 5 * 60_000;
const AUTO_RECHECK = "the one automatic re-check of this hold, five minutes after it began";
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
/** A duration for a log line: seconds, to one decimal. */
const seconds = (ms: number): string => `${(Math.max(0, ms) / 1000).toFixed(1)} s`;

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
  /** Always make a full check at a check: `running-man-worker check`, which is asked for by a person. */
  probeAlways?: boolean;
}

/** The last full check: the one with stand-in sandboxes. It has no age limit — every job's own sandbox is measured when it is made. */
interface Probed {
  /** By the wall clock: what is shown as the time of the check. */
  at: number;
  measured: Measured;
  hold: Held | null;
  /** The settings, the tool's version and whether a neighbour was tested: a check of others says nothing of these. */
  key: string;
}

/** What `staticCheck` found, as a text that is the same while nothing read of the tool has changed: each line and whether it passed. */
const printOf = (result: StaticCheck): string => JSON.stringify([result.tool, result.egress, result.lines.filter((line) => line.what !== KITS_LINE).map((line) => [line.what, line.ok])]);

export function createSbxMethod(context: MethodContext, options: SbxOptions = {}): LaunchMethod {
  const home = context.home;
  const mark = markOf(context.hostId ?? "");
  const prefix = `rm-${mark}-`;
  const root = home === undefined ? null : engineRoot(home);
  const onMac = context.platform.name === "darwin" && context.processArch === "arm64";

  /** What was last read of the tool, in either scope; and the last reading of everything (`full`). */
  let lastStatic: { at: number; result: StaticCheck; path: string; scope: "full" | "light" } | null = null;
  let lastFull: { at: number; result: StaticCheck; path: string } | null = null;
  /** What each scope last read, as a text: another text the next time is a change, and a full check is owed. */
  const prints: { full?: string; light?: string } = {};
  let lastProbe: Probed | null = null;
  /** Why a full check is owed although one was made of these settings; null when none is. Never set by a clock. */
  let owed: string | null = null;
  /** The check asked for by hand, and the turning on, that were last seen: `undefined` until first looked at. */
  let seenAsked: number | null | undefined;
  let seenEnabledAt: number | undefined;
  /** What the last sandbox that failed its validation was found to be: holds the kind until a full check has been made. */
  let validationHold: Held | null = null;
  /** Sandboxes validated since this worker started, and the last that failed. */
  const validated: { ok: number; failed: number; last: { code: string; at: number } | null } = { ok: 0, failed: 0, last: null };
  /**
   * The hold that is waiting for, or has had, its one automatic full check: when it began (on the clock that only
   * goes forward), and whether a full check — that one, or any other — has been made since. Null: no such hold.
   */
  let episode: { began: number; tried: boolean } | null = null;
  /** When the last automatic re-check was made, for the report. */
  let recheckedAt: number | null = null;
  const forward = () => context.monotonic?.() ?? context.now();
  const holdBegan = () => void (episode ??= { began: forward(), tried: false });
  let knownElf: { sha: string; elf: string } | null = null;
  let failures = 0;
  /** Sandboxes this process is making now: their folders are not leftovers. */
  const making = new Set<string>();
  let heldSaid: string | null = null;
  /**
   * Whether the tool was found not to take several names of the allow list in one command (`allowNames`): kept
   * for as long as this worker runs, so that a launch after the first does not try the form again and pay for it
   * twice. A full check tries the form on a stand-in and is what speaks then, either way. Never read from a file.
   */
  const batching: AllowMemory = { refused: null };
  const sayBatchRefused = (seen: string) =>
    context.log(
      `Engine runners (sbx-sandbox): the tool did not take several names of the allow list in one command, as its help was reported to say it does. Each name is allowed by a command of its own instead — a launch is slower by that, and nothing else changes — until a full check finds otherwise or this worker starts again. ${PLEASE_SEND}: ${seen}`
    );

  const config = async (): Promise<SbxConfig | null | { problem: string }> => {
    if (!onMac || home === undefined) return null;
    const stored = await readSbxConfig(home);
    if (stored.state === "absent") return null;
    // Without this host's id there is no mark: a name made from nothing would be every unpaired worker's.
    if (!context.hostId) return { problem: HOLD_NOTES.no_host_id };
    return stored.state === "unreadable" ? { problem: stored.problem } : stored.config;
  };
  const tool = (set: SbxConfig): Sbx => createSbx(context.runner, { path: set.sbxPath, mark, root, template: set.template, ending: context.signal, log: context.log });
  /**
   * Whether two sandboxes of this host may run at once: only then is there a neighbour to test. Read from the
   * owner's maximum for this kind, which is 0 until one is set.
   */
  const hasNeighbour = async (): Promise<boolean> => ((await context.offeringMax?.(LINUX_ARM64_SBX)) ?? 0) > 1;
  const keyOf = (set: SbxConfig, toolVersion: string | null, neighbour: boolean) =>
    JSON.stringify([set.sbxPath, set.template, set.templateRunner, set.templateImage, set.runner, set.folder, set.cpus, set.memoryMb, toolVersion, neighbour]);
  /** The last full check, if it was of these settings, this version of the tool, and with a neighbour where there is one. However old. */
  const usable = (key: string): Probed | null => (lastProbe !== null && lastProbe.key === key ? lastProbe : null);

  /**
   * What holds the kind of all that is read without making anything. A reading of part (`light`) that passes
   * does not lift what the last reading of everything found in a line the part does not read — a stopped
   * daemon, a template that is another image: that stands until everything is read again.
   */
  function staticHold(fixed: StaticCheck): Held | null {
    if (fixed.hold !== null) return fixed.hold;
    const full = lastFull?.result;
    if (full === undefined || full === fixed || full.hold === null) return null;
    const failed = full.lines.find((line) => !line.ok);
    return failed !== undefined && fixed.lines.some((line) => line.what === failed.what) ? null : full.hold;
  }

  /** A check asked for by hand, or the kind turned on again, since this was last looked at: a full check is owed. */
  async function noteAsked(set: SbxConfig): Promise<void> {
    const asked = home === undefined ? null : await readCheckAsked(home);
    if (seenAsked !== undefined && asked !== seenAsked) owed ??= "a check was run by hand on this host";
    seenAsked = asked;
    if (seenEnabledAt !== undefined && set.enabledAt !== seenEnabledAt) owed ??= "the kind was turned on again";
    seenEnabledAt = set.enabledAt;
  }

  /** Everything known of the offering now, as the server is told it. */
  async function measuredNow(set: SbxConfig, fixed: StaticCheck, found: Probed | null): Promise<{ measured: Measured; hold: Held | null }> {
    // Said with every report: this worker tests each sandbox before it is given a runner, and makes no full check on a timer.
    const measured: Measured = { kind: "engine", validates: VALIDATES_EACH, ...(found?.measured ?? {}) };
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
    measured.validated_ok = String(validated.ok);
    measured.validated_failed = String(validated.failed);
    if (validated.last) {
      measured.validated_last = validated.last.code;
      measured.validated_last_at = String(validated.last.at);
    }
    if (recheckedAt !== null) measured.recheck_at = String(recheckedAt);
    // Whatever is still missing holds as well: the same rule the server applies to what it is sent.
    const missing = () => {
      const rule = holdOf({ ...orderedMeasured(measured) }, "arm64");
      return rule === null ? null : { ...rule, note: null, local: null };
    };
    // In this order: what is read of the tool now; what the last sandbox made for a job was found to be; what
    // the last full check found. A full check that was made since that sandbox failed has taken its hold away.
    const hold: Held | null =
      staticHold(fixed) ??
      validationHold ??
      found?.hold ??
      (failures >= FAILURES_HOLD ? held("launches_failing", "launches_failing", `${failures} launches in a row failed`) : null) ??
      (found ? null : held("separation_not_measured", "no_probe_yet")) ??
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
    lastStatic = { at: context.now(), result, path: set.sbxPath, scope };
    if (scope === "full") lastFull = { at: lastStatic.at, result, path: set.sbxPath };
    // Anything read of the tool that is not what it was — for the better or the worse — and a full check is owed.
    const print = printOf(result);
    if (prints[scope] !== undefined && prints[scope] !== print) owed ??= "what is read of the tool changed";
    prints[scope] = print;
    return result;
  }
  /** What a report reads: everything when that is due (or was never read, or is of another path), else the part, and that not more often than its own interval. */
  async function readForReport(set: SbxConfig): Promise<StaticCheck> {
    const at = context.now();
    const within = (last: { at: number; path: string } | null, ms: number) => last !== null && last.path === set.sbxPath && at >= last.at && at - last.at < ms;
    if (!within(lastFull, FULL_READ_EVERY_MS)) return readStatic(set, "full");
    return within(lastStatic, STATIC_EVERY_MS) ? lastStatic!.result : readStatic(set, "light");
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
    /** A hold that a full check lifted, or one a sandbox's validation made, is said at the very next report. */
    reportsAfterCheck: true,

    runs: (offering) => onMac && offering.os === "linux" && offering.arch === "arm64" && offering.method === SBX_METHOD,

    /** Offered only where its owner turned it on; then always present, held or not, with what was measured. */
    async offerings(): Promise<Offered[] | null> {
      const set = await config();
      if (set === null) return [];
      const base = { os: "linux", arch: "arm64", method: SBX_METHOD, max: 0 } as const;
      if ("problem" in set) {
        const unreadable = held("engine_tool_missing", "config_unreadable", set.problem);
        sayHold(unreadable);
        return [{ ...base, evidence: orderedMeasured({ kind: "engine", validates: VALIDATES_EACH, hold: unreadable.code, hold_detail: unreadable.note! }) }];
      }
      const fixed = await readForReport(set);
      await noteAsked(set);
      const { measured, hold } = await measuredNow(set, fixed, usable(keyOf(set, fixed.tool, await hasNeighbour())));
      sayHold(hold);
      return [{ ...base, evidence: orderedMeasured(measured) }];
    },

    /**
     * Whether a full check is owed now, unasked: none was made yet of these settings, or something changed since
     * the last one (`owed`). Only while nothing read of the tool holds the kind — no sandbox is made while, say,
     * the owner's SSH agent would be forwarded into it; when that is put right, what is read changes, and the
     * check is owed then. Once a full check has been tried nothing is owed until the next change: there is no timer in this.
     */
    async due() {
      const set = await config();
      if (set === null || "problem" in set || root === null || lastStatic === null || lastStatic.path !== set.sbxPath) return false;
      if (staticHold(lastStatic.result) !== null) return false;
      await noteAsked(set);
      // The one automatic re-check of a hold: once, five minutes or more after it began, while something may be started at all.
      if (owed === null && episode !== null && !episode.tried && forward() - episode.began >= RECHECK_AFTER_MS && ((await context.offeringMax?.(LINUX_ARM64_SBX)) ?? 0) > 0) owed = AUTO_RECHECK;
      return owed !== null || usable(keyOf(set, lastStatic.result.tool, await hasNeighbour())) === null;
    },

    async measure({ offering, imageRef, purpose }): Promise<SbxMeasurement> {
      const key = offering ?? LINUX_ARM64_SBX;
      const errors: Facts["errors"] = [];
      const set = await config();
      if (set === null || "problem" in set) {
        const hold = set === null ? held("engine_tool_missing", "not_enabled") : held("engine_tool_missing", "config_unreadable", set.problem);
        const measured: Measured = { kind: "engine", validates: VALIDATES_EACH, hold: hold.code, hold_detail: hold.note! };
        const measuredFacts = await facts(imageRef, null, measured, errors);
        return { offering: key, facts: measuredFacts, verdict: evaluateEngineKind("arm64", measuredFacts), lines: [], hold };
      }
      const lines: CheckLine[] = [];
      // Read from the tool now, at a check and at every launch: nothing of it is carried over from an earlier look.
      const fixed = await readStatic(set, purpose === "check" ? "full" : "light");
      lines.push(...fixed.lines);
      await noteAsked(set);
      const neighbour = await hasNeighbour();
      const probeKey = keyOf(set, fixed.tool, neighbour);
      let found = usable(probeKey);
      // The full check, with stand-in sandboxes. Made at a check only; only when one is owed — asked for by hand,
      // none yet of these settings, or something changed — and never because time has passed; and only when
      // nothing read from the tool already holds the offering: no sandbox is made while, say, the owner's SSH
      // agent would be forwarded into it. A check the server asks for when none is owed makes nothing.
      const why = options.probeAlways ? "asked for by hand" : found === null ? "none was made yet of these settings, this version of the tool and this maximum" : owed;
      let made = false;
      if (purpose === "check" && staticHold(fixed) === null && root !== null && why !== null) {
        made = true;
        const stamp = context.now();
        context.log(`Engine runners (sbx-sandbox): a full check, with one sandbox named as a runner's is, then ${neighbour ? "two stand-in sandboxes" : "one stand-in sandbox"} (${why}).`);
        // Whatever comes of it, it was tried: nothing is owed until the next change, so nothing repeats by itself.
        owed = null;
        if (why === AUTO_RECHECK) {
          // One for one hold: whatever comes of it, this hold is not looked at again by itself.
          if (episode !== null) episode.tried = true;
          recheckedAt = stamp;
          context.log("Engine runners (sbx-sandbox): this is the one automatic full check of the hold. If it does not pass, the kind stays held, and nothing more is tried by itself: run `running-man-worker check` on this host once the cause is put right.");
        }
        // A test sandbox of an earlier check that is still there may still be allowed a port of this host
        // (the control's rule goes with its sandbox). It is removed first, and seen to be gone, or nothing
        // is measured and the offering is held until it is.
        const stale = (list: Awaited<ReturnType<typeof ours>>) => list?.filter((sandbox) => ownOf(sandbox.rest) !== null && !making.has(sandbox.rest) && !young(sandbox.rest)) ?? null;
        const before = stale(await ours(set));
        for (const sandbox of before ?? []) await tool(set).run(["rm", "--force", sandbox.name]).catch(() => null);
        const still = before === null ? null : before.length === 0 ? [] : stale(await ours(set));
        if (still === null || still.length > 0) {
          const left = held("separation_not_measured", still === null ? "cannot_read_sandboxes" : "test_sandbox_left", still?.map((sandbox) => sandbox.name).join(", ") ?? null);
          found = lastProbe = { at: stamp, measured: {}, hold: left, key: probeKey };
          holdBegan();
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
            neighbour,
          });
          lines.push(...result.lines);
          // Only a reading that is as required is kept for the next check: one that is not is read anew every time.
          knownElf = result.measured.runner_elf === "b7 00" ? { sha: set.runner?.sha256 ?? set.template ?? "", elf: result.measured.runner_elf } : null;
          found = lastProbe = { at: stamp, measured: result.measured, hold: result.hold, key: probeKey };
          // A full check that was made is what speaks now: the hold of a sandbox that failed before it is lifted —
          // and replaced by this check's own, where it found something.
          validationHold = null;
          // What this check saw of the form with several names is what is known of it now, either way.
          if (result.batch !== null) {
            if (result.batch.refused !== null && batching.refused === null) sayBatchRefused(result.batch.refused);
            batching.refused = result.batch.refused;
          }
          if (result.hold === null) failures = 0;
          // Held, with a test sandbox still there: the hold that has one full check of its own, later, to remove it and measure.
          if (result.hold !== null && result.left) holdBegan();
        } finally {
          making.delete(`probe-${stamp}-a`);
          making.delete(`probe-${stamp}-b`);
          making.delete(named);
        }
      }
      const { measured, hold } = await measuredNow(set, fixed, found);
      // A full check after which nothing holds ends the hold it was made for: the next hold is a new one, with its own re-check.
      if (made && hold === null) episode = null;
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
     * Before the claim: the sandbox, then what THAT sandbox is — every finding that can hold the kind, measured
     * in it (sbx-validate.ts) — then the runner in it, its allow list, and that the list limits what it can reach.
     * Only a sandbox that passed all of it is claimed for. One that did not is removed by the run loop (this
     * returns why), was handed nothing, cost no registration at GitHub — the job stays queued there — and holds
     * the kind on this host with the finding's own code until a full check has been made. What this answers is
     * sent to the server, so it is fixed words; what a tool printed goes to this machine's log.
     */
    async ready({ runner, measurement, stopped }) {
      const set = await config();
      if (set === null || "problem" in set || root === null) return "engine runners are not turned on on this host";
      if ((measurement as SbxMeasurement).hold !== null) return `held: ${(measurement as SbxMeasurement).hold!.code}`;
      const sbx = tool(set);
      const name = sandboxName(mark, runner.id);
      // Its folder, and everything else kept by name, goes by the part of the name after the mark.
      const own = runnerRest(runner.id);
      making.add(own);
      const fail = (why: string, seen?: string) => {
        failures += 1;
        if (failures >= FAILURES_HOLD) holdBegan();
        context.log(`${runner.name}: ${why}${seen ? ` (${seen})` : ""}`);
        return why;
      };
      const STOPPED = "stopped before it was ready";
      /** A finding that holds: counted, said once with what was seen, and the kind is held until a full check. */
      const refuse = (hold: Held, lines: CheckLine[]): string => {
        validated.failed += 1;
        validated.last = { code: hold.code, at: context.now() };
        validationHold = hold;
        holdBegan();
        const failed = lines.filter((line) => !line.ok).map((line) => `${line.what}: ${line.observed}`);
        context.log(`${runner.name}: its sandbox did not pass validation (${hold.code}), so it is given no runner and is removed. Nothing was asked of GitHub for it.${failed.length > 0 ? ` Found: ${failed.join("; ").slice(0, 600)}` : ""}`);
        sayHold(hold);
        return `its sandbox did not pass validation before it was given a runner (${hold.code}); it is removed, and this kind is held on the host until a full check passes`;
      };
      /**
       * One line for each step of making this sandbox ready, with how long it took: a fixed name and a number,
       * nothing a tool printed. (Nothing of the launch secret exists yet: it is claimed only after all of this.)
       */
      const began = forward();
      const steps: string[] = [];
      const step = (what: string, ms: number) => {
        steps.push(what);
        context.log(`${runner.name}: sandbox step: ${what}, ${seconds(ms)}`);
      };
      const timed = async <T>(what: string | ((result: T) => string), run: () => Promise<T>): Promise<T> => {
        const at = forward();
        const result = await run();
        step(typeof what === "string" ? what : what(result), forward() - at);
        return result;
      };
      /**
       * The names in as few commands as the tool takes (`allowNames`, issue #324), and one by one where it takes
       * no more than one. The line says how many names and how many commands, so the log shows which it was.
       */
      const allow = (names: readonly string[]): Promise<string | null> => {
        let out: Allowed = { done: 0, commands: 0, failed: null, refusedNow: null, stopped: false };
        return timed(
          (problem) => `${out.done} of ${names.length} allowed name(s), ${out.commands} command(s)${problem === null ? "" : " (not all)"}`,
          async () => {
            out = await allowNames(sbx, name, names, batching, { stopped });
            if (out.refusedNow !== null) sayBatchRefused(out.refusedNow);
            if (out.stopped) return STOPPED;
            return out.failed === null ? null : fail("a name of the allow list could not be allowed for the sandbox", `${out.failed.target}: ${said(out.failed.result)}`);
          }
        );
      };
      // Ended with the launch, and with the worker: a question cut off by either is no finding.
      const ended = AbortSignal.any([stopped, context.signal]);
      const deps: ValidateDeps = { sbx, config: set, listen: options.listen ?? realListen, lanAddress: options.lanAddress ?? lanAddress, hostEngineId, stopped: ended, step, clock: forward };
      try {
        if (!SANDBOX_NAME.test(name)) return fail("the runner's id gives no name a sandbox may have");
        const made = await timed("made", () => makeSandbox({ sbx, config: set, root, uid: options.uid }, name, own));
        if ("failed" in made) return fail("the sandbox could not be made", made.failed);
        // THIS sandbox, where the job will run, before anything is allowed to it or fetched into it: not taken
        // from a stand-in of some check, and not from how the sandbox was asked for.
        const before = await validateBefore(deps, name, made.ws);
        if (before.stopped) return STOPPED;
        if (before.hold !== null) return refuse(before.hold, before.lines);
        const list = allowList(set);
        if (set.template === null) {
          if (set.runner === null) return fail("no runner version and SHA-256 are recorded");
          // The runner is fetched while the sandbox may reach only the two names it is fetched through — both
          // are on a job's list (the second by the owner's decision) — and before anything else is allowed.
          const first = await allow(DOWNLOAD_RULES);
          if (first !== null) return first;
          const runnerToFetch = set.runner;
          const fetched = await timed("runner downloaded and verified", () => sbx.exec(name, "download", { args: [runnerToFetch.version, runnerToFetch.sha256], timeoutMs: 15 * 60_000, signal: stopped }));
          if (stopped.aborted) return STOPPED;
          if (fetched.exitCode !== 0 || tokens(fetched.stdout).get("download") !== "verified") return fail("the runner could not be downloaded, or its SHA-256 was not the one recorded", said(fetched));
        }
        // The program that will run, read where it will run: never taken from the name of an image or a template.
        const read = await timed("runner program read", () => sbx.exec(name, "elf", { signal: ended }));
        if (ended.aborted) return STOPPED;
        const elf = elfOf(read.stdout, read.exitCode);
        const program: CheckLine = { what: "the runner program is ARM64", ok: elf === "b7 00", observed: elf ?? "not found" };
        // What an earlier check read of the runner program is not carried into the next full check: it reads it anew.
        if (elf !== "b7 00") knownElf = null;
        if (elf === null) return refuse(held("template_missing", "runner_not_found", said(read)), [program]);
        if (elf !== "b7 00") return refuse(held("separation_not_measured", null, `the runner program's machine code is ${elf}, not ARM64's`), [program]);
        const rest = await allow(list.filter((allowed) => set.template !== null || !DOWNLOAD_RULES.includes(allowed)));
        if (rest !== null) return rest;
        // With its whole list in place: a name on it answers, and a name on no list does not.
        const outgoing = await validateOutgoing(deps, name);
        if (outgoing.stopped) return STOPPED;
        if (outgoing.hold !== null) return refuse(outgoing.hold, outgoing.lines);
        validated.ok += 1;
        context.log(`${runner.name}: its sandbox passed validation: ${steps.length} steps, ${seconds(forward() - began)} in all. The launch is claimed now.`);
        return null;
      } finally {
        making.delete(own);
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
        if (failures >= FAILURES_HOLD) holdBegan();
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
