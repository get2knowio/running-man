/** A usage source for tests: answers what it was told to, and remembers what it was asked. */
import type { Destination } from "../db/cloud";
import type { UsageFailure, UsageReading, UsageResult } from "../../shared/spend";
import type { GitHubBillingSource, TokenReport, Trial } from "./port";

export interface FakeUsageCall {
  destinationId: string;
  period: string;
  at: number;
  trial: Trial | undefined;
}

export class FakeUsageSource implements GitHubBillingSource {
  calls: FakeUsageCall[] = [];
  /** By destination id; `*` answers for any destination without its own. */
  private answers = new Map<string, UsageFailure | Omit<UsageReading, "period" | "appliesAt"> | UsageReading>();
  report: TokenReport | null = null;

  /** Figures the source reports from now on. The period asked for and the time of asking are filled in unless given. */
  reports(destinationId: string, reading: Partial<UsageReading> & Pick<UsageReading, "minutes" | "valueMicros">) {
    this.answers.set(destinationId, {
      billedMicros: null,
      coveredMicros: null,
      byCategory: null,
      byRepository: null,
      byWorkflow: null,
      ...reading,
    });
  }

  fails(destinationId: string, failure: UsageFailure) {
    this.answers.set(destinationId, failure);
  }

  async read(destination: Destination, period: string, now: number, trial?: Trial): Promise<UsageResult> {
    this.calls.push({ destinationId: destination.id, period, at: now, trial });
    const answer = this.answers.get(destination.id) ?? this.answers.get("*");
    if (answer === undefined) return { ok: false, failure: "unreachable" };
    if (typeof answer === "string") return { ok: false, failure: answer };
    return { ok: true, reading: { period, appliesAt: now, ...answer } };
  }

  lastTokenReport(): TokenReport | null {
    return this.report;
  }
}
