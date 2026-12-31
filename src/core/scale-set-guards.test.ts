/**
 * The guards of a scale set, one by one (011 slice B1, T023). A difference a person must end holds the scale set
 * and is stored; GitHub not answering is "not known" and holds nothing. SIMULATED against the stand-in.
 */
import { describe, expect, test } from "bun:test";
import { getScaleSet, listScaleSetEvents } from "../db/scale-sets";
import { getTarget } from "../db/targets";
import { ACME } from "../../tests/targets-support";
import { theSet, withScaleSet, type S } from "../../tests/scale-set-support";
import { checkGuards, guardsPass } from "./scale-set-guards";
import { scaleSetStatus } from "./scale-sets";

const fake = (s: S) => s.h.github.actions.scaleSets.get(theSet(s.h).githubId!)!;
const check = (s: S, fresh = true) => checkGuards(s.h.core, theSet(s.h).id, fresh);
const stored = (s: S) => getScaleSet(s.h.db, theSet(s.h).id)!.holdCode;

describe("the guards of a scale set (SIMULATED)", () => {
  test("as Running Man left it: passes, and stores nothing", async () => {
    const s = await withScaleSet();
    expect(await check(s)).toEqual({ ok: true });
    expect(stored(s)).toBeNull();
  });

  const CHANGES: Array<[string, (s: S) => void, string, RegExp]> = [
    ["deleted at GitHub", (s) => void s.h.github.actions.scaleSets.delete(theSet(s.h).githubId!), "scale_set_gone", /no longer has/],
    ["renamed", (s) => void (fake(s).name = "somebody-elses-name"), "scale_set_changed", /name was changed/],
    ["given another label", (s) => void fake(s).labels.push("extra"), "scale_set_changed", /labels were changed/],
    ["moved to another runner group", (s) => void (fake(s).runnerGroupId += 1), "scale_set_changed", /another runner group/],
  ];
  for (const [what, change, code, detail] of CHANGES) {
    test(`${what}: held as ${code}, stored with its sentence and what to do, and held at the next look without asking again`, async () => {
      const s = await withScaleSet();
      change(s);
      const result = await check(s);
      expect(result).toMatchObject({ ok: false, kind: "held", code, stored: true });
      expect(result.ok === false && result.detail).toMatch(detail);
      expect(stored(s)).toBe(code);
      const status = scaleSetStatus(s.h.core, theSet(s.h));
      expect(status).toMatchObject({ state: "held", serving: false });
      expect(status.sentence.length).toBeGreaterThan(20);
      expect(status.action).toMatch(/Create again|Clear/);
      expect(listScaleSetEvents(s.h.db, theSet(s.h).id).map((event) => event.type)).toContain("held");
      // Held: the stored hold answers, and GitHub is not asked again.
      const asked = s.h.github.actions.requests.length;
      expect(await check(s)).toMatchObject({ ok: false, kind: "held", code, stored: true });
      expect(s.h.github.actions.requests.length).toBe(asked);
    });
  }

  test("the Actions service knows the runner group under another id than the one recorded: held as group_identity", async () => {
    const s = await withScaleSet();
    s.h.github.actions.groupIdOffset = 1000;
    expect(await check(s)).toMatchObject({ ok: false, kind: "held", code: "group_identity", stored: true });
    expect(stored(s)).toBe("group_identity");
  });

  test("the organization's runner group no longer restricts to the served repositories: refused without a stored hold, as any registration there is", async () => {
    const s = await withScaleSet();
    const target = getTarget(s.h.db, s.acme.id)!;
    // Somebody opened the group to every repository of the organization.
    const group = s.h.github.groups.get(target.runnerGroupId!)!;
    group.visibility = "all";
    // A claim reads the group again unless it was read in the last ten seconds.
    s.h.clock.advance(11_000);
    const result = await check(s);
    expect(result).toMatchObject({ ok: false, kind: "held", stored: false });
    expect(stored(s)).toBeNull();
  });

  for (const [what, set, unset] of [
    ["GitHub does not answer for the organization", (s: S) => void s.h.github.unreachableFor.add(ACME), (s: S) => void s.h.github.unreachableFor.delete(ACME)],
    ["GitHub limits the organization's requests", (s: S) => void s.h.github.rateLimitedFor.add(ACME), (s: S) => void s.h.github.rateLimitedFor.delete(ACME)],
  ] as const) {
    test(`${what}: not known, which holds nothing and passes again by itself`, async () => {
      const s = await withScaleSet();
      set(s);
      s.h.clock.advance(61_000);
      const result = await check(s);
      expect(result).toMatchObject({ ok: false, kind: "unknown" });
      expect(stored(s)).toBeNull();
      unset(s);
      s.h.clock.advance(61_000);
      await s.h.reconciler.tick();
      expect(await check(s)).toEqual({ ok: true });
    });
  }

  test("an answer that cannot be read holds this scale set as not_understood", async () => {
    const s = await withScaleSet();
    s.h.github.actions.inject.push({ when: (request, url) => request.method === "GET" && /runnerscalesets\/\d+$/i.test(url.pathname), respond: new Response("<html>", { status: 200 }) });
    expect(await check(s)).toMatchObject({ ok: false, kind: "held", code: "not_understood", stored: true });
  });

  test("the loop's look is remembered for a minute; a claim's look always reads", async () => {
    const s = await withScaleSet();
    const reads = () => s.h.github.actions.requests.filter((request) => request.method === "GET" && /runnerscalesets\/\d+$/i.test(request.path)).length;
    s.h.clock.advance(61_000);
    expect(await guardsPass(s.h.core, theSet(s.h).id)).toBe(true);
    const after = reads();
    expect(await guardsPass(s.h.core, theSet(s.h).id)).toBe(true);
    expect(reads()).toBe(after);
    await check(s);
    expect(reads()).toBe(after + 1);
    s.h.clock.advance(61_000);
    await guardsPass(s.h.core, theSet(s.h).id);
    expect(reads()).toBe(after + 2);
  });
});
