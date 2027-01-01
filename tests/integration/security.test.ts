/** Replay, forgery and revocation (FR-029, FR-032 to FR-035), against the in-process server. */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "fs";
import { join } from "path";
import { bringUp, claim, createHarness, enable, evidencePath, pairHost, pairHosts, pollMac, ready, record, report, selectRepo, SESSION, startAndDeliver, hostDescription, standInOf, type Harness, hostPath, retryPath, revokePath } from "../support";
import { listSecurityEvents } from "../../src/db/events";
import { githubTokenSealed, usageCredentialSealed } from "../../src/db/cloud";
import { buildSnapshot } from "../../src/core/snapshot";
import { addDestination, choose, cloudHarness, HOSTED, PROVIDER, refresh, run, spend } from "../cloud-support";
import { FakeGitHub } from "../../src/github/fake";
import { createScaleSetPort, type ScaleSetPlace } from "../../src/github/scale-sets";
import { createLogger } from "../../src/core/log";
import { holdsSecret } from "../../shared/scrub";

const kinds = (h: Harness) => listSecurityEvents(h.db, -1).map((e) => e.kind);
const WORKER_PATHS = [
  "/poll",
  "/reconcile",
  "/reconcile/rec_x/result",
  "/checks",
  "/runners/rnr_x/claim",
  "/runners/rnr_x/events",
];

async function code(h: Harness) {
  const offer = await h.json(h.operator("POST", "/api/pairing", {}));
  return JSON.parse(Buffer.from(offer.token.split(".")[1], "base64url").toString()).code as string;
}

describe("security", () => {
  test("a used or expired pairing code is refused and recorded", async () => {
    const h = createHarness();
    await selectRepo(h);
    const used = await code(h);
    expect((await h.worker("/pair", { code: used, host: hostDescription })).status).toBe(201);
    expect((await h.worker("/pair", { code: used, host: hostDescription })).status).toBe(409);
    await h.operator("DELETE", hostPath(h));
    const expired = await code(h);
    h.clock.advance(11 * 60_000);
    expect((await h.worker("/pair", { code: expired, host: hostDescription })).status).toBe(410);
    expect(kinds(h)).toEqual(expect.arrayContaining(["pair_reused", "pair_expired"]));
  });

  test("a claimed launch replayed yields nothing, with or without the right session", async () => {
    const { h, token } = await ready();
    const runner = await startAndDeliver(h, token);
    expect((await claim(h, token, runner)).status).toBe(200);
    for (const sessionId of [SESSION, "another-session-000001", undefined]) {
      const res = await h.worker(`/runners/${runner.id}/claim`, { sessionId, launchId: runner.launchId }, token);
      expect(res.status).toBe(409);
      expect(await res.text()).not.toContain("fake-jit-config");
    }
    expect(h.github.jitCalls).toHaveLength(1);
    expect(kinds(h)).toContain("claim_replayed");
  });

  test("without a signed-in operator every API route answers a JSON 401 with its code, and none redirects", async () => {
    const h = createHarness();
    for (const [method, path] of [
      ["GET", "/api/state"],
      ["GET", "/api/session"],
      ["GET", "/api/events"],
      ["GET", "/api/activity?window=1h"],
      ["GET", "/api/cloud"],
      ["PUT", "/api/settings"],
      ["POST", "/api/pairing"],
      ["GET", "/api/no-such-route"],
    ] as const) {
      const res = await h.app.request(path, { method, headers: { Accept: "text/html,*/*" } });
      expect([path, res.status, res.headers.get("location")]).toEqual([path, 401, null]);
      expect(res.headers.get("content-type")).toContain("application/json");
      expect(await res.json()).toMatchObject({ error: "Unauthorized", code: "signed_out" });
    }
  });

  test("a signed-in operator's page can ask whether it still is, and is told that and nothing else", async () => {
    const h = createHarness();
    const res = await h.operator("GET", "/api/session");
    expect([res.status, res.headers.get("cache-control"), await res.json()]).toEqual([200, "no-store", { signedIn: true }]);
  });

  test("neither channel's credential works on the other", async () => {
    const { h, token } = await ready();
    for (const [method, path] of [["GET", "/api/state"], ["POST", revokePath(h)], ["POST", retryPath(h)]] as const) {
      const withToken = await h.app.request(path, { method, headers: { Authorization: `Bearer ${token}` } });
      expect(withToken.status).toBe(401);
      expect((await h.app.request(path, { method })).status).toBe(401);
    }
    for (const path of WORKER_PATHS) {
      expect((await h.worker(path, {}, undefined, { "Remote-User": "alice" })).status).toBe(401);
    }
  });

  test("after revoke every worker endpoint refuses, and GitHub is asked to register nothing", async () => {
    const { h, token } = await ready();
    const runner = await startAndDeliver(h, token);
    expect((await h.operator("POST", revokePath(h), { confirm: true })).status).toBe(200);
    for (const path of WORKER_PATHS) expect((await h.worker(path, {}, token)).status).toBe(401);
    expect((await claim(h, token, runner)).status).toBe(401);
    expect(h.github.jitCalls).toHaveLength(0);
    expect(kinds(h)).toContain("worker_revoked_token");
    // A new pairing is a new credential: the old one stays refused.
    const again = await pairHost(h);
    expect(again.token).not.toBe(token);
    expect((await h.worker("/poll", {}, token)).status).toBe(401);
  });
});

