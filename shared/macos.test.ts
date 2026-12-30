import { describe, expect, test } from "bun:test";
import { judge, offeringHold, holdText } from "../src/core/offerings";
import {
  evaluateMacos,
  GUEST_CEILING,
  holdOfVerdict,
  isMacosHoldCode,
  judgeProbe,
  macosHold,
  macosHoldText,
  macosLines,
  MACHO_ARM64_MAGIC,
  MACOS_HOLDS,
  MACOS_KEYS,
  MACOS_OFFERING,
  MACOS_REPORT_KEYS,
  PERMITTED_USE,
  SOFTNET_NOTE,
} from "./macos";
import { knownOffering, labelsOf, LINUX_ARM64 } from "./offerings";
import { MAX_MEASURED_KEYS, type Facts } from "./verification";
import { nativeFacts } from "./verification.fixtures";

const HOST_HW = "6".repeat(64);
const GUEST_HW = "5".repeat(64);

/** What a Mac sends when every gate was measured true, and the guest is what it must be. */
const good = (): Record<string, string> => ({
  "sep.how": "by_data",
  "sep.control": "reached",
  "sep.host": "not_reached",
  dns: "resolved",
  github: "reached",
  tart: "2.43.0",
  softnet: "found",
  image: "running-man-macos",
  "guest.name": "running-man-rnr_abc",
  "guest.product": "macOS",
  "guest.version": "15.5",
  "guest.uname_s": "Darwin",
  "guest.uname_m": "arm64",
  "guest.arm64": "1",
  "guest.translated": "0",
  "guest.vmm": "1",
  "guest.hw": GUEST_HW,
  "host.hw": HOST_HW,
  "guest.shares": "0",
  "guest.runner_magic": MACHO_ARM64_MAGIC,
});

function facts(measured: Record<string, string> | undefined, change: (facts: Facts) => void = () => {}): Facts {
  const base = nativeFacts("ghcr.io/actions/actions-runner:latest");
  const out: Facts = {
    ...base,
    // A Mac's own facts; no engine and no container image are part of this verdict.
    engine: { contextName: null, endpoint: null, dockerHostEnv: null, osType: null, architecture: null, serverVersion: null },
    image: { ref: base.image.ref, present: true, id: `sha256:${"a".repeat(64)}`, repoDigests: [], os: "darwin", architecture: null, pullError: null },
    runnerBinary: { path: null, containerUnameM: null, elfMachine: null },
    ...(measured ? { measured } : {}),
  };
  change(out);
  return out;
}

