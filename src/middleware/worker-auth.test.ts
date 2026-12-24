import { describe, expect, test } from "bun:test";
import { createHarness, pairHost, poll } from "../../tests/support";
import { listSecurityEvents } from "../db/events";
import { getPairedHost } from "../db/hosts";

const kinds = (h: ReturnType<typeof createHarness>) => listSecurityEvents(h.db).map((e) => e.kind);

describe("worker auth", () => {
  test("accepts the host token and records last contact", async () => {
    const h = createHarness();
    const { token } = await pairHost(h);
    h.clock.advance(30_000);
    expect(await poll(h, token)).toEqual({ command: "none" });
    expect(getPairedHost(h.db)!.lastSeenAt).toBe(h.clock.now());
  });

  test.each([
    ["no header", {}],
    ["a wrong token", { Authorization: "Bearer nope" }],
    ["basic auth", { Authorization: "Basic abc" }],
    ["an operator identity", { "Remote-User": "alice" }],
  ])("refuses %s and records it", async (_name, headers) => {
    const h = createHarness();
    await pairHost(h);
    const res = await h.worker("/poll", { workerVersion: "1" }, undefined, headers as Record<string, string>);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
    expect(kinds(h)).toEqual(["worker_bad_token"]);
  });

  test("records an unpaired claim attempt", async () => {
    const h = createHarness();
    const res = await h.worker("/runners/rnr_x/claim", { launchId: "x" }, "stranger");
    expect(res.status).toBe(401);
    expect(kinds(h)).toEqual(["worker_bad_token", "claim_unpaired"]);
  });

  test("bounds what a flood of bad tokens can write", async () => {
    const h = createHarness();
    for (let i = 0; i < 100; i++) await h.worker("/poll", {}, "bad");
    expect(kinds(h).length).toBe(30);
  });
});
