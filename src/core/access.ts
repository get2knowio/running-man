/** Cached answer to "can the connection manage runners for the selected repository?" (FR-009). */
import { getSettings } from "../db/settings";
import type { AccessResult } from "../github/client";
import type { Bus, CoreDeps } from "./context";
import { errorMessage } from "./log";

const STALE_AFTER_MS = 60_000;

export interface AccessMonitor {
  current(): { accessOk: boolean | null; missing: string[] };
  record(repoId: number, result: AccessResult): void;
  refreshIfStale(): Promise<void>;
  invalidate(): void;
}

export function createAccessMonitor(deps: CoreDeps, bus: Bus): AccessMonitor {
  let last: { repoId: number; result: AccessResult; at: number } | null = null;

  const selected = () => (deps.credentials.status().installed ? getSettings(deps.db).repo : null);

  function record(repoId: number, result: AccessResult) {
    const changed = !last || last.repoId !== repoId || JSON.stringify(last.result) !== JSON.stringify(result);
    last = { repoId, result, at: deps.clock.now() };
    if (changed) bus.publish();
  }

  return {
    record,
    current() {
      const repo = selected();
      if (!repo || last?.repoId !== repo.id) return { accessOk: null, missing: [] };
      return { accessOk: last.result.ok, missing: last.result.missing };
    },
    async refreshIfStale() {
      const repo = selected();
      if (!repo) return;
      if (last?.repoId === repo.id && deps.clock.now() - last.at < STALE_AFTER_MS) return;
      try {
        record(repo.id, await deps.github.checkRunnerAccess(repo.fullName));
      } catch (error) {
        deps.log.warn("access_check_failed", { error: errorMessage(error) });
      }
    },
    invalidate() {
      last = null;
    },
  };
}
