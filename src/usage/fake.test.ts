import { describe, expect, test } from "bun:test";
import type { Destination } from "../db/cloud";
import { FakeUsageSource } from "./fake";

const destination = (id: string) => ({ id }) as Destination;

describe("FakeUsageSource", () => {
  test("answers unreachable until told what to report, and never a reading of zero by itself", async () => {
    const source = new FakeUsageSource();
    expect(await source.read(destination("a"), "2026-12", 5)).toEqual({ ok: false, failure: "unreachable" });
  });

  test("reports figures for the period asked, as of the time of asking", async () => {
    const source = new FakeUsageSource();
    source.reports("a", { minutes: 12, valueMicros: 30_000 });
    expect(await source.read(destination("a"), "2026-12", 5)).toEqual({
      ok: true,
      reading: { period: "2026-12", appliesAt: 5, minutes: 12, valueMicros: 30_000, billedMicros: null, coveredMicros: null, byCategory: null, byRepository: null, byWorkflow: null },
    });
    source.reports("a", { minutes: 1, valueMicros: 1, period: "2026-11", appliesAt: 2 });
    expect(await source.read(destination("a"), "2026-12", 5)).toMatchObject({ ok: true, reading: { period: "2026-11", appliesAt: 2 } });
  });

  test("can fail with any class, per destination or for all", async () => {
    const source = new FakeUsageSource();
    source.reports("*", { minutes: 1, valueMicros: 1 });
    source.fails("a", "malformed");
    expect(await source.read(destination("a"), "2026-12", 5)).toEqual({ ok: false, failure: "malformed" });
    expect((await source.read(destination("b"), "2026-12", 5)).ok).toBe(true);
  });

  test("remembers what it was asked, including a credential on trial", async () => {
    const source = new FakeUsageSource();
    await source.read(destination("a"), "2026-12", 5, { credential: "on-trial" });
    await source.read(destination("b"), "2026-11", 6);
    expect(source.calls).toEqual([
      { destinationId: "a", period: "2026-12", at: 5, trial: { credential: "on-trial" } },
      { destinationId: "b", period: "2026-11", at: 6, trial: undefined },
    ]);
    expect(source.lastTokenReport()).toBeNull();
    source.report = { scopes: "repo" };
    expect(source.lastTokenReport()).toEqual({ scopes: "repo" });
  });
});
