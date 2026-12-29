import { describe, expect, test } from "bun:test";
import { createSecrets, REDACTED } from "./secrets";

const SECRET = Buffer.from(JSON.stringify({ ".runner": "a".repeat(20) + "0123456789abcdefghijklmnopqrstuvwxyz", ".credentials": "token-of-one-job" })).toString("base64");

describe("the one place that clears launch secrets from text", () => {
  test("the whole value, a part of it, and what it decodes to are removed; other text is left", () => {
    const secrets = createSecrets();
    const release = secrets.hold(SECRET);
    expect(secrets.scrub(`could not write: ${SECRET}!`)).toBe(`could not write: ${REDACTED}!`);
    expect(secrets.scrub(`cut short: ${SECRET.slice(10, 60)} and again ${SECRET.slice(-30)}.`)).toBe(`cut short: ${REDACTED} and again ${REDACTED}.`);
    const decoded = Buffer.from(SECRET, "base64").toString("utf8");
    expect(secrets.scrub(`parsed ${decoded} ok`)).toBe(`parsed ${REDACTED} ok`);
    expect(secrets.scrub("Cleanup complete. 0123456789")).toBe("Cleanup complete. 0123456789");
    expect(secrets.scrubbed({ type: "start_failed", reason: `x ${SECRET}`, list: [SECRET], n: 3, none: null })).toEqual({ type: "start_failed", reason: `x ${REDACTED}`, list: [REDACTED], n: 3, none: null });
    // Two secrets that begin alike, as two one-job configurations do: each is removed to its own end.
    const other = SECRET.slice(0, 40) + "ZZZZZZ";
    secrets.hold(other);
    expect(secrets.scrub(`a ${other} b ${SECRET} c`)).toBe(`a ${REDACTED} b ${REDACTED} c`);
    // The runner's name is in what the configuration decodes to, and is no secret: a log line may still begin with it.
    const named = Buffer.from(JSON.stringify({ name: "rm-build-mac-ib6neq", key: "k".repeat(8) + "0123456789abcdef" })).toString("base64");
    secrets.hold(named, ["rm-build-mac-ib6neq"]);
    expect(secrets.scrub("rm-build-mac-ib6neq: Runner exited with code 0.")).toBe("rm-build-mac-ib6neq: Runner exited with code 0.");
    expect(secrets.scrub(`x ${named} y`)).toBe(`x ${REDACTED} y`);
    release();
    expect(secrets.scrub(SECRET.slice(50))).toBe(SECRET.slice(50));
  });
});
