import { describe, expect, test } from "bun:test";
import type { Destination } from "../db/cloud";
import type { BillingUsageItem, GitHubResult } from "../github/client";
import { createGitHubBillingSource, isBroadToken, readingFromItems, type BillingAccount, type BillingSettings } from "./github-billing";

const NOW = Date.parse("2026-12-26T18:00:00Z");
const hosted = { id: "dst_gh" } as Destination;

/** Shaped as the examples in GitHub's description of the billing usage interface. */
const item = (change: Partial<BillingUsageItem> = {}): BillingUsageItem => ({
  date: "2026-12-03T00:00:00Z",
  product: "Actions",
  sku: "Actions Linux",
  quantity: 100,
  unitType: "minutes",
  grossAmount: 0.8,
  discountAmount: 0.8,
  netAmount: 0,
  repositoryName: "octo/private-repo",
  ...change,
});

describe("reading GitHub's billing items", () => {
  test("counts Actions minutes: quantity, gross, net and discount, per category and per repository; never per workflow", () => {
    const result = readingFromItems(
      [
        item(),
        item({ date: "2026-12-04T00:00:00Z", quantity: 50, grossAmount: 0.4, discountAmount: 0.1, netAmount: 0.3 }),
        item({ sku: "Actions Linux ARM", quantity: 10, grossAmount: 0.05, discountAmount: 0, netAmount: 0.05, repositoryName: "octo/other" }),
        // Not minutes, and not Actions: not counted, not listed.
        item({ sku: "Actions storage", unitType: "GigabyteHours", quantity: 3, grossAmount: 1, discountAmount: 0, netAmount: 1 }),
        item({ product: "Copilot", sku: "Copilot Business", unitType: "user-months", quantity: 1, grossAmount: 19, discountAmount: 0, netAmount: 19 }),
      ],
      "2026-12",
      NOW,
      []
    );
    expect(result).toEqual({
      ok: true,
      reading: {
        period: "2026-12",
        appliesAt: NOW,
        minutes: 160,
        valueMicros: 1_250_000,
        billedMicros: 350_000,
        coveredMicros: 900_000,
        byCategory: [
          { name: "Actions Linux", minutes: 150, valueMicros: 1_200_000, billedMicros: 300_000, counted: true },
          { name: "Actions Linux ARM", minutes: 10, valueMicros: 50_000, billedMicros: 50_000, counted: true },
        ],
        byRepository: [
          { name: "octo/private-repo", minutes: 150, valueMicros: 1_200_000 },
          { name: "octo/other", minutes: 10, valueMicros: 50_000 },
        ],
        byWorkflow: null,
      },
    });
  });

  test("a category the operator excluded is still listed, marked as not counted", () => {
    const result = readingFromItems([item(), item({ sku: "Actions macOS", quantity: 5, grossAmount: 0.4, discountAmount: 0, netAmount: 0.4 })], "2026-12", NOW, ["actions macos"]);
    expect(result).toMatchObject({
      ok: true,
      reading: { minutes: 100, valueMicros: 800_000, billedMicros: 0, byCategory: [{ name: "Actions Linux", counted: true }, { name: "Actions macOS", minutes: 5, counted: false }] },
    });
  });

  test("no Actions minutes at all is a reading of nothing used, which is not a failure", () => {
    expect(readingFromItems([], "2026-12", NOW, [])).toMatchObject({ ok: true, reading: { minutes: 0, valueMicros: 0, billedMicros: 0, byCategory: [], byRepository: null } });
  });

  test.each([
    ["gross minus discount is not net", { grossAmount: 1, discountAmount: 0.2, netAmount: 0.5 }],
    ["a negative amount", { grossAmount: -1, discountAmount: 0, netAmount: -1 }],
    ["a negative quantity", { quantity: -3 }],
    ["an amount that is not a number", { netAmount: Number.NaN }],
  ])("is inconsistent: %s", (_name, change) => {
    expect(readingFromItems([item(), item(change)], "2026-12", NOW, [])).toEqual({ ok: false, failure: "inconsistent" });
  });

  test("an item of another month is the wrong period", () => {
    expect(readingFromItems([item({ date: "2026-11-30T00:00:00Z" })], "2026-12", NOW, [])).toEqual({ ok: false, failure: "wrong_period" });
  });

  test("a rounding difference of one micro-dollar per item is tolerated", () => {
    expect(readingFromItems([item({ grossAmount: 0.1234567, discountAmount: 0, netAmount: 0.1234561 })], "2026-12", NOW, []).ok).toBe(true);
  });
});

