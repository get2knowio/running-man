/**
 * Listing the runners GitHub has at one place (a repository, or an organization's runner group).
 *
 * Two answers that are not a list are told apart: GitHub saying the place is not there for this App
 * (404, 403, 401: the App cannot see the repository, or lost its permission) is an answer about that
 * place alone and permits going on without it; GitHub not answering (network, 5xx, being limited)
 * says nothing. Either is asked again with a growing delay on the injected clock, never every tick,
 * and is logged when it changes and then at a slow interval. A refusal lasts until somebody changes
 * something at GitHub, so its delay grows to five minutes; silence may end at any moment, so it is
 * asked about at least every thirty seconds and its end is noticed within that.
 *
 * A withdrawal of a registration at a place in trouble waits for the same clock (`placeDeferred`):
 * what could not be listed cannot be withdrawn either, and is not asked for once per runner.
 */
import { isHttpStatus, isRateLimited, MISSING_REPOSITORY, placeKey, type ListedRunner, type Where } from "../github/client";
import { getSettings } from "../db/settings";
import type { Core } from "./context";
import { errorMessage } from "./log";

export type PlaceListing =
  | { ok: true; at: number; runners: ListedRunner[] }
  /** `inaccessible`: GitHub refused this place for its App. `unreachable`: GitHub did not answer. */
  | { ok: false; failure: "inaccessible" | "unreachable"; /** Not asked this time: the last answer stands. */ deferred: boolean };

/** The first two failures are asked again at once; then after 10 s, 20 s, 40 s and so on. */
export const LIST_RETRY_FREE = 2;
export const LIST_RETRY_BASE_MS = 10_000;
/** A place GitHub refuses is asked about at most every 5 minutes. */
export const LIST_RETRY_MAX_MS = 5 * 60_000;
/** A GitHub that does not answer is asked at most every 30 seconds: that is how soon its return is noticed. */
export const LIST_UNREACHABLE_MAX_MS = 30_000;
/** A failure that stays the same is logged again this often. */
export const LIST_LOG_EVERY_MS = 10 * 60_000;

export interface ListingTrouble {
  failure: "inaccessible" | "unreachable";
  failures: number;
  since: number;
  nextAt: number;
  loggedAt: number;
}

export const listRetryDelay = (failures: number, failure: ListingTrouble["failure"] = "inaccessible"): number =>
  failures <= LIST_RETRY_FREE
    ? 0
    : Math.min(failure === "unreachable" ? LIST_UNREACHABLE_MAX_MS : LIST_RETRY_MAX_MS, LIST_RETRY_BASE_MS * 2 ** Math.min(failures - LIST_RETRY_FREE - 1, 10));

/** What is known of a place's listing without asking. */
export const listingTrouble = (core: Core, where: Where): ListingTrouble | null => core.targets.listings.get(placeKey(where)) ?? null;

/** Whether a place is in trouble and not yet due to be asked again: nothing is requested of it until then. */
export function placeDeferred(core: Core, where: Where): boolean {
  const trouble = core.targets.listings.get(placeKey(where));
  return trouble !== undefined && core.clock.now() < trouble.nextAt;
}

/**
 * `map` is applied in the same step as GitHub's answer, so a caller that only needs part of it waits no longer
 * than it would for the request itself.
 */
export function listPlace(core: Core, where: Where): Promise<PlaceListing>;
export function listPlace<T>(core: Core, where: Where, map: (answer: PlaceListing) => T): Promise<T>;
export function listPlace<T>(core: Core, where: Where, map?: (answer: PlaceListing) => T): Promise<T | PlaceListing> {
  const done = (answer: PlaceListing) => (map ? map(answer) : answer);
  const key = placeKey(where);
  const at = core.clock.now();
  const trouble = core.targets.listings.get(key);
  if (trouble && at < trouble.nextAt) return Promise.resolve(done({ ok: false, failure: trouble.failure, deferred: true }));
  let asked: Promise<ListedRunner[]>;
  try {
    asked = core.github.listRunners(where);
  } catch (error) {
    asked = Promise.reject(error);
  }
  return asked.then(
    (runners) => {
      if (trouble) {
        core.targets.listings.delete(key);
        core.log.info("runner_lookup_recovered", { place: placeLabel(where), after: trouble.failures });
      }
      // The counts of the dashboard are the primary repository's.
      if (typeof where === "string") core.listing = { at, repoFullName: where, runners };
      else core.targets.listed.set(key, { at, runners });
      return done({ ok: true, at, runners });
    },
    (error) => {
      const failure = isHttpStatus(error, 401, 403, 404) && !isRateLimited(error) ? "inaccessible" : "unreachable";
      const now = core.clock.now();
      const changed = !trouble || trouble.failure !== failure;
      const failures = changed ? 1 : trouble.failures + 1;
      const log = changed || now - trouble.loggedAt >= LIST_LOG_EVERY_MS;
      core.targets.listings.set(key, { failure, failures, since: changed ? now : trouble.since, nextAt: now + listRetryDelay(failures, failure), loggedAt: log ? now : trouble.loggedAt });
      if (log) core.log.warn("runner_lookup_failed", { place: placeLabel(where), failure, failures, error: errorMessage(error) });
      // The primary repository's own answer: its App cannot see it. Said on the target and on every host, as any loss of access is.
      if (failure === "inaccessible" && typeof where === "string") {
        const repo = getSettings(core.db).repo;
        if (repo && repo.fullName === where && core.access.refusal() === null) core.access.record(repo.id, { ok: false, missing: [MISSING_REPOSITORY] });
      }
      return done({ ok: false, failure, deferred: false });
    }
  );
}

const placeLabel = (where: Where): string => (typeof where === "string" ? "primary repository" : where.kind === "organization" ? `organization installation ${where.installationId}` : `repository installation ${where.installationId}`);