describe("stored credentials of the cloud switch (006)", () => {
  const TOKEN = "github_pat_11SECURITYCHECK0123456789_abcdefghijklmnopqrstuvwxyz";
  const CREDENTIAL = "usage-address-credential-9f8e7d6c5b4a";

  /** Both kinds of credential saved through the API, against stand-ins that accept them. */
  async function withBoth() {
    const usageFetch = async (url: string) =>
      url.startsWith("https://api.github.com/")
        ? Response.json({ usageItems: [] }, { headers: { "x-oauth-scopes": "" } })
        : Response.json({ format: "running-man-usage/1", period: "2023-11", as_of: "2023-11-14T22:00:00Z", currency: "USD", minutes: 10, value: 0.25 });
    const h = await cloudHarness({ usageFetch });
    const stream: string[] = [];
    const unsubscribe = h.core.bus.subscribe(() => stream.push(JSON.stringify(buildSnapshot(h.core, "alice"))));
    await addDestination(h, HOSTED);
    const provider = await addDestination(h, { ...PROVIDER, usageSource: "http_json", usageUrl: "https://usage.example.com/running-man" });
    const bodies: string[] = [];
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await h.operator(method, path, body);
      bodies.push(await res.clone().text());
      return res;
    };
    expect((await call("PUT", "/api/cloud/github-usage", { via: "token", token: TOKEN })).status).toBe(200);
    expect((await call("PUT", `/api/cloud/destinations/${provider}/credential`, { credential: CREDENTIAL })).status).toBe(200);
    return { h, provider, bodies, call, stream, unsubscribe };
  }

  test("neither value nor its sealed form appears in any response, the snapshot, the event stream, a log line, the change record or the export", async () => {
    const { h, provider, bodies, call, stream, unsubscribe } = await withBoth();
    const sealed = [githubTokenSealed(h.db)!, usageCredentialSealed(h.db, provider)!];
    expect(sealed.every((value) => typeof value === "string" && value.length > 20)).toBe(true);
    // Use the switch and the figures with both in place, then read everything there is to read.
    await choose(h, provider);
    await run(h, 2 * 60 * 60_000, 60_000);
    for (const path of ["/api/cloud", "/api/cloud/spend", "/api/cloud/events", "/api/cloud/evidence", "/api/cloud/evidence?includeNames=1", "/api/state", "/api/github/installations", "/api/settings"]) {
      await call("GET", path);
    }
    await call("POST", "/api/cloud/refresh", {});
    // Requests that are refused must not echo what was sent.
    await call("PUT", "/api/cloud/github-usage", { via: "bogus", token: TOKEN });
    await call("PUT", `/api/cloud/destinations/${provider}/credential`, { credential: `${CREDENTIAL}${"x".repeat(5000)}` });
    unsubscribe();
    const everything = [...bodies, ...stream, ...h.logs, JSON.stringify(h.db.query("SELECT * FROM cloud_events").all())].join("\n");
    expect(stream.length).toBeGreaterThan(0);
    for (const secret of [TOKEN, CREDENTIAL, ...sealed]) expect(everything).not.toContain(secret);
    // At rest only the sealed forms exist.
    const stored = JSON.stringify([h.db.query("SELECT * FROM cloud_settings").all(), h.db.query("SELECT * FROM cloud_destinations").all(), h.db.query("SELECT * FROM usage_readings").all()]);
    expect(stored).not.toContain(TOKEN);
    expect(stored).not.toContain(CREDENTIAL);
  });

  test("a credential is sealed with APP_SECRET: another secret cannot open it", async () => {
    const { h, provider } = await withBoth();
    const other = createHarness({ env: { APP_SECRET: "a-different-secret" }, connected: false });
    for (const sealed of [githubTokenSealed(h.db)!, usageCredentialSealed(h.db, provider)!]) {
      expect(() => other.core.credentials.box.open(sealed)).toThrow();
    }
  });

  test("the switch works with both removed, and spend then says unknown with what would make it known", async () => {
    const { h, provider, call } = await withBoth();
    await h.operator("PUT", `/api/cloud/destinations/${provider}`, { rateMicrosPerMinute: null, usageSource: "none" });
    expect((await call("PUT", "/api/cloud/github-usage", { via: "none" })).status).toBe(200);
    expect(githubTokenSealed(h.db)).toBeNull();
    expect(usageCredentialSealed(h.db, provider)).toBeNull();
    h.clock.advance(31 * 24 * 60 * 60_000);
    await refresh(h);
    expect((await choose(h, provider)).status).toBe(200);
    expect((await choose(h, "own")).status).toBe(200);
    const view = await spend(h);
    expect(view.destinations.map((entry) => [entry.kind, entry.figure.basis, entry.figure.valueMicros, entry.toKnow])).toEqual([
      ["github_hosted", "estimate", 0, null],
      ["provider", "unknown", null, "set_a_rate_or_a_source"],
    ]);
  });
});

