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

/**
 * The credentials of the scale set calls (011). The port never puts one in a log line, an error or
 * a report in the first place; this is the second line of defence, and it says what that line
 * cannot see.
 */
describe("scale set credentials", () => {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  /** As GitHub's admin and queue tokens are: a signed token of three parts, with a long payload. */
  const jwt = `${part({ alg: "RS256", typ: "JWT" })}.${part({ exp: 1_800_000_000, scp: "Actions.Runner Actions.GenericRead", orch: "a".repeat(40), aud: "b".repeat(40) })}.${"c".repeat(86)}`;
  /** As a one-job configuration is: base64 of a few hundred bytes. */
  const jitConfig = Buffer.from("x".repeat(600)).toString("base64");

  test.each([
    ["an admin token on its own", jwt],
    ["a queue token in an Authorization header", `Authorization: Bearer ${jwt}`],
    ["a one-job configuration", jitConfig],
    ["a one-job configuration in an environment assignment", `ACTIONS_RUNNER_INPUT_JITCONFIG=${jitConfig}`],
    ["an answer that holds one", JSON.stringify({ runner: { id: 5 }, encodedJITConfig: jitConfig })],
  ])("masks %s", (_, text) => {
    expect(holdsSecret(text)).toBe(true);
    const masked = scrubText(text);
    expect(masked).not.toContain(jitConfig.slice(0, 40));
    // The part of a token that says what it is for and until when.
    expect(masked).not.toContain(jwt.split(".")[1]!);
    expect(masked).not.toContain(jwt);
  });

  test("a token that stands alone is masked whole: header, payload and signature", () => {
    expect(scrubText(jwt)).toBe("[redacted]");
    expect(scrubText(`token=${jwt};`)).toBe("token=[redacted];");
    // After "Bearer" all of it goes.
    expect(scrubText(`Bearer ${jwt}`)).toBe("[redacted]");
    // A short signature too, as a test key gives.
    const short = `${jwt.split(".")[0]}.${jwt.split(".")[1]}.${"c".repeat(12)}`;
    expect(scrubText(short)).toBe("[redacted]");
  });

  test("a registration token cannot be told from other text by its shape alone; under the scheme it travels with, it is masked", () => {
    // 29 letters and digits, as GitHub issues them: too short and too plain to recognise standing alone, so it is
    // kept out of logs and records by construction.
    const registrationToken = "AQBCDEFGHIJKLMNOPQRSTUVWXYZ23";
    expect(holdsSecret(registrationToken)).toBe(false);
    // In the one place it travels, the RemoteAuth header, it is masked whatever follows the word.
    for (const text of [`Authorization: RemoteAuth ${registrationToken}`, `{"Authorization":"RemoteAuth ${registrationToken}"}`, `RemoteAuth  ${registrationToken}`, "RemoteAuth abcd1234"]) {
      expect(holdsSecret(text)).toBe(true);
      expect(scrubText(text)).not.toContain(registrationToken);
      expect(scrubText(text)).toContain("[redacted]");
    }
    // The word in a sentence is left alone.
    expect(scrubText("the RemoteAuth scheme is used")).toBe("the RemoteAuth scheme is used");
  });
});
