import { describe, expect, test } from "bun:test";
import { judge, holdTextOf } from "../src/core/offerings";
import {
  MACOS_KEYS_FIT,
  evaluateMacos,
  GUEST_CEILING,
  holdOfVerdict,
  isMacosHoldCode,
  judgeProbe,
  MACOS_NOTES,
  macosNoteText,
  PROBE_AGAIN_MS,
  PROBE_MAX_AGE_MS,
  type ProbeFindings,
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
import { ceilingOf, knownOffering, labelsOf, LINUX_ARM64, MACOS_GUEST_CEILING } from "./offerings";
import { parseOfferingReport } from "./protocol";
import { MAX_MEASURED_KEYS } from "./separation";
import type { Facts } from "./verification";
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
    expect(macosHold({ ...good(), hold: "limit_zero", "sep.host": "reached", "sep.observed": "arrived_blocked" })).toEqual({ code: "host_reachable_from_guest", detail: MACOS_NOTES.arrived_blocked });
    // One of the Mac's own addresses on its network reached is the Mac reached.
    expect(macosHold({ ...good(), "sep.own": "reached", "sep.observed": "arrived_blocked_own" })).toEqual({ code: "host_reachable_from_guest", detail: MACOS_NOTES.arrived_blocked_own });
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
    expect(holdTextOf(MACOS_OFFERING, "disk_low")).toEqual(MACOS_HOLDS.disk_low);
    expect(holdTextOf(LINUX_ARM64, "disk_low")).not.toEqual(MACOS_HOLDS.disk_low);
  });

  test("the detail of a hold is a fixed sentence or measured figures, never what a Mac wrote", () => {
    const reported = good();
    // A note's key is said as its sentence; the figures of a sum are said only where each is the number it should be.
    expect(macosHold({ ...reported, hold: "image_changed", hold_detail: "image_fingerprint_differs" })).toEqual({ code: "image_changed", detail: MACOS_NOTES.image_fingerprint_differs });
    expect(macosHold({ ...reported, hold: "disk_low", disk_free_gb: "3", disk_needed_gb: "40" })).toEqual({ code: "disk_low", detail: "3 GB free on the Mac, 40 GB needed for the guests allowed" });
    expect(macosHold({ ...reported, hold: "memory_insufficient", memory: "16 + 0 + 24 + 4 = 44 of 36 GB" })).toEqual({ code: "memory_insufficient", detail: "16 + 0 + 24 + 4 = 44 of 36 GB" });
    // Anything else a Mac puts there is not repeated: not a tool's words, not a path, not markup.
    for (const written of ["tart: /Users/pat/.tart/vms/x: permission denied", "<img src=x onerror=alert(1)>", "toString", "__proto__", "3 GB free"]) {
      expect(macosHold({ ...reported, hold: "disk_low", hold_detail: written, disk_free_gb: written, memory: written }), written).toEqual({ code: "disk_low", detail: null });
      expect(macosHold({ ...reported, "sep.host": "reached", "sep.observed": written }), written).toEqual({ code: "host_reachable_from_guest", detail: null });
      expect(macosHold({ ...reported, "sep.host": "not_measured", "sep.observed": written })!.detail, written).toBe("sep.control = reached; sep.host = not_measured");
      expect(macosNoteText(written)).toBeNull();
      expect(JSON.stringify(macosLines({ ...reported, tart: written, memory: written, disk_free_gb: written, guests_running: written, probed_at: written })), written).not.toContain(written);
    }
    expect(macosHold({ ...reported, dns: "/Users/pat" })).toEqual({ code: "guest_dns_unavailable", detail: "dns = something else" });
    expect(macosHold({ ...reported, "guest.product": "<b>/Users/pat</b>" }, true)!.detail).toBe("product=something else kernel=Darwin version=15.5");
    // An error of the measurement is said by its note, or not at all.
    const errored = (message: string) => judge(MACOS_OFFERING, facts(reported, (f) => f.errors.push({ check: "offering", message }))).reasons[0]!;
    expect(errored("listing_unreadable").observed).toBe(MACOS_NOTES.listing_unreadable);
    expect(JSON.stringify(errored("ENOENT: /Users/pat/Library/x"))).not.toContain("/Users/pat");
    for (const sentence of Object.values(MACOS_NOTES)) expect(sentence).not.toMatch(/\/Users\/|\$\{/);
  });
});

