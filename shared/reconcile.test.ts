import { describe, expect, test } from "bun:test";
import type { ContainerItem } from "./protocol";
import { decide, looksLikeOurs, ownsLocalItem, ownsRegistration, type DecideInput, type RunnerRecordView } from "./reconcile";

const record = (overrides: Partial<RunnerRecordView> = {}): RunnerRecordView => ({
  id: "rnr_a",
  name: "rm-mac-aaaaaa",
  hostId: "host_1",
  githubRunnerId: 7,
  inListedRepo: true,
  claimed: true,
  state: "waiting",
  stopRequested: false,
  containerStarted: true,
  hadJob: false,
  withdrawn: false,
  containerRemoved: null,
  ...overrides,
});

const container = (overrides: Partial<ContainerItem> = {}): ContainerItem => ({
  runnerId: "rnr_a",
  containerId: "c1",
  state: "running",
  hostLabel: "host_1",
  ...overrides,
});

const listed = { id: 7, name: "rm-mac-aaaaaa" };

function run(overrides: Partial<DecideInput> & { containers?: ContainerItem[]; ok?: boolean } = {}) {
  const { containers = [container()], ok = true, ...rest } = overrides;
  return decide({
    hostId: "host_1",
    earlierHostIds: new Set(),
    records: [record()],
    inventory: { ok, containers, networks: [] },
    listing: [listed],
    launching: [],
    ...rest,
  });
}

const actions = (input: Parameters<typeof run>[0]) => run(input).items.map((item) => item.action);

describe("ownership", () => {
  test("a registration is owned by id, or by the exact name of a claimed launch with no id", () => {
    expect(ownsRegistration(listed, [record()])?.id).toBe("rnr_a");
    expect(ownsRegistration({ id: 99, name: "rm-mac-aaaaaa" }, [record()])).toBeNull();
    expect(ownsRegistration({ id: 99, name: "rm-mac-aaaaaa" }, [record({ githubRunnerId: null })])?.id).toBe("rnr_a");
    expect(ownsRegistration({ id: 99, name: "rm-mac-aaaaaa" }, [record({ githubRunnerId: null, claimed: false })])).toBeNull();
    expect(ownsRegistration({ id: 99, name: "rm-mac-aaaaaa-x" }, [record({ githubRunnerId: null })])).toBeNull();
  });

  test("a name like ours is never enough", () => {
    expect(looksLikeOurs("rm-lookalike-000000")).toBe(true);
    expect(looksLikeOurs("build-box")).toBe(false);
    expect(ownsRegistration({ id: 1, name: "rm-lookalike-000000" }, [record()])).toBeNull();
  });

  test("a local item needs a record of this pairing or of an earlier one of this machine", () => {
    const records = [record(), record({ id: "rnr_old", hostId: "host_0" })];
    expect(ownsLocalItem("rnr_a", "host_1", records, new Set())).toBe(true);
    expect(ownsLocalItem("rnr_old", "host_1", records, new Set())).toBe(false);
    expect(ownsLocalItem("rnr_old", "host_1", records, new Set(["host_0"]))).toBe(true);
    expect(ownsLocalItem("rnr_unknown", "host_1", records, new Set(["host_0"]))).toBe(false);
    expect(ownsLocalItem("not an id", "host_1", records, new Set())).toBe(false);
  });
});

