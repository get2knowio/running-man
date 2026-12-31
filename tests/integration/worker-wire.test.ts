/**
 * The worker's wire is the release before's (011, FR-051 and FR-052): scale sets change nothing a host sends or
 * is sent, so no worker release is needed. A runner started for a scale set reaches its host through the same
 * poll and the same claim, with the same keys.
 */
import { describe, expect, test } from "bun:test";
import { join } from "path";
import { DEFAULT_RUNNER_IMAGE } from "../../shared/runner-image";
import { getSettings } from "../../src/db/settings";
import { claim, pollMac } from "../support";
import { NAME, runnersOf, withScaleSet } from "../scale-set-support";

const ROOT = join(import.meta.dir, "../..");
const keys = (value: unknown): string[] => Object.keys(value as Record<string, unknown>).sort();

/** The members of a union of string literals or of object types, as the source declares it. */
async function declaration(name: string): Promise<string> {
  const source = await Bun.file(join(ROOT, "shared/protocol.ts")).text();
  const from = source.indexOf(`export type ${name} =`) >= 0 ? source.indexOf(`export type ${name} =`) : source.indexOf(`export interface ${name} `);
  expect(from).toBeGreaterThanOrEqual(0);
  const next = source.slice(from + 10).search(/\nexport /);
  return source.slice(from, next < 0 ? undefined : from + 10 + next);
}

describe("the worker's wire with scale sets on", () => {
  const CODES = ["unauthorized", "invalid_request", "body_too_large", "rate_limited", "pairing_invalid", "pairing_expired", "pairing_used", "host_already_paired", "machine_already_paired", "label_taken", "name_taken", "host_ceiling", "offering_not_native", "verification_failed", "launch_already_claimed", "launch_expired", "wrong_host", "unknown_runner", "repo_not_private", "repo_renamed", "runner_access_missing", "github_unavailable", "reconcile_required", "superseded", "unknown_reconciliation"];

  test("the error codes a worker may be answered with are those of the release before: none was added", async () => {
    const codes = [...(await declaration("WorkerErrorCode")).matchAll(/\| "([a-z_]+)"/g)].map((match) => match[1]!);
    expect(codes).toEqual(CODES);
  });

  test("a poll is answered with one of the commands of the release before: none was added", async () => {
    const commands = [...(await declaration("PollResponse")).matchAll(/command: "([a-z_]+)"/g)].map((match) => match[1]!);
    expect(commands).toEqual(["none", "start", "stop", "retire", "cleanup", "resync", "check"]);
  });

  test("a claim refused because the job went away is answered with a code the release before has", async () => {
    const s = await withScaleSet();
    const host = s.f.hosts()[0]!;
    const job = s.h.github.actions.queueJob("acme/api", NAME);
    await s.service.stepAll();
    await s.h.reconciler.tick();
    const command = await pollMac(s.h, host.token, s.maximum, s.f.running.get(host.hostId)!.map((runner) => runner.id));
    s.h.github.actions.cancelJob(job.requestId);
    await s.service.stepAll();
    const answer = await claim(s.h, host.token, command.runner);
    expect(answer.status).toBe(409);
    const body = (await answer.json()) as Record<string, unknown>;
    expect(CODES).toContain(String(body.error));
    expect(JSON.stringify(body)).not.toContain("jitConfig");
    expect(runnersOf(s.h, false).at(-1)).toMatchObject({ state: "failed", github_runner_id: null });
    expect(runnersOf(s.h, false).at(-1)!.state_reason).toStartWith("no_job_assigned:");
  });

  test("a start for a scale set's runner and the answer to its claim carry the keys a standing runner's carry, and no other", async () => {
    const s = await withScaleSet();
    const host = s.f.hosts()[0]!;
    s.h.github.actions.queueJob("acme/api", NAME);
    await s.service.stepAll();
    await s.h.reconciler.tick();
    const [row] = runnersOf(s.h);
    expect(row).toMatchObject({ state: "requested" });
    const command = await pollMac(s.h, host.token, s.maximum, s.f.running.get(host.hostId)!.map((runner) => runner.id));
    expect(command.command).toBe("start");
    expect(keys(command)).toEqual(["command", "runner"]);
    // `StartRunner` of the release before, key for key.
    expect(keys(command.runner)).toEqual(["id", "imageRef", "labels", "launchExpiresAt", "launchId", "name", "offering"]);
    expect(command.runner.id).toBe(row!.id);
    // The one server-wide runner image (#120), which follows the release while the operator has named none: the image
    // the standing runners beside it were started from, and not GitHub's own by its moving tag.
    expect(command.runner.imageRef).toBe(getSettings(s.h.db).runnerImage);
    expect(command.runner.imageRef).toBe(DEFAULT_RUNNER_IMAGE);
    expect(s.h.db.query("SELECT DISTINCT image_ref FROM runners").all()).toEqual([{ image_ref: DEFAULT_RUNNER_IMAGE }]);
    // Nothing of the one-job configuration is in what the host is told to start: it is in the answer to its claim only,
    // from where the worker hands it to the container by its environment, as for any runner (the launch script of
    // #116 and the CPU hints of #123 are the worker's, and are given what this command gives them and no more).
    expect(JSON.stringify(command)).not.toMatch(/jit|config|token/i);
    const answer = await claim(s.h, host.token, command.runner);
    expect(answer.status).toBe(200);
    const body = (await answer.json()) as Record<string, unknown>;
    expect(keys(body)).toEqual(["imageId", "jitConfig", "name"]);
    expect(typeof body.jitConfig).toBe("string");
  });
});
