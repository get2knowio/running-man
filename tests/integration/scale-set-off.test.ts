/**
 * With SCALE_SETS off, nothing of 011 runs (T018), and with it on, what one scale set adds to the requests made
 * of GitHub (slice B1). SIMULATED: these are the requests the logic makes against the stand-in, counted over one
 * simulated hour. They say nothing about GitHub's limits, which nobody has measured for the Actions service.
 *
 * The numbers under MAIN were produced by running `tests/request-hour-support.ts`, unchanged, in a checkout of
 * main at 1a27360 (0.12.0 and the change after it: the server-wide runner image, the macOS guest kind, the worker's
 * update from the dashboard). The counts are to the last digit those of main at 441f9f9 (0.9.1) and 656f5fc (0.9.2),
 * which this file held before; the digests are new, because main stores more than it did (the tables and columns
 * of migration 11, the runner image of the release). When main changes what it asks of GitHub or what it stores,
 * run it there again and replace them. Run there again at 49f3dfe (the update flow, the home page, the host card,
 * macOS guests, a host low on space, the job observer's last known waiting): the three digests and every count are
 * the same.
 *
 * The digests take in the version the release states (the default runner image carries it), so they move with
 * every release. For 0.13.0 they were taken in a checkout of main at 1a27360 whose `package.json` alone was
 * changed to say 0.13.0: with 0.12.0 there it gave the three digests this file held before, with 0.13.0 these,
 * and the counts did not change. For 0.13.1 the same was done: 0.13.0 there gave the digests this file held, 0.13.1
 * gave these, and the counts did not change. For 0.14.0 again: 0.13.1 there gave the digests this file held, 0.14.0
 * gave these, and the counts did not change. And for 0.14.1, 0.14.2, 0.15.0, 0.15.1 and 0.15.2, the same way.
 */
import { describe, expect, test } from "bun:test";
import { listScaleSets } from "../../src/db/scale-sets";
import { listTargets } from "../../src/db/targets";
import { createScaleSetService } from "../../src/core/scale-set-session";
import { LINUX_ARM64 } from "../../shared/offerings";
import { hour, type HourOptions } from "../request-hour-support";

const MAIN: Record<number, { total: number; rest: Record<string, number>; trace: string }> = {
  1: {
    total: 693,
    rest: { checkRunnerAccess: 60, deleteRunner: 3, findJobForRunner: 3, findJobsForRunners: 3, generateJitConfig: 3, getApp: 12, getRepo: 63, getRunner: 3, listInstallations: 12, listRunJobs: 18, listRunners: 381, listRuns: 132 },
    trace: "ee61c5504a7c2cfcd449e3fa587ed885d1b60819b2133a3b93b7d7f029bfdfbf",
  },
  3: {
    total: 1388,
    rest: { checkRunnerAccess: 60, deleteRunner: 3, findJobForRunner: 3, findJobsForRunners: 3, generateJitConfig: 3, getApp: 12, getRepo: 63, getRunner: 3, getRunnerGroup: 60, listInstallations: 12, listRepos: 60, listRunJobs: 18, listRunnerGroupRepositories: 60, listRunners: 756, listRuns: 272 },
    trace: "78bfa2af4222dc5f93250bac267372f0632b4b7dc06bceac540f01e7fd79d5cf",
  },
  10: {
    total: 1437,
    rest: { checkRunnerAccess: 60, deleteRunner: 3, findJobForRunner: 3, findJobsForRunners: 3, generateJitConfig: 3, getApp: 12, getRepo: 63, getRunner: 3, getRunnerGroup: 60, listInstallations: 12, listRepos: 60, listRunJobs: 18, listRunnerGroupRepositories: 60, listRunners: 756, listRuns: 321 },
    trace: "89437ec430aeddf55a9369f257f2662f30558e5da3c89036e4b9dcaab904a851",
  },
};

describe("with the switch off, an hour is the hour main has (SIMULATED)", () => {
  for (const repositories of [1, 3, 10]) {
    test(`${repositories} repositor${repositories === 1 ? "y" : "ies"}: the same requests at the same moments, the same rows stored, and none to the Actions service`, async () => {
      const off = await hour(repositories);
      expect(off.rest).toEqual(MAIN[repositories]!.rest);
      expect(off.total).toBe(MAIN[repositories]!.total);
      // Every REST request in order with its moment and installation, and every row of every table main has.
      expect(off.trace).toBe(MAIN[repositories]!.trace);
      expect(off.h.github.actions.requests).toEqual([]);
      expect(listScaleSets(off.h.db)).toEqual([]);
      expect(listTargets(off.h.db).map((target) => target.mode)).toEqual(listTargets(off.h.db).map(() => "registration"));
    }, 60_000);

    test(`${repositories} repositor${repositories === 1 ? "y" : "ies"}: switched on with no scale set created, the hour is the same hour`, async () => {
      const on = await hour(repositories, { SCALE_SETS: "true" });
      expect(on.rest).toEqual(MAIN[repositories]!.rest);
      expect(on.trace).toBe(MAIN[repositories]!.trace);
      expect(on.h.github.actions.requests).toEqual([]);
    }, 60_000);
  }
});

/**
 * The same hour with each account held to one standing runner, so that there is room beside them, and with it
 * a scale set for the organization: one of its jobs every twenty minutes, run for five. The session loop is
 * given a turn every 50 simulated seconds, which is how long GitHub is reported to hold an empty poll.
 */
