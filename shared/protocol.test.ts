import { describe, expect, test } from "bun:test";
import { listCovers, listUsable, decodePairingToken, encodePairingToken, isSecureServerUrl, PAIRING_TOKEN_PREFIX, parsePollRequest , parseReconcileRequest, parseReconcileResult, parseRunnerEvent } from "./protocol";

describe("pairing token", () => {
  test("round-trips url and code", () => {
    const token = encodePairingToken({ url: "https://rm.example.com", code: "abc123" });
    expect(token.startsWith(PAIRING_TOKEN_PREFIX)).toBe(true);
    // Safe to paste inside single quotes in a shell.
    expect(token).toMatch(/^[A-Za-z0-9._-]+$/);
    expect(decodePairingToken(token)).toEqual({ url: "https://rm.example.com", code: "abc123" });
  });

  test("rejects anything else", () => {
    const bad = (json: string) => PAIRING_TOKEN_PREFIX + Buffer.from(json).toString("base64url");
    for (const token of ["", "rmpair2.abc", "rmpair1.", "rmpair1.!!!", bad("not json"), bad("{}"), bad('{"url":1,"code":"x"}'), bad("null")]) {
      expect(() => decodePairingToken(token)).toThrow("pairing token");
    }
  });
});

describe("isSecureServerUrl", () => {
  test("requires https, except flagged loopback", () => {
    expect(isSecureServerUrl("https://rm.example.com", false)).toBe(true);
    expect(isSecureServerUrl("http://localhost:3000", false)).toBe(false);
    expect(isSecureServerUrl("http://127.0.0.1:3000", true)).toBe(true);
    expect(isSecureServerUrl("http://[::1]:3000", true)).toBe(true);
    expect(isSecureServerUrl("http://192.168.1.5:3000", true)).toBe(false);
    expect(isSecureServerUrl("http://localhost.example.com", true)).toBe(false);
    expect(isSecureServerUrl("https://user:pw@rm.example.com", false)).toBe(false);
    expect(isSecureServerUrl("ftp://localhost", true)).toBe(false);
    expect(isSecureServerUrl("nonsense", true)).toBe(false);
  });
});

describe("parsePollRequest", () => {
  const entry = (runnerId: string, container = "running") => ({ runnerId, container });

  test("reads a current worker's report", () => {
    const parsed = parsePollRequest({
      workerVersion: "0.3.0",
      maxRunners: 3,
      inventoryOk: true,
      runners: [entry("rnr_a"), entry("rnr_b", "absent")],
      engine: { measuredAgoMs: 5, facts: { architecture: "arm64", osType: "linux" }, errors: [] },
    });
    expect(parsed).toMatchObject({ maxRunners: 3, maxRunnersInvalid: false, inventory: { ok: true } });
    expect(parsed.inventory.runners).toHaveLength(2);
    expect(parsed.engine).toMatchObject({ measuredAgoMs: 5, facts: { architecture: "arm64" }, errors: [] });
  });

  test("turns a 002 `active` into a one-entry inventory that confirms nothing", () => {
    expect(parsePollRequest({ workerVersion: "0.2.0", active: entry("rnr_a") })).toMatchObject({
      maxRunners: null,
      maxRunnersInvalid: false,
      inventory: { ok: false, runners: [entry("rnr_a")] },
      engine: null,
    });
  });

  test.each([[0], [9], [2.5], ["3"], [null]])("reads a local maximum of %p as not reported", (maxRunners) => {
    expect(parsePollRequest({ maxRunners })).toMatchObject({ maxRunners: null, maxRunnersInvalid: true });
  });

  test("a list that is whole for some launch methods names the others, and answers for its own only", () => {
    const partial = parsePollRequest({ inventoryOk: false, unable: ["docker-container"], runners: [entry("rnr_a")] });
    expect(partial.inventory).toEqual({ ok: false, unable: ["docker-container"], runners: [entry("rnr_a") as { runnerId: string; container: "running" }] });
    expect(listUsable(partial.inventory)).toBe(true);
    expect(listCovers(partial.inventory, "test-vm")).toBe(true);
    expect(listCovers(partial.inventory, "docker-container")).toBe(false);
    // Nothing named: as before, such a list answers for nothing.
    const none = parsePollRequest({ inventoryOk: false, runners: [entry("rnr_a")] }).inventory;
    expect([listUsable(none), listCovers(none, "test-vm"), none.unable]).toEqual([false, false, undefined]);
    // A whole list answers for every method, whatever else is said.
    expect(listCovers(parsePollRequest({ inventoryOk: true, runners: [] }).inventory, "docker-container")).toBe(true);
    // Names that are not method names, or a garbled list of runners, name nothing.
    expect(parsePollRequest({ inventoryOk: false, unable: ["Docker Container!"], runners: [] }).inventory.unable).toBeUndefined();
    expect(parsePollRequest({ inventoryOk: false, unable: "docker-container", runners: [] }).inventory.unable).toBeUndefined();
    expect(listUsable(parsePollRequest({ inventoryOk: false, unable: ["docker-container"], runners: [{ nonsense: 1 }] }).inventory)).toBe(false);
  });

  test("an inventory that was cut short or garbled confirms nothing", () => {
    const many = Array.from({ length: 33 }, (_, i) => entry(`rnr_${i}`));
    expect(parsePollRequest({ inventoryOk: true, runners: many }).inventory).toMatchObject({ ok: false, runners: { length: 32 } });
    expect(parsePollRequest({ inventoryOk: true, runners: [entry("rnr_a"), { nonsense: 1 }] }).inventory).toEqual({
      ok: false,
      runners: [entry("rnr_a") as { runnerId: string; container: "running" }],
    });
    expect(parsePollRequest({ runners: [] }).inventory.ok).toBe(false);
  });
});

