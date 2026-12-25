/** Cached answer to "can the connection manage runners for the selected repository?" (FR-009). */
import { getSettings, renameRepo } from "../db/settings";
import { MISSING_REPOSITORY, type AccessResult } from "../github/client";
import type { Bus, CoreDeps } from "./context";
import { errorMessage } from "./log";

const STALE_AFTER_MS = 60_000;
/** How long an answer stands while GitHub cannot be asked again. */
export const UNKNOWN_AFTER_MS = 5 * 60_000;
export const MUST_BE_PRIVATE = "A private repository (the connected one is no longer private)";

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
        // The pool starts runners without asking again, so look at the repository itself here too.
        const current = await deps.github.getRepo(repo.id);
        if (!current) return record(repo.id, { ok: false, missing: [MISSING_REPOSITORY] });
        if (!current.private) return record(repo.id, { ok: false, missing: [MUST_BE_PRIVATE] });
        // Renamed since it was selected; the old name may belong to another repository by now.
        if (current.fullName !== repo.fullName) {
          renameRepo(deps.db, current);
          bus.publish();
        }
        record(repo.id, await deps.github.checkRunnerAccess(current.fullName));
      } catch (error) {
        deps.log.warn("access_check_failed", { error: errorMessage(error) });
        // The repository may have turned public since: an old yes must not start runners.
        if (last?.result.ok && deps.clock.now() - last.at >= UNKNOWN_AFTER_MS) {
          last = null;
          bus.publish();
        }
      }
    },
    invalidate() {
      last = null;
    },
  };
}
