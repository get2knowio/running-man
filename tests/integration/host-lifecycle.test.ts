/**
 * The host lifecycle contract's vectors (`protocol/host-lifecycle/`) against the TypeScript worker:
 * every scenario is run through `worker/main.ts` on a stand-in machine, and what it reports — the
 * steps, their order, their results and reason codes, the exit code — and the machine afterwards
 * must be what the vector says. Another implementation is held to the same files.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from "fs";
import { join } from "path";
import { drift, DIRECTORY } from "../../scripts/lifecycle-vectors";
import { evaluateMacos, GUEST_CEILING, holdOfVerdict, MACOS_HOLDS, MACOS_KEYS, MACOS_OFFERING, MACOS_REPORT_KEYS, macosHold } from "../../shared/macos";
import type { Facts } from "../../shared/verification";
import { createTartMethod } from "../../worker/methods/tart-vm";
import { FakeTartMac, IMAGE, fakeConfig, tartContext } from "../../worker/testing-tart";
import { exitCodeOf, REASONS, sentence, STEPS, type Procedure, type ReasonCode, type StepRecord } from "../../shared/lifecycle";
import { fitsMeasurement, propose } from "../../shared/proposal";
import { assetFor } from "../../shared/release";
import { VERSION } from "../../shared/version";
import { pairingToken } from "../../worker/harness";
import { main } from "../../worker/main";
import { sha256 } from "../../worker/lifecycle/release";
import { parseRecords } from "../../worker/lifecycle/report";
import { FakeLinuxHost, FakeMacHost, lifecycle, programBytes } from "../../worker/lifecycle/testing";
import { readUpdate, restartRequested, writeUpdate } from "../../worker/lifecycle/update";
import { loadState } from "../../worker/state";
import { createHarness, selectRepo } from "../support";

const read = (name: string) => JSON.parse(readFileSync(join(DIRECTORY, name), "utf8"));
// A release later than this one, worked out from this one so that no release has to raise it by hand.
const NEXT = `${VERSION.split(".")[0]}.${Number(VERSION.split(".")[1]) + 1}.0`;

interface Vector {
  name: string;
  procedure: Procedure;
  given: string[];
  command: string[];
  token: boolean;
  exit: number;
  steps: Array<{ id: string; step: string; result: StepRecord["result"]; code?: ReasonCode }>;
  after: string[];
}
const vectors: Vector[] = readdirSync(join(DIRECTORY, "vectors"))
  .map((name) => read(`vectors/${name}`))
  .filter((vector) => !Array.isArray(vector));

describe("protocol/host-lifecycle", () => {
  test("is what the contract's source says: `bun scripts/lifecycle-vectors.ts --check`", () => {
    expect(drift()).toEqual([]);
  });

  test("every reason code has a sentence, and every step's refusals are reason codes", () => {
    const reasons = read("reasons.json") as Record<string, { template: string; placeholders: string[] }>;
    expect(Object.keys(reasons).sort()).toEqual(Object.keys(REASONS).sort());
    for (const procedure of Object.values(read("steps.json").procedures) as Array<Array<{ refusals: string[] }>>) {
      for (const step of procedure) for (const code of step.refusals) expect(reasons[code]).toBeDefined();
    }
    // A sentence is built from what was measured and nothing else.
    for (const [code, { template, placeholders }] of Object.entries(reasons)) {
      expect(sentence(code as ReasonCode, Object.fromEntries(placeholders.map((key) => [key, `<${key}>`])))).toBe(template);
    }
  });

  test("the asset each measured machine takes", () => {
    for (const vector of read("vectors/assets.json")) expect(assetFor(vector.measured)).toEqual(vector.expect);
  });

  test("the limits proposed from a measurement never exceed it", () => {
    for (const vector of read("vectors/proposal.json")) {
      expect(propose(vector.measured)).toEqual(vector.expect);
      if (vector.expect) expect(fitsMeasurement(vector.expect, vector.measured)).toBeNull();
    }
  });

  test("a pairing code on the command line is refused before anything is read, run or sent, on every kind of machine", async () => {
    const cases = read("vectors/code-as-argument.json") as Array<{ name: string; command: string[]; token: boolean; exit: number; code: ReasonCode; steps: unknown[]; after: string[] }>;
    expect(cases.length).toBeGreaterThanOrEqual(8);
    expect(new Set(cases.map((entry) => entry.command[0]))).toEqual(new Set(["pair", "setup", "status"]));
    for (const entry of cases) {
      for (const machine of [new FakeLinuxHost("x64"), new FakeMacHost()]) {
        const h = createHarness();
        await selectRepo(h);
        const l = lifecycle(h, machine);
        if (machine instanceof FakeLinuxHost) machine.mayUseEngine = true;
        const code = await pairingToken(h);
        const argument = entry.command.includes("<pairing code>") ? code : "a-word";
        const requests: string[] = [];
        let reads = 0;
        const io = l.io();
        const fetch = io.fetch!;
        const exit = await main(entry.command.map((word) => word.replace("<pairing code>", code)), {
          ...io,
          fetch: async (url, init) => (requests.push(String(url)), fetch(url, init)),
          readCode: async () => (reads++, entry.token ? code : null),
        });
        const facts: Record<string, () => unknown> = {
          "nothing-printed-but-the-sentence": () => l.out.length === 0 && l.err.join("\n") === sentence(entry.code),
          "argument-not-repeated": () => !l.everything.join("\n").includes(argument),
          "requests:0": () => requests.length === 0,
          "commands-run:0": () => machine.calls.length === 0 && l.escalations.length === 0,
          "code-not-read": () => reads === 0,
          "not-paired": async () => (await loadState(l.userHome)) === null && (await loadState(l.serviceHome)) === null,
          "hosts:0": async () => (await h.json(h.operator("GET", "/api/state"))).hosts.length === 0,
          // The accepted way, with the same code, then pairs: the refusal did not spend it.
          "code-still-accepted": async () => (await main(["pair", "--code-stdin"], { ...l.io(), readCode: async () => code })) === 0,
        };
        expect({ [entry.name]: exit }).toEqual({ [entry.name]: entry.exit });
        expect(entry.steps).toEqual([]);
        for (const fact of entry.after) expect({ [`${entry.name}: ${fact}`]: await facts[fact]!() }).toEqual({ [`${entry.name}: ${fact}`]: true });
      }
    }
  });

  test("there are scenarios for each procedure", () => {
    expect(new Set(vectors.map((vector) => vector.procedure))).toEqual(new Set(["setup", "update", "remove"]));
    expect(vectors.length).toBeGreaterThanOrEqual(15);
  });
});

/**
 * The macOS-guest offering (specs/005-macos-jobs, T037): what a Mac reports of it, the facts of a check and of a
 * claim, and each reason it is declined — as cases any implementation of the worker and of the server is held to.
 */