describe("recovery bodies", () => {
  const request = {
    workerVersion: "0.4.0",
    sessionId: "s".repeat(22),
    cause: "wake",
    gapMs: 1800,
    maxRunners: 2,
    host: { hwOptionalArm64: "1" },
    engine: { facts: { osType: "linux" }, errors: [] },
    inventoryOk: true,
    containers: [{ runnerId: "rnr_a", containerId: "c1", state: "running", hostLabel: "host_1" }],
    networks: [{ runnerId: "rnr_a", networkId: "n1" }],
    launching: ["rnr_b"],
    journal: [{ runnerId: "rnr_a", event: { type: "container_exited", exitCode: null }, at: 5 }],
  };

  test("reads a reconcile request", () => {
    expect(parseReconcileRequest(request)).toMatchObject({
      cause: "wake",
      containers: request.containers,
      networks: request.networks,
      launching: ["rnr_b"],
      journal: request.journal,
    });
  });

  test.each([
    ["no session", { sessionId: undefined }],
    ["an unknown cause", { cause: "reboot" }],
    ["a garbled container", { containers: [{ runnerId: "rnr_a" }] }],
    ["too many containers", { containers: Array(65).fill(request.containers[0]) }],
    ["too many journal entries", { journal: Array(201).fill(request.journal[0]) }],
    ["no launching list", { launching: undefined }],
  ])("refuses a request with %s", (_name, change) => {
    expect(parseReconcileRequest({ ...request, ...change })).toBeNull();
  });

  test("reads a result, and refuses half of one", () => {
    const result = { removed: [{ runnerId: "rnr_a", removed: false, detail: "stuck" }], inventoryOk: true, containers: [], networks: [] };
    expect(parseReconcileResult(result)).toEqual(result);
    expect(parseReconcileResult({ ...result, removed: [{ runnerId: "rnr_a" }] })).toBeNull();
  });

  test("reads the events a worker may send", () => {
    expect(parseRunnerEvent({ type: "adopted", containerId: "c1" })).toEqual({ type: "adopted", containerId: "c1" });
    expect(parseRunnerEvent({ type: "container_exited", exitCode: null })).toEqual({ type: "container_exited", exitCode: null });
    expect(parseRunnerEvent({ type: "container_exited" })).toBeNull();
    expect(parseRunnerEvent({ type: "rerun" })).toBeNull();
    // 0.5.1: why the Mac declined, when it was not its local maximum. Optional both ways.
    expect(parseRunnerEvent({ type: "declined", reason: "local_limit" })).toEqual({ type: "declined", reason: "local_limit" });
    expect(parseRunnerEvent({ type: "declined", reason: "local_limit", detail: "x".repeat(500) })).toEqual({ type: "declined", reason: "local_limit", detail: "x".repeat(400) });
    expect(parseRunnerEvent({ type: "declined", reason: "local_limit", detail: 7 })).toEqual({ type: "declined", reason: "local_limit" });
    expect(parseRunnerEvent({ type: "declined", reason: "other", detail: "why" })).toBeNull();
  });
});

