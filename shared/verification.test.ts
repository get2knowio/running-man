import { describe, expect, test } from "bun:test";
import { CHECK_TITLES, checkTitle, evaluate, evaluateHost, evaluateEngine, evaluateNative, parseFacts, type Facts, type RefusalCode } from "./verification";
import { linuxFacts, nativeFacts } from "./verification.fixtures";
import { classify } from "./recovery";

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
  test("the image's user is kept as read, the empty one included; anything else is left out (#76)", () => {
    const withUser = (user: unknown) => parseFacts({ ...nativeFacts(), image: { ...nativeFacts().image, user } }).image;
    expect(withUser("runner").user).toBe("runner");
    expect(withUser("").user).toBe("");
    for (const bad of [0, null, undefined, ["root"], "a\nb", "u".repeat(101)]) expect("user" in withUser(bad)).toBe(false);
  });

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

describe("evaluateNative: the same definition for the architecture a host measured (008)", () => {
  test("for ARM64 on a Mac it is `evaluate`, check for check and word for word", () => {
    for (const [, change] of cases) {
      const facts = nativeFacts();
      change(facts);
      expect(evaluateNative("arm64", facts)).toEqual(evaluate(facts));
    }
    expect(evaluateNative("arm64", nativeFacts())).toEqual(evaluate(nativeFacts()));
    expect(evaluateNative("arm64", nativeFacts()).checks.map((c) => c.message)).toEqual(Object.values(CHECK_TITLES));
  });

  test.each(["arm64", "x64"] as const)("a Linux %s machine passes all seven checks for its own architecture", (arch) => {
    const verdict = evaluateNative(arch, linuxFacts(arch));
    expect(verdict.reasons).toEqual([]);
    expect(verdict.checks.map((c) => c.status)).toEqual(Array(7).fill("pass"));
    expect(verdict.checks[0]!.message).toBe(checkTitle("host", arch, true));
  });

  const levels: Array<[string, (f: Facts) => void, RefusalCode, string]> = [
    ["the machine", (f) => (f.host.unameM = "aarch64"), "host_arch_unsupported", "aarch64"],
    ["the worker process", (f) => (f.host.processArch = "arm64"), "worker_translated", "process.arch=arm64"],
    ["the engine", (f) => (f.engine.architecture = "aarch64"), "engine_not_native", "linux/aarch64"],
    ["the engine's operating system", (f) => (f.engine.osType = "windows"), "engine_not_native", "windows/x86_64"],
    [
      "the image's absence",
      (f) => Object.assign(f.image, { present: false, id: null, os: null, architecture: null, pullError: "no matching manifest for linux/amd64" }),
      "image_missing_native",
      "no matching manifest",
    ],
    ["the image", (f) => (f.image.architecture = "arm64"), "image_not_native", "linux/arm64"],
    ["the runner program", (f) => (f.runnerBinary.elfMachine = "b7 00"), "runner_binary_not_native", "b7 00"],
    ["the running container", (f) => (f.runnerBinary.containerUnameM = "aarch64"), "emulation_required", "aarch64"],
    ["a remote engine", (f) => (f.engine.endpoint = "tcp://10.0.0.9:2375"), "engine_remote", "tcp://10.0.0.9:2375"],
    ["an unmeasured machine", (f) => (f.host.unameM = null), "check_incomplete", "unknown"],
    ["an unmeasured process", (f) => (f.host.processArch = null), "check_incomplete", "unknown"],
    ["an unmeasured engine", (f) => (f.engine.architecture = null), "check_incomplete", "linux/unknown"],
    ["an uninspected image", (f) => (f.image.present = null), "check_incomplete", "not inspected"],
    ["a missing probe", (f) => (f.runnerBinary.elfMachine = null), "check_incomplete", "e_machine=unknown"],
  ];

  test.each(levels)("x64 is refused when %s disagrees", (_name, change, code, observed) => {
    const facts = linuxFacts("x64");
    change(facts);
    const verdict = evaluateNative("x64", facts);
    expect(verdict.pass).toBe(false);
    expect(verdict.reasons[0]).toMatchObject({ code });
    expect(verdict.reasons[0]!.observed).toContain(observed);
    if (code.endsWith("_native") || code === "host_arch_unsupported") expect(verdict.reasons[0]!.expected).toBeTruthy();
  });

  test("every cross-architecture combination is refused, whichever way round", () => {
    // What an ARM64 machine measured, checked as x64, and the reverse; a Mac checked as x64; a Linux x64 machine checked as a Mac would be.
    expect(evaluateNative("x64", linuxFacts("arm64")).reasons.map((r) => r.code)).toEqual([
      "host_arch_unsupported",
      "worker_translated",
      "engine_not_native",
      "image_not_native",
      "runner_binary_not_native",
      "emulation_required",
    ]);
    expect(evaluateNative("arm64", linuxFacts("x64")).reasons.map((r) => r.code)).toEqual([
      "host_arch_unsupported",
      "worker_translated",
      "engine_not_arm64",
      "image_not_arm64",
      "runner_binary_not_arm64",
      "emulation_required",
    ]);
    expect(evaluateNative("x64", nativeFacts()).reasons[0]).toMatchObject({ code: "host_arch_unsupported" });
    const intelMac = nativeFacts();
    Object.assign(intelMac.host, { hwOptionalArm64: null, unameM: "x86_64", procTranslated: null, processArch: "x64", chip: "Intel(R) Core(TM) i7" });
    expect(evaluateNative("x64", intelMac).reasons[0]).toMatchObject({ code: "host_arch_unsupported" });
    expect(evaluateNative("arm64", intelMac).reasons[0]).toMatchObject({ code: "host_not_apple_silicon" });
  });

  test("one emulated level among native ones is enough", () => {
    for (const arch of ["arm64", "x64"] as const) {
      const other = arch === "arm64" ? "x64" : "arm64";
      const facts = linuxFacts(arch);
      facts.image = linuxFacts(other).image;
      expect(evaluateNative(arch, facts).pass).toBe(false);
      const engine = linuxFacts(arch);
      engine.engine = linuxFacts(other).engine;
      expect(evaluateNative(arch, engine).pass).toBe(false);
    }
  });

  test("no input is a label or a name: misleading ones change nothing", () => {
    const facts = linuxFacts("x64", "example/linux-arm64-native:arm64");
    facts.engine.contextName = "arm64-builder";
    expect(evaluateNative("x64", facts).pass).toBe(true);
    const lying = linuxFacts("arm64", "example/amd64-only:x64");
    expect(evaluateNative("x64", lying).pass).toBe(false);
  });

  test("the new codes hold a pool the way their ARM64 counterparts do", () => {
    expect(classify("image_missing_native")).toBe(classify("image_missing_arm64"));
    expect(classify("image_not_native")).toBe(classify("image_not_arm64"));
    expect(classify("runner_binary_not_native")).toBe(classify("runner_binary_not_arm64"));
    expect(classify("engine_not_native")).toBe(classify("engine_not_arm64"));
    expect(classify("host_arch_unsupported")).toBe(classify("host_not_apple_silicon"));
  });

  test("the operating system a host measured survives parsing, and a worker that sent none is read as before", () => {
    expect(parseFacts(JSON.parse(JSON.stringify(linuxFacts("x64"))))).toEqual(linuxFacts("x64"));
    expect("os" in parseFacts(JSON.parse(JSON.stringify(nativeFacts()))).host).toBe(false);
  });

  test("the host and engine checks alone follow the architecture", () => {
    expect(evaluateHost(linuxFacts("x64").host, [], "x64")).toMatchObject({ pass: true });
    expect(evaluateHost(linuxFacts("x64").host, [], "arm64")).toMatchObject({ pass: false, code: "host_arch_unsupported" });
    expect(evaluateEngine(linuxFacts("x64").engine, [], "x64")).toMatchObject({ pass: true });
    expect(evaluateEngine(linuxFacts("x64").engine, [], "arm64")).toMatchObject({ pass: false, code: "engine_not_arm64" });
  });
});
