/**
 * Secrets of a scale set (011 slice B1, T032): the registration token, the Actions service's admin token, the
 * queue token and the one-job runner configuration. None of them is stored, logged, returned to an operator or
 * put in an error; the configuration reaches its host in the answer to the host's own claim and nowhere else.
 * SIMULATED against the stand-in; nothing here was validated live.
 */
import { describe, expect, test } from "bun:test";
import { claim, pollMac, report } from "../support";
import { finish, NAME, restart, runnersOf, theSet, turn, withScaleSet, type S } from "../scale-set-support";

/** Every row of every table, as text. */
function everythingStored(s: Pick<S, "h">): string {
  const tables = s.h.db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'").all();
  return tables.map(({ name }) => `${name}: ${JSON.stringify(s.h.db.query(`SELECT * FROM "${name}"`).all())}`).join("\n");
}

describe("no secret of a scale set is kept or shown anywhere (SIMULATED)", () => {
  test("through a job, a failure of every call, a hold, a restart and a removal: logs, every table, every operator answer and every command to a host", async () => {
    let s = await withScaleSet();
    // What the code hands to the logger, before the logger scrubs anything: a secret must not get that far.
    const handed: string[] = [];
    const tap = (h: S["h"]) => {
      for (const level of ["debug", "info", "warn", "error"] as const) {
        const through = h.core.log[level].bind(h.core.log);
        h.core.log[level] = (event: string, fields?: Record<string, unknown>) => (handed.push(JSON.stringify([event, fields ?? {}])), through(event, fields as never));
      }
    };
    tap(s.h);
    /** After every step: no secret issued so far is in any table at this moment, nor was handed to the logger. */
    const nothingKept = (step: string) => {
      const stored = everythingStored(s);
      const logged = handed.join("\n");
      for (const secret of new Set(s.h.github.actions.secrets)) expect([step, stored.includes(secret), logged.includes(secret)]).toEqual([step, false, false]);
    };
    const answers: string[] = [];
    const ask = async (method: string, path: string, body?: unknown) => {
      const response = await s.h.operator(method, path, body);
      answers.push(`${method} ${path} ${response.status} ${await response.text()}`);
    };
    const lookAround = async () => {
      const set = theSet(s.h);
      for (const path of ["/api/state", "/api/scale-sets", `/api/scale-sets/${set.id}/jobs`, `/api/targets/${s.acme.id}/mode`, "/api/activity?window=1h"]) await ask("GET", path);
      for (const runner of runnersOf(s.h, false)) {
        await ask("GET", `/api/runners/${runner.id}`);
        await ask("GET", `/api/runners/${runner.id}/evidence`);
      }
    };

    // A job, with its host's exchange kept: what it is told, and what its claim answers.
    s.h.github.actions.jobRunsMs = null;
    const job = s.h.github.actions.queueJob("acme/api", NAME);
    await s.service.stepAll();
    await s.h.reconciler.tick();
    const host = s.f.hosts()[0]!;
    const command = await pollMac(s.h, host.token, s.maximum, s.f.running.get(host.hostId)!.map((runner) => runner.id));
    expect(command.command).toBe("start");
    const claimed = await claim(s.h, host.token, command.runner);
    expect(claimed.status).toBe(200);
    const claimText = await claimed.text();
    nothingKept("claim");
    await report(s.h, host.token, command.runner.id, { type: "container_started", containerId: `c-${command.runner.id}` });
    s.f.running.get(host.hostId)!.push(command.runner);
    nothingKept("container started");
    s.h.github.goOnline(command.runner.name);
    await turn(s, 2);
    nothingKept("online");
    await lookAround();

    // Every kind of call fails once, with a body that itself carries a token-like text.
    const LEAK = "ghs_LEAKEDleakedLEAKEDleakedLEAKEDleaked00";
    for (const part of ["/q/", "/sessions", "generatejitconfig", "runnerscalesets", "registration-token"]) {
      s.h.github.actions.inject.push({ when: (_request, url) => url.pathname.includes(part), respond: () => new Response(JSON.stringify({ message: `refused ${LEAK}`, token: LEAK }), { status: 500 }) });
    }
    s.h.github.actions.queueJob("acme/web", NAME);
    for (let i = 0; i < 8; i++) {
      s.h.clock.advance(45_000);
      await turn(s);
      nothingKept("failing calls");
    }
    await lookAround();
    await ask("POST", `/api/scale-sets/${theSet(s.h).id}/recreate`, { confirm: true });
    await ask("POST", `/api/scale-sets/${theSet(s.h).id}/clear`, {});
    await ask("POST", `/api/targets/${s.acme.id}/scale-sets`, { kind: "linux/arm64/docker-container" });

    // A restart, the job's end, and the removal.
    s = restart(s);
    tap(s.h);
    await turn(s, 2);
    nothingKept("restart");
    await finish(s, job.requestId);
    for (let i = 0; i < 6; i++) {
      s.h.clock.advance(30_000);
      await turn(s);
    }
    await lookAround();
    await ask("DELETE", `/api/scale-sets/${theSet(s.h).id}`, { force: true });
    await turn(s, 3);
    await ask("GET", "/api/state");

    const secrets = [...new Set(s.h.github.actions.secrets)];
    // Each kind was really issued: registration token, admin token, queue token, runner configuration.
    expect(secrets.length).toBeGreaterThanOrEqual(4);
    const configurations = secrets.filter((secret) => claimText.includes(secret));
    // The configuration reached its host in the answer to its claim...
    expect(configurations).toHaveLength(1);
    // ...and was not in the command that told it to start.
    expect(JSON.stringify(command)).not.toContain(configurations[0]!);

    nothingKept("removal");
    const places: Record<string, string> = {
      logs: s.h.logs.join("\n"),
      handed: handed.join("\n"),
      stored: everythingStored(s),
      answers: answers.join("\n"),
      command: JSON.stringify(command),
    };
    expect(places.logs!.length).toBeGreaterThan(1000);
    expect(places.answers).toContain("scaleSets");
    for (const [place, text] of Object.entries(places)) {
      for (const secret of secrets) expect([place, text.includes(secret)]).toEqual([place, false]);
      // Nothing of a refusal's body either: only a code is kept of it.
      expect([place, text.includes(LEAK)]).toEqual([place, false]);
    }
    // The configuration is not kept in memory beyond the claim: nothing of the service's state holds it.
    expect(JSON.stringify([...s.h.core.scaleSets.held.values()].map((held) => ({ ...held, session: null, poll: null })))).not.toContain(configurations[0]!);
  });

  test("a second claim of the same launch is refused and does not return the configuration again", async () => {
    const s = await withScaleSet();
    s.h.github.actions.jobRunsMs = null;
    s.h.github.actions.queueJob("acme/api", NAME);
    await s.service.stepAll();
    await s.h.reconciler.tick();
    const host = s.f.hosts()[0]!;
    const command = await pollMac(s.h, host.token, s.maximum, s.f.running.get(host.hostId)!.map((runner) => runner.id));
    const first = await claim(s.h, host.token, command.runner);
    expect(first.status).toBe(200);
    const second = await claim(s.h, host.token, command.runner);
    expect(second.status).not.toBe(200);
    const text = await second.text();
    for (const secret of s.h.github.actions.secrets) expect(text.includes(secret)).toBe(false);
    expect(s.h.github.actions.requests.filter((request) => request.path.includes("generatejitconfig"))).toHaveLength(1);
  });
});