describe("what each runner is given (0.5.1), in both directions", () => {
  const perRunner = { cpus: 4, memoryBytes: 8 * 1024 ** 3, pidsLimit: 4096, hardened: true };
  const engine = { measuredAgoMs: 5, facts: { architecture: "arm64", osType: "linux" }, errors: [] };
  const poll = { workerVersion: "0.5.1", sessionId: "s".repeat(22), maxRunners: 2, inventoryOk: true, runners: [] };
  const reconcile = {
    workerVersion: "0.5.1",
    sessionId: "s".repeat(22),
    cause: "start",
    gapMs: 0,
    maxRunners: 2,
    host: { hwOptionalArm64: "1" },
    engine: { facts: { osType: "linux" }, errors: [] },
    inventoryOk: true,
    containers: [],
    networks: [],
    launching: [],
    journal: [],
  };

  test("a 0.5.1 worker's poll and reconciliation carry it", () => {
    expect(parsePollRequest({ ...poll, engine: { ...engine, perRunner } }).engine).toEqual({
      measuredAgoMs: 5,
      facts: expect.objectContaining({ architecture: "arm64", osType: "linux" }),
      errors: [],
      perRunner,
    });
    expect(parseReconcileRequest({ ...reconcile, engine: { ...reconcile.engine, perRunner } })!.engine.perRunner).toEqual(perRunner);
  });

  test("an older worker leaves it out, and everything else reads exactly as before", () => {
    const parsed = parsePollRequest({ ...poll, workerVersion: "0.5.0", engine });
    expect(parsed).toMatchObject({ workerVersion: "0.5.0", maxRunners: 2, maxRunnersInvalid: false, inventory: { ok: true, runners: [] } });
    expect(parsed.engine).not.toBeNull();
    // Absent, not null or a default: nothing is made up about a Mac that did not say.
    expect("perRunner" in parsed.engine!).toBe(false);
    const old = parseReconcileRequest({ ...reconcile, workerVersion: "0.5.0" })!;
    expect(old).toMatchObject({ workerVersion: "0.5.0", cause: "start", maxRunners: 2, inventoryOk: true });
    expect("perRunner" in old.engine).toBe(false);
  });

  test.each([[null], ["4 CPUs"], [{}], [{ ...perRunner, cpus: -1 }], [{ ...perRunner, hardened: "yes" }], [[perRunner]]])(
    "one that is not valid (%p) is dropped, and the rest of the report is kept",
    (bad) => {
      const parsed = parsePollRequest({ ...poll, engine: { ...engine, perRunner: bad } });
      expect("perRunner" in parsed.engine!).toBe(false);
      expect(parsed.engine).toMatchObject({ measuredAgoMs: 5, facts: { architecture: "arm64" } });
      expect(parsed).toMatchObject({ maxRunners: 2, inventory: { ok: true } });
      const reconciled = parseReconcileRequest({ ...reconcile, engine: { ...reconcile.engine, perRunner: bad } });
      expect(reconciled).not.toBeNull();
      expect("perRunner" in reconciled!.engine).toBe(false);
    }
  );

  test("CPU hints are an optional part of that part: kept when said, absent when not, and a server before them reads the rest", () => {
    for (const cpuHints of [true, false]) {
      expect(parsePollRequest({ ...poll, engine: { ...engine, perRunner: { ...perRunner, cpuHints } } }).engine!.perRunner).toEqual({ ...perRunner, cpuHints });
      expect(parseReconcileRequest({ ...reconcile, engine: { ...reconcile.engine, perRunner: { ...perRunner, cpuHints } } })!.engine.perRunner).toEqual({ ...perRunner, cpuHints });
    }
    // From a worker before there were hints: nothing is added for it.
    expect("cpuHints" in parsePollRequest({ ...poll, engine: { ...engine, perRunner } }).engine!.perRunner!).toBe(false);
    // What a server before hints keeps of the new report is the four fields it picks by name (0.11.0's `parseRunnerLimits`).
    const { cpus, memoryBytes, pidsLimit, hardened } = { ...perRunner, cpuHints: true } as Record<string, unknown>;
    expect({ cpus, memoryBytes, pidsLimit, hardened }).toEqual(perRunner);
    // Not true or false: the description is dropped as any invalid one is, and the report kept.
    const bad = parsePollRequest({ ...poll, engine: { ...engine, perRunner: { ...perRunner, cpuHints: "on" } } });
    expect("perRunner" in bad.engine!).toBe(false);
    expect(bad.engine).toMatchObject({ measuredAgoMs: 5 });
  });

  test("only the engine report gains a part: a 0.5.1 body without it is a 0.5.0 body", () => {
    // What a server before 0.5.1 reads of a report is every field but this one; it picks fields by name and ignores the rest.
    const { perRunner: _dropped, ...asBefore } = parsePollRequest({ ...poll, engine: { ...engine, perRunner } }).engine!;
    expect(asBefore).toEqual(parsePollRequest({ ...poll, engine }).engine!);
  });
});

