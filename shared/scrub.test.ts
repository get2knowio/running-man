import { describe, expect, test } from "bun:test";
import { holdsSecret, scrubText } from "./scrub";

describe("scrubText", () => {
  test.each([
    "ghs_abcdefghijklmnopqrstuvwxyz",
    "github_pat_11ABC_def",
    "rmpair1.eyJ1cmwiOiJ4In0",
    "rmh_" + "Ab1-_".repeat(8),
    "Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345",
    "-----BEGIN RSA PRIVATE KEY-----",
    "x".repeat(120),
  ])("masks %s", (secret) => {
    expect(scrubText(`before ${secret} after`)).toContain("[redacted]");
    expect(holdsSecret(secret)).toBe(true);
    // A second call must not be thrown off by the first.
    expect(holdsSecret(secret)).toBe(true);
  });

  test("masks every part of a token made of several", () => {
    expect(scrubText("got ghs_42_eyJhbGci.eyJpc3Mi-x.c2lnbmF0dXJl_1 now")).toBe("got [redacted] now");
  });

  test.each(["sha256:" + "a".repeat(64), "rm-mac-abc123", "rnr_abc", "-".repeat(150), "| --- | --- |", "bearer token"])(
    "leaves %s alone",
    (text) => {
      expect(scrubText(text)).toBe(text);
      expect(holdsSecret(text)).toBe(false);
    }
  );
});
