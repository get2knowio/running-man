import { describe, expect, test } from "bun:test";
import { evaluate, evaluateHost, evaluateEngine, parseFacts, type Facts, type RefusalCode } from "./verification";
import { nativeFacts } from "./verification.fixtures";

type Change = (facts: Facts) => void;

const cases: Array<[string, Change, RefusalCode, string]> = [
  [
    "Intel Mac",
    (f) => Object.assign(f.host, { hwOptionalArm64: null, unameM: "x86_64", procTranslated: null, processArch: "x64", chip: "Intel(R) Core(TM) i7" }),
    "host_not_apple_silicon",
    "x86_64",
  ],
  ["hw.optional.arm64 = 0", (f) => (f.host.hwOptionalArm64 = "0"), "host_not_apple_silicon", "hw.optional.arm64=0"],
  [
    "worker under Rosetta",
    (f) => Object.assign(f.host, { unameM: "x86_64", procTranslated: "1", processArch: "x64" }),
    "worker_translated",
    "proc_translated=1",
  ],
  ["x64 worker process", (f) => (f.host.processArch = "x64"), "worker_translated", "process.arch=x64"],
  ["tcp context", (f) => (f.engine.endpoint = "tcp://build.internal:2376"), "engine_remote", "tcp://build.internal:2376"],
  ["ssh DOCKER_HOST", (f) => (f.engine.dockerHostEnv = "ssh://user@build"), "engine_remote", "ssh://user@build"],
  ["amd64 engine", (f) => (f.engine.architecture = "x86_64"), "engine_not_arm64", "linux/x86_64"],
  ["non-linux engine", (f) => (f.engine.osType = "windows"), "engine_not_arm64", "windows/aarch64"],
  [
    "no arm64 image",
    (f) => Object.assign(f.image, { present: false, id: null, os: null, architecture: null, pullError: "no matching manifest for linux/arm64" }),
    "image_missing_arm64",
    "no matching manifest",
  ],
  ["amd64 image", (f) => (f.image.architecture = "amd64"), "image_not_arm64", "linux/amd64"],
  ["x86 runner program", (f) => (f.runnerBinary.elfMachine = "3e 00"), "runner_binary_not_arm64", "3e 00"],
  ["emulated container", (f) => (f.runnerBinary.containerUnameM = "x86_64"), "emulation_required", "x86_64"],
  ["engine command failed", (f) => (f.errors = [{ check: "engine_architecture", message: "docker info: cannot connect" }]), "check_incomplete", "cannot connect"],
  ["missing proc_translated", (f) => (f.host.procTranslated = null), "check_incomplete", "unknown"],
  ["missing endpoint", (f) => (f.engine.endpoint = null), "check_incomplete", "endpoint=unknown"],
  ["missing engine arch", (f) => (f.engine.architecture = null), "check_incomplete", "linux/unknown"],
  ["image never inspected", (f) => (f.image.present = null), "check_incomplete", "not inspected"],
  ["image without id", (f) => (f.image.id = null), "check_incomplete", "id=unknown"],
  ["probe output missing", (f) => (f.runnerBinary.elfMachine = null), "check_incomplete", "e_machine=unknown"],
];

