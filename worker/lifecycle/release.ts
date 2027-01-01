/**
 * Fetching a release's files and checking them (contract S3, S4; U2, U3). The worker is taken only
 * when it matches the line of `SHA256SUMS` that names it and, where one was given, the expected
 * checksum too: the server's, or one typed by hand. Nothing fetched is kept on a mismatch.
 */
import { createHash } from "crypto";
import { readFile } from "fs/promises";
import { join } from "path";
import type { Measured, ReasonCode } from "../../shared/lifecycle";
import { DEFAULT_RELEASE_BASE, isAllowedReleaseBase, parseSums, releaseUrl, SUMS_FILE } from "../../shared/release";
import type { FetchLike } from "../client";

export const sha256 = (bytes: Uint8Array | string): string => createHash("sha256").update(bytes).digest("hex");

export class ReleaseRefusal extends Error {
  constructor(
    public readonly code: ReasonCode,
    public readonly measured: Measured
  ) {
    super(code);
  }
}

export interface ReleaseSource {
  /** Where it reads from, for a sentence. */
  from: string;
  read(file: string): Promise<Uint8Array>;
}

const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;

/** The release of a version at a base address: the project's, or one the host's administrator set. */
/** Refused before anything is asked of anyone: a base that is not one a release is fetched from. */
export function assertReleaseBase(base: string): void {
  if (!isAllowedReleaseBase(base)) throw new Error(`Refusing to fetch from ${base}: a release base is https:// (or http:// on loopback).`);
}

export function httpSource(version: string, options: { base?: string; fetch?: FetchLike } = {}): ReleaseSource {
  const base = options.base ?? DEFAULT_RELEASE_BASE;
  assertReleaseBase(base);
  const fetchImpl = options.fetch ?? (fetch as unknown as FetchLike);
  return {
    from: releaseUrl(version, "", base),
    async read(file) {
      let response: Response;
      try {
        // No credential is ever sent here; GitHub answers a release download with a redirect, which is followed.
        response = await fetchImpl(releaseUrl(version, file, base), { method: "GET", redirect: "follow", signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
      } catch (error) {
        throw new ReleaseRefusal("download_failed", { asset: file, message: error instanceof Error ? error.message : String(error) });
      }
      if (response.status === 404) throw new ReleaseRefusal(file === SUMS_FILE ? "release_not_found" : "asset_missing", { version, asset: file });
      if (!response.ok) throw new ReleaseRefusal("download_failed", { asset: file, message: `HTTP ${response.status}` });
      return new Uint8Array(await response.arrayBuffer());
    },
  };
}

/** Two files carried to the machine by hand: the worker and `SHA256SUMS`. */
export function directorySource(directory: string, version: string): ReleaseSource {
  return {
    from: directory,
    async read(file) {
      try {
        return new Uint8Array(await readFile(join(directory, file)));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new ReleaseRefusal(file === SUMS_FILE ? "release_not_found" : "asset_missing", { version, asset: file });
        throw new ReleaseRefusal("download_failed", { asset: file, message: error instanceof Error ? error.message : String(error) });
      }
    },
  };
}

export interface Expected {
  /** The SHA-256 the worker must have besides the release's own: the server's, or one given by hand. */
  sha256?: string;
  /** The SHA-256 the checksum file itself must have: the server's copy. */
  sumsSha256?: string;
}

/** Checks bytes against the checksum file's text and what was expected; throws the contract's refusal. */
export function verify(asset: string, bytes: Uint8Array, sumsText: string, version: string, expected: Expected = {}): string {
  if (expected.sumsSha256 !== undefined && sha256(sumsText) !== expected.sumsSha256) throw new ReleaseRefusal("server_checksum_mismatch", { asset: SUMS_FILE, version });
  const listed = parseSums(sumsText)?.get(asset);
  if (!listed) throw new ReleaseRefusal("checksum_missing", { asset, version });
  const actual = sha256(bytes);
  if (actual !== listed) throw new ReleaseRefusal("checksum_mismatch", { asset, version });
  if (expected.sha256 !== undefined && actual !== expected.sha256) throw new ReleaseRefusal("server_checksum_mismatch", { asset, version });
  return actual;
}

/** Fetches the worker and the checksum file, and returns the worker only when it passed. */
export async function fetchVerified(source: ReleaseSource, asset: string, version: string, expected: Expected = {}): Promise<{ bytes: Uint8Array; sha256: string }> {
  const sums = new TextDecoder().decode(await source.read(SUMS_FILE));
  const bytes = await source.read(asset);
  return { bytes, sha256: verify(asset, bytes, sums, version, expected) };
}
