/**
 * What the server and the Rust engine must agree on is in `protocol/`
 * (specs/007-worker-menu-bar-app/contracts/protocol-fixtures.md). These fail
 * when the server's messages, the shared decisions or the version changed and
 * the committed files were not regenerated: the engine's tests read the same files.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "fs";
import { join } from "path";
import { scan } from "../scripts/scan-evidence";
import { FIXTURES, stale as staleExchanges, type Fixture } from "../scripts/protocol-fixtures";
import { stale as staleVectors } from "../scripts/protocol-vectors";
import { parseIsolation } from "../shared/isolation";
import { parsePollRequest, parseReconcileRequest, parseReconcileResult, parseRunnerEvent } from "../shared/protocol";
import { parseFacts } from "../shared/verification";
import { VERSION } from "../shared/version";

const ROOT = join(import.meta.dir, "..");
const fixtures = (): Fixture[] =>
  readdirSync(FIXTURES)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => JSON.parse(readFileSync(join(FIXTURES, name), "utf8")));

describe("protocol fixtures", () => {
  test("the recorded exchanges are what the server does now", async () => {
    expect(await staleExchanges()).toEqual([]);
  });

  test("the decision vectors and constants are what the functions give now", () => {
    expect(staleVectors()).toEqual([]);
  });

  test("every recorded request is one the server's own parsers accept without loss", () => {
    const seen = new Set<string>();
    for (const { name, request } of fixtures()) {
      const body = request.body as Record<string, any>;
      const kind = name.split(".")[0]!;
      seen.add(kind);
      if (kind === "poll") {
        const parsed = parsePollRequest(body);
        expect({ name, maxRunners: parsed.maxRunners, sessionId: parsed.sessionId, runners: parsed.inventory.runners }).toEqual({
          name,
          maxRunners: body.maxRunners,
          sessionId: body.sessionId,
          runners: body.runners,
        });
        expect(parsed.inventory.ok).toBe(body.inventoryOk);
        expect(parsed.workerVersion).toBe(body.workerVersion);
        expect(parsed.engine?.facts).toEqual(body.engine.facts);
      } else if (kind === "reconcile") {
        const parsed = parseReconcileRequest(body);
        expect(parsed).not.toBeNull();
        expect({ name, containers: parsed!.containers, networks: parsed!.networks, journal: parsed!.journal, cause: parsed!.cause }).toEqual({
          name,
          containers: body.containers,
          networks: body.networks,
          journal: body.journal,
          cause: body.cause,
        });
      } else if (kind === "reconcile-result") {
        expect(parseReconcileResult(body)).toEqual(body as any);
      } else if (kind === "events") {
        expect(parseRunnerEvent(body)).toEqual(body as any);
      } else if (kind === "checks") {
        expect(parseFacts(body.verification)).toEqual(body.verification);
        if (body.isolation) expect(parseIsolation(body.isolation)).toEqual(body.isolation);
      } else if (kind === "claim") {
        expect(parseFacts(body.verification)).toEqual(body.verification);
      } else {
        expect(kind).toBe("pair");
      }
    }
    expect([...seen].sort()).toEqual(["checks", "claim", "events", "pair", "poll", "reconcile", "reconcile-result"]);
  });

  test("the exchanges hold placeholders, never a credential or a launch configuration", () => {
    expect(scan([FIXTURES]).findings).toEqual([]);
    const text = fixtures().map((fixture) => JSON.stringify(fixture)).join("\n");
    expect(text).not.toMatch(/rmh_[A-Za-z0-9_-]{20,}/);
    expect(text).not.toContain("fake-jit-config-for-");
    expect(text).toContain("Bearer <HOST_TOKEN>");
    expect(text).toContain('"jitConfig":"<JIT_CONFIG>"');
  });

  test("the README lists every exchange, so that neither side can miss one", () => {
    const readme = readFileSync(join(ROOT, "protocol", "README.md"), "utf8");
    const listed = [...readme.matchAll(/^\| `([a-z_.-]+)` \|/gm)].map((match) => match[1]!).sort();
    expect(listed).toEqual(fixtures().map((fixture) => fixture.name).sort());
  });

  test("the app's workspace carries the version of record", () => {
    const cargo = readFileSync(join(ROOT, "app", "Cargo.toml"), "utf8");
    const version = /\[workspace\.package\][^[]*?^version = "([^"]+)"/ms.exec(cargo)?.[1];
    expect(version).toBe(JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version);
    expect(version).toBe(VERSION);
  });
});