describe("the verdict on a macOS guest (005 FR-010 to FR-012): from measurements, never from a name", () => {
  test("every gate measured true passes, with no engine and no container image in it", () => {
    const verdict = judge(MACOS_OFFERING, facts(good()));
    expect(verdict.pass).toBe(true);
    expect(verdict.checks.map((check) => [check.check, check.status])).toEqual([["host", "pass"], ["worker", "pass"], ["offering", "pass"]]);
    // The same facts judged as a container would fail: the branch is the offering's, not the facts'.
    expect(judge(LINUX_ARM64, facts(good())).pass).toBe(false);
  });

  test.each([
    ["host_block_not_measured", (m: Record<string, string>) => delete m["sep.host"]],
    ["host_block_not_measured", (m: Record<string, string>) => (m["sep.control"] = "not_reached")],
    ["host_block_not_measured", (m: Record<string, string>) => (m["sep.how"] = "by_flag")],
    ["host_block_not_measured", (m: Record<string, string>) => (m["sep.host"] = "not_measured")],
    ["host_reachable_from_guest", (m: Record<string, string>) => (m["sep.host"] = "reached")],
    ["guest_dns_unavailable", (m: Record<string, string>) => (m.dns = "failed")],
    ["github_unreachable", (m: Record<string, string>) => (m.github = "not_reached")],
    ["licence_not_acknowledged", (m: Record<string, string>) => (m.hold = "licence_not_acknowledged")],
    ["tart_missing", (m: Record<string, string>) => (m.hold = "tart_missing")],
    ["softnet_missing", (m: Record<string, string>) => (m.hold = "softnet_missing")],
    ["image_missing", (m: Record<string, string>) => (m.hold = "image_missing")],
    ["image_changed", (m: Record<string, string>) => (m.hold = "image_changed")],
    ["guest_start_failed", (m: Record<string, string>) => (m.hold = "guest_start_failed")],
    ["guest_not_measured", (m: Record<string, string>) => delete m["guest.name"]],
    ["guest_not_macos", (m: Record<string, string>) => (m["guest.product"] = "Ubuntu")],
    ["guest_not_macos", (m: Record<string, string>) => (m["guest.uname_s"] = "Linux")],
    ["guest_not_macos", (m: Record<string, string>) => delete m["guest.version"]],
    ["guest_not_arm64", (m: Record<string, string>) => (m["guest.uname_m"] = "x86_64")],
    ["guest_not_arm64", (m: Record<string, string>) => (m["guest.arm64"] = "0")],
    ["guest_translated", (m: Record<string, string>) => (m["guest.translated"] = "1")],
    ["guest_translated", (m: Record<string, string>) => delete m["guest.translated"]],
    ["guest_not_vm", (m: Record<string, string>) => (m["guest.vmm"] = "0")],
    ["guest_is_host", (m: Record<string, string>) => (m["guest.hw"] = HOST_HW)],
    ["guest_is_host", (m: Record<string, string>) => delete m["host.hw"]],
    // The hash of nothing: the identity could not be read in the guest.
    ["guest_is_host", (m: Record<string, string>) => (m["guest.hw"] = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")],
    ["guest_host_share", (m: Record<string, string>) => (m["guest.shares"] = "2")],
    ["runner_binary_missing", (m: Record<string, string>) => (m["guest.runner_magic"] = "")],
    // A universal program, and an x86-64 one: either would register as another architecture.
    ["runner_binary_not_arm64", (m: Record<string, string>) => (m["guest.runner_magic"] = "cafebabe00000002")],
    ["runner_binary_not_arm64", (m: Record<string, string>) => (m["guest.runner_magic"] = "cffaedfe07000001")],
  ])("refused as %s", (code, change) => {
    const measured = good();
    change(measured);
    const verdict = judge(MACOS_OFFERING, facts(measured));
    expect(verdict.pass).toBe(false);
    expect(verdict.reasons).toHaveLength(1);
    expect(verdict.reasons[0]).toMatchObject({ code: "offering_held", check: "offering" });
    expect(holdOfVerdict(verdict)).toBe(code);
    // In words, with something to do.
    expect(verdict.reasons[0]!.message).toBe(`${macosHoldText(code).sentence} ${macosHoldText(code).fix}`);
    expect(isMacosHoldCode(code)).toBe(true);
  });

  test("a guest that reaches the Mac is said outright, whatever else is held", () => {
    expect(macosHold({ ...good(), hold: "limit_zero", "sep.host": "reached", "sep.observed": "it arrived" })).toEqual({ code: "host_reachable_from_guest", detail: "it arrived" });
  });

  test("no measurements at all, a machine that is not Apple Silicon, a translated worker, an error: each fails", () => {
    expect(holdOfVerdict(judge(MACOS_OFFERING, facts(undefined)))).toBe("host_block_not_measured");
    expect(holdOfVerdict(judge(MACOS_OFFERING, facts({})))).toBe("host_block_not_measured");
    expect(judge(MACOS_OFFERING, facts(good(), (f) => (f.host = { ...f.host, hwOptionalArm64: "0", unameM: "x86_64" }))).reasons[0]!.check).toBe("host");
    expect(judge(MACOS_OFFERING, facts(good(), (f) => (f.host = { ...f.host, procTranslated: "1" }))).pass).toBe(false);
    const errored = judge(MACOS_OFFERING, facts(good(), (f) => f.errors.push({ check: "offering", message: "tart list did not answer" })));
    expect(errored.reasons).toEqual([expect.objectContaining({ code: "check_incomplete", check: "offering" })]);
  });

  test("at every report the Mac's side is read without a guest; a check and a claim require the guest too", () => {
    const reported = good();
    for (const key of Object.keys(reported)) if (key.startsWith("guest.") || key === "host.hw") delete reported[key];
    expect(macosHold(reported)).toBeNull();
    expect(macosHold(reported, true)).toMatchObject({ code: "guest_not_measured" });
    expect(evaluateMacos(facts(reported), { guest: false }).pass).toBe(true);
    expect(evaluateMacos(facts(reported)).pass).toBe(false);
    // The server's own reading of a stored report.
    expect(offeringHold({ key: MACOS_OFFERING, reported: { measured: reported } as never })).toBeNull();
    expect(offeringHold({ key: MACOS_OFFERING, reported: { measured: { ...reported, hold: "disk_low", hold_detail: "3 GB free" } } as never })).toEqual({ code: "disk_low", detail: "3 GB free" });
    expect(offeringHold({ key: LINUX_ARM64, reported: { measured: { hold: "disk_low" } } as never })).toBeNull();
    expect(holdText(MACOS_OFFERING, "disk_low")).toEqual(MACOS_HOLDS.disk_low);
  });
});

describe("the probe by data (FR-028)", () => {
  test.each([
    [{ blocked: false, control: true }, "not_reached", "reached"],
    [{ blocked: true, control: null }, "reached", "not_reached"],
    [{ blocked: true, control: true }, "reached", "reached"],
    [{ blocked: false, control: false }, "not_measured", "not_reached"],
    [{ blocked: false, control: null }, "not_measured", "not_reached"],
    [{ blocked: null, control: null }, "not_measured", "not_reached"],
  ] as const)("%j reads %s (control %s)", (findings, host, control) => {
    const judged = judgeProbe(findings);
    expect([judged.host, judged.control]).toEqual([host, control]);
    expect(judged.observed.length).toBeGreaterThan(20);
  });

  test("only a control that arrived makes 'not reached' of a word that did not", () => {
    const outcomes = [true, false, null].flatMap((blocked) => [true, false, null].map((control) => ({ blocked, control, host: judgeProbe({ blocked, control }).host })));
    expect(outcomes.filter((outcome) => outcome.host === "not_reached")).toEqual([{ blocked: false, control: true, host: "not_reached" }]);
  });
});

describe("what is said", () => {
  test("the offering: macOS, ARM64 and the kind, as GitHub's own macOS runners are found", () => {
    expect(knownOffering(MACOS_OFFERING)).toMatchObject({ os: "macos", arch: "arm64", method: "tart-vm", platform: "darwin/arm64" });
    expect(labelsOf(MACOS_OFFERING, "mini")).toEqual(["self-hosted", "macOS", "ARM64", "tart-vm", "mini"]);
    expect(GUEST_CEILING).toBe(2);
  });

  test("what a poll carries fits the protocol, and what a check carries fits what the server keeps", () => {
    expect(MACOS_REPORT_KEYS.length).toBeLessThanOrEqual(20);
    expect(MACOS_KEYS.length).toBeLessThanOrEqual(MAX_MEASURED_KEYS);
    expect(new Set(MACOS_KEYS).size).toBe(MACOS_KEYS.length);
    for (const key of ["hold", "sep.host", "sep.control", "dns", "github"] as const) expect(MACOS_REPORT_KEYS).toContain(key);
    for (const key of MACOS_KEYS) expect(key.length).toBeLessThanOrEqual(60);
  });

  test("every hold has a sentence and something to do, and what the owner must type is written out; an unknown one is still answered", () => {
    for (const [code, text] of Object.entries(MACOS_HOLDS)) {
      expect(text.sentence.endsWith("."), code).toBe(true);
      expect(text.fix.length, code).toBeGreaterThan(20);
    }
    // What the owner types on the Mac to clear the holds they clear themselves.
    expect(MACOS_HOLDS.licence_not_acknowledged.fix).toContain("`running-man-worker macos enable --acknowledge-own-use`");
    expect(MACOS_HOLDS.limit_zero.fix).toContain("`running-man-worker limit --offering macos/arm64/tart-vm 1`");
    for (const code of ["tart_missing", "softnet_missing", "image_missing", "image_changed", "guest_dns_unavailable"] as const) expect(MACOS_HOLDS[code].fix, code).toContain("`running-man-worker macos enable`");
    for (const code of ["host_block_not_measured", "host_reachable_from_guest", "github_unreachable"] as const) expect(MACOS_HOLDS[code].fix, code).toContain("`running-man-worker macos status --probe`");
    expect(macosHoldText("something_a_later_worker_says")).toEqual({ sentence: "The Mac holds this kind of runner (something_a_later_worker_says).", fix: "On the Mac: `running-man-worker macos status` says why." });
  });

  test("the permitted use and what Softnet's set-up implies are said in full, and promise nothing", () => {
    expect(PERMITTED_USE[0]).toBe("macOS guests on this Mac are for your OWN development and testing only.");
    expect(PERMITTED_USE.join(" ")).toContain("does not interpret it");
    expect(SOFTNET_NOTE.join(" ")).toContain("setuid");
    expect(SOFTNET_NOTE.join(" ")).toContain("never uses sudo on the Mac");
  });

  test("the card's lines come from the measurements, and say 'not measured' where nothing was", () => {
    expect(macosLines({ ...good(), image_memory_mb: "8192", guests_running: "1", disk_free_gb: "120", memory: "16 + 8 + 8 + 4 = 36 of 36 GB", "guest.runner_version": "2.330.0" })).toEqual([
      "Tart 2.43.0 · Softnet found",
      "Image running-man-macos · 8 GB of memory for each guest",
      "Last guest measured: macOS 15.5 · runner 2.330.0",
      "Virtual machines running on the Mac: 1 of 2 at most",
      "Memory (engine + guests + one more + reserve): 16 + 8 + 8 + 4 = 36 of 36 GB",
      "Free disk: 120 GB",
      "The Mac from a guest: not reached, proved by data (the control arrived)",
    ]);
    expect(macosLines({})).toEqual(["The Mac from a guest: not measured"]);
    expect(macosLines({ "sep.how": "by_data", "sep.host": "not_reached", "sep.control": "not_reached" })).toEqual(["The Mac from a guest: not measured"]);
    expect(macosLines({ "sep.host": "reached" })).toEqual(["The Mac from a guest: reached"]);
  });
});
