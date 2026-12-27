/**
 * Limits proposed from what a machine's engine measured (research R8), and the one rule for whether
 * values fit that measurement. The sums never exceed what was measured.
 */
const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

import { MIN_MEMORY_BYTES } from "./resources";

export const PROPOSAL = {
  /** Left to the machine and the engine: the larger of the two. */
  reserveMinBytes: GIB,
  reserveFraction: 0.15,
  cpusPerRunner: 2,
  memoryPerRunnerBytes: 4 * GIB,
  memoryStepBytes: 256 * MIB,
  minRunners: 1,
  maxRunners: 8,
  /** Below this for one runner the proposal is still made, with a warning. */
  warnBelowBytes: GIB,
} as const;

export interface Measurement {
  cpus: number;
  memoryBytes: number;
}

export interface Proposal {
  maxRunners: number;
  cpus: number;
  memoryBytes: number;
  warning?: string;
}

export const reserveOf = (memoryBytes: number): number => Math.max(PROPOSAL.reserveMinBytes, Math.ceil(memoryBytes * PROPOSAL.reserveFraction));

const whole = (value: number): boolean => Number.isSafeInteger(value) && value > 0;

/** Null when the measurement is not one: nothing is proposed from a guess. */
export function propose(measured: Measurement, runners?: number): Proposal | null {
  if (!whole(measured.cpus) || !whole(measured.memoryBytes)) return null;
  const usable = Math.max(0, measured.memoryBytes - reserveOf(measured.memoryBytes));
  const byCpus = Math.floor(measured.cpus / PROPOSAL.cpusPerRunner);
  const byMemory = Math.floor(usable / PROPOSAL.memoryPerRunnerBytes);
  // A number of runners given in the proposal's place: what each gets is then divided among that many.
  const maxRunners = runners ?? Math.min(PROPOSAL.maxRunners, Math.max(PROPOSAL.minRunners, Math.min(byCpus, byMemory)));
  const cpus = Math.max(1, Math.floor(measured.cpus / maxRunners));
  const share = Math.floor(usable / maxRunners);
  const stepped = Math.floor(share / PROPOSAL.memoryStepBytes) * PROPOSAL.memoryStepBytes;
  // A machine too small for one step still gets a limit that fits, never one rounded up —
  // and one with less than a runner can be given at all gets no proposal.
  const memoryBytes = stepped > 0 ? stepped : share;
  if (memoryBytes < MIN_MEMORY_BYTES) return null;
  const proposal: Proposal = { maxRunners, cpus, memoryBytes };
  if (memoryBytes < PROPOSAL.warnBelowBytes) proposal.warning = "This machine has little memory: a runner gets less than 1 GiB.";
  return proposal;
}

/**
 * Whether these runners fit what was measured: runners × processors each ≤ processors, and
 * runners × memory each ≤ memory less the reserve. Null when they fit, else the sentence with the figures.
 */
export function fitsMeasurement(values: Proposal | { maxRunners: number; cpus: number | null; memoryBytes: number | null }, measured: Measurement): string | null {
  const gib = (bytes: number) => `${(bytes / GIB).toFixed(2).replace(/\.?0+$/, "")} GiB`;
  if (values.cpus !== null && values.maxRunners * values.cpus > measured.cpus) {
    return `${values.maxRunners} runner(s) with ${values.cpus} CPU(s) each need ${values.maxRunners * values.cpus}, and the engine has ${measured.cpus}.`;
  }
  const usable = Math.max(0, measured.memoryBytes - reserveOf(measured.memoryBytes));
  if (values.memoryBytes !== null && values.maxRunners * values.memoryBytes > usable) {
    return `${values.maxRunners} runner(s) with ${gib(values.memoryBytes)} each need ${gib(values.maxRunners * values.memoryBytes)}, and the engine has ${gib(measured.memoryBytes)}, of which ${gib(reserveOf(measured.memoryBytes))} is left to the machine.`;
  }
  return null;
}
