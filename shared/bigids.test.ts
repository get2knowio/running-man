import { describe, expect, test } from "bun:test";
import { BigIdError, exceedsSafeInteger, idArray, INT64_MAX, isBigId, parseBigIds, parseIdArray } from "./bigids";

const FIELDS = ["runnerRequestId", "workflowRunId", "value"];
/** 2^53 + 1: the first integer `JSON.parse` cannot hold. */
const ABOVE = "9007199254740993";

describe("parseBigIds", () => {
  test("an id above 2^53 survives, where JSON.parse rounds it", () => {
    const text = `{"runnerRequestId":${ABOVE},"workflowRunId":${INT64_MAX},"runnerId":7}`;
    expect(String((JSON.parse(text) as { runnerRequestId: number }).runnerRequestId)).not.toBe(ABOVE);
    expect(parseBigIds(text, FIELDS)).toEqual({ runnerRequestId: ABOVE, workflowRunId: INT64_MAX, runnerId: 7 });
  });

  test("small ids are strings too, and every other member is as JSON.parse reads it", () => {
    const text = '{ "runnerRequestId" : 12 , "a": [1, 2.5, -3, 1e3], "b": {"c": null, "d": true}, "e": "x" }';
    expect(parseBigIds(text, FIELDS)).toEqual({ runnerRequestId: "12", a: [1, 2.5, -3, 1000], b: { c: null, d: true }, e: "x" });
  });

  test("named members are found at any depth and in every element of an array", () => {
    const text = `[{"runnerRequestId":1,"n":{"workflowRunId":${ABOVE}}},{"runnerRequestId":${ABOVE}}]`;
    expect(parseBigIds(text, FIELDS)).toEqual([{ runnerRequestId: "1", n: { workflowRunId: ABOVE } }, { runnerRequestId: ABOVE }]);
  });

  test("an array of ids under a named member is read id by id", () => {
    expect(parseBigIds(`{"count":2,"value":[ ${ABOVE} , 5 ]}`, FIELDS)).toEqual({ count: 2, value: [ABOVE, "5"] });
    expect(parseBigIds('{"value":[]}', FIELDS)).toEqual({ value: [] });
    expect(parseBigIds('{"value":["5"]}', FIELDS)).toEqual({ value: ["5"] });
  });

  test("a look-alike inside a string is not touched; the string is read by a second call", () => {
    const inner = `[{"messageType":"JobAvailable","runnerRequestId":${ABOVE}}]`;
    const outer = parseBigIds(JSON.stringify({ messageId: 3, body: inner, note: '"runnerRequestId":1' }), FIELDS) as { body: string; note: string };
    expect(outer.body).toBe(inner);
    expect(outer.note).toBe('"runnerRequestId":1');
    expect(parseBigIds(outer.body, FIELDS)).toEqual([{ messageType: "JobAvailable", runnerRequestId: ABOVE }]);
  });

  test("a string that only looks like a member's name is not one", () => {
    expect(parseBigIds('{"a":"runnerRequestId","b":[ "runnerRequestId", 5 ]}', FIELDS)).toEqual({ a: "runnerRequestId", b: ["runnerRequestId", 5] });
    // An escaped quote and an escaped backslash before the closing quote.
    expect(parseBigIds('{"a\\"b":1,"c\\\\":2,"runnerRequestId":3}', FIELDS)).toEqual({ 'a"b': 1, "c\\": 2, runnerRequestId: "3" });
    // The name written with an escape is still the name.
    expect(parseBigIds('{"\\u0072unnerRequestId":4}', FIELDS)).toEqual({ runnerRequestId: "4" });
  });

  test("a member that is already a string, or null, is left as it is", () => {
    expect(parseBigIds('{"runnerRequestId":"77","workflowRunId":null}', FIELDS)).toEqual({ runnerRequestId: "77", workflowRunId: null });
  });

  test("a leading byte order mark is skipped", () => {
    expect(parseBigIds(`\uFEFF{"runnerRequestId":${ABOVE}}`, FIELDS)).toEqual({ runnerRequestId: ABOVE });
  });

  test.each([
    ["negative", '{"runnerRequestId":-5}'],
    ["fractional", '{"runnerRequestId":5.0}'],
    ["an exponent", '{"runnerRequestId":5e3}'],
    ["a leading zero", '{"runnerRequestId":05}'],
    ["above 64 bits", '{"runnerRequestId":9223372036854775808}'],
    ["a list holding an object", '{"value":[{"a":1}]}'],
    ["a list holding a negative", '{"value":[1,-2]}'],
  ])("an id that is %s is refused", (_, text) => {
    expect(() => parseBigIds(text, FIELDS)).toThrow(BigIdError);
  });

  test.each([["truncated", '{"runnerRequestId":5'], ["an open string", '{"a":"b'], ["an open list", '{"value":[1,'], ["not JSON at all", "<html>"], ["empty", ""]])(
    "malformed input (%s) is refused, and the error does not repeat the input",
    (_, text) => {
      let thrown: unknown;
      try {
        parseBigIds(text, FIELDS);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(BigIdError);
      if (text) expect((thrown as Error).message).not.toContain(text);
    }
  );
});

describe("idArray and parseIdArray", () => {
  test("ids are written digit for digit and read back the same", () => {
    const ids = ["1", ABOVE, INT64_MAX];
    expect(idArray(ids)).toBe(`[1,${ABOVE},${INT64_MAX}]`);
    expect(parseIdArray(idArray(ids))).toEqual(ids);
    expect(idArray([])).toBe("[]");
    expect(parseIdArray(" [ 4 , 5 ] ")).toEqual(["4", "5"]);
  });

  test.each([["-1"], ["1.0"], ["01"], [""], ["1e3"], ["9223372036854775808"], [" 1"]])("%p is not an id", (id) => {
    expect(isBigId(id)).toBe(false);
    expect(() => idArray([id])).toThrow(BigIdError);
  });

  test("something that is not an array of integers is refused", () => {
    for (const text of ['{"a":1}', '["a"]', "5", "[1,[2]]"]) expect(() => parseIdArray(text)).toThrow(BigIdError);
  });

  test("which ids are above what a number holds", () => {
    expect(exceedsSafeInteger("9007199254740991")).toBe(false);
    expect(exceedsSafeInteger("9007199254740992")).toBe(true);
    expect(exceedsSafeInteger(INT64_MAX)).toBe(true);
    expect(exceedsSafeInteger("5")).toBe(false);
  });
});