describe("the probe by data (FR-028)", () => {
  /** Every part as it must be for "not reached". */
  const proved: ProbeFindings = { before: true, blocked: false, after: true, sent: true, listener: true, ownBlocked: false, ownControl: true };

  test("'not reached' is said of exactly one outcome: sent, a listener that could receive, both controls arrived, and no word under the block", () => {
    expect(judgeProbe(proved)).toEqual({ host: "not_reached", own: "not_reached", v6: "not_measured", udp53: "not_measured", control: "reached", observed: "proved" });
    const tri = [true, false, null] as const;
    const all: ProbeFindings[] = tri.flatMap((before) => tri.flatMap((blocked) => tri.flatMap((after) => [true, false].flatMap((sent) => [true, false].map((listener) => ({ ...proved, before, blocked, after, sent, listener }))))));
    expect(all).toHaveLength(108);
    expect(all.filter((f) => judgeProbe(f).host === "not_reached")).toEqual([proved]);
    // A word that arrived under the block is said whatever else happened.
    for (const f of all) if (f.blocked === true) expect(judgeProbe(f).host).toBe("reached");
    for (const f of all) expect(Object.hasOwn(MACOS_NOTES, judgeProbe(f).observed)).toBe(true);
  });

  test.each([
    [{ before: false }, "control_before_missing"],
    [{ after: false }, "control_after_missing"],
    [{ before: null }, "listener_not_able"],
    [{ blocked: null }, "listener_not_able"],
    [{ after: null }, "listener_not_able"],
    [{ sent: false }, "not_sent"],
    [{ listener: false }, "listener_deaf"],
  ] as const)("%j is 'not measured' (%s), which holds", (change, observed) => {
    const judged = judgeProbe({ ...proved, ...change });
    expect([judged.host, judged.observed]).toEqual(["not_measured", observed]);
    expect(macosHold({ "sep.how": "by_data", "sep.control": judged.control, "sep.host": judged.host, "sep.observed": judged.observed, dns: "resolved", github: "reached" })).toEqual({ code: "host_block_not_measured", detail: MACOS_NOTES[observed] });
  });

  test("the Mac's own addresses on its network: 'not reached' only with their own controls; 'not measured' without; reached holds", () => {
    expect(judgeProbe({ ...proved, ownControl: false })).toMatchObject({ host: "not_reached", own: "not_measured" });
    expect(judgeProbe({ ...proved, ownBlocked: null, ownControl: false })).toMatchObject({ host: "not_reached", own: "not_measured" });
    expect(judgeProbe({ ...proved, ownBlocked: null })).toMatchObject({ own: "not_measured" });
    // Each way is said of itself: the gateway address was not reached; one of the Mac's own addresses was, which holds.
    const reached = judgeProbe({ ...proved, ownBlocked: true });
    expect(reached).toEqual({ host: "not_reached", own: "reached", v6: "not_measured", udp53: "not_measured", control: "reached", observed: "arrived_blocked_own" });
    expect(macosHold({ "sep.how": "by_data", "sep.control": "reached", "sep.host": "not_reached", "sep.own": "reached", "sep.observed": reached.observed, dns: "resolved", github: "reached" })).toEqual({ code: "host_reachable_from_guest", detail: MACOS_NOTES.arrived_blocked_own });
    expect(judgeProbe({ ...proved, ownBlocked: true, ownControl: false, before: false })).toMatchObject({ host: "not_measured", own: "reached", observed: "arrived_blocked_own" });
    // An address that was not tried is not one that was not reached.
    expect(judgeProbe({ ...proved, ownSkipped: 3 })).toMatchObject({ host: "not_reached", own: "not_measured" });
  });

  const six = { before: true, blocked: false, after: true, sent: true } as const;
  const udp = { before: "answered", blocked: "silent", after: "answered" } as const;

  test("IPv6 and UDP port 53 each have their own control: reached / not reached / not measured, each of itself (S5)", () => {
    expect(judgeProbe({ ...proved, v6: six, udp53: udp })).toMatchObject({ host: "not_reached", v6: "not_reached", udp53: "not_reached", observed: "proved" });
    for (const change of [{ before: false }, { after: false }, { before: null }, { after: null }, { blocked: null }, { sent: false }] as const) {
      expect(judgeProbe({ ...proved, v6: { ...six, ...change }, udp53: udp }), JSON.stringify(change)).toMatchObject({ host: "not_reached", v6: "not_measured", udp53: "not_reached" });
    }
    for (const change of [{ before: "silent" }, { after: "silent" }, { before: "unknown" }, { blocked: "unknown" }, { blocked: undefined }, { after: undefined }] as const) {
      expect(judgeProbe({ ...proved, v6: six, udp53: { ...udp, ...change } }), JSON.stringify(change)).toMatchObject({ host: "not_reached", v6: "not_reached", udp53: "not_measured" });
    }
    // The gateway's own "not measured" takes the others with it: they were tried in the same starts.
    expect(judgeProbe({ ...proved, listener: false, v6: six, udp53: udp })).toMatchObject({ host: "not_measured", v6: "not_measured" });
    expect(judgeProbe({ ...proved, sent: false, v6: six, udp53: udp })).toMatchObject({ host: "not_measured", v6: "not_measured", udp53: "not_measured" });
  });

  test.each([
    [{ v6: { ...six, blocked: true } }, "sep.v6", "arrived_blocked_v6"],
    [{ v6: { before: false, blocked: true, after: null, sent: false } }, "sep.v6", "arrived_blocked_v6"],
    [{ udp53: { ...udp, blocked: "answered" } }, "sep.udp53", "answered_blocked_udp53"],
    [{ udp53: { before: "silent", blocked: "answered", after: undefined } }, "sep.udp53", "answered_blocked_udp53"],
  ] as const)("reached on any way holds the kind, whatever else is true: %j", (change, key, observed) => {
    const judged = judgeProbe({ ...proved, ...change });
    expect(judged.observed).toBe(observed);
    const measured = { "sep.how": "by_data", "sep.control": judged.control, "sep.host": judged.host, "sep.own": judged.own, "sep.v6": judged.v6, "sep.udp53": judged.udp53, "sep.observed": judged.observed, dns: "resolved", github: "reached" };
    expect(measured[key]).toBe("reached");
    expect(macosHold(measured)).toEqual({ code: "host_reachable_from_guest", detail: MACOS_NOTES[observed] });
  });

  test("a test whose guest had no working network under the block proved nothing, and says what to put right (S2)", () => {
    const base = { "sep.how": "by_data", "sep.control": "reached", "sep.host": "not_measured", "sep.observed": "not_live" };
    expect(macosHold({ ...base, dns: "failed", github: "not_reached" })).toEqual({ code: "guest_dns_unavailable", detail: "dns = failed" });
    expect(macosHold({ ...base, dns: "resolved", github: "not_reached" })).toEqual({ code: "github_unreachable", detail: "github = not_reached" });
    expect(macosHold({ ...base, dns: "resolved", github: "reached" })).toEqual({ code: "host_block_not_measured", detail: MACOS_NOTES.not_live });
  });

  test("a report has room for every key of this kind, and not one more is cut in silence (N8)", () => {
    expect(MACOS_KEYS.length).toBeLessThanOrEqual(MAX_MEASURED_KEYS);
    expect(new Set(MACOS_KEYS).size).toBe(MACOS_KEYS.length);
    expect(MACOS_KEYS_FIT).toBe(true);
    for (const key of ["sep.host", "sep.own", "sep.v6", "sep.udp53", "sep.control", "sep.observed", "hold", "hold_detail"] as const) expect(MACOS_KEYS).toContain(key);
  });

  test("one number for the most guests of a Mac, for the worker and for the server (N7)", () => {
    expect(GUEST_CEILING).toBe(MACOS_GUEST_CEILING);
    expect(ceilingOf(MACOS_OFFERING)).toBe(2);
    expect(ceilingOf("linux/arm64/docker-container")).toBeNull();
    expect(parseOfferingReport({ os: "macos", arch: "arm64", method: "tart-vm", max: 5 })).toMatchObject({ max: 2 });
    expect(parseOfferingReport({ os: "macos", arch: "arm64", method: "tart-vm", max: 1 })).toMatchObject({ max: 1 });
    expect(parseOfferingReport({ os: "linux", arch: "arm64", method: "docker-container", max: 5 })).toMatchObject({ max: 5 });
  });

  test("the age a test may have is more than the period it is made again at", () => {
    expect(PROBE_AGAIN_MS).toBe(30 * 60_000);
    expect(PROBE_MAX_AGE_MS).toBe(60 * 60_000);
  });
});

