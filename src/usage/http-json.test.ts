import { describe, expect, test } from "bun:test";
import type { Destination } from "../db/cloud";
import { createHttpJsonSource, USAGE_BODY_LIMIT } from "./http-json";

const NOW = Date.parse("2026-12-26T18:05:00Z");
const destination = (usageUrl: string | null = "https://usage.example.com/running-man?team=a") => ({ id: "dst_1", usageUrl }) as Destination;
const document = (change: Record<string, unknown> = {}) => ({
  format: "running-man-usage/1",
  period: "2026-12",
  as_of: "2026-12-26T18:00:00Z",
  currency: "USD",
  minutes: 1240,
  value: 3.1,
  billed: 0,
  covered: 3.1,
  by_workflow: [{ name: "ci.yml", minutes: 900, value: 2.25 }],
  ...change,
});

function setup(respond: (url: string, init: RequestInit) => Response | Promise<Response>, credential: string | null = "stored-credential") {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const source = createHttpJsonSource({
    fetch: async (url, init) => {
      requests.push({ url, init: init! });
      return respond(url, init!);
    },
    credential: () => credential,
    timeoutMs: 20,
  });
  return { source, requests };
}

describe("the neutral usage address", () => {
  test("asks for the period with the stored credential as a bearer, and reads the document", async () => {
    const { source, requests } = setup(() => Response.json(document()));
    expect(await source.read(destination(), "2026-12", NOW)).toEqual({
      ok: true,
      reading: {
        period: "2026-12",
        appliesAt: Date.parse("2026-12-26T18:00:00Z"),
        minutes: 1240,
        valueMicros: 3_100_000,
        billedMicros: 0,
        coveredMicros: 3_100_000,
        byCategory: null,
        byRepository: null,
        byWorkflow: [{ name: "ci.yml", minutes: 900, valueMicros: 2_250_000 }],
      },
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe("https://usage.example.com/running-man?team=a&period=2026-12");
    expect(requests[0]!.init).toMatchObject({ method: "GET", redirect: "manual", headers: { Accept: "application/json", Authorization: "Bearer stored-credential" } });
    expect(requests[0]!.init.signal).toBeInstanceOf(AbortSignal);
  });

  test("sends no Authorization when no credential is stored, and a credential on trial instead of the stored one", async () => {
    const none = setup(() => Response.json(document()), null);
    await none.source.read(destination(), "2026-12", NOW);
    expect(none.requests[0]!.init.headers).toEqual({ Accept: "application/json" });
    const trial = setup(() => Response.json(document()));
    await trial.source.read(destination(), "2026-12", NOW, { credential: "on-trial" });
    expect((trial.requests[0]!.init.headers as Record<string, string>).Authorization).toBe("Bearer on-trial");
    await trial.source.read(destination(), "2026-12", NOW, { credential: null });
    expect(trial.requests[1]!.init.headers).toEqual({ Accept: "application/json" });
  });

  test.each([["http://usage.example.com/u"], ["https://user:secret@usage.example.com/u"], ["file:///etc/passwd"], [null]])("%p is refused before any request", async (url) => {
    const { source, requests } = setup(() => Response.json(document()));
    expect(await source.read(destination(url), "2026-12", NOW)).toEqual({ ok: false, failure: "refused" });
    expect(requests).toEqual([]);
  });

  test("a redirect is refused and not followed", async () => {
    const { source, requests } = setup(() => new Response(null, { status: 302, headers: { Location: "https://elsewhere.example.com/" } }));
    expect(await source.read(destination(), "2026-12", NOW)).toEqual({ ok: false, failure: "refused" });
    expect(requests).toHaveLength(1);
  });

  test.each([
    [401, "not_permitted"],
    [403, "not_permitted"],
    [404, "refused"],
    [500, "unreachable"],
    [503, "unreachable"],
    [204, "refused"],
  ])("status %i is %s", async (status, failure) => {
    const { source } = setup(() => new Response(status === 204 ? null : "no", { status }));
    expect(await source.read(destination(), "2026-12", NOW)).toEqual({ ok: false, failure } as never);
  });

  test("a body over 256 KB is too large, whether or not its length was declared", async () => {
    const big = "x".repeat(USAGE_BODY_LIMIT + 1);
    const declared = setup(() => new Response(big, { headers: { "content-length": String(big.length) } }));
    expect(await declared.source.read(destination(), "2026-12", NOW)).toEqual({ ok: false, failure: "too_large" });
    const streamed = setup(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              for (let sent = 0; sent <= USAGE_BODY_LIMIT; sent += 64 * 1024) controller.enqueue(new TextEncoder().encode("x".repeat(64 * 1024)));
              controller.close();
            },
          })
        )
    );
    expect(await streamed.source.read(destination(), "2026-12", NOW)).toEqual({ ok: false, failure: "too_large" });
  });

  test("what is not JSON, or not the format, is a failure and never a reading of zero", async () => {
    expect(await setup(() => new Response("<html>login</html>")).source.read(destination(), "2026-12", NOW)).toEqual({ ok: false, failure: "malformed" });
    expect(await setup(() => Response.json({})).source.read(destination(), "2026-12", NOW)).toEqual({ ok: false, failure: "malformed" });
    expect(await setup(() => Response.json(document({ period: "2026-11" }))).source.read(destination(), "2026-12", NOW)).toEqual({ ok: false, failure: "wrong_period" });
    expect(await setup(() => Response.json(document({ currency: "EUR" }))).source.read(destination(), "2026-12", NOW)).toEqual({ ok: false, failure: "currency" });
  });

  test("an address that does not answer is unreachable, and nothing of the error is passed on", async () => {
    const thrown = setup(() => {
      throw new Error("connect ECONNREFUSED https://usage.example.com Bearer stored-credential");
    });
    const result = await thrown.source.read(destination(), "2026-12", NOW);
    expect(result).toEqual({ ok: false, failure: "unreachable" });
    expect(JSON.stringify(result)).not.toContain("stored-credential");
    // Never answered: given up on.
    const silent = setup((_url, init) => new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason))));
    expect(await silent.source.read(destination(), "2026-12", NOW)).toEqual({ ok: false, failure: "unreachable" });
  });
});