describe("a pool of hosts (008)", () => {
  /** Two hosts, each with one idle runner. */
  async function two() {
    const h = createHarness();
    await selectRepo(h);
    const hosts = await pairHosts(h, ["mac", "linux-x64"]);
    const up = [];
    for (const host of hosts) {
      await enable(h, host.token, 1, 1, host.hostId);
      up.push((await bringUp(h, host.token))[0]!);
    }
    return { h, hosts, up };
  }

  test("nothing creates a host but a code a signed-in operator issued: not a guess, not another host's credential, not a request without a session", async () => {
    const { h, hosts } = await two();
    const before = h.db.query("SELECT COUNT(*) AS n FROM hosts").get();
    const machine = standInOf("linux-arm64", 5).description;
    // A code nobody issued.
    const guessed = await h.worker("/pair", { code: "A".repeat(43), host: machine });
    expect([guessed.status, ((await guessed.json()) as { error: string }).error]).toEqual([404, "pairing_invalid"]);
    // A paired host's credential is not a pairing code, and does not make the request any more welcome.
    const withCredential = await h.worker("/pair", { code: hosts[0]!.token, host: machine }, hosts[0]!.token);
    expect(withCredential.status).toBeGreaterThanOrEqual(400);
    // Asking for a code needs an operator's session.
    const unsigned = await h.app.request("/api/pairing", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(unsigned.status).toBe(401);
    // So does every route that names a host.
    for (const [method, path] of [["PUT", hostPath(h, hosts[0]!.hostId)], ["DELETE", hostPath(h, hosts[0]!.hostId)], ["POST", revokePath(h, hosts[0]!.hostId)], ["GET", evidencePath(h, hosts[0]!.hostId)]] as const) {
      expect((await h.app.request(path, { method, headers: { "content-type": "application/json" }, ...(method === "GET" || method === "DELETE" ? {} : { body: "{}" }) })).status).toBe(401);
    }
    expect(h.db.query("SELECT COUNT(*) AS n FROM hosts").get()).toEqual(before);
    expect(kinds(h)).toContain("pair_invalid");
  });

  test("a host says what it offers only with its own credential, and only for itself", async () => {
    const { h, hosts } = await two();
    const offerings = [{ os: "linux", arch: "arm64", method: "docker-container", measuredAgoMs: 0, evidence: {} }];
    const body = { workerVersion: "0.6.0", sessionId: "an-intruder-session-0001", maxRunners: 8, inventoryOk: true, runners: [], offerings };
    for (const token of [undefined, "rmh_" + "x".repeat(43), "not-a-token"]) {
      expect((await h.worker("/poll", body, token)).status).toBe(401);
    }
    // Neither host's offerings, maximum or session moved.
    const rows = h.db.query("SELECT host_id, offering FROM host_offerings ORDER BY host_id, offering").all();
    expect(rows).toHaveLength(2);
    expect(h.db.query("SELECT max_runners FROM hosts ORDER BY paired_at, rowid").all()).toEqual([{ max_runners: 1 }, { max_runners: 1 }]);
    // There is no request by which one host names another: a poll is about the host whose credential it carries.
    await pollMac(h, hosts[1]!.token, 1, [], { hostId: hosts[0]!.hostId, offerings: [{ os: "linux", arch: "x64", method: "docker-container", measuredAgoMs: 0, evidence: {} }] });
    expect(h.db.query("SELECT offering FROM host_offerings WHERE host_id = ?").all(hosts[0]!.hostId)).toEqual([{ offering: "linux/arm64/docker-container" }]);
  });

  test("one host's credential does nothing to another host's runner, and each attempt is recorded", async () => {
    const { h, hosts, up } = await two();
    const [mine, theirs] = up;
    const intruder = hosts[0]!.token;
    const before = JSON.stringify(h.db.query("SELECT * FROM runners WHERE id = ?").get(theirs!.id));
    const attempts = [
      await h.worker(`/runners/${theirs!.id}/events`, { type: "container_exited", exitCode: 0 }, intruder),
      await h.worker(`/runners/${theirs!.id}/events`, { type: "cleanup", containerRemoved: true }, intruder),
      await h.worker(`/runners/${theirs!.id}/claim`, { sessionId: "standin-session-mac-0-0001", launchId: theirs!.launchId, verification: {} }, intruder),
    ];
    for (const attempt of attempts) {
      expect(attempt.status).toBe(403);
      const answer = (await attempt.json()) as Record<string, unknown>;
      expect(answer.error).toBe("wrong_host");
      // Nothing of the other host or its runner is given away.
      expect(JSON.stringify(answer)).not.toContain(hosts[1]!.hostId);
      expect(JSON.stringify(answer)).not.toContain("jit");
    }
    expect(JSON.stringify(h.db.query("SELECT * FROM runners WHERE id = ?").get(theirs!.id))).toBe(before);
    expect(kinds(h).filter((kind) => kind === "report_wrong_host" || kind === "claim_wrong_host")).toEqual(["report_wrong_host", "report_wrong_host", "claim_wrong_host"]);
    // Reporting a container of the other host's runner in its own inventory changes nothing of that runner either.
    await pollMac(h, intruder, 1, [mine!.id, theirs!.id]);
    await h.reconciler.tick();
    expect((await record(h, theirs!.id)).runner).toMatchObject({ hostId: hosts[1]!.hostId, state: "waiting" });
  });

  test("with two hosts paired, no host credential or its hash, and no runner configuration, is in the snapshot, a response, a log line, the stream or an export", async () => {
    const { h, hosts, up } = await two();
    const bodies: string[] = [];
    const get = async (path: string) => {
      const res = await h.operator("GET", path);
      bodies.push(await res.text());
      return res.status;
    };
    // A job on each, so that the records and exports have something in them.
    for (const [index, host] of hosts.entries()) {
      h.github.takeJob(up[index]!.name);
      await h.reconciler.tick();
      h.github.completeJob(up[index]!.name);
      await report(h, host.token, up[index]!.id, { type: "container_exited", exitCode: 0 });
      await report(h, host.token, up[index]!.id, { type: "cleanup", containerRemoved: true });
      await h.reconciler.tick();
    }
    const paths = ["/api/state", "/api/settings", "/api/evidence/qualification", "/api/evidence/qualification?includeLabels=1", "/api/cloud", "/api/cloud/evidence"];
    for (const host of hosts) paths.push(hostPath(h, host.hostId), evidencePath(h, host.hostId), `${evidencePath(h, host.hostId)}?includeLabels=1`);
    for (const runner of up) paths.push(`/api/runners/${runner.id}`, `/api/runners/${runner.id}/evidence`);
    for (const path of paths) await get(path);
    expect((await get("/api/state")) === 200).toBe(true);

    const hashes = h.db.query<{ token_hash: string }, []>("SELECT token_hash FROM hosts").all().map((row) => row.token_hash);
    expect(hashes).toHaveLength(2);
    const jit = h.github.jitCalls.map((call) => `fake-jit-config-for-${call.name}`);
    expect(jit.length).toBeGreaterThanOrEqual(2);
    const everything = [...bodies, ...h.logs].join("\n");
    expect(everything.length).toBeGreaterThan(5_000);
    for (const secret of [...hosts.map((host) => host.token), ...hashes, ...jit]) expect(everything).not.toContain(secret);
    // The exports name hosts by a replacement, and withhold their labels unless asked.
    const exported = (await h.json(h.operator("GET", "/api/evidence/qualification"))) as Record<string, unknown>;
    const text = JSON.stringify(exported);
    for (const host of hosts) {
      // As a label and as a name: a runner's own name, which GitHub shows too, is built from its host's name as it always was.
      expect(text).not.toContain(`"${host.deploymentLabel}"`);
      expect(text).not.toContain(`"${host.name}"`);
    }
    expect(text).toContain("host-1");
    expect(text).toContain("host-2");
    expect(JSON.stringify(await h.json(h.operator("GET", "/api/evidence/qualification?includeLabels=1")))).toContain(`"${hosts[0]!.deploymentLabel}"`);
  });

  test("nothing in the product names a deployment platform", () => {
    const root = join(import.meta.dir, "..", "..");
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory() ? (entry.name === "node_modules" ? [] : files(join(dir, entry.name))) : /\.(ts|tsx|css|html)$/.test(entry.name) ? [join(dir, entry.name)] : []
      );
    const sources = ["src", "shared", "worker", "frontend/src"].flatMap((dir) => files(join(root, dir)));
    expect(sources.length).toBeGreaterThan(200);
    // The one platform the documents describe a deployment on; built from parts so that this file does not name it either.
    const platform = new RegExp(["ho", "la"].join(""), "i");
    expect(sources.filter((file) => platform.test(readFileSync(file, "utf8")))).toEqual([]);
  });
});