describe("evaluate", () => {
  test("passes only when every measurement is native ARM64", () => {
    const verdict = evaluate(nativeFacts());
    expect(verdict.pass).toBe(true);
    expect(verdict.reasons).toEqual([]);
    expect(verdict.checks.map((c) => c.status)).toEqual(Array(7).fill("pass"));
  });

  test("accepts the arm64 spelling and a unix DOCKER_HOST", () => {
    const facts = nativeFacts();
    facts.engine.architecture = "arm64";
    facts.engine.dockerHostEnv = "unix:///var/run/docker.sock";
    expect(evaluate(facts).pass).toBe(true);
  });

  test.each(cases)("refuses: %s", (_name, change, code, observed) => {
    const facts = nativeFacts();
    change(facts);
    const verdict = evaluate(facts);
    expect(verdict.pass).toBe(false);
    expect(verdict.reasons[0]!.code).toBe(code);
    expect(verdict.reasons[0]!.observed).toContain(observed);
    expect(verdict.reasons[0]!.message.length).toBeGreaterThan(10);
  });

  test("an error on a check that would otherwise pass still refuses", () => {
    const facts = nativeFacts();
    facts.errors = [{ check: "image", message: "inspect failed" }];
    expect(evaluate(facts).pass).toBe(false);
  });

  test("labels, tags and names are never consulted", () => {
    const facts = nativeFacts();
    facts.image.ref = "example/linux-arm64-native:arm64";
    facts.image.repoDigests = ["example/arm64@sha256:aaaa"];
    facts.image.architecture = "amd64";
    facts.engine.contextName = "arm64-local";
    expect(evaluate(facts).reasons[0]!.code).toBe("image_not_arm64");

    const misleading = nativeFacts();
    misleading.image.ref = "amd64/ubuntu:24.04";
    expect(evaluate(misleading).pass).toBe(true);
  });

  test("does not report unmeasured probes once an earlier check has failed", () => {
    const facts = nativeFacts();
    facts.image.architecture = "amd64";
    Object.assign(facts.runnerBinary, { path: null, containerUnameM: null, elfMachine: null });
    const verdict = evaluate(facts);
    expect(verdict.reasons.map((r) => r.code)).toEqual(["image_not_arm64"]);
    expect(verdict.checks.slice(-2).map((c) => c.status)).toEqual(["skipped", "skipped"]);
  });
});

describe("parseFacts", () => {
  test.each([[undefined], [null], [1], ["facts"], [[]], [{}], [{ host: "arm64", errors: "none" }]])("fails closed on %p", (input) => {
    const verdict = evaluate(parseFacts(input));
    expect(verdict.pass).toBe(false);
    expect(verdict.reasons.every((r) => r.code === "check_incomplete")).toBe(true);
  });

  test("ignores a client-supplied verdict and non-string values", () => {
    const verdict = evaluate(parseFacts({ pass: true, host: { hwOptionalArm64: 1, unameM: true }, verdict: { pass: true } }));
    expect(verdict.pass).toBe(false);
  });

  test("round-trips real facts", () => {
    expect(parseFacts(JSON.parse(JSON.stringify(nativeFacts())))).toEqual(nativeFacts());
  });
});

describe("evaluateEngine", () => {
  const good = nativeFacts().engine;

  test("passes a local native ARM64 engine", () => {
    expect(evaluateEngine(good, [])).toMatchObject({ pass: true, code: null });
  });

  test("applies the same two rules as a full verification", () => {
    for (const engine of [
      { ...good, architecture: "amd64" },
      { ...good, endpoint: "tcp://10.0.0.1:2375" },
      { ...good, architecture: null },
    ]) {
      const verdict = evaluateEngine(engine, []);
      const full = evaluate({ ...nativeFacts(), engine });
      expect(verdict.pass).toBe(false);
      expect(full.reasons.map((r) => r.code)).toContain(verdict.code!);
    }
  });

  test("an engine that did not answer is not available", () => {
    expect(evaluateEngine({ ...good, architecture: null }, [{ check: "engine_architecture", message: "daemon not running" }])).toMatchObject({
      pass: false,
      code: "check_incomplete",
    });
  });
});

describe("evaluateHost", () => {
  const native = nativeFacts("image").host;

  test("passes a native Apple Silicon Mac", () => {
    expect(evaluateHost(native, [])).toMatchObject({ pass: true, code: null });
  });

  test.each([
    ["an Intel Mac", { ...native, hwOptionalArm64: null, unameM: "x86_64", processArch: "x64" }, "host_not_apple_silicon"],
    ["a translated worker", { ...native, procTranslated: "1", unameM: "x86_64", processArch: "x64" }, "worker_translated"],
    ["garbled facts", { ...native, hwOptionalArm64: null, unameM: null }, "check_incomplete"],
  ])("refuses %s", (_name, host, code) => {
    expect(evaluateHost(host, [])).toMatchObject({ pass: false, code });
  });
});
