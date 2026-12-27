/** Cached answer to "can the connection manage runners for the selected repository?" (FR-009). */
import { getSettings, renameRepo } from "../db/settings";
import type { ReasonCode } from "../../shared/reasons";
import { MISSING_REPOSITORY, type AccessResult } from "../github/client";
import type { Bus, CoreDeps } from "./context";
import { errorMessage } from "./log";

const STALE_AFTER_MS = 60_000;
/** How long an answer stands while GitHub cannot be asked again. */
export const UNKNOWN_AFTER_MS = 5 * 60_000;
export const MUST_BE_PRIVATE = "A private repository (the connected one is no longer private)";

export type AccessRefusal = Extract<ReasonCode, "repo_not_private" | "repo_unavailable" | "runner_access_missing">;

export interface AccessMonitor {
  current(): { accessOk: boolean | null; missing: string[] };
  /** Why the repository may not be served, when GitHub has said so. Not knowing is null. */
  refusal(): AccessRefusal | null;
  record(repoId: number, result: AccessResult): void;
  refreshIfStale(): Promise<void>;
  /** The same for a pool that needs no launch: asks at most once a minute even while GitHub does not answer. */
  watch(): Promise<void>;
  /** Asks now. The last answer stands until there is a new one: not being answered is not a yes. */
  askAgain(): Promise<void>;
  /** Forgets the answer: it was about another connection. */
  invalidate(): void;
}

/** One repository to answer for, other than the primary one (0.7.0): reached through its own installation. */
export interface AccessSite {
  selected(): { id: number; fullName: string } | null;
  installationId: number;
  renamed(found: { id: number; fullName: string }): void;
  /** Whether GitHub answered at all, either way. */
  answered?(ok: boolean): void;
}

export function createAccessMonitor(deps: CoreDeps, bus: Bus, site?: AccessSite): AccessMonitor {
  let last: { repoId: number; result: AccessResult; at: number } | null = null;
  let askedAt = -Infinity;
  let asking: Promise<void> | null = null;
  /** Counts what was learned elsewhere, which an answer already under way must not overwrite. */
  let learned = 0;

  const selected = site ? site.selected : () => (deps.credentials.status().installed ? getSettings(deps.db).repo : null);
  const installationId = site?.installationId;

  function save(repoId: number, result: AccessResult) {
    const changed = !last || last.repoId !== repoId || JSON.stringify(last.result) !== JSON.stringify(result);
    last = { repoId, result, at: deps.clock.now() };
    if (changed) bus.publish();
  }

  function current() {
    const repo = selected();
    if (!repo || last?.repoId !== repo.id) return { accessOk: null, missing: [] };
    return { accessOk: last.result.ok, missing: last.result.missing };
  }

  async function ask(repo: { id: number; fullName: string }): Promise<void> {
    const before = learned;
    const answer = (result: AccessResult) => {
      if (learned === before) save(repo.id, result);
    };
    askedAt = deps.clock.now();
    try {
      // The pool starts runners without asking again, so look at the repository itself here too.
      const found = await deps.github.getRepo(repo.id, installationId);
      site?.answered?.(true);
      if (!found) return answer({ ok: false, missing: [MISSING_REPOSITORY] });
      if (!found.private) return answer({ ok: false, missing: [MUST_BE_PRIVATE] });
      // Renamed since it was selected; the old name may belong to another repository by now.
      if (found.fullName !== repo.fullName) {
        if (site) site.renamed(found);
        else renameRepo(deps.db, found);
        bus.publish();
      }
      answer(await deps.github.checkRunnerAccess(found.fullName, installationId));
    } catch (error) {
      site?.answered?.(false);
      deps.log.warn("access_check_failed", { error: errorMessage(error) });
      // The repository may have turned public since: an old yes must not start runners.
      if (last?.result.ok && deps.clock.now() - last.at >= UNKNOWN_AFTER_MS) {
        last = null;
        bus.publish();
      }
    }
  }

  async function refreshIfStale(): Promise<void> {
    if (asking) return asking;
    const repo = selected();
    if (!repo) return;
    if (last?.repoId === repo.id && deps.clock.now() - last.at < STALE_AFTER_MS) return;
    return begin(repo);
  }

  function begin(repo: { id: number; fullName: string }): Promise<void> {
    const mine = ask(repo).finally(() => {
      if (asking === mine) asking = null;
    });
    asking = mine;
    return mine;
  }

  return {
    current,
    refreshIfStale,
    refusal() {
      const { accessOk, missing } = current();
      if (accessOk !== false) return null;
      if (missing.includes(MUST_BE_PRIVATE)) return "repo_not_private";
      return missing.includes(MISSING_REPOSITORY) ? "repo_unavailable" : "runner_access_missing";
    },
    record(repoId, result) {
      learned++;
      save(repoId, result);
    },
    async watch() {
      if (deps.clock.now() - askedAt >= STALE_AFTER_MS) await refreshIfStale();
    },
    async askAgain() {
      const repo = selected();
      if (repo) await (asking ?? begin(repo));
    },
    invalidate() {
      learned++;
      last = null;
      askedAt = -Infinity;
      asking = null;
    },
  };
}