describe("what 0.6.0 adds is optional on the wire (008)", () => {
  /** A poll exactly as the 0.5.0 worker sends it. */
  const body050 = {
    workerVersion: "0.5.0",
    sessionId: "worker-session-000001",
    maxRunners: 2,
    inventoryOk: true,
    runners: [{ runnerId: "rnr_a", container: "running" }],
    engine: { measuredAgoMs: 10, facts: {}, errors: [] },
  };

  test("a 0.5.0 poll still parses, and says nothing about offerings", () => {
    const parsed = parsePollRequest(body050);
    expect(parsed).toMatchObject({ workerVersion: "0.5.0", maxRunners: 2, inventory: { ok: true, runners: body050.runners } });
    expect(parsed.offerings).toBeNull();
    expect(parsed.offeringsInvalid).toBeNull();
    expect(parsed.resources).toBeNull();
  });

  const offering = { os: "linux", arch: "x64", method: "docker-container", measuredAgoMs: 5, evidence: { "uname -m": "x86_64" } };

  test("a set of offerings is read whole", () => {
    const parsed = parsePollRequest({ ...body050, offerings: [offering, { ...offering, os: "macos", arch: "arm64", method: "tart-vm", max: 2 }] });
    expect(parsed.offeringsInvalid).toBeNull();
    expect(parsed.offerings).toEqual([
      { os: "linux", arch: "x64", method: "docker-container", max: null, measuredAgoMs: 5, evidence: { "uname -m": "x86_64" } },
      { os: "macos", arch: "arm64", method: "tart-vm", max: 2, measuredAgoMs: 5, evidence: { "uname -m": "x86_64" } },
    ]);
    // An empty set is a set: the host offers nothing now.
    expect(parsePollRequest({ ...body050, offerings: [] }).offerings).toEqual([]);
  });

  test("more than 8 offerings is refused, and so is half a set", () => {
    expect(parsePollRequest({ ...body050, offerings: Array(9).fill(offering) })).toMatchObject({ offerings: null, offeringsInvalid: "too_many" });
    expect(parsePollRequest({ ...body050, offerings: Array(8).fill(offering) }).offeringsInvalid).toBeNull();
    for (const bad of [{ ...offering, arch: "arm 64" }, { ...offering, max: 9 }, { ...offering, method: 3 }, "linux", null]) {
      expect(parsePollRequest({ ...body050, offerings: [offering, bad] })).toMatchObject({ offerings: null, offeringsInvalid: "malformed" });
    }
    expect(parsePollRequest({ ...body050, offerings: "all" }).offeringsInvalid).toBe("malformed");
  });

  test("a resource report is read when it is whole and ignored when it is not", () => {
    const resources = { cpus: 8, memoryBytes: 16e9, memoryAvailableBytes: 9e9, measuredAgoMs: 3 };
    expect(parsePollRequest({ ...body050, resources }).resources).toEqual(resources);
    expect(parsePollRequest({ ...body050, resources: { cpus: 8 } }).resources).toBeNull();
  });
});
