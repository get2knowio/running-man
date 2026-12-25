import { describe, expect, test } from "bun:test";
import { decodePairingToken, encodePairingToken, isSecureServerUrl, PAIRING_TOKEN_PREFIX, parsePollRequest } from "./protocol";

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
