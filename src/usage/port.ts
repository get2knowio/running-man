/**
 * Where a destination's reported usage comes from (contracts/usage-source.md).
 * One port, no implementation specific to a provider. A source never returns an
 * estimate, and a failure never becomes a reading of zero.
 */
import type { Destination } from "../db/cloud";
import type { UsageFailure, UsageReading, UsageResult } from "../../shared/spend";

export type { UsageFailure, UsageReading, UsageResult };

/** What to try instead of what is stored: a credential is tried once before it is kept. */
export interface Trial {
  /** For `http_json`: the bearer to try; null for none. */
  credential?: string | null;
  /** For `github_billing`: the route to try, and the token for route `token`. */
  via?: "installation" | "token";
  token?: string;
  excludedSkus?: string[];
}

export interface UsageSource {
  read(destination: Destination, period: string, now: number, trial?: Trial): Promise<UsageResult>;
}

/** What a GitHub token is reported as able to do. Null: GitHub did not say (a fine-grained token). */
export interface TokenReport {
  scopes: string | null;
}

export interface GitHubBillingSource extends UsageSource {
  /** The scopes GitHub reported with the latest answer to a supplied token. */
  lastTokenReport(): TokenReport | null;
}

/** The sources that are pulled. Figures entered by hand come through the operator API, and `none` reads nothing. */
export interface UsageSources {
  github_billing: GitHubBillingSource;
  http_json: UsageSource;
}