describe("the decision table", () => {
  test("keeps a running, registered runner", () => {
    expect(run().items).toEqual([{ runnerId: "rnr_a", action: "keep", reason: "registered and running" }]);
    expect(run().end).toEqual([]);
  });

  test("a runner of another repository with the same GitHub id claims nothing", () => {
    const old = record({ id: "rnr_old", name: "rm-mac-oooooo", state: "finished", inListedRepo: false });
    const result = run({ records: [old, record()] });
    expect(result.items).toEqual([{ runnerId: "rnr_a", action: "keep", reason: "registered and running" }]);
    expect(result.end).toEqual([]);
    expect(result.withdraw).toEqual([]);
  });

  test("leaves a container it has no record of, and shows it", () => {
    const result = run({ containers: [container({ runnerId: "rnr_x", containerId: "c9" })], records: [], listing: [] });
    expect(result.items).toEqual([{ runnerId: "rnr_x", action: "leave", reason: "no record of this runner" }]);
    expect(result.unrecognised.containers).toEqual([{ runnerId: "rnr_x", containerId: "c9" }]);
  });

  test("removes what an ended runner left, and withdraws its registration", () => {
    const result = run({ records: [record({ state: "failed" })] });
    expect(result.items[0]!.action).toBe("remove");
    expect(result.withdraw).toEqual(["rnr_a"]);
  });

  test("removes a stopped runner's container", () => {
    expect(actions({ records: [record({ stopRequested: true })] })).toEqual(["remove"]);
  });

  test("keeps when GitHub cannot be asked", () => {
    const result = run({ listing: null });
    expect(result.items[0]!.action).toBe("keep");
    expect(result.end).toEqual([]);
    expect(result.withdraw).toEqual([]);
  });

  test("removes and ends an idle runner GitHub no longer lists", () => {
    const result = run({ listing: [] });
    expect(result.items[0]!.action).toBe("remove");
    expect(result.end).toEqual([{ runnerId: "rnr_a", why: "registration_gone" }]);
  });

  test.each([
    ["it took a job", { hadJob: true }],
    ["its registration was withdrawn on purpose", { withdrawn: true }],
    ["its registration is still being made", { githubRunnerId: null }],
  ])("keeps an unlisted running runner when %s", (_name, overrides) => {
    expect(actions({ records: [record(overrides)], listing: [] })).toEqual(["keep"]);
  });

  test.each([
    ["absent", []],
    ["exited", [container({ state: "exited", exitCode: 137 })]],
  ])("ends a runner whose container is %s", (_name, containers) => {
    const result = run({ containers });
    expect(result.end).toEqual([{ runnerId: "rnr_a", why: "container_gone" }]);
    expect(result.withdraw).toEqual(["rnr_a"]);
  });

  test.each(["requested", "verifying"] as const)("cancels a %s launch the worker does not have", (state) => {
    const result = run({ records: [record({ state, githubRunnerId: null, claimed: false })], containers: [], listing: [] });
    expect(result.cancel).toEqual(["rnr_a"]);
    expect(result.withdraw).toEqual([]);
  });

  test("cancels a starting launch with no container, and withdraws its registration", () => {
    const result = run({ records: [record({ state: "starting", containerStarted: false })], containers: [] });
    expect(result.cancel).toEqual(["rnr_a"]);
    expect(result.withdraw).toEqual(["rnr_a"]);
  });

  test.each(["requested", "starting"] as const)("leaves a %s launch the worker says is in progress", (state) => {
    const result = run({ records: [record({ state, containerStarted: false })], containers: [], launching: ["rnr_a"] });
    expect(result.cancel).toEqual([]);
    expect(result.end).toEqual([]);
  });

  test("concludes nothing from absences when the inventory could not be measured", () => {
    const result = run({ containers: [], ok: false });
    expect(result.end).toEqual([]);
    expect(result.cancel).toEqual([]);
  });

  test("lists a look-alike registration and does not touch it", () => {
    const result = run({ listing: [listed, { id: 8, name: "rm-lookalike-000000" }, { id: 9, name: "build-box" }] });
    expect(result.unrecognised.registrations).toEqual([{ name: "rm-lookalike-000000" }]);
    expect(result.withdraw).toEqual([]);
  });

  test("withdraws nothing of another paired host, whose ended runner GitHub still lists", () => {
    const mine = record({ id: "rnr_mine", name: "rm-mac-mine", githubRunnerId: 8, state: "failed" });
    const theirs = record({ id: "rnr_theirs", name: "rm-other-theirs", hostId: "host_2", githubRunnerId: 9, state: "failed" });
    const earlier = record({ id: "rnr_earlier", name: "rm-mac-earlier", hostId: "host_0", githubRunnerId: 10, state: "failed" });
    const result = run({
      earlierHostIds: new Set(["host_0"]),
      records: [mine, theirs, earlier],
      containers: [],
      listing: [
        { id: 8, name: mine.name },
        { id: 9, name: theirs.name },
        { id: 10, name: earlier.name },
      ],
    });
    expect(result.withdraw).toEqual(["rnr_mine", "rnr_earlier"]);
    // It is recognised as the installation's own all the same: not reported as a stranger.
    expect(result.unrecognised.registrations).toEqual([]);
  });

  test("never names, for any inputs, an item that fails the rule", () => {
    const states = ["requested", "verifying", "starting", "waiting", "busy", "finished", "failed"] as const;
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const flag = () => random(2) === 0;
    for (let round = 0; round < 2000; round++) {
      const records = Array.from({ length: random(4) }, (_, i) =>
        record({
          id: `rnr_${i}`,
          name: `rm-mac-${i}`,
          hostId: ["host_1", "host_0", "host_other"][random(3)]!,
          githubRunnerId: flag() ? i : null,
          claimed: flag(),
          state: states[random(states.length)]!,
          stopRequested: flag(),
          containerStarted: flag(),
          hadJob: flag(),
          withdrawn: flag(),
        })
      );
      const containers = Array.from({ length: random(4) }, (_, i) =>
        container({ runnerId: `rnr_${random(6)}`, containerId: `c${i}`, state: flag() ? "running" : "exited" })
      );
      const listing = flag() ? null : Array.from({ length: random(5) }, () => ({ id: random(8), name: `rm-mac-${random(6)}` }));
      const earlierHostIds = new Set(["host_0"]);
      const result = decide({
        hostId: "host_1",
        earlierHostIds,
        records,
        inventory: { ok: flag(), containers, networks: [] },
        listing,
        launching: flag() ? [`rnr_${random(4)}`] : [],
      });
      for (const item of result.items) {
        if (item.action !== "leave") expect(ownsLocalItem(item.runnerId, "host_1", records, earlierHostIds)).toBe(true);
      }
      for (const runnerId of [...result.cancel, ...result.end.map((e) => e.runnerId)]) {
        expect(records.find((r) => r.id === runnerId)!.hostId).toBe("host_1");
      }
      for (const runnerId of result.withdraw) {
        expect((listing ?? []).some((entry) => ownsRegistration(entry, records)?.id === runnerId)).toBe(true);
        // Never the runner of another host that is still paired.
        expect(records.find((r) => r.id === runnerId)!.hostId).not.toBe("host_other");
      }
    }
  });
});

describe("a list that is whole for some launch methods only", () => {
  test("a record whose method was listed and is not there has gone; one whose method could not be listed is neither kept as seen nor ended", () => {
    const partial = { containers: [], ok: false };
    expect(run({ ...partial, records: [record({ listed: true })] }).end).toEqual([{ runnerId: "rnr_a", why: "container_gone" }]);
    expect(run({ ...partial, records: [record({ listed: false })] }).end).toEqual([]);
    // With nothing said per record, the whole list decides, as it always did.
    expect(run({ ...partial }).end).toEqual([]);
    expect(run({ containers: [], ok: true }).end).toEqual([{ runnerId: "rnr_a", why: "container_gone" }]);
  });
});

