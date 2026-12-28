/**
 * The step reporter (contracts/host-lifecycle.md §1): one plain line per step, or with `--json` one
 * record per line. A step cannot be reported without a result of the contract, and every line is
 * scrubbed: no record holds the pairing code or the host credential.
 */
import { exitCodeOf, isReasonCode, RESULTS, sentence, stepLine, stepOf, type Measured, type Procedure, type ReasonCode, type StepRecord, type StepResult } from "../../shared/lifecycle";
import { scrubText } from "../../shared/scrub";

export interface Reporter {
  step(step: string, result: Exclude<StepResult, "refused">, detail: string, changed?: string[]): StepRecord;
  /** A refusal with its reason: the sentence comes from the contract, built from what was measured. */
  refuse(step: string, code: ReasonCode, measured?: Measured): StepRecord;
  /** A record another process produced (a stage run as another account), passed on as it is. */
  relay(record: StepRecord): void;
  /** What a person should read and a program need not: never part of the records. */
  note(text: string): void;
  records: StepRecord[];
  ended(): boolean;
  exitCode(): 0 | 1 | 2;
}

export function createReporter(procedure: Procedure, out: (line: string) => void, json: boolean): Reporter {
  const records: StepRecord[] = [];
  const emit = (record: StepRecord) => {
    const clean: StepRecord = { ...record, detail: scrubText(record.detail), changed: record.changed.map(scrubText) };
    records.push(clean);
    out(json ? JSON.stringify(clean) : stepLine(clean));
    return clean;
  };
  const build = (step: string, result: StepResult, detail: string, changed: string[], code?: ReasonCode): StepRecord => {
    const { index, of } = stepOf(procedure, step);
    return { procedure, step, index, of, result, ...(code ? { code } : {}), detail, changed };
  };
  return {
    records,
    step: (step, result, detail, changed = []) => emit(build(step, result, detail, changed)),
    refuse: (step, code, measured = {}) => {
      if (!stepOf(procedure, step).refusals.includes(code)) throw new Error(`The contract does not let step "${step}" refuse with ${code}.`);
      return emit(build(step, "refused", sentence(code, measured), [], code));
    },
    relay: (record) => void emit(record),
    note: (text) => {
      if (!json) out(scrubText(text));
    },
    ended: () => records.some((record) => record.result === "refused" || record.result === "failed"),
    exitCode: () => exitCodeOf(records),
  };
}

/** The records in what another stage printed with `--json`; lines that are not records are returned apart. */
export function parseRecords(stdout: string): { records: StepRecord[]; other: string[] } {
  const records: StepRecord[] = [];
  const other: string[] = [];
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(line);
    } catch {
      // Not a record.
    }
    const record = parsed as Partial<StepRecord> | null;
    const valid =
      record !== null &&
      typeof record === "object" &&
      typeof record.step === "string" &&
      typeof record.detail === "string" &&
      (RESULTS as readonly string[]).includes(String(record.result)) &&
      Array.isArray(record.changed) &&
      (record.code === undefined || isReasonCode(record.code));
    if (valid) records.push(record as StepRecord);
    else other.push(line);
  }
  return { records, other };
}
