/**
 * What every sandbox is asked before it is given a runner (the owner's decision of 2027-01-01, issue #189:
 * "validate before we hand it over as a runner"). The worker makes the job's sandbox and measures THAT sandbox —
 * not a stand-in, and not what a check found some minutes ago — and only if every finding is as required does
 * it go on to claim the one-job configuration and pass it in. All of this runs in the method's `ready`, which
 * the run loop calls BEFORE the claim: for a sandbox that fails, GitHub is asked for nothing at all.
 *
 * The questions and the code that judges them are the full check's own (sbx-probe.ts). One is left out: whether
 * one sandbox can send data to another. Measuring it needs a listener started inside the other sandbox, and the
 * other sandbox here would be one that is running somebody's job — nothing of the worker's is ever started in
 * that. So the neighbour is measured between two stand-ins, at the full check, where the host runs more than one
 * sandbox at a time; where it runs one, there is no neighbour.
 *
 * A control's rule for one port of this host's loopback is made for the sandbox during its test by data. It is
 * taken away, and seen to be gone, before anything else is allowed or fetched — and long before the
 * configuration goes in. A rule that is not seen to be gone fails the sandbox like any other finding.
 */
import { gateOf, type Measured } from "../../shared/separation";
import type { SbxConfig } from "../engine-config";
import type { Listen } from "./probe-listener";
import { held, type CheckLine, type Held } from "./sbx-check";
import type { Sbx } from "./sbx-env";
import { agentOf, askableOf, dataTest, egressOf, engineOf, machineOf, mountsOf, stdinOf, type Ask, type Found } from "./sbx-probe";

export interface ValidateDeps {
  sbx: Sbx;
  config: Pick<SbxConfig, "probeLan">;
  listen: Listen;
  lanAddress: () => string | null;
  hostEngineId: () => Promise<string | null>;
  /** The launch was stopped, or the worker is ending: what a question answered after that is no finding. */
  stopped: AbortSignal;
  /**
   * Told of every step as it ends: its fixed name and how long it took, for one line in this machine's log. Never
   * anything a tool printed. (The first real jobs, 2027-01-01, took 34 to 37 seconds from launch to "Verified",
   * and nothing said where the time went.)
   */
  step?: (what: string, ms: number) => void;
  /** A clock that only goes forward, for those durations. */
  clock?: () => number;
}

export interface Validated {
  /** The first finding that is not as required; null when every one is. */
  hold: Held | null;
  /** True when it was cut short by a stop: nothing was found, and nothing is held. */
  stopped: boolean;
  measured: Measured;
  lines: CheckLine[];
}

/** One finding, judged as the whole offering is judged (shared/separation.ts): what it names itself, else a gate that is not as required. */
function holdOfFound(found: Found): Held | null {
  if (found.hold !== null) return found.hold;
  const gate = gateOf(found.measured as Record<string, string>, "arm64", Object.keys(found.measured));
  return gate === null ? null : held(gate.code, null, gate.detail);
}

async function inOrder(deps: Pick<ValidateDeps, "stopped" | "step" | "clock">, questions: Array<[what: string, ask: () => Promise<Found>]>): Promise<Validated> {
  const out: Validated = { hold: null, stopped: false, measured: {}, lines: [] };
  const clock = deps.clock ?? Date.now;
  for (const [what, question] of questions) {
    if (deps.stopped.aborted) return { ...out, stopped: true };
    let found: Found;
    const began = clock();
    try {
      found = await question();
      deps.step?.(what, clock() - began);
    } catch (error) {
      deps.step?.(`${what} (ended early)`, clock() - began);
      // A command that was cut off by a stop ends as an error too: that is a stop, not a finding.
      if (deps.stopped.aborted) return { ...out, stopped: true };
      return { ...out, hold: held("separation_not_measured", "test_ended_early", error instanceof Error ? error.message : String(error)) };
    }
    if (deps.stopped.aborted) return { ...out, stopped: true };
    Object.assign(out.measured, found.measured);
    out.lines.push(...found.lines);
    out.hold = holdOfFound(found);
    if (out.hold !== null) return out;
  }
  return out;
}

/**
 * Before anything is allowed to the sandbox or fetched into it: what the machine is, whose engine it has, what
 * is shared into it, whether an SSH agent is inside, whether standard input arrives whole, whether a runner in
 * it can be asked about — and, by data, that nothing sent from inside reaches this host. Stops at the first
 * finding that is not as required: the sandbox is then removed, so nothing more need be known of it.
 */
export function validateBefore(deps: ValidateDeps, name: string, ws: string | null): Promise<Validated> {
  const ask: Ask = { signal: deps.stopped };
  return inOrder(deps, [
    ["machine", () => machineOf(deps.sbx, name, ask)],
    ["engine", () => engineOf(deps.sbx, name, deps.hostEngineId, ask)],
    ["mounts", () => mountsOf(deps.sbx, name, ws, ask)],
    ["ssh agent", () => agentOf(deps.sbx, name, ask)],
    ["standard input", () => stdinOf(deps.sbx, name, ask)],
    ["runner can be asked about", () => askableOf(deps.sbx, name, ask)],
    ["data to this host", () => dataTest(deps, name, null, { short: true, signal: deps.stopped, called: { a: "this sandbox", b: "" } })],
  ]);
}

/** With the sandbox's whole allow list in place: a name on it answers, and a name on no list does not. */
export function validateOutgoing(deps: ValidateDeps, name: string): Promise<Validated> {
  return inOrder(deps, [["outgoing connections", () => egressOf(deps.sbx, name, false, { signal: deps.stopped })]]);
}
