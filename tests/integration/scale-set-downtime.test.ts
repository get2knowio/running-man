/**
 * Scale sets (011) and a server that was not running: time the server was down is not time in which anything it
 * had told GitHub stopped standing (the defect `Core.startedAt` ends for a host's silence, #128). The one timer
 * of scale sets that was judged against the wall clock across a restart is the promise left by a killed server:
 * its session stays open at GitHub with the capacity it last sent (reported 2026-12-30). SIMULATED against the
 * stand-in for GitHub's Actions service; time is the harness's clock, moved by hand.
 */
import { describe, expect, test } from "bun:test";
import { OFFER_STALE_MS } from "../../src/core/scale-set-promise";
import { restart, snapshotOf } from "../scale-set-support";
import { atGitHub, invariant, pass, promised, sharing, type Shared } from "../scale-set-sharing-support";

describe("the server was killed and stayed down for longer than a promise is taken to stand (SIMULATED)", () => {
  test("the slot its dead session still has on offer at GitHub is not promised to another organization because of the time it was down: only once that session is closed, or this process has itself been up for the bound", async () => {
    let s: Shared = await sharing({ organizations: 2, free: 1 });
    let index = -1;
    for (let i = 0; i < 12 && index < 0; i++) {
      await pass(s);
      index = promised(s).findIndex((n) => n > 0);
    }
    const first = s.orgs[index]!;
    const other = s.orgs[1 - index]!;
    const session = first.set().sessionId;
    expect(session).not.toBeNull();
    expect(atGitHub(s, first).capacity).toBe(1);

    // Killed: nothing is closed. Twelve minutes pass with no server.
    s.h.clock.advance(12 * 60_000);
    expect(s.h.clock.now() - first.set().lastHeardAt!).toBeGreaterThan(OFFER_STALE_MS);
    // And when it starts again GitHub does not let the session it left be closed for a while.
    const cannotClose = { when: (request: Request, url: URL) => request.method === "DELETE" && url.pathname.includes(`/runnerscalesets/${first.set().githubId}/sessions/`), respond: () => new Response("{}", { status: 500 }) };
    for (let i = 0; i < 40; i++) s.h.github.actions.inject.push({ ...cannotClose });
    s = { ...s, ...restart(s) };
    const started = s.h.clock.now();
    expect(s.h.core.startedAt).toBe(started);

    /** One pass by hand: the promises are read after every step of it. */
    const step = async () => {
      s.h.clock.advance(5_000);
      for (const part of [() => s.service.stepAll(), () => s.h.reconciler.tick(), async () => { for (const host of s.f.hosts()) await s.f.work(host); }, () => s.h.reconciler.tick(), () => s.service.stepAll()]) {
        await part();
        expect(promised(s).reduce((sum, n) => sum + n, 0)).toBeLessThanOrEqual(1);
      }
    };
    // Twenty seconds of this process: the other organization's session is open and a slot is free, and the dead
    // session still stands at GitHub with its 1. Nothing is promised to the other organization on top of it.
    for (let i = 0; i < 4; i++) {
      await step();
      expect(first.set().sessionId).toBe(session);
      expect(s.h.github.actions.sessions.has(session!)).toBe(true);
      expect(atGitHub(s, other).capacity).toBe(0);
    }
    // The other organization was listening all that time: it was the standing promise that kept the slot from it.
    const shown = (await snapshotOf(s.h)).scaleSets!.find((set) => set.id === other.set().id)!;
    expect(shown.state).toBe("listening");
    expect(shown.offer.state).toBe("waiting_turn");

    // GitHub lets the session be closed: the promise goes with it, well inside the bound, and the turns go on as ever.
    s.h.github.actions.inject.length = 0;
    for (let i = 0; i < 6 && first.set().sessionId === session; i++) await step();
    expect(s.h.clock.now() - started).toBeLessThan(OFFER_STALE_MS);
    for (let i = 0; i < 24; i++) await pass(s);
    expect(first.set().sessionId).not.toBe(session);
    expect(invariant(s)).toBeNull();
    expect(s.orgs.map((org) => org.set().lastOfferedAt! > started)).toEqual([true, true]);
    expect(s.h.github.actions.violations).toEqual([]);
  }, 120_000);

  test("a session that cannot be closed does not keep the slot from everybody for ever: after the bound of this process's own time, its number is taken to stand for nothing", async () => {
    let s: Shared = await sharing({ organizations: 2, free: 1 });
    let index = -1;
    for (let i = 0; i < 12 && index < 0; i++) {
      await pass(s);
      index = promised(s).findIndex((n) => n > 0);
    }
    const first = s.orgs[index]!;
    const other = s.orgs[1 - index]!;
    s.h.clock.advance(12 * 60_000);
    const cannotClose = { when: (request: Request, url: URL) => request.method === "DELETE" && url.pathname.includes(`/runnerscalesets/${first.set().githubId}/sessions/`), respond: () => new Response("{}", { status: 500 }) };
    for (let i = 0; i < 200; i++) s.h.github.actions.inject.push({ ...cannotClose });
    s = { ...s, ...restart(s) };
    const started = s.h.clock.now();
    let offeredAt: number | null = null;
    for (let i = 0; i < 30 && offeredAt === null; i++) {
      s.h.clock.advance(5_000);
      await s.service.stepAll();
      await s.h.reconciler.tick();
      for (const host of s.f.hosts()) await s.f.work(host);
      await s.h.reconciler.tick();
      await s.service.stepAll();
      if ((atGitHub(s, other).capacity ?? 0) > 0) offeredAt = s.h.clock.now();
    }
    expect(offeredAt).not.toBeNull();
    expect(offeredAt! - started).toBeGreaterThanOrEqual(OFFER_STALE_MS);
    expect(offeredAt! - started).toBeLessThanOrEqual(OFFER_STALE_MS + 10_000);
  }, 120_000);
});
