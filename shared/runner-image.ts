/**
 * Which image runners are started from when the operator has named none. No I/O.
 *
 * Until 0.10.x that was GitHub's own runner image, by its moving tag. From the release that publishes one,
 * it is Running Man's runner image of the server's own version: GitHub's image at a pinned digest plus a
 * few packages (runner-image/Dockerfile, docs/runner-image.md).
 */
import { VERSION } from "./version";

/**
 * What the settings row of every database holds until an operator names an image (the column's default,
 * schema migration 2), and so what stands for "the default of the release that reads it". It is never
 * started as it is written: a row that holds it resolves to `defaultRunnerImage`. An older server that
 * opens the same database reads it as it always did — there is no migration, and going back needs none.
 */
export const UNSET_RUNNER_IMAGE = "ghcr.io/actions/actions-runner:latest";

/** Where the release workflow publishes the runner image. A fork's release states its own (release/RUNNER_IMAGE). */
export const RUNNER_IMAGE_REPOSITORY = "ghcr.io/get2knowio/running-man-runner";

/** The runner image of one Running Man version, by tag: what a release names when it cannot state a digest. */
export const runnerImageOf = (version: string): string => `${RUNNER_IMAGE_REPOSITORY}:${version}`;

/** The default of this build, by tag. A released server's is narrower: the same tag with the digest that was pushed. */
export const DEFAULT_RUNNER_IMAGE = runnerImageOf(VERSION);

// A repository, an optional tag, and the SHA-256 digest that pins it.
const PINNED = /^[a-z0-9][a-z0-9._\/-]*(:[A-Za-z0-9_][A-Za-z0-9._-]{0,127})?@sha256:[0-9a-f]{64}$/;

/**
 * Reads `release/RUNNER_IMAGE`, which the release workflow writes before it builds the server's image:
 * one line, the runner image it has just pushed, by digest. Null for anything else — no file (a checkout),
 * an empty one, or a reference that is not pinned by digest: the default is then the version's tag.
 */
export function parseReleaseRunnerImage(text: string | null | undefined): string | null {
  const line = (text ?? "").trim();
  return line.length <= 255 && PINNED.test(line) ? line : null;
}

/**
 * Whether a refused pull is the registry saying no (not signed in, or a package that is not public) and
 * not the image missing a build. Read from the engine's own last line, which is all the worker reports.
 */
export const isPullRefused = (pullError: string | null | undefined): boolean =>
  /\b(denied|unauthorized|forbidden|authentication required|no basic auth credentials)\b/i.test(pullError ?? "");

/** What to do about a refused pull, on the machine and on the dashboard alike. Nothing here is the image's fault. */
export const PULL_REFUSED_FIX =
  "The registry refused the pull: the image is not public, the host is not signed in, or there is no image of that name (a registry answers the same for all three). " +
  "Check the name; make the image public at its registry, or sign the host's container engine in as the user the worker runs as (`docker login <registry>`); then Retry now on the dashboard.";
