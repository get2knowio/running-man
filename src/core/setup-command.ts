/**
 * The setup command the dashboard shows (009, research R1, R15), and what this server knows of its
 * own release: the checksums of the files published with it, read from `release/SHA256SUMS`, which
 * the image is built with. The server serves nothing executable: the command fetches the script
 * from the project's release and checks it against the checksum stated here before running it.
 */
import { createHash } from "crypto";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { parseReleaseRunnerImage } from "../../shared/runner-image";
import { parseSums, releaseUrl, SCRIPT_ASSET, WORKER_ASSETS, isSha256 } from "../../shared/release";
import type { SetupOffer } from "../../shared/snapshot";
import { VERSION } from "../../shared/version";

export interface ReleaseManifest {
  /** SHA-256 of each published file, by name. */
  sums: Map<string, string>;
  /** SHA-256 of the manifest itself: what the script checks the release's `SHA256SUMS` against. */
  sumsSha256: string;
}

/**
 * The runner image this server was released with, by digest: `RUNNER_IMAGE`, beside the manifest, which the
 * release workflow writes from the digest it has just pushed. Null for a server not built from a release.
 */
export function readReleasedRunnerImage(manifestPath: string): string | null {
  try {
    return parseReleaseRunnerImage(readFileSync(join(dirname(manifestPath), "RUNNER_IMAGE"), "utf8"));
  } catch {
    return null;
  }
}

/** The manifest this image was built with; null for a server not built from a release (a checkout). */
export function readManifest(path: string): ReleaseManifest | null {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  const sums = parseSums(text);
  if (!sums || sums.size === 0) return null;
  return { sums, sumsSha256: createHash("sha256").update(text).digest("hex") };
}

/** Per worker asset, the checksum the server was built with: what a host is told to expect (FR-102). */
export function workerChecksums(manifest: ReleaseManifest | null): Record<string, string> | undefined {
  if (!manifest) return undefined;
  const found = WORKER_ASSETS.flatMap((asset) => (isSha256(manifest.sums.get(asset)) ? [[asset, manifest.sums.get(asset)!] as const] : []));
  return found.length ? Object.fromEntries(found) : undefined;
}

const NOT_A_RELEASE = "This server was not built from a release, so it has no checksum to state. Use the steps by hand.";

/**
 * One line for each kind of machine. Each part:
 *  - a private temporary directory;
 *  - the script, from the release of this server's version;
 *  - its SHA-256 checked against the value stated here, before anything runs;
 *  - the checksum of the release's `SHA256SUMS`, so the worker is checked against this server's values too;
 *  - the pairing token, which the script hands to the worker on standard input.
 */
export function setupOffer(manifest: ReleaseManifest | null, options: { token: string; workerUrl: string }): SetupOffer {
  const scriptSha256 = manifest?.sums.get(SCRIPT_ASSET);
  if (!manifest || !isSha256(scriptSha256)) return { available: false, unavailableReason: NOT_A_RELEASE, version: VERSION };
  const scriptUrl = releaseUrl(VERSION, SCRIPT_ASSET);
  const loopback = options.workerUrl.startsWith("http://") ? "RUNNING_MAN_SETUP_ARGS=--allow-insecure-loopback " : "";
  const line = (check: string, pair: string) =>
    `d=$(mktemp -d) && curl -fsSL -o "$d/install.sh" ${scriptUrl} && echo "${scriptSha256}  $d/install.sh" | ${check} >/dev/null && ${loopback}RUNNING_MAN_SUMS=${manifest.sumsSha256} ${pair}sh "$d/install.sh"`;
  const pair = `RUNNING_MAN_PAIR='${options.token}' `;
  return {
    available: true,
    version: VERSION,
    scriptUrl,
    scriptSha256,
    sumsSha256: manifest.sumsSha256,
    oneLine: { linux: line("sha256sum -c -", pair), macos: line("shasum -a 256 -c -", pair) },
    askOnMachine: { linux: line("sha256sum -c -", ""), macos: line("shasum -a 256 -c -", "") },
  };
}