describe("protocol/host-lifecycle: the macOS-guest offering", () => {
  interface MacosVector {
    name: string;
    given: string[];
    guest: boolean;
    facts: Facts;
    expect: { hold: { code: string; detail: string | null } | null; sentence?: string; fix?: string; verdict: { pass: boolean; reasons: Array<{ check: string; code: string }>; held: string | null } };
  }
  const cases = read("vectors/macos-offering.json") as MacosVector[];
  const contract = read("macos.json") as { offering: string; ceiling: number; keys: string[]; reportKeys: string[]; holds: Record<string, { sentence: string; fix: string }>; given: Record<string, string> };

  test("the offering, its ceiling, its keys and the sentence of every hold are the source's", () => {
    expect(contract.offering).toBe(MACOS_OFFERING);
    expect(contract.ceiling).toBe(GUEST_CEILING);
    expect(contract.keys).toEqual([...MACOS_KEYS]);
    expect(contract.reportKeys).toEqual([...MACOS_REPORT_KEYS]);
    expect(contract.holds).toEqual(MACOS_HOLDS);
  });

  test("every case is judged as it says: the hold from the measurements alone, and the verdict on the whole facts", () => {
    expect(cases.length).toBeGreaterThanOrEqual(30);
    expect(new Set(cases.map((entry) => entry.name)).size).toBe(cases.length);
    for (const entry of cases) {
      const hold = entry.facts.errors.length > 0 ? null : macosHold(entry.facts.measured, entry.guest);
      expect([entry.name, hold]).toEqual([entry.name, entry.expect.hold]);
      const verdict = evaluateMacos(entry.facts, { guest: entry.guest });
      expect<unknown>([entry.name, verdict.pass, verdict.reasons.map((reason) => ({ check: reason.check, code: reason.code })), holdOfVerdict(verdict)]).toEqual([entry.name, entry.expect.verdict.pass, entry.expect.verdict.reasons, entry.expect.verdict.held]);
      // A case passes only with no hold and no reason; a hold is always said with its sentence and what to do.
      expect([entry.name, entry.expect.verdict.pass]).toEqual([entry.name, entry.expect.hold === null && entry.expect.verdict.reasons.length === 0]);
      if (entry.expect.hold) expect([entry.name, entry.expect.sentence, entry.expect.fix]).toEqual([entry.name, contract.holds[entry.expect.hold.code]!.sentence, contract.holds[entry.expect.hold.code]!.fix]);
      // Only keys the contract knows are measured, and a report carries only a report's.
      for (const key of Object.keys(entry.facts.measured ?? {})) expect([entry.name, key, contract.keys.includes(key)]).toEqual([entry.name, key, true]);
      if (!entry.guest) for (const key of Object.keys(entry.facts.measured ?? {})) expect([entry.name, key, contract.reportKeys.includes(key)]).toEqual([entry.name, key, true]);
    }
  });

  test("there is a case for each decline: every hold there is, an accepted report and an accepted claim, a machine that is not one, and a check that could not be completed", () => {
    const declined = new Set(cases.map((entry) => entry.expect.hold?.code).filter((code) => code !== undefined));
    expect([...declined].sort()).toEqual(Object.keys(MACOS_HOLDS).sort());
    expect(cases.filter((entry) => entry.expect.verdict.pass).map((entry) => entry.name)).toEqual(["report.offered", "claim.accepted"]);
    const reasons = new Set(cases.flatMap((entry) => entry.expect.verdict.reasons.map((reason) => reason.code)));
    for (const code of ["offering_held", "check_incomplete", "host_not_apple_silicon", "worker_translated"]) expect([code, reasons.has(code)]).toEqual([code, true]);
    // Reached is said outright, whatever else the Mac says of itself.
    expect(cases.find((entry) => entry.name === "decline.host_reachable_from_guest.whatever-else-is-said")!.facts.measured!.hold).toBe("limit_zero");
  });

  test("the words the cases are given in are defined, and every word defined is used", () => {
    expect([...new Set(cases.flatMap((entry) => entry.given))].sort()).toEqual(Object.keys(contract.given).sort());
  });

  const GIB = 1024 ** 3;
  /** A Mac as a case gives it, and what the worker's own method then reports of the offering. */
  async function reported(given: Set<string>) {
    const mac = new FakeTartMac();
    mac.physicalBytes = (given.has("memory-low") ? 24 : 64) * GIB;
    const t = tartContext(mac);
    await fakeConfig(mac, t.home, { acknowledgedOwnUse: !given.has("not-acknowledged") });
    t.state.max = given.has("limit:0") ? 0 : 2;
    if (given.has("tart-gone")) mac.tartVersion = null;
    if (given.has("softnet-gone")) mac.softnetPresent = false;
    if (given.has("image-gone")) mac.vms.delete(IMAGE);
    if (given.has("image-changed")) mac.imageSeed = "changed-after-it-was-pinned";
    if (given.has("disk-low")) mac.freeBytes = 12 * GIB;
    if (given.has("mac-reached")) mac.blockedWordArrives = true;
    if (given.has("control-lost")) mac.controlArrives = false;
    if (given.has("dns-fails")) mac.dns = "failed";
    if (given.has("github-unreachable")) mac.github = "not_reached";
    const method = createTartMethod(t.context, t.options);
    if (given.has("tested")) await method.measure({ offering: MACOS_OFFERING, imageRef: "", purpose: "check" });
    const host = await t.context.platform.measureHost(mac, "arm64", []);
    const offered = await method.offerings({ host, engine: { contextName: null, endpoint: null, dockerHostEnv: null, osType: null, architecture: null, serverVersion: null } });
    return offered![0]!;
  }

  test.each(cases.filter((entry) => entry.given.length > 0).map((entry) => [entry.name, entry] as const))("the worker's own report on such a Mac is held as the case says: %s", async (_, entry) => {
    const offered = await reported(new Set(entry.given));
    expect(`${offered.os}/${offered.arch}/${offered.method}`).toBe(contract.offering);
    expect(offered.max).toBeLessThanOrEqual(contract.ceiling);
    // Only a report's keys, in the contract's order.
    const keys = Object.keys(offered.evidence);
    expect(keys).toEqual(contract.reportKeys.filter((key) => keys.includes(key)));
    expect([entry.name, macosHold(offered.evidence)?.code ?? null]).toEqual([entry.name, entry.expect.hold?.code ?? null]);
    // And where the case names what the Mac said of itself, the Mac said exactly that.
    if (entry.facts.measured!.hold) expect(offered.evidence.hold).toBe(entry.facts.measured!.hold);
    if (entry.facts.measured!.hold_detail) expect(offered.evidence.hold_detail).toBe(entry.facts.measured!.hold_detail);
  });
});

