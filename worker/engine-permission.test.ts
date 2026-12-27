/**
 * The container engine refuses the user who runs the worker (reported by the operator from a Linux
 * host, for a user outside the engine's group): `check`, `pair` and `run` say so and what to do, with
 * a reason of its own, and a pairing command is not spent on a user who could not run a runner.
 */
import { describe, expect, test } from "bun:test";
import { createHarness, view } from "../tests/support";
import { WHAT_TO_DO } from "../shared/reasons";
import { classify } from "../shared/recovery";
import { ENGINE_NOT_PERMITTED, evaluateEngine, evaluateNative, isEnginePermissionRefusal, parseFacts } from "../shared/verification";
import { cli, pairingToken, withCode } from "./harness";
import { EXIT, main } from "./main";
import { loadState } from "./state";
import { FakeLinux, FakeMac, until } from "./testing";

/** What Docker's client says, in its current wording and the one before it. */
const REFUSED =
  "permission denied while trying to connect to the docker API at unix:///var/run/docker.sock";
const REFUSED_OLDER =
  'Got permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock: Get "http://%2Fvar%2Frun%2Fdocker.sock/v1.47/info": dial unix /var/run/docker.sock: connect: permission denied';
const STOPPED = "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?";

const refuse = (machine: FakeMac, said = REFUSED) => {
  for (const command of ["docker info", "docker image", "docker ps", "docker pull", "docker run", "docker inspect", "docker network"]) machine.failures.set(command, said);
};

describe("recognising the refusal", () => {
  test.each([REFUSED, REFUSED_OLDER, `docker info: ${REFUSED}`])("%s", (said) => {
    expect(isEnginePermissionRefusal(said)).toBe(true);
  });

  test.each([STOPPED, "permission denied", "docker: command not found", "open /etc/machine-id: permission denied", ""])("not %j", (said) => {
    expect(isEnginePermissionRefusal(said)).toBe(false);
  });

  test("the reason is its own, names what to do, and is retried like a check that could not be completed", () => {
    const facts = parseFacts({ errors: [{ check: "engine_architecture", message: `docker info: ${REFUSED}` }] });
    const reason = evaluateNative("x64", facts).reasons.find((entry) => entry.check === "engine_architecture")!;
    expect(reason).toMatchObject({ code: "engine_not_permitted", observed: `docker info: ${REFUSED}`, message: ENGINE_NOT_PERMITTED });
    expect(ENGINE_NOT_PERMITTED).toContain("sudo -iu <service user>");
    expect(ENGINE_NOT_PERMITTED).toContain("engine's group");
    expect(ENGINE_NOT_PERMITTED).toContain("new login");
    expect(WHAT_TO_DO.engine_not_permitted).toContain("engine's group");
    expect(classify("engine_not_permitted")).toBe(classify("check_incomplete"));
    // An engine that is stopped stays what it was.
    const stopped = parseFacts({ errors: [{ check: "engine_architecture", message: `docker info: ${STOPPED}` }] });
    expect(evaluateNative("x64", stopped).reasons.find((entry) => entry.check === "engine_architecture")!.code).toBe("check_incomplete");
  });

  test("the readiness a host reports carries it: the engine verdict fails with that code and that message", () => {
    const facts = parseFacts({});
    const verdict = evaluateEngine(
      { ...facts.engine, contextName: "default", endpoint: "unix:///var/run/docker.sock" },
      [{ check: "engine_architecture", message: `docker info: ${REFUSED}` }],
      "x64"
    );
    expect(verdict).toMatchObject({ pass: false, code: "engine_not_permitted", message: ENGINE_NOT_PERMITTED });
  });
});