describe("the two routes to GitHub's figures", () => {
  function setup(options: {
    account?: BillingAccount | null;
    settings?: Partial<BillingSettings>;
    installation?: GitHubResult<BillingUsageItem[]>;
    respond?: (url: string, init: RequestInit) => Response;
  }) {
    const asked: Array<[string, number, number]> = [];
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const source = createGitHubBillingSource({
      github: {
        organizationBillingUsage: async (org, year, month) => {
          asked.push([org, year, month]);
          return options.installation ?? { ok: true, value: [item()] };
        },
      },
      fetch: async (url, init) => {
        requests.push({ url, init: init! });
        return (options.respond ?? (() => Response.json({ usageItems: [item()] })))(url, init!);
      },
      account: () => (options.account === undefined ? { login: "octo", type: "Organization" } : options.account),
      settings: () => ({ via: "installation", token: null, excludedSkus: [], ...options.settings }),
    });
    return { source, asked, requests };
  }

  test("through the installation: asks the port for the organization and month", async () => {
    const { source, asked, requests } = setup({});
    expect(await source.read(hosted, "2026-12", NOW)).toMatchObject({ ok: true, reading: { minutes: 100, valueMicros: 800_000 } });
    expect(asked).toEqual([["octo", 2026, 12]]);
    expect(requests).toEqual([]);
  });

  test("through the installation: only for an organization", async () => {
    const { source, asked } = setup({ account: { login: "alice", type: "User" } });
    expect(await source.read(hosted, "2026-12", NOW)).toEqual({ ok: false, failure: "not_permitted" });
    expect(asked).toEqual([]);
    const unknown = setup({ account: { login: "alice", type: null } });
    expect(await unknown.source.read(hosted, "2026-12", NOW)).toEqual({ ok: false, failure: "not_permitted" });
  });

  test.each([
    ["not_permitted", "not_permitted"],
    ["rate_limited", "unreachable"],
    ["unreachable", "unreachable"],
    ["gone", "refused"],
  ] as const)("through the installation: GitHub's %s is %s, never a zero", async (failure, expected) => {
    const { source } = setup({ installation: { ok: false, failure } });
    expect(await source.read(hosted, "2026-12", NOW)).toEqual({ ok: false, failure: expected });
  });

  test("with a supplied token: the organization's or the user's endpoint, by the kind of account GitHub reported", async () => {
    const organization = setup({ settings: { via: "token", token: "stored-token" } });
    expect((await organization.source.read(hosted, "2026-12", NOW)).ok).toBe(true);
    expect(organization.requests[0]!.url).toBe("https://api.github.com/organizations/octo/settings/billing/usage?year=2026&month=12");
    expect(organization.requests[0]!.init).toMatchObject({ method: "GET", redirect: "manual", headers: { Authorization: "Bearer stored-token" } });
    expect(organization.asked).toEqual([]);

    const personal = setup({ account: { login: "alice", type: "User" }, settings: { via: "token", token: "stored-token" } });
    await personal.source.read(hosted, "2026-01", NOW);
    expect(personal.requests[0]!.url).toBe("https://api.github.com/users/alice/settings/billing/usage?year=2026&month=1");
  });

  test("a token on trial is used instead of what is stored, and what GitHub reports about it is kept for the caller", async () => {
    const { source, requests } = setup({
      settings: { via: "none", token: null },
      respond: () => Response.json({ usageItems: [] }, { headers: { "x-oauth-scopes": "repo, read:org" } }),
    });
    expect(source.lastTokenReport()).toBeNull();
    expect((await source.read(hosted, "2026-12", NOW, { via: "token", token: "on-trial" })).ok).toBe(true);
    expect((requests[0]!.init.headers as Record<string, string>).Authorization).toBe("Bearer on-trial");
    expect(source.lastTokenReport()).toEqual({ scopes: "repo, read:org" });
  });

  test.each([
    [401, "refused"],
    [403, "not_permitted"],
    [404, "not_permitted"],
    [500, "unreachable"],
    [302, "refused"],
  ])("with a token: status %i is %s", async (status, failure) => {
    const { source } = setup({ settings: { via: "token", token: "t" }, respond: () => new Response(status === 302 ? null : JSON.stringify({ message: "words of GitHub" }), { status }) });
    const result = await source.read(hosted, "2026-12", NOW);
    expect(result).toEqual({ ok: false, failure } as never);
    expect(JSON.stringify(result)).not.toContain("words of GitHub");
  });

  test("with a token: a body that is not the usage report is malformed; no answer is unreachable", async () => {
    const odd = setup({ settings: { via: "token", token: "t" }, respond: () => Response.json({ items: [] }) });
    expect(await odd.source.read(hosted, "2026-12", NOW)).toEqual({ ok: false, failure: "malformed" });
    const html = setup({ settings: { via: "token", token: "t" }, respond: () => new Response("<html>") });
    expect(await html.source.read(hosted, "2026-12", NOW)).toEqual({ ok: false, failure: "malformed" });
    const down = setup({
      settings: { via: "token", token: "t" },
      respond: () => {
        throw new Error("network down while sending Bearer t");
      },
    });
    expect(await down.source.read(hosted, "2026-12", NOW)).toEqual({ ok: false, failure: "unreachable" });
  });

  test("set to none, with no account, or with no token: nothing is asked", async () => {
    for (const options of [{ settings: { via: "none" as const } }, { account: null }, { settings: { via: "token" as const, token: null } }]) {
      const { source, asked, requests } = setup(options);
      expect(await source.read(hosted, "2026-12", NOW)).toEqual({ ok: false, failure: "refused" });
      expect([asked, requests]).toEqual([[], []]);
    }
  });

  test("excluded categories apply on either route", async () => {
    const { source } = setup({ settings: { excludedSkus: ["Actions Linux"] } });
    expect(await source.read(hosted, "2026-12", NOW)).toMatchObject({ ok: true, reading: { minutes: 0, byCategory: [{ counted: false }] } });
  });
});

describe("what GitHub reports about a token", () => {
  test("anything beyond reading is broad; nothing reported is not known, and is not called broad", () => {
    expect(isBroadToken(null)).toBe(false);
    expect(isBroadToken("")).toBe(false);
    expect(isBroadToken("read:org, read:user")).toBe(false);
    expect(isBroadToken("repo")).toBe(true);
    expect(isBroadToken("read:org, admin:org")).toBe(true);
    expect(isBroadToken("manage_billing:enterprise")).toBe(true);
  });
});
