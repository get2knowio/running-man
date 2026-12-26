import { describe, expect, test } from "bun:test";
import { parseUsageDocument } from "./usage-format";

const NOW = Date.parse("2026-12-26T18:30:00Z");

const document = (overrides: Record<string, unknown> = {}) => ({
  format: "running-man-usage/1",
  period: "2026-12",
  as_of: "2026-12-26T18:00:00Z",
  currency: "USD",
  minutes: 1240,
  value: 3.1,
  billed: 0.0,
  covered: 3.1,
  by_category: [{ name: "4vcpu-arm", minutes: 1240, value: 3.1 }],
  by_repository: [{ name: "owner/repo", minutes: 1240, value: 3.1 }],
  by_workflow: [{ name: "ci.yml", minutes: 900, value: 2.25 }],
  ...overrides,
});

const parse = (body: unknown) => parseUsageDocument(body, "2026-12", NOW);
const failure = (body: unknown) => {
  const result = parse(body);
  return result.ok ? "ok" : result.failure;
};

describe("the neutral usage format", () => {
  test("the contract's example reads as a reading in micro-dollars", () => {
    expect(parse(document())).toEqual({
      ok: true,
      reading: {
        period: "2026-12",
        appliesAt: Date.parse("2026-12-26T18:00:00Z"),
        minutes: 1240,
        valueMicros: 3_100_000,
        billedMicros: 0,
        coveredMicros: 3_100_000,
        byCategory: [{ name: "4vcpu-arm", minutes: 1240, valueMicros: 3_100_000, billedMicros: null }],
        byRepository: [{ name: "owner/repo", minutes: 1240, valueMicros: 3_100_000 }],
        byWorkflow: [{ name: "ci.yml", minutes: 900, valueMicros: 2_250_000 }],
      },
    });
  });

  test("optional parts left out are not reported, never zero", () => {
    const { billed: _b, covered: _c, by_category: _1, by_repository: _2, by_workflow: _3, ...minimal } = document();
    const result = parse(minimal);
    expect(result).toMatchObject({ ok: true, reading: { billedMicros: null, coveredMicros: null, byCategory: null, byRepository: null, byWorkflow: null } });
  });

  test("unknown fields are ignored", () => {
    expect(parse(document({ provider: "anything", extra: { nested: true } })).ok).toBe(true);
  });

  test.each([
    ["not an object", "text", "malformed"],
    ["an array", [document()], "malformed"],
    ["another format", document({ format: "running-man-usage/2" }), "malformed"],
    ["no format", document({ format: undefined }), "malformed"],
    ["another period", document({ period: "2026-11" }), "wrong_period"],
    ["as_of missing", document({ as_of: undefined }), "malformed"],
    ["as_of not a time", document({ as_of: "yesterday" }), "malformed"],
    ["as_of in the future", document({ as_of: "2026-12-26T18:40:00Z" }), "malformed"],
    ["another currency", document({ currency: "EUR" }), "currency"],
    ["no currency", document({ currency: undefined }), "currency"],
    ["minutes not whole", document({ minutes: 12.5 }), "malformed"],
    ["minutes negative", document({ minutes: -1 }), "malformed"],
    ["minutes as text", document({ minutes: "1240" }), "malformed"],
    ["value negative", document({ value: -0.01 }), "malformed"],
    ["value over-precise", document({ value: 3.1000001 }), "malformed"],
    ["value as text", document({ value: "3.10" }), "malformed"],
    ["billed negative", document({ billed: -1 }), "malformed"],
    ["covered over-precise", document({ covered: 0.0000001 }), "malformed"],
    ["a breakdown that is not a list", document({ by_workflow: {} }), "malformed"],
    ["a breakdown entry without a name", document({ by_workflow: [{ minutes: 1, value: 1 }] }), "malformed"],
    ["a breakdown name too long", document({ by_workflow: [{ name: "w".repeat(201), minutes: 1, value: 1 }] }), "malformed"],
    ["more than 200 entries", document({ by_repository: Array.from({ length: 201 }, (_, i) => ({ name: `r${i}`, minutes: 0, value: 0 })) }), "malformed"],
    ["a breakdown exceeding the total", document({ by_repository: [{ name: "a", minutes: 1, value: 3.12 }] }), "inconsistent"],
  ])("%s is %s", (_name, body, expected) => {
    expect(failure(body)).toBe(expected);
  });

  test("a breakdown may exceed the total by a cent, and as_of by five minutes", () => {
    expect(failure(document({ by_repository: [{ name: "a", minutes: 1, value: 3.11 }] }))).toBe("ok");
    expect(failure(document({ as_of: "2026-12-26T18:35:00Z" }))).toBe("ok");
  });

  test("exactly 200 entries are accepted", () => {
    expect(failure(document({ by_repository: Array.from({ length: 200 }, (_, i) => ({ name: `r${i}`, minutes: 0, value: 0 })) }))).toBe("ok");
  });
});
