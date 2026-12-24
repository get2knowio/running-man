import { describe, expect, test } from "bun:test";
import { decodePairingToken, encodePairingToken, isSecureServerUrl, PAIRING_TOKEN_PREFIX } from "./protocol";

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