const room: HourOptions["prepare"] = async (h) => {
  for (const target of listTargets(h.db)) {
    const changed = await h.operator("PUT", `/api/targets/${target.id}`, { max: 1 });
    if (changed.status !== 200) throw new Error(`max failed: ${changed.status}`);
  }
};
function withScaleSet(): HourOptions {
  let service: ReturnType<typeof createScaleSetService>;
  let running: string | null = null;
  return {
    async prepare(h, hosts) {
      await room!(h, hosts);
      h.github.actions.wait = async () => {};
      h.github.actions.jobRunsMs = null;
      const acme = listTargets(h.db).find((target) => target.account === "acme")!;
      const created = await h.operator("POST", `/api/targets/${acme.id}/scale-sets`, { kind: LINUX_ARM64 });
      if (created.status !== 201) throw new Error(`create failed: ${created.status} ${await created.text()}`);
      const beside = await h.operator("POST", `/api/targets/${acme.id}/mode`, { mode: "beside", confirm: true });
      if (beside.status !== 200) throw new Error(`mode failed: ${beside.status}`);
      service = createScaleSetService(h.core);
      await service.stepAll();
      await hosts.pass(60_000);
      h.github.actions.requests.length = 0;
    },
    async each(h, hosts, second) {
      const inCycle = second % 1200;
      if (inCycle === 300) running = h.github.actions.queueJob("acme/repo-1", "running-man-linux-arm64").requestId;
      if (inCycle === 660 && running !== null) {
        const job = h.github.actions.jobs.get(running)!;
        const runner = job.runnerId === null ? null : h.github.actions.runners.get(job.runnerId);
        const rest = runner ? [...h.github.workflowJobs.values()].find((entry) => entry.runnerName === runner.name && entry.status === "in_progress") : undefined;
        h.github.actions.finishJob(running);
        if (rest) await hosts.finish(rest.id);
        running = null;
      }
      // A message ends a held poll at once; an empty one is held for 50 seconds.
      if (second % 50 === 0 || inCycle === 300 || inCycle === 310 || inCycle === 660 || inCycle === 670) await service.stepAll();
    },
  };
}
const kinds = (requests: Array<{ method: string; path: string; host: string }>) => {
  const counted: Record<string, number> = {};
  for (const request of requests) {
    const kind =
      request.host === "rest"
        ? "rest: registration token"
        : request.path.startsWith("/q/")
          ? request.method === "GET"
            ? "poll"
            : "acknowledge"
          : request.path.includes("generatejitconfig")
            ? "runner configuration"
            : request.path.includes("/sessions")
              ? request.method === "PATCH"
                ? "refresh session"
                : "session"
              : request.path.includes("acquirejobs")
                ? "acquire"
                : /agents\/\d+/.test(request.path)
                  ? request.method === "DELETE"
                    ? "remove runner"
                    : "read runner"
                  : "read scale set";
    counted[kind] = (counted[kind] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(counted).sort());
};

describe("what one scale set adds to an hour (SIMULATED)", () => {
  test("1 repository: there is no organization to give a scale set to, so switched on the hour is main's hour", async () => {
    const on = await hour(1, { SCALE_SETS: "true" });
    expect(on.rest).toEqual(MAIN[1]!.rest);
    expect(on.h.github.actions.requests).toEqual([]);
  }, 60_000);

  for (const repositories of [3, 10]) {
    test(`${repositories} repositories: three scale-set jobs in the hour; REST as without it but for its own runners, and a bounded number of calls to the Actions service`, async () => {
      const without = await hour(repositories, {}, { prepare: room });
      const on = await hour(repositories, { SCALE_SETS: "true" }, withScaleSet());
      const set = listScaleSets(on.h.db)[0]!;
      // The three jobs ran, each on a runner of its own.
      expect(on.h.db.query("SELECT COUNT(*) AS n FROM scale_set_jobs WHERE state = 'completed'").get()).toEqual({ n: 3 });
      expect(on.h.db.query("SELECT COUNT(*) AS n FROM runners WHERE scale_set_id = ? AND state = 'finished' AND job_id IS NOT NULL").get(set.id)).toEqual({ n: 3 });

      const actions = kinds(on.h.github.actions.requests);
      const difference: Record<string, number> = {};
      for (const method of new Set([...Object.keys(without.rest), ...Object.keys(on.rest)])) {
        const more = (on.rest[method] ?? 0) - (without.rest[method] ?? 0);
        if (more !== 0) difference[method] = more;
      }
      expect({ repositories, restWithout: without.total, restWith: on.total, restDifference: difference, actions }).toEqual(EXPECTED[repositories]!);
      // Whatever the numbers: the calls to the Actions service do not grow with the repositories served.
      expect(Object.values(actions).reduce((sum, count) => sum + count, 0)).toBeLessThanOrEqual(200);
    }, 120_000);
  }
});

const EXPECTED: Record<number, { repositories: number; restWithout: number; restWith: number; restDifference: Record<string, number>; actions: Record<string, number> }> = {
  3: { repositories: 3, restWithout: 1397, restWith: 1457, restDifference: { findJobsForRunners: 3, listRunJobs: 12, listRunners: 46, retireIdleRunner: -1 }, actions: { acknowledge: 9, poll: 81, "read runner": 3, "read scale set": 84, "remove runner": 3, "rest: registration token": 2, "runner configuration": 3 } },
  10: { repositories: 10, restWithout: 1451, restWith: 1485, restDifference: { findJobForRunner: -7, findJobsForRunners: 3, listRunJobs: 5, listRunners: 34, retireIdleRunner: -1 }, actions: { acknowledge: 9, poll: 81, "read runner": 3, "read scale set": 84, "remove runner": 3, "rest: registration token": 2, "runner configuration": 3 } },
};