describe("setting up and removing a host (009)", () => {
  const call = (h: Harness, method: string, path: string, token?: string, body?: unknown) =>
    h.app.request(path, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

  test("hello and leave answer a host's own credential only, and a host can ask about itself alone", async () => {
    const h = createHarness();
    await selectRepo(h);
    const [a, b] = await pairHosts(h, ["mac", "linux-x64"]);
    for (const token of [undefined, "nonsense", `${a!.token}x`]) {
      expect((await call(h, "GET", "/worker/v1/hello", token)).status).toBe(401);
      expect((await call(h, "POST", "/worker/v1/leave", token, { action: "unpair", force: true })).status).toBe(401);
    }
    // Neither request names a host: the credential is the only thing that says which.
    expect(((await (await call(h, "GET", "/worker/v1/hello", a!.token)).json()) as { hostId: string }).hostId).toBe(a!.hostId);
    expect(await (await call(h, "POST", "/worker/v1/leave", a!.token, { action: "unpair", hostId: b!.hostId })).json()).toEqual({ unpaired: true });
    const hosts = (await h.json(h.operator("GET", "/api/state"))).hosts as Array<{ id: string }>;
    expect(hosts.map((host) => host.id)).toEqual([b!.hostId]);
    // The other host still serves, and the one that left is answered no more.
    expect((await call(h, "GET", "/worker/v1/hello", b!.token)).status).toBe(200);
    expect((await call(h, "GET", "/worker/v1/hello", a!.token)).status).toBe(401);
  });

  test("a host that holds a runner is not unpaired unless the request says the jobs may end", async () => {
    const h = createHarness();
    await selectRepo(h);
    const [host] = await pairHosts(h, ["mac"]);
    const token = host!.token;
    await enable(h, token, 1, 1, host!.hostId);
    await bringUp(h, token);
    const drained = (await (await call(h, "POST", "/worker/v1/leave", token, { action: "drain" })).json()) as { runners: number };
    expect(drained.runners).toBeGreaterThan(0);
    const refused = await call(h, "POST", "/worker/v1/leave", token, { action: "unpair" });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toBe("not_drained");
    expect(await (await call(h, "POST", "/worker/v1/leave", token, { action: "unpair", force: true })).json()).toEqual({ unpaired: true });
    expect((await call(h, "GET", "/worker/v1/hello", token)).status).toBe(401);
  });

  test("a host that leaves while GitHub cannot confirm that a runner's registration is removed leaves nothing registered there in the end", async () => {
    const h = createHarness();
    await selectRepo(h);
    const [host] = await pairHosts(h, ["mac"]);
    await enable(h, host!.token, 1, 1, host!.hostId);
    const [runner] = await bringUp(h, host!.token);
    expect(h.github.runners.size).toBe(1);
    // The runner has ended and its container is gone; GitHub does not answer, so its registration is not confirmed removed.
    // Unpairing in the dashboard waits for that; a host removing itself is not asked to wait.
    h.github.unreachable = true;
    h.db.run("UPDATE runners SET state = 'failed', ended_at = ?, container_removed = 1, registration_retired = 0 WHERE id = ?", [h.clock.now(), runner!.id]);
    expect((await h.operator("DELETE", hostPath(h, host!.hostId))).status).toBe(409);
    expect(await (await call(h, "POST", "/worker/v1/leave", host!.token, { action: "drain" })).json()).toEqual({ runners: 0, busy: [] });
    expect(await (await call(h, "POST", "/worker/v1/leave", host!.token, { action: "unpair" })).json()).toEqual({ unpaired: true });
    expect((await call(h, "GET", "/worker/v1/hello", host!.token)).status).toBe(401);
    expect(h.github.runners.size).toBe(1);
    // GitHub answers again: the registration of the host that went is withdrawn, and recorded as confirmed.
    h.github.unreachable = false;
    h.clock.advance(2 * 60_000);
    await h.reconciler.tick();
    expect(h.github.runners.size).toBe(0);
    expect(h.db.query("SELECT registration_retired FROM runners WHERE id = ?").get(runner!.id)).toEqual({ registration_retired: 1 });
  });

  test("asking again after leaving is answered as any request without a pairing: it removes nothing more, of this host or another", async () => {
    const h = createHarness();
    await selectRepo(h);
    const [a, b] = await pairHosts(h, ["mac", "linux-x64"]);
    expect((await call(h, "POST", "/worker/v1/leave", a!.token, { action: "unpair" })).status).toBe(200);
    for (const body of [{ action: "unpair" }, { action: "unpair", force: true }, { action: "drain" }]) {
      expect((await call(h, "POST", "/worker/v1/leave", a!.token, body)).status).toBe(401);
    }
    expect(((await h.json(h.operator("GET", "/api/state"))).hosts as Array<{ id: string }>).map((host) => host.id)).toEqual([b!.hostId]);
  });

  test("the pairing offer is the operator's alone, and neither the token nor the setup line is logged or stored", async () => {
    const h = createHarness();
    expect((await h.app.request("/api/pairing", { method: "POST", body: "{}" })).status).toBe(401);
    const offer = await h.json(h.operator("POST", "/api/pairing", {}));
    expect(h.logs.join("\n")).not.toContain(offer.token);
    const stored = JSON.stringify(h.db.query("SELECT * FROM pairing_codes").all());
    expect(stored).not.toContain(offer.token);
    expect(offer.command).not.toContain(offer.token);
  });
});

describe("scale set credentials (011, FR-053)", () => {
  test("no admin, registration or queue token and no one-job configuration reaches a log line, a refusal or a thrown error", async () => {
    const github = new FakeGitHub();
    github.grantOrgRunners();
    const group = await github.createRunnerGroup(7, "octo", { name: "Running Man", repositoryIds: [1] });
    if (!group.ok) throw new Error("no group");
    const fake = github.actions;
    const lines: string[] = [];
    const logger = createLogger("debug", (line) => lines.push(line));
    const thrown: string[] = [];
    const port = createScaleSetPort({
      version: "0.0.0-test",
      clock: { now: fake.now },
      sleep: async () => {},
      fetch: fake.fetch,
      serviceAddressRefusal: (address) => github.serviceAddressRefusal(address),
      credentials: { installationToken: async (id) => ({ token: fake.issueInstallationToken(id!), expiresAt: fake.now() + 3_600_000, permissions: {} }) },
      log: (entry) => logger.debug("github_scale_set_request", { ...entry }),
    });
    const place: ScaleSetPlace = { kind: "organization", installationId: 7, org: "octo", groupId: group.value.id };
    const results: unknown[] = [];
    const call = async <T>(run: () => Promise<T>): Promise<T | undefined> => {
      try {
        const result = await run();
        results.push(result);
        return result;
      } catch (error) {
        thrown.push(String((error as Error).stack ?? error));
        return undefined;
      }
    };
    const set = await call(() => port.createScaleSet(place, { name: "arm", runnerGroupId: group.value.id }));
    if (!set?.ok) throw new Error("no scale set");
    const session = await call(() => port.openSession(place, set.value.id, "test"));
    if (!session?.ok) throw new Error("no session");
    const job = fake.queueJob("octo/private-repo", "arm");
    await call(() => port.nextMessage(session.value, { lastMessageId: 0, maxCapacity: 1 }));
    await call(() => port.acquireJobs(session.value, [job.requestId]));
    const registration = await call(() => port.generateScaleSetJitConfig(place, set.value.id, { name: "rm-a" }));
    if (!registration?.ok) throw new Error("no configuration");
    // Refusals of every kind, and answers that cannot be read while they hold a credential.
    await call(() => port.openSession(place, set.value.id, "second"));
    await call(() => port.generateScaleSetJitConfig(place, set.value.id, { name: "rm-a" }));
    fake.expireQueueTokens();
    fake.expireAdminTokens();
    await call(() => port.nextMessage(session.value, { lastMessageId: 0, maxCapacity: 1 }));
    fake.inject.push({ when: (_, url) => url.pathname.endsWith("/generatejitconfig"), respond: () => new Response(`{"runner":{},"encodedJITConfig":"${registration.value.jitConfig}"}`) });
    await call(() => port.generateScaleSetJitConfig(place, set.value.id, { name: "rm-b" }));
    fake.inject.push({ when: (_, url) => url.pathname.endsWith("/sessions"), respond: () => new Response(`{"messageQueueAccessToken":"${fake.secrets.at(-1)}"`) });
    await call(() => port.openSession(place, set.value.id, "third"));
    fake.registrationDelay = { uses: 99, status: 403 };
    await call(() => port.connect(place, { fresh: true }));
    await call(() => port.acquireJobs(session.value, ["not-a-number"]));

    // The configuration goes to the caller and nowhere else.
    const refusals = results.filter((result) => (result as { ok: boolean }).ok === false).map((result) => JSON.stringify(result));
    expect(refusals.length).toBeGreaterThanOrEqual(5);
    expect(lines.length).toBeGreaterThan(10);
    expect(fake.secrets).toContain(registration.value.jitConfig);
    for (const text of [...lines, ...refusals, ...thrown]) {
      for (const secret of fake.secrets) expect(text).not.toContain(secret);
      expect(holdsSecret(text)).toBe(false);
    }
  });
});
