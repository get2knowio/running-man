import { describe, expect, test } from "bun:test";
import { classifyConnect, ISOLATION_NOT_MEASURED, ISOLATION_SENTENCES, isolationNotice, judgeIsolation, parseIsolation } from "./isolation";

// As bash prints them inside a container.
const REFUSED = "172.30.0.2: connect: Connection refused\n172.30.0.2: line 1: /dev/tcp/172.30.0.2/9: Connection refused\nexit=1\n";
const NO_ROUTE = "172.30.0.2: connect: No route to host\n172.30.0.2: line 1: /dev/tcp/172.30.0.2/9: No route to host\nexit=1\n";
const UNREACHABLE = "172.30.0.2: connect: Network is unreachable\nexit=1\n";
const TIMED_OUT = "exit=124\n";
const CONNECTED = "exit=0\n";
const NO_BASH = "timeout: failed to run command 'bash': No such file or directory\nexit=127\n";

describe("one connection attempt", () => {
  test("a refusal is an answer: the peer was reached", () => {
    expect(classifyConnect(REFUSED)).toEqual({ outcome: "reached", observed: "connection refused (the peer answered)" });
  });

  test("a connection is reached", () => {
    expect(classifyConnect(CONNECTED).outcome).toBe("reached");
  });

  test("only silence, or the network saying there is no way, is blocked", () => {
    expect(classifyConnect(TIMED_OUT)).toEqual({ outcome: "blocked", observed: "no answer (timed out)" });
    expect(classifyConnect(NO_ROUTE).outcome).toBe("blocked");
    expect(classifyConnect(UNREACHABLE).outcome).toBe("blocked");
  });

  test("anything else is unclear, and says what was seen", () => {
    expect(classifyConnect(NO_BASH)).toEqual({
      outcome: "unclear",
      observed: "exit 127: timeout: failed to run command 'bash': No such file or directory",
    });
    expect(classifyConnect("docker: Error response from daemon: network rm-probe-x-b not found\n")).toEqual({
      outcome: "unclear",
      observed: "the attempt did not run: docker: Error response from daemon: network rm-probe-x-b not found",
    });
    expect(classifyConnect("").outcome).toBe("unclear");
    // A refusal in words alone, with no exit reported, proves nothing.
    expect(classifyConnect("Connection refused").outcome).toBe("unclear");
  });
});

describe("the verdict", () => {
  test.each([
    ["refused across networks", REFUSED, "not_isolated"],
    ["connected across networks", CONNECTED, "not_isolated"],
    ["no answer across networks", TIMED_OUT, "isolated"],
    ["no route across networks", NO_ROUTE, "isolated"],
    ["an attempt that could not run", NO_BASH, "unknown"],
  ] as const)("%s: %s", (_name, across, result) => {
    expect(judgeIsolation(REFUSED, across).result).toBe(result);
  });

  test("silence across networks proves nothing unless the same attempt reaches the peer within one", () => {
    expect(judgeIsolation(TIMED_OUT, TIMED_OUT).result).toBe("unknown");
    expect(judgeIsolation(NO_BASH, TIMED_OUT).result).toBe("unknown");
  });

  test("reaching the peer across networks needs no control", () => {
    expect(judgeIsolation(NO_BASH, REFUSED).result).toBe("not_isolated");
  });

  test("says what both attempts saw", () => {
    expect(judgeIsolation(REFUSED, TIMED_OUT).observed).toBe(
      "same network: connection refused (the peer answered); other network: no answer (timed out)"
    );
  });
});

describe("what is said", () => {
  test("untrusted input is a measurement or nothing", () => {
    expect(parseIsolation({ result: "not_isolated", observed: "x".repeat(900) })).toEqual({ result: "not_isolated", observed: "x".repeat(500) });
    expect(parseIsolation({ result: "isolated" })).toEqual({ result: "isolated", observed: "" });
    for (const bad of [null, undefined, "isolated", { result: "yes" }, {}, []]) expect(parseIsolation(bad)).toBeNull();
  });

  test("nothing for one runner, whatever was measured", () => {
    for (const result of ["isolated", "not_isolated", "unknown"] as const) expect(isolationNotice({ result, observed: "" }, 1)).toBeNull();
    expect(isolationNotice(null, 1)).toBeNull();
  });

  test("a warning for more than one where runners can reach each other, a note where it is not known", () => {
    expect(isolationNotice({ result: "isolated", observed: "" }, 4)).toBeNull();
    expect(isolationNotice({ result: "not_isolated", observed: "" }, 2)).toEqual({ level: "warning", text: ISOLATION_SENTENCES.not_isolated });
    expect(isolationNotice({ result: "unknown", observed: "" }, 2)).toEqual({ level: "note", text: ISOLATION_SENTENCES.unknown });
    expect(isolationNotice(null, 2)).toEqual({ level: "note", text: ISOLATION_NOT_MEASURED });
  });

  test("the wording comes from the measurement and names no product", () => {
    for (const text of [...Object.values(ISOLATION_SENTENCES), ISOLATION_NOT_MEASURED]) expect(text).not.toMatch(/orbstack|docker desktop|colima/i);
  });
});
