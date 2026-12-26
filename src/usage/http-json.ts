/**
 * `http_json`: a neutral usage document fetched over https (contracts/usage-source.md).
 * What produces the document is not Running Man's concern.
 */
import type { Destination } from "../db/cloud";
import { isValidUsageUrl } from "../db/cloud";
import { lookup as dnsLookup } from "dns/promises";
import { parseUsageDocument } from "../../shared/usage-format";
import type { UsageResult } from "../../shared/spend";
import { isAddressHost, isForbiddenAddress, isForbiddenHost } from "./address";
import type { Trial, UsageSource } from "./port";

export const USAGE_TIMEOUT_MS = 20_000;
export const USAGE_BODY_LIMIT = 256 * 1024;

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
/** Every address a name stands for. */
export type Resolve = (hostname: string) => Promise<string[]>;

const systemResolve: Resolve = async (hostname) => (await dnsLookup(hostname, { all: true })).map((entry) => entry.address);

/** The body as text, or null once it is over the limit. Never reads more than the limit and one chunk. */
async function limitedText(response: Response): Promise<string | null> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > USAGE_BODY_LIMIT) return null;
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > USAGE_BODY_LIMIT) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function createHttpJsonSource(deps: {
  fetch?: Fetch;
  /** The stored bearer of a destination, opened; null when none is stored. */
  credential: (destinationId: string) => string | null;
  timeoutMs?: number;
  /**
   * How a name is resolved before the request. Left out: the system's resolver, unless
   * `fetch` was replaced, since a replaced transport reaches no network of its own.
   */
  resolve?: Resolve | null;
}): UsageSource {
  const fetchImpl: Fetch = deps.fetch ?? ((url, init) => fetch(url, init));
  const resolve: Resolve | null = deps.resolve !== undefined ? deps.resolve : deps.fetch ? null : systemResolve;
  return {
    async read(destination: Destination, period: string, now: number, trial?: Trial): Promise<UsageResult> {
      // Refused before any request: nothing is sent to an address that is not https.
      if (!isValidUsageUrl(destination.usageUrl)) return { ok: false, failure: "refused" };
      const target = new URL(destination.usageUrl);
      // Never this machine or its own link, whether written as an address or reached through a name.
      if (isForbiddenHost(target.hostname)) return { ok: false, failure: "refused" };
      if (resolve && !isAddressHost(target.hostname)) {
        let addresses: string[];
        try {
          addresses = await resolve(target.hostname);
        } catch {
          return { ok: false, failure: "unreachable" };
        }
        if (addresses.length === 0) return { ok: false, failure: "unreachable" };
        if (addresses.some(isForbiddenAddress)) return { ok: false, failure: "refused" };
      }
      target.searchParams.set("period", period);
      const credential = trial && "credential" in trial ? (trial.credential ?? null) : deps.credential(destination.id);

      let response: Response;
      let text: string | null;
      try {
        response = await fetchImpl(target.toString(), {
          method: "GET",
          headers: { Accept: "application/json", ...(credential ? { Authorization: `Bearer ${credential}` } : {}) },
          // A redirect could carry the credential to another host.
          redirect: "manual",
          signal: AbortSignal.timeout(deps.timeoutMs ?? USAGE_TIMEOUT_MS),
        });
        if (response.status >= 300 && response.status < 400) return { ok: false, failure: "refused" };
        if (response.status === 401 || response.status === 403) return { ok: false, failure: "not_permitted" };
        if (response.status >= 500) return { ok: false, failure: "unreachable" };
        if (response.status !== 200) return { ok: false, failure: "refused" };
        text = await limitedText(response);
      } catch {
        // The error may name the address or the request: none of it is kept.
        return { ok: false, failure: "unreachable" };
      }
      if (text === null) return { ok: false, failure: "too_large" };
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        return { ok: false, failure: "malformed" };
      }
      return parseUsageDocument(body, period, now);
    },
  };
}
