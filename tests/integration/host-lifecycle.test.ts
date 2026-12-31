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