const UNIT = "etc/systemd/system/running-man-worker.service";
const UNIT_BY_HAND = "[Service]\nUser=runningman\nExecStart=/usr/local/bin/running-man-worker run\nRestart=always\n";

describe("the words the scenarios are written in", () => {
  const glossary = read("glossary.json") as { given: Record<string, string>; after: Record<string, string>; command: Record<string, string> };
  const counted = (word: string) => word.replace(/:\d+$/, ":<n>");

  test("every word a scenario uses is defined in glossary.json, and every word defined there is used", () => {
    const used = { given: new Set<string>(), after: new Set<string>(), command: new Set<string>() };
    for (const vector of vectors) {
      for (const word of vector.given) used.given.add(word);
      for (const word of vector.after) used.after.add(counted(word));
      for (const word of vector.command) for (const [placeholder] of word.matchAll(/<[^>]+>/g)) used.command.add(placeholder);
    }
    expect([...used.given].sort()).toEqual(Object.keys(glossary.given).sort());
    expect([...used.after].sort()).toEqual(Object.keys(glossary.after).sort());
    expect([...used.command].sort()).toEqual(Object.keys(glossary.command).sort());
  });
});

describe.each(vectors.map((vector) => [vector.name, vector] as const))("%s", (_, vector) => {
  test("the worker reports the vector's steps and leaves the machine as it says", async () => {
    const given = new Set(vector.given);
    const h = createHarness();
    await selectRepo(h);
    const machine = given.has("macos") ? new FakeMacHost() : new FakeLinuxHost(given.has("arm64") ? "arm64" : "x64");
    const l = lifecycle(h, machine);
    const linux = machine instanceof FakeLinuxHost ? machine : null;
    if (linux) {
      if (given.has("sudo-declines")) linux.sudo = "declines";
      else if (!given.has("sudo")) linux.sudo = "missing";
      if (given.has("account-of-that-name")) linux.accounts.set("running-man", { groups: new Set(["running-man"]), home: "/home/running-man" });
      if (given.has("managed-host")) {
        linux.uid = "0";
        expect(await l.run(["setup", "--code-stdin"], { code: await pairingToken(h) })).toBe(0);
      }
      if (given.has("paired-by-hand")) {
        linux.mayUseEngine = true;
        expect(await l.run(["pair", "--code-stdin"], { code: await pairingToken(h) })).toBe(0);
      }
      if (given.has("unit-by-hand")) {
        mkdirSync(join(l.root, "etc/systemd/system"), { recursive: true });
        writeFileSync(join(l.root, UNIT), UNIT_BY_HAND);
        linux.unit.active = true;
      }
      linux.uid = given.has("user:root") ? "0" : "1000";
    }
    if (given.has("runner-running")) machine.containers.set("c1", { id: "c1", name: "rm-rack-01-abc123", runnerId: "rnr_abc123", hostId: "host_a", exit: () => {} });
    machine.calls.length = 0;
    if (given.has("revoked-at-server")) {
      const [host] = (await h.json(h.operator("GET", "/api/state"))).hosts;
      await h.operator("POST", `/api/hosts/${host.id}/revoke`, { confirm: true });
    }
    const release = given.has("release:tampered") ? l.release(NEXT, { asset: "tampered\n" }) : given.has("release:next") ? l.release(NEXT) : "";
    const command = vector.command.map((word) => word.replace("<next>", NEXT).replace("<release>", release).replace("<sha256 of the next worker>", sha256(Buffer.from(programBytes(NEXT)))));
    if (given.has("floor:above-next")) l.settings.updateFloor = `${NEXT.split(".")[0]}.${Number(NEXT.split(".")[1]) + 1}.0`;
    if (given.has("switch-cut-short")) await writeUpdate(l.serviceHome, { id: "local_cut", from: VERSION, to: NEXT, state: "switched", switchedAt: l.machine.clocks.wall(), starts: 0 });
    l.escalations.length = 0;
    l.requests.length = 0;

    const exit = await l.run([...command, "--json"], {
      code: vector.token ? await pairingToken(h) : undefined,
      ...(given.has("user:service") ? { as: "service" as const } : given.has("managed-host") ? { program: l.installed() } : {}),
    });

    const { records } = parseRecords(l.out.join("\n"));
    expect(records.map(({ step, result, code }: StepRecord) => ({ id: STEPS[vector.procedure].find((entry) => entry.step === step)!.id, step, result, ...(code ? { code } : {}) }))).toEqual(vector.steps);
    expect(exit).toBe(vector.exit);
    expect(exitCodeOf(records)).toBe(vector.exit as 0 | 1 | 2);
    for (const record of records) expect(record.procedure).toBe(vector.procedure);

    const root = linux ? join(l.root, "opt/running-man") : join(l.userHome, "Library/Application Support/running-man");
    const hosts = (await h.json(h.operator("GET", "/api/state"))).hosts as unknown[];
    const link = (name: string) => (readlinkSync(join(root, name)) === `versions/${VERSION}` ? "this" : "next");
    const facts: Record<string, () => unknown> = {
      account: () => linux!.accounts.get("running-man")?.groups.has("docker"),
      program: () => existsSync(join(root, "current", "running-man-worker")),
      "paired-as-account": async () => (await loadState(l.serviceHome)) !== null,
      "unit-enabled": () => linux!.unit.enabled,
      "unit-active": () => linux!.unit.active,
      "login-service": () => existsSync(join(l.userHome, "Library/LaunchAgents/io.get2know.running-man.worker.plist")),
      "operator-home-untouched": () => !existsSync(join(l.userHome, ".config/running-man/worker.json")),
      "nothing-installed": () => !existsSync(root) && !existsSync(join(l.root, "etc/systemd/system/running-man-worker.service")) && (linux?.accounts.size ?? 0) === 0,
      "nothing-staged": () => !existsSync(join(root, "staging")) && !existsSync(join(root, "versions", NEXT)),
      "engine-group-kept": () => linux!.groups.has("docker"),
      "pairing-in-operator-home": () => existsSync(join(l.userHome, ".config/running-man/worker.json")),
      "unit-by-hand-kept": () => readFileSync(join(l.root, UNIT), "utf8") === UNIT_BY_HAND && linux!.unit.active && !machine.calls.some((call) => call.argv[0] === "systemctl"),
      "runner-kept": () => machine.containers.has("c1") && !machine.calls.some((call) => call.argv[0] === "docker" && ["rm", "stop", "kill"].includes(call.argv[1]!)),
      "restart-requested": () => restartRequested(l.serviceHome),
      "current:next": () => link("current") === "next",
      "current:this": () => link("current") === "this",
      "known-good:this": () => link("known-good") === "this",
      "record:never-switched": async () => {
        const record = await readUpdate(l.serviceHome);
        return record?.state === "rolled_back" && record.cause === "never_switched";
      },
    };
    for (const fact of vector.after) {
      const counted = /^(hosts|escalations|requests):(\d+)$/.exec(fact);
      if (counted) expect({ [counted[1]!]: counted[1] === "hosts" ? hosts.length : counted[1] === "requests" ? l.requests.length : l.escalations.length }).toEqual({ [counted[1]!]: Number(counted[2]) });
      else expect({ [fact]: await facts[fact]!() }).toEqual({ [fact]: true });
    }
  });
});
