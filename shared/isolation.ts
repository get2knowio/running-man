/**
 * Whether two runners on one Mac can reach each other over the network. Measured
 * by the worker with two throwaway containers on two networks; never taken from
 * the engine's name. Information for the operator: it limits nothing. No I/O.
 */

export type IsolationResult = "isolated" | "not_isolated" | "unknown";

export interface Isolation {
  result: IsolationResult;
  /** What the probe saw, in words. */
  observed: string;
}

/** What one connection attempt showed about the path to the peer. */
export type ConnectOutcome = "reached" | "blocked" | "unclear";

/** `timeout`'s own exit code when it had to end the attempt. */
export const CONNECT_TIMED_OUT_EXIT = 124;

/**
 * Reads the output of one attempt (`... ; echo "exit=$?"`). A refusal is an
 * answer: the peer was reached and said that nothing listens there. Only
 * silence, or the network saying that there is no way, counts as blocked.
 */
export function classifyConnect(output: string): { outcome: ConnectOutcome; observed: string } {
  const exit = /^exit=(\d+)\s*$/m.exec(output)?.[1];
  const lastLine = output
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("exit="))
    .at(-1);
  if (exit === undefined) return { outcome: "unclear", observed: `the attempt did not run${lastLine ? `: ${lastLine.slice(0, 200)}` : ""}` };
  if (exit === "0") return { outcome: "reached", observed: "connected" };
  if (/connection refused/i.test(output)) return { outcome: "reached", observed: "connection refused (the peer answered)" };
  if (/no route to host|network is unreachable/i.test(output)) return { outcome: "blocked", observed: "no route to the peer" };
  if (Number(exit) === CONNECT_TIMED_OUT_EXIT) return { outcome: "blocked", observed: "no answer (timed out)" };
  return { outcome: "unclear", observed: `exit ${exit}${lastLine ? `: ${lastLine.slice(0, 200)}` : ""}` };
}

/**
 * The verdict from both attempts. The one within a network is the control: unless
 * it reaches the peer, silence across networks would prove nothing.
 */
export function judgeIsolation(sameNetwork: string, otherNetwork: string): Isolation {
  const [control, across] = [classifyConnect(sameNetwork), classifyConnect(otherNetwork)];
  const observed = `same network: ${control.observed}; other network: ${across.observed}`;
  if (across.outcome === "reached") return { result: "not_isolated", observed };
  if (across.outcome === "blocked" && control.outcome === "reached") return { result: "isolated", observed };
  return { result: "unknown", observed };
}

const MAX_OBSERVED = 500;

/** Coerces untrusted JSON; null when it is not a measurement. */
export function parseIsolation(input: unknown): Isolation | null {
  if (typeof input !== "object" || input === null) return null;
  const { result, observed } = input as Record<string, unknown>;
  if (result !== "isolated" && result !== "not_isolated" && result !== "unknown") return null;
  return { result, observed: typeof observed === "string" ? observed.slice(0, MAX_OBSERVED) : "" };
}

/** What the machine is called in a sentence: a Mac where macOS was measured, a host otherwise. */
export type MachineNoun = "Mac" | "host";

/** One sentence per result, the same on the machine and in the dashboard. */
export const isolationSentences = (noun: MachineNoun = "Mac"): Record<IsolationResult, string> => ({
  isolated: `Runners on this ${noun} cannot reach each other over the network.`,
  not_isolated: `Runners on this ${noun}'s container engine can reach each other over the network. Use more than one at a time only for workflows you trust.`,
  unknown: `Whether runners on this ${noun} can reach each other over the network could not be checked. Until it can, use more than one at a time only for workflows you trust.`,
});

/** On a Mac, word for word what they were before there was any other kind of host. */
export const ISOLATION_SENTENCES = isolationSentences("Mac");

/** Said when nothing has been measured, by a worker that does not measure it or before the first check. */
export const isolationNotMeasured = (noun: MachineNoun = "Mac"): string =>
  `Whether runners on this ${noun} can reach each other over the network has not been measured. Until it is, use more than one at a time only for workflows you trust.`;

export const ISOLATION_NOT_MEASURED = isolationNotMeasured("Mac");

/** What to say where more than one runner is wanted; null when there is nothing to warn about. */
export function isolationNotice(
  isolation: Isolation | null,
  wanted: number,
  noun: MachineNoun = "Mac"
): { level: "warning" | "note"; text: string } | null {
  if (wanted <= 1 || isolation?.result === "isolated") return null;
  if (isolation?.result === "not_isolated") return { level: "warning", text: isolationSentences(noun).not_isolated };
  return { level: "note", text: isolation ? isolationSentences(noun).unknown : isolationNotMeasured(noun) };
}