describe("what is said", () => {
  test("the offering: macOS, ARM64 and the kind, as GitHub's own macOS runners are found", () => {
    expect(knownOffering(MACOS_OFFERING)).toMatchObject({ os: "macos", arch: "arm64", method: "tart-vm", platform: null, kind: "guest" });
    expect(labelsOf(MACOS_OFFERING, "mini")).toEqual(["self-hosted", "macOS", "ARM64", "tart-vm", "mini"]);
    expect(GUEST_CEILING).toBe(2);
  });

  test("what a poll carries fits the protocol, and what a check carries fits what the server keeps", () => {
    expect(MACOS_REPORT_KEYS.length).toBeLessThanOrEqual(MAX_MEASURED_KEYS);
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
    // As Softnet's own README puts it; and whose it is to set up.
    expect(SOFTNET_NOTE.join(" ")).toContain("SUID bit set on its program or a passwordless sudo rule");
    expect(SOFTNET_NOTE.join(" ")).toContain("it is yours to set up and to judge");
    expect(SOFTNET_NOTE.join(" ")).not.toMatch(/chmod|chown|visudo|sudoers|NOPASSWD|disable|turn off/i);
    expect(SOFTNET_NOTE.join(" ")).toContain("never uses sudo on the Mac");
  });

  test("the card's lines come from the measurements, and say 'not measured' where nothing was", () => {
    expect(macosLines({ ...good(), image_memory_mb: "8192", guests_running: "1", disk_free_gb: "120", memory: "16 + 8 + 8 + 4 = 36 of 36 GB", "guest.runner_version": "2.330.0" })).toEqual([
      "Tart 2.43.0",
      "Image running-man-macos · 8 GB of memory for each guest",
      "Last guest measured: macOS 15.5 · runner 2.330.0",
      "Virtual machines running on the Mac: 1 of 2 at most",
      "Memory (engine + guests + one more + reserve): 16 + 8 + 8 + 4 = 36 of 36 GB",
      "Free disk on the Mac, where Tart keeps guests: 120 GB",
      "TCP to the Mac at the guest's gateway address: not reached (one connection over IPv4 from a test guest, another clone of the image; the control arrived before and after)",
      "TCP to the Mac's own addresses on its networks: not measured (Softnet gives a guest no way to a private address even without the block, so there is no control to compare with, and silence proves nothing)",
      "IPv6 to the Mac at the guest's gateway: not measured (no control arrived over IPv6)",
      "UDP port 53 at the guest's gateway address: not measured (not answered in the control either)",
      "Not tested: other ports and protocols, the Mac by a public or VPN address, one guest from another",
    ]);
    expect(macosLines({ ...good(), "sep.own": "not_reached", "sep.v6": "not_reached", "sep.udp53": "not_reached", disk_free_gb: "120", disk_needed_gb: "40", probed_at: "1800000000000" }).slice(-7)).toEqual([
      "Free disk on the Mac, where Tart keeps guests: 120 GB · 40 GB needed for the guests allowed",
      "TCP to the Mac at the guest's gateway address: not reached (one connection over IPv4 from a test guest, another clone of the image; the control arrived before and after)",
      "TCP to the Mac's own addresses on its networks: not reached",
      "IPv6 to the Mac at the guest's gateway: not reached",
      "UDP port 53 at the guest's gateway address: not answered with the block, answered without",
      "Not tested: other ports and protocols, the Mac by a public or VPN address, one guest from another",
      "Tested at 2027-01-15 08:00 UTC; tested again every 30 minutes while no guest holds a runner, and no guest is started on a test older than 60 minutes",
    ]);
    // Addresses that were left out are counted, never left out in silence.
    expect(macosLines({ ...good(), "sep.own": "not_measured:3" })).toContain("TCP to the Mac's own addresses on its networks: not measured (3 of its addresses were not tried: one test tries 8)");
    expect(macosLines({ ...good(), "sep.udp53": "reached" })).toContain("UDP port 53 at the guest's gateway address: answered");
    // The card never says more than was tried: not "the Mac", not "proved".
    expect(macosLines({ ...good(), "sep.own": "not_reached", "sep.v6": "not_reached", "sep.udp53": "not_reached" }).join("\n")).not.toMatch(/proved|The Mac from a guest|cannot reach/i);
    expect(macosLines({})).toEqual(["TCP to the Mac at the guest's gateway address: not measured"]);
    expect(macosLines({ "sep.how": "by_data", "sep.host": "not_reached", "sep.control": "not_reached", "sep.own": "not_reached", "sep.v6": "not_reached", "sep.udp53": "not_reached" }).slice(0, 4)).toEqual([
      "TCP to the Mac at the guest's gateway address: not measured",
      "TCP to the Mac's own addresses on its networks: not measured (Softnet gives a guest no way to a private address even without the block, so there is no control to compare with, and silence proves nothing)",
      "IPv6 to the Mac at the guest's gateway: not measured (no control arrived over IPv6)",
      "UDP port 53 at the guest's gateway address: not measured (not answered in the control either)",
    ]);
    expect(macosLines({ "sep.host": "reached" })).toEqual(["TCP to the Mac at the guest's gateway address: reached"]);
  });
});