describe("check", () => {
  test.each(["x64", "arm64"] as const)("on Linux %s: FAIL with [engine_not_permitted], and the last line says what to do", async (arch) => {
    const c = cli(createHarness(), new FakeLinux(arch));
    refuse(c.mac);
    expect(await main(["check"], c.io)).toBe(EXIT.checkFailed);
    const lines = c.out;
    expect(lines.find((line) => line.includes("[engine_not_permitted]"))).toStartWith("FAIL  Engine is native");
    expect(c.output()).toContain(`docker info: ${REFUSED}`);
    expect(lines.at(-1)).toBe(`Refused: ${ENGINE_NOT_PERMITTED}`);
    // Nothing was started on an engine that refused.
    expect(c.mac.dockerCalls.filter((call) => call[1] === "run")).toEqual([]);
  });

  test("an engine that is stopped still says check_incomplete", async () => {
    const c = cli(createHarness(), new FakeLinux("x64"));
    refuse(c.mac, STOPPED);
    expect(await main(["check"], c.io)).toBe(EXIT.checkFailed);
    expect(c.output()).toContain("[check_incomplete]");
    expect(c.output()).not.toContain("engine_not_permitted");
  });
});

describe("pair", () => {
  test("refuses before the single-use code is spent, stores nothing, and the same command then pairs as a user who may", async () => {
    const h = createHarness();
    const c = cli(h, new FakeLinux("x64"));
    const token = await pairingToken(h);
    refuse(c.mac);
    const calls: string[] = [];
    const fetch = c.io.fetch!;
    c.io.fetch = async (url, init) => {
      calls.push(new URL(url).pathname);
      return fetch(url, init);
    };
    expect(await main(["pair"], withCode(c.io, token))).toBe(EXIT.refused);
    expect(calls).toEqual([]);
    expect(c.err.join("\n")).toContain(ENGINE_NOT_PERMITTED);
    expect(c.err.join("\n")).toContain("Nothing was paired, and the pairing command has not been used");
    expect(c.err.join("\n")).toContain("pair as the user the worker will run as");
    expect(await loadState(c.io.home)).toBeNull();
    expect(h.db.query("SELECT used_at FROM pairing_codes").get()).toEqual({ used_at: null });
    expect(h.db.query("SELECT COUNT(*) AS n FROM hosts").get()).toEqual({ n: 0 });

    c.mac.failures.clear();
    expect(await main(["pair"], withCode(c.io, token))).toBe(EXIT.ok);
    expect(h.db.query("SELECT COUNT(*) AS n FROM hosts").get()).toEqual({ n: 1 });
  });

  test("an engine that is stopped does not stand in the way of pairing: it can be started afterwards", async () => {
    const h = createHarness();
    const c = cli(h, new FakeLinux("x64"));
    refuse(c.mac, STOPPED);
    expect(await main(["pair"], withCode(c.io, await pairingToken(h)))).toBe(EXIT.ok);
    expect(await loadState(c.io.home)).not.toBeNull();
  });
});

describe("run", () => {
  test("says it once with what to do, reports it to the server, and says when the engine can be used again", async () => {
    const h = createHarness();
    const c = cli(h, new FakeLinux("x64"));
    expect(await main(["pair"], withCode(c.io, await pairingToken(h)))).toBe(EXIT.ok);
    refuse(c.mac);
    const engines: Array<{ errors: Array<{ message: string }> }> = [];
    const fetch = c.io.fetch!;
    c.io.fetch = async (url, init) => {
      const body = init?.body ? JSON.parse(init.body as string) : {};
      if (body.engine) engines.push(body.engine);
      return fetch(url, init);
    };
    const done = main(["run"], c.io);
    await until(() => engines.length >= 2);
    const said = () => c.out.filter((line) => line.includes("engine_not_permitted"));
    expect(said()).toEqual([`Container engine refused (engine_not_permitted): ${ENGINE_NOT_PERMITTED}`]);
    expect(engines[0]!.errors.map((entry) => entry.message)).toContain(`docker info: ${REFUSED}`);
    // What the dashboard then shows for the host: the same refusal, in the same words.
    const shown = await view(h);
    expect(JSON.stringify(shown)).toContain("is not allowed to use the container engine");

    c.mac.failures.clear();
    await until(() => c.out.includes("The container engine can be used again."));
    expect(said()).toHaveLength(1);
    c.stop.abort();
    expect(await done).toBe(EXIT.ok);
  });
});
