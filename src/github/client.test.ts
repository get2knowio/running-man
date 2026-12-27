import { describe, expect, test } from "bun:test";
import { createOctokitGitHub, MISSING_ACTIONS, MISSING_ADMINISTRATION, MISSING_REPOSITORY } from "./client";

interface Call {
  method: string;
  path: string;
  body: any;
}

function setup(respond: (call: Call) => Response, administration = "write") {
  const calls: Call[] = [];
  const github = createOctokitGitHub(
    {
      installationToken: async () => ({ token: "t", expiresAt: 0, permissions: { administration } }),
      forgetToken: () => {},
    },
    {
      fetch: (async (url: string, init: RequestInit) => {
        const parsed = new URL(url);
        const call = {
          method: init.method!,
          path: parsed.pathname,
          body: typeof init.body === "string" ? JSON.parse(init.body) : null,
        };
        calls.push(call);
        return respond(call);
      }) as typeof fetch,
    }
  );
  return { github, calls };
}

const notFound = () => Response.json({ message: "Not Found" }, { status: 404 });

describe("Octokit GitHubPort", () => {
  test("requests a repository-scoped just-in-time configuration", async () => {
    const { github, calls } = setup(() => Response.json({ runner: { id: 9 }, encoded_jit_config: "abc" }, { status: 201 }));
    expect(await github.generateJitConfig("o/r", { name: "rm-x", labels: ["self-hosted"] })).toEqual({ jitConfig: "abc", runnerId: 9 });
    expect(calls).toEqual([
      {
        method: "POST",
        path: "/repos/o/r/actions/runners/generate-jitconfig",
        body: { name: "rm-x", labels: ["self-hosted"], runner_group_id: 1, work_folder: "_work" },
      },
    ]);
  });

  test("treats a missing runner as gone", async () => {
    const { github } = setup(notFound);
    expect(await github.getRunner("o/r", 1)).toBeNull();
    await github.deleteRunner("o/r", 1);
  });

  test("names the missing permissions", async () => {
    expect(await setup(notFound).github.checkRunnerAccess("o/r")).toEqual({ ok: false, missing: [MISSING_ADMINISTRATION, MISSING_ACTIONS] });
    const readOnly = setup(() => Response.json({ total_count: 0, runners: [], workflow_runs: [] }), "read");
    expect(await readOnly.github.checkRunnerAccess("o/r")).toEqual({ ok: false, missing: [MISSING_ADMINISTRATION] });
    const full = setup(() => Response.json({ total_count: 0, runners: [], workflow_runs: [] }));
    expect(await full.github.checkRunnerAccess("o/r")).toEqual({ ok: true, missing: [] });
  });

  test("lists private repositories and finds the job a runner took", async () => {
    const { github } = setup(({ path }) => {
      if (path === "/installation/repositories") {
        return Response.json({
          total_count: 2,
          repositories: [
            { id: 1, full_name: "o/a", private: true },
            { id: 2, full_name: "o/b", private: false },
          ],
        });
      }
      if (path === "/repos/o/a/actions/runs") return Response.json({ total_count: 1, workflow_runs: [{ id: 5 }] });
      return Response.json({ total_count: 1, jobs: [{ id: 6, runner_name: "rm-x", html_url: "u", conclusion: null }] });
    });
    expect(await github.listPrivateRepos()).toEqual([{ id: 1, fullName: "o/a", private: true }]);
    expect(await github.findJobForRunner("o/a", "rm-x")).toEqual({ runId: 5, jobId: 6, url: "u", conclusion: null });
    expect(await github.findJobForRunner("o/a", "other", 5)).toBeNull();
  });

  test("reports a revoked installation as missing access", async () => {
    const refused = (status: number) => ({
      installationToken: async () => {
        throw Object.assign(new Error("token request failed"), { status });
      },
      forgetToken: () => {},
    });
    for (const status of [401, 403, 404]) {
      const github = createOctokitGitHub(refused(status));
      expect(await github.checkRunnerAccess("o/r")).toEqual({ ok: false, missing: [MISSING_REPOSITORY] });
      expect(await github.getRepo(1)).toBeNull();
      // Not knowing is not the same as the runner being gone.
      expect(github.getRunner("o/r", 1)).rejects.toThrow();
    }
    expect(createOctokitGitHub(refused(500)).checkRunnerAccess("o/r")).rejects.toThrow();
  });

  test("notices a revoked installation behind a cached token", async () => {
    let cached = true;
    const github = createOctokitGitHub(
      {
        installationToken: async () => {
          if (!cached) throw Object.assign(new Error("token request failed"), { status: 404 });
          return { token: "t", expiresAt: 0, permissions: {} };
        },
        forgetToken: () => (cached = false),
      },
      { fetch: (async () => Response.json({ message: "Bad credentials" }, { status: 401 })) as unknown as typeof fetch }
    );
    expect(await github.checkRunnerAccess("o/r")).toEqual({ ok: false, missing: [MISSING_REPOSITORY] });
  });

  test("does not take a rate limit for missing access, nor a partial list for a missing repository", async () => {
    const limits: Array<Record<string, string>> = [{ "x-ratelimit-remaining": "0" }, { "retry-after": "60" }];
    for (const headers of limits) {
      const limited = setup(() => Response.json({ message: "Forbidden" }, { status: 403, headers }));
      await expect(limited.github.checkRunnerAccess("o/r")).rejects.toThrow();
      const noToken = createOctokitGitHub({
        installationToken: async () => {
          throw Object.assign(new Error("no token"), { status: 403, response: { headers } });
        },
        forgetToken: () => {},
      });
      await expect(noToken.getRepo(1)).rejects.toThrow("no token");
    }
    const secondary = setup(() => Response.json({ message: "You have exceeded a secondary rate limit" }, { status: 403 }));
    await expect(secondary.github.checkRunnerAccess("o/r")).rejects.toThrow();

    const page = Array.from({ length: 100 }, (_, i) => ({ id: i + 1, full_name: `o/r${i}`, private: true }));
    const huge = setup(() => Response.json({ repositories: page }));
    await expect(huge.github.getRepo(5000)).rejects.toThrow("more repositories");
    expect(await huge.github.getRepo(5)).toMatchObject({ id: 5 });
  });

  test("finds a registration by its exact name", async () => {
    const { github } = setup(() =>
      Response.json({ total_count: 2, runners: [{ id: 1, name: "rm-x-2" }, { id: 2, name: "rm-x" }] })
    );
    expect(await github.findRunnerId("o/r", "rm-x")).toBe(2);
    expect(await github.findRunnerId("o/r", "rm-y")).toBeNull();
  });

  test("gives up on a connection that never answers", async () => {
    const silent = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(init.signal!.reason)))) as unknown as typeof fetch;
    const github = createOctokitGitHub(
      { installationToken: async () => ({ token: "t", expiresAt: 0, permissions: {} }), forgetToken: () => {} },
      { fetch: silent, timeoutMs: 10 }
    );
    await expect(github.getRunner("o/r", 1)).rejects.toThrow();
    await expect(github.checkRunnerAccess("o/r")).rejects.toThrow();
  });

  test("lists every page of runners", async () => {
    let page = 0;
    const { github, calls } = setup(() => {
      page++;
      const count = page === 1 ? 100 : 3;
      const runners = Array.from({ length: count }, (_, i) => ({ id: page * 1000 + i, name: `rm-${page}-${i}`, status: "online", busy: i === 0 }));
      return Response.json({ total_count: 103, runners });
    });
    const listed = await github.listRunners("o/r");
    expect(listed).toHaveLength(103);
    expect(listed[0]).toEqual({ id: 1000, name: "rm-1-0", status: "online", busy: true });
    expect(calls).toHaveLength(2);
  });

  test("withdraws an idle runner, and only reads a refusal as busy", async () => {
    const respond = (status: number) =>
      setup(() => (status === 204 ? new Response(null, { status }) : Response.json({ message: "no" }, { status }))).github;
    expect(await respond(204).retireIdleRunner("o/r", 1)).toBe("retired");
    expect(await respond(404).retireIdleRunner("o/r", 1)).toBe("retired");
    expect(await respond(422).retireIdleRunner("o/r", 1)).toBe("busy");
    await expect(respond(500).retireIdleRunner("o/r", 1)).rejects.toThrow();
    await expect(respond(403).retireIdleRunner("o/r", 1)).rejects.toThrow();
  });

  test("finds the jobs of several runners in one scan", async () => {
    const { github, calls } = setup((call) => {
      if (call.path.endsWith("/jobs")) {
        return Response.json({
          jobs: ["rm-a", "rm-b"].map((runner_name, i) => ({ id: 20 + i, runner_name, html_url: "u", conclusion: null })),
        });
      }
      return Response.json({ total_count: 1, workflow_runs: [{ id: 11 }] });
    });
    const found = await github.findJobsForRunners("o/r", ["rm-a", "rm-b"]);
    expect(Object.fromEntries(found)).toEqual({
      "rm-a": { runId: 11, jobId: 20, url: "u", conclusion: null },
      "rm-b": { runId: 11, jobId: 21, url: "u", conclusion: null },
    });
    // One listing of runs and one of the run's jobs answers for both.
    expect(calls).toHaveLength(2);
  });
});

describe("an organization's runners and its runner group (010)", () => {
  /** Remembers which installation each token was asked for. */
  function org(respond: (call: Call) => Response) {
    const calls: Call[] = [];
    const tokens: Array<number | undefined> = [];
    const github = createOctokitGitHub(
      {
        installationToken: async (installationId?: number) => (tokens.push(installationId), { token: `t-${installationId}`, expiresAt: 0, permissions: {} }),
        forgetToken: () => {},
      },
      {
        fetch: (async (url: string, init: RequestInit) => {
          const call = { method: init.method!, path: new URL(url).pathname, body: typeof init.body === "string" ? JSON.parse(init.body) : null };
          calls.push(call);
          return respond(call);
        }) as typeof fetch,
      }
    );
    return { github, calls, tokens };
  }
  const GROUP = { id: 5, name: "running-man-ab12cd34", visibility: "selected", allows_public_repositories: false, restricted_to_workflows: false, default: false, inherited: false };

  test("a registration for an organization names the group of its place and no other, with that installation's token", async () => {
    const { github, calls, tokens } = org(() => Response.json({ runner: { id: 9 }, encoded_jit_config: "abc" }, { status: 201 }));
    const place = { kind: "organization" as const, installationId: 20, org: "acme", groupId: 5 };
    expect(await github.generateJitConfig(place, { name: "rm-x", labels: ["self-hosted"] })).toEqual({ jitConfig: "abc", runnerId: 9 });
    expect(calls).toEqual([{ method: "POST", path: "/orgs/acme/actions/runners/generate-jitconfig", body: { name: "rm-x", labels: ["self-hosted"], runner_group_id: 5, work_folder: "_work" } }]);
    expect(tokens).toEqual([20]);
  });

  test("a repository of another installation is registered at repository level with that installation's token", async () => {
    const { github, calls, tokens } = org(() => Response.json({ runner: { id: 9 }, encoded_jit_config: "abc" }, { status: 201 }));
    await github.generateJitConfig({ kind: "repository", installationId: 30, repoFullName: "alice/dotfiles" }, { name: "rm-y", labels: ["self-hosted"] });
    expect(calls[0]).toMatchObject({ path: "/repos/alice/dotfiles/actions/runners/generate-jitconfig", body: { runner_group_id: 1 } });
    expect(tokens).toEqual([30]);
  });

  test("a group is created for selected repositories only, with public repositories not allowed", async () => {
    const { github, calls, tokens } = org(() => Response.json(GROUP, { status: 201 }));
    const created = await github.createRunnerGroup(20, "acme", { name: GROUP.name, repositoryIds: [21, 22] });
    expect(created).toEqual({ ok: true, value: { id: 5, name: GROUP.name, visibility: "selected", allowsPublicRepositories: false, restrictedToWorkflows: false, isDefault: false, inherited: false } });
    expect(calls).toEqual([
      { method: "POST", path: "/orgs/acme/actions/runner-groups", body: { name: GROUP.name, visibility: "selected", selected_repository_ids: [21, 22], allows_public_repositories: false, restricted_to_workflows: false } },
    ]);
    expect(tokens).toEqual([20]);
  });

  test("a plan that refuses runner groups is an answer, not an outage", async () => {
    for (const status of [422, 409, 403]) {
      const { github } = org(() => Response.json({ message: "no" }, { status }));
      expect(await github.createRunnerGroup(20, "acme", { name: "g", repositoryIds: [21] })).toMatchObject({ ok: false, failure: "not_permitted" });
    }
  });

  test("a group is read as GitHub describes it; one that is gone is null; one whose description does not say whether public repositories are allowed is read as allowing them", async () => {
    expect(await org(() => Response.json(GROUP)).github.getRunnerGroup(20, "acme", 5)).toMatchObject({ ok: true, value: { visibility: "selected", allowsPublicRepositories: false } });
    expect(await org(() => Response.json({ ...GROUP, allows_public_repositories: true })).github.getRunnerGroup(20, "acme", 5)).toMatchObject({ value: { allowsPublicRepositories: true } });
    expect(await org(notFound).github.getRunnerGroup(20, "acme", 5)).toEqual({ ok: true, value: null });
    // Not knowing permits nothing: the comparison then finds a difference and the target is held.
    const { allows_public_repositories: _unsaid, ...silent } = GROUP;
    expect(await org(() => Response.json(silent)).github.getRunnerGroup(20, "acme", 5)).toMatchObject({ ok: true, value: { allowsPublicRepositories: true } });
    expect(await org(() => Response.json({ ...GROUP, allows_public_repositories: null })).github.getRunnerGroup(20, "acme", 5)).toMatchObject({ value: { allowsPublicRepositories: true } });
    expect(await org(() => Response.json({ ...silent, visibility: undefined })).github.getRunnerGroup(20, "acme", 5)).toMatchObject({ value: { visibility: "" } });
    expect(await org(() => Response.json({ message: "boom" }, { status: 500 })).github.getRunnerGroup(20, "acme", 5)).toMatchObject({ ok: false, failure: "unreachable" });
  });

  test("the members are read with a mark when GitHub has more than the page holds, and written as one whole list", async () => {
    const full = org(() => Response.json({ total_count: 2, repositories: [{ id: 21 }, { id: 22 }] }));
    expect(await full.github.listRunnerGroupRepositories(20, "acme", 5)).toEqual({ ok: true, value: [21, 22] });
    const partial = org(() => Response.json({ total_count: 150, repositories: [{ id: 21 }] }));
    expect(await partial.github.listRunnerGroupRepositories(20, "acme", 5)).toEqual({ ok: true, value: [21], truncated: true });
    const written = org(() => new Response(null, { status: 204 }));
    expect(await written.github.setRunnerGroupRepositories(20, "acme", 5, [21])).toEqual({ ok: true, value: null });
    expect(written.calls).toEqual([{ method: "PUT", path: "/orgs/acme/actions/runner-groups/5/repositories", body: { selected_repository_ids: [21] } }]);
  });

  test("putting a group back writes selected repositories only and no public ones; deleting one that is gone counts as done", async () => {
    const back = org(() => Response.json(GROUP));
    expect(await back.github.restoreRunnerGroup(20, "acme", 5)).toEqual({ ok: true, value: null });
    expect(back.calls).toEqual([{ method: "PATCH", path: "/orgs/acme/actions/runner-groups/5", body: { visibility: "selected", allows_public_repositories: false, restricted_to_workflows: false } }]);
    expect(await org(notFound).github.deleteRunnerGroup(20, "acme", 5)).toEqual({ ok: true, value: null });
  });

  test("the runners of a group are listed, withdrawn and asked about at the organization, and a busy one is not withdrawn", async () => {
    const listed = org(() => Response.json({ total_count: 1, runners: [{ id: 3, name: "rm-x", status: "online", busy: false }] }));
    const place = { kind: "organization" as const, installationId: 20, org: "acme", groupId: 5 };
    expect(await listed.github.listRunners(place)).toEqual([{ id: 3, name: "rm-x", status: "online", busy: false }]);
    expect(listed.calls[0]!.path).toBe("/orgs/acme/actions/runner-groups/5/runners");
    const busy = org(() => Response.json({ message: "busy" }, { status: 422 }));
    expect(await busy.github.retireIdleRunner(place, 3)).toBe("busy");
    expect(busy.calls[0]).toMatchObject({ method: "DELETE", path: "/orgs/acme/actions/runners/3" });
    expect(await org(notFound).github.getRunner(place, 3)).toBeNull();
  });
});

describe("no rerun capability", () => {
  test("the only requests that change anything are a registration and its removal (of a repository or of an organization's group), that one runner group, the one switch variable, and the dispatch of the heartbeat workflow", async () => {
    const source = await Bun.file(new URL("./client.ts", import.meta.url)).text();
    const routes = [...source.matchAll(/"(GET|POST|PUT|PATCH|DELETE) (\/[^"]*)"/g)].map(([, method, path]) => `${method} ${path}`);
    expect(routes.length).toBeGreaterThan(5);
    expect([...new Set(routes.filter((route) => !route.startsWith("GET ")))].sort()).toEqual([
      // 0.7.0: the runner group Running Man created in an organization, its members, and the runners registered into it.
      "DELETE /orgs/{org}/actions/runner-groups/{runner_group_id}",
      "DELETE /orgs/{org}/actions/runners/{runner_id}",
      "DELETE /repos/{owner}/{repo}/actions/runners/{runner_id}",
      "DELETE /repos/{owner}/{repo}/actions/variables/{name}",
      "PATCH /orgs/{org}/actions/runner-groups/{runner_group_id}",
      "PATCH /repos/{owner}/{repo}/actions/variables/{name}",
      "POST /orgs/{org}/actions/runner-groups",
      "POST /orgs/{org}/actions/runners/generate-jitconfig",
      "POST /repos/{owner}/{repo}/actions/runners/generate-jitconfig",
      "POST /repos/{owner}/{repo}/actions/variables",
      // 0.6.0: one workflow file, named by the operator, is dispatched. Nothing else under /actions/workflows is written.
      "POST /repos/{owner}/{repo}/actions/workflows/{workflow_id}/dispatches",
      "PUT /orgs/{org}/actions/runner-groups/{runner_group_id}/repositories",
    ]);
    // Nothing that cancels, re-runs or deletes a run or a job, and nothing on secrets or environment variables.
    expect(routes.filter((route) => /cancel|rerun|secrets|environments/.test(route))).toEqual([]);
    // Of an organization, only its self-hosted runners and runner groups: no members, no settings, no organization variables.
    expect(routes.filter((route) => route.includes("/orgs/") && !/ \/orgs\/\{org\}\/actions\/(runners|runner-groups)(\/|$)/.test(route))).toEqual([]);
    // A group is never opened: no request here can say "all repositories" or allow public ones.
    expect(source).not.toMatch(/visibility:\s*"(all|private)"/);
    expect(source).not.toMatch(/allows_public_repositories:\s*true/);
    expect(source.match(/visibility:\s*"selected"/g)?.length).toBe(2);
    // "Actions: write" would also allow these. They are not here.
    expect(routes.filter((route) => /\/(enable|disable|approve|force-cancel|logs)\b/.test(route) || /^(DELETE|PUT|PATCH) .*\/actions\/(runs|workflows)/.test(route))).toEqual([]);
  });
});

describe("the switch variable, runs, jobs and billing (006)", () => {
  function setup006(respond: (call: Call) => Response, permissions: Record<string, string> = { administration: "write", actions_variables: "write" }) {
    const calls: Call[] = [];
    let forgotten = 0;
    const lines: string[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => lines.push(args.join(" "));
    const github = createOctokitGitHub(
      {
        installationToken: async () => ({ token: "t", expiresAt: 0, permissions }),
        forgetToken: () => void forgotten++,
      },
      {
        fetch: (async (url: string, init: RequestInit) => {
          const parsed = new URL(url);
          const call = { method: init.method!, path: parsed.pathname + parsed.search, body: typeof init.body === "string" ? JSON.parse(init.body) : null };
          calls.push(call);
          return respond(call);
        }) as typeof fetch,
      }
    );
    return { github, calls, lines, forgotten: () => forgotten, restore: () => (console.warn = warn) };
  }

  const VARIABLE = "/repos/o/r/actions/variables/RUNNING_MAN_RUNS_ON";

  test("the access level is read from the installation token and costs no request", async () => {
    for (const [permissions, level] of [
      [{ administration: "write" }, "none"],
      [{ actions_variables: "read" }, "read"],
      [{ actions_variables: "write" }, "write"],
    ] as const) {
      const { github, calls, restore } = setup006(notFound, permissions);
      expect(await github.variableAccess()).toEqual({ ok: true, value: level });
      expect(calls).toEqual([]);
      restore();
    }
  });

  test("asking afresh drops the cached token first", async () => {
    const { github, forgotten, restore } = setup006(notFound);
    await github.variableAccess();
    expect(forgotten()).toBe(0);
    await github.variableAccess({ refresh: true });
    expect(forgotten()).toBe(1);
    restore();
  });

  test("a variable that does not exist is absent, not an error", async () => {
    const { github, calls, restore } = setup006(notFound);
    expect(await github.getVariable("o/r", "RUNNING_MAN_RUNS_ON")).toEqual({ ok: true, value: null });
    expect(calls).toEqual([{ method: "GET", path: VARIABLE, body: null }]);
    restore();
  });

  test("reads the value and GitHub's own time of the last change", async () => {
    const { github, restore } = setup006(() => Response.json({ name: "RUNNING_MAN_RUNS_ON", value: '["x"]', created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-26T10:00:00Z" }));
    expect(await github.getVariable("o/r", "RUNNING_MAN_RUNS_ON")).toEqual({ ok: true, value: { value: '["x"]', updatedAt: Date.parse("2026-12-26T10:00:00Z") } });
    restore();
  });

  test("setting changes the variable, and creates it when it does not exist", async () => {
    const existing = setup006(() => new Response(null, { status: 204 }));
    expect(await existing.github.setVariable("o/r", "RUNNING_MAN_RUNS_ON", '["x"]')).toEqual({ ok: true, value: null });
    expect(existing.calls).toEqual([{ method: "PATCH", path: VARIABLE, body: { value: '["x"]' } }]);
    existing.restore();

    const absent = setup006(({ method }) => (method === "PATCH" ? notFound() : new Response(null, { status: 201 })));
    expect(await absent.github.setVariable("o/r", "RUNNING_MAN_RUNS_ON", '["x"]')).toEqual({ ok: true, value: null });
    expect(absent.calls.map((call) => `${call.method} ${call.path}`)).toEqual([`PATCH ${VARIABLE}`, "POST /repos/o/r/actions/variables"]);
    expect(absent.calls[1]!.body).toEqual({ name: "RUNNING_MAN_RUNS_ON", value: '["x"]' });
    absent.restore();
  });

  test("deleting a variable that is already gone counts as done", async () => {
    const { github, calls, restore } = setup006(notFound);
    expect(await github.deleteVariable("o/r", "RUNNING_MAN_RUNS_ON")).toEqual({ ok: true, value: null });
    expect(calls).toEqual([{ method: "DELETE", path: VARIABLE, body: null }]);
    restore();
  });

  test("failures come back as a class, never as GitHub's words", async () => {
    const secretValue = '["do-not-log-me"]';
    const cases: Array<[() => Response, string, true?]> = [
      [() => Response.json({ message: "Resource not accessible by integration: secret words" }, { status: 403 }), "not_permitted"],
      [() => Response.json({ message: "secret words" }, { status: 403, headers: { "retry-after": "60" } }), "rate_limited"],
      [() => Response.json({ message: "secret words" }, { status: 403, headers: { "x-ratelimit-remaining": "0" } }), "rate_limited"],
      [() => Response.json({ message: "secret words" }, { status: 429 }), "rate_limited"],
      // A 401 is about the credential; a 404 is about what was asked for.
      [() => Response.json({ message: "secret words" }, { status: 401 }), "gone", true],
      [() => Response.json({ message: "secret words" }, { status: 500 }), "unreachable"],
      [() => {
        throw new Error("socket closed: secret words");
      }, "unreachable"],
    ];
    for (const [respond, failure, credential] of cases) {
      const { github, lines, restore } = setup006(respond);
      const results = [
        await github.getVariable("o/r", "RUNNING_MAN_RUNS_ON"),
        await github.setVariable("o/r", "RUNNING_MAN_RUNS_ON", secretValue),
        await github.deleteVariable("o/r", "RUNNING_MAN_RUNS_ON"),
        await github.listRuns("o/r", { status: "queued" }),
        await github.listRunJobs("o/r", 5),
        await github.organizationBillingUsage("o", 2026, 12),
      ];
      restore();
      for (const result of results) expect(result).toEqual((credential ? { ok: false, failure, credential } : { ok: false, failure }) as never);
      expect(JSON.stringify(results)).not.toContain("secret words");
      // No value in any log line.
      expect(lines.join("\n")).not.toContain("do-not-log-me");
    }
  });

  test("a token that no longer exists is reported as gone without a request", async () => {
    const github = createOctokitGitHub({
      installationToken: async () => {
        throw Object.assign(new Error("token request failed"), { status: 404 });
      },
      forgetToken: () => {},
    });
    expect(await github.getVariable("o/r", "X")).toEqual({ ok: false, failure: "gone", credential: true });
    expect(await github.variableAccess()).toEqual({ ok: false, failure: "gone", credential: true });
  });

  test("lists waiting runs, completed runs since a time, and a run's jobs with what they asked for", async () => {
    const { github, calls, restore } = setup006(({ path }) => {
      if (path.includes("/jobs")) {
        return Response.json({
          total_count: 1,
          jobs: [
            {
              id: 6,
              run_id: 5,
              run_attempt: 2,
              workflow_name: "ci",
              html_url: "https://github.com/o/r/actions/runs/5/job/6",
              labels: ["ubuntu-24.04-arm"],
              status: "completed",
              conclusion: "success",
              created_at: "2026-12-26T10:00:00Z",
              started_at: "2026-12-26T10:01:00Z",
              completed_at: "2026-12-26T10:05:00Z",
              runner_id: 77,
              runner_name: "GitHub Actions 3",
              runner_group_name: "GitHub Actions",
            },
          ],
        });
      }
      return Response.json({ total_count: 1, workflow_runs: [{ id: 5, run_attempt: 2, status: "queued", created_at: "2026-12-26T10:00:00Z" }] });
    });
    expect(await github.listRuns("o/r", { status: "queued" })).toEqual({ ok: true, value: [{ id: 5, runAttempt: 2, status: "queued", createdAt: Date.parse("2026-12-26T10:00:00Z") }] });
    await github.listRuns("o/r", { completedSince: Date.parse("2026-12-26T09:00:00Z") });
    expect(await github.listRunJobs("o/r", 5)).toEqual({
      ok: true,
      value: [
        {
          id: 6,
          runId: 5,
          runAttempt: 2,
          workflowName: "ci",
          htmlUrl: "https://github.com/o/r/actions/runs/5/job/6",
          labels: ["ubuntu-24.04-arm"],
          status: "completed",
          conclusion: "success",
          createdAt: Date.parse("2026-12-26T10:00:00Z"),
          startedAt: Date.parse("2026-12-26T10:01:00Z"),
          completedAt: Date.parse("2026-12-26T10:05:00Z"),
          runnerId: 77,
          runnerName: "GitHub Actions 3",
          runnerGroupName: "GitHub Actions",
        },
      ],
    });
    restore();
    expect(calls.map((call) => call.path)).toEqual([
      "/repos/o/r/actions/runs?status=queued&per_page=50",
      "/repos/o/r/actions/runs?status=completed&created=%3E%3D2026-12-26T09%3A00%3A00.000Z&per_page=50",
      "/repos/o/r/actions/runs/5/jobs?per_page=100",
    ]);
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  });

  test("a listing GitHub has more of than one page holds says so, and a job no runner took has no runner", async () => {
    const waiting = { id: 6, run_id: 5, labels: ["x"], status: "queued", conclusion: null, created_at: "2026-12-26T10:00:00Z", started_at: "2026-12-26T10:00:00Z", completed_at: null, runner_id: 0, runner_name: "", runner_group_id: 0, runner_group_name: "" };
    const { github, restore } = setup006(({ path }) =>
      path.includes("/jobs")
        ? Response.json({ total_count: 101, jobs: [waiting] })
        : Response.json({ total_count: 51, workflow_runs: [{ id: 5, run_attempt: 1, status: "queued", created_at: "2026-12-26T10:00:00Z" }] })
    );
    const jobs = await github.listRunJobs("o/r", 5);
    const runs = await github.listRuns("o/r", { status: "queued" });
    restore();
    expect(jobs).toMatchObject({ ok: true, truncated: true, value: [{ id: 6, runnerId: null, runnerName: null, runnerGroupName: null }] });
    expect(runs).toMatchObject({ ok: true, truncated: true, value: [{ id: 5 }] });
  });

  test("a listing that holds everything is not marked", async () => {
    const { github, restore } = setup006(({ path }) => (path.includes("/jobs") ? Response.json({ total_count: 0, jobs: [] }) : Response.json({ total_count: 0, workflow_runs: [] })));
    const answers = [await github.listRunJobs("o/r", 5), await github.listRuns("o/r", { status: "queued" })];
    restore();
    for (const answer of answers) expect("truncated" in answer).toBe(false);
  });

  test("reads an organization's billing usage for a month", async () => {
    const { github, calls, restore } = setup006(() =>
      Response.json({
        usageItems: [
          {
            date: "2026-12-01T00:00:00Z",
            product: "Actions",
            sku: "Actions Linux ARM",
            quantity: 100,
            unitType: "minutes",
            pricePerUnit: 0.005,
            grossAmount: 0.5,
            discountAmount: 0.5,
            netAmount: 0,
            organizationName: "o",
            repositoryName: "o/r",
          },
        ],
      })
    );
    expect(await github.organizationBillingUsage("o", 2026, 12)).toEqual({
      ok: true,
      value: [{ date: "2026-12-01T00:00:00Z", product: "Actions", sku: "Actions Linux ARM", quantity: 100, unitType: "minutes", grossAmount: 0.5, discountAmount: 0.5, netAmount: 0, repositoryName: "o/r" }],
    });
    restore();
    expect(calls).toEqual([{ method: "GET", path: "/organizations/o/settings/billing/usage?year=2026&month=12", body: null }]);
  });

  test("runner access does not look at the variables permission: its absence never fails it", async () => {
    const { github, restore } = setup006(() => Response.json({ total_count: 0, runners: [], workflow_runs: [] }), { administration: "write", actions: "read", metadata: "read" });
    expect(await github.checkRunnerAccess("o/r")).toEqual({ ok: true, missing: [] });
    restore();
  });

  test("installations and the App are asked with the App's own credentials, and a failure is a class", async () => {
    const base = { installationToken: async () => ({ token: "t", expiresAt: 0, permissions: {} }), forgetToken: () => {} };
    const listed = [{ id: 7, account: "o", accountType: "Organization" as const, repositorySelection: "selected" as const, permissions: {}, suspended: false, htmlUrl: null }];
    const github = createOctokitGitHub({
      ...base,
      listInstallations: async () => listed,
      appInfo: async () => {
        throw Object.assign(new Error("secret words"), { status: 500 });
      },
    });
    expect(await github.listInstallations()).toEqual({ ok: true, value: listed });
    expect(await github.getApp()).toEqual({ ok: false, failure: "unreachable" });
  });
});

describe("the availability heartbeat (0.6.0)", () => {
  function setupHeartbeat(respond: (call: Call) => Response) {
    const calls: Call[] = [];
    let forgotten = 0;
    const github = createOctokitGitHub(
      { installationToken: async () => ({ token: "t", expiresAt: 0, permissions: { actions: "write" } }), forgetToken: () => void forgotten++ },
      {
        fetch: (async (url: string, init: RequestInit) => {
          const parsed = new URL(url);
          const call = { method: init.method!, path: parsed.pathname + parsed.search, body: typeof init.body === "string" ? JSON.parse(init.body) : null };
          calls.push(call);
          return respond(call);
        }) as typeof fetch,
      }
    );
    return { github, calls, forgotten: () => forgotten };
  }
  const refused = (status: number, message = "no", headers: Record<string, string> = {}) => Response.json({ message }, { status, headers });
  const RUNS = "/repos/o/r/actions/workflows/runner-heartbeat.yml/runs";

  test("the default branch is read from the repository itself", async () => {
    const { github, calls } = setupHeartbeat(() => Response.json({ id: 1, default_branch: "trunk" }));
    expect(await github.getDefaultBranch("o/r")).toEqual({ ok: true, value: "trunk" });
    expect(calls).toEqual([{ method: "GET", path: "/repos/o/r", body: null }]);
  });

  test("the newest run of the one workflow on the branch: one run a request", async () => {
    const { github, calls } = setupHeartbeat(() =>
      Response.json({ total_count: 40, workflow_runs: [{ id: 5, status: "completed", conclusion: "success", event: "workflow_dispatch", created_at: "2026-12-27T12:00:00Z", updated_at: "2026-12-27T12:00:30Z" }] })
    );
    expect(await github.listWorkflowRuns("o/r", "runner-heartbeat.yml", { branch: "main" })).toEqual({
      ok: true,
      value: [{ id: 5, status: "completed", conclusion: "success", event: "workflow_dispatch", createdAt: Date.parse("2026-12-27T12:00:00Z"), updatedAt: Date.parse("2026-12-27T12:00:30Z") }],
    });
    await github.listWorkflowRuns("o/r", "runner-heartbeat.yml", { branch: "release/1.x", status: "success" });
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([`GET ${RUNS}?branch=main&per_page=1`, `GET ${RUNS}?branch=release%2F1.x&status=success&per_page=1`]);
  });

  test("a workflow that has never run lists nothing; a run still waiting has no conclusion", async () => {
    const none = setupHeartbeat(() => Response.json({ total_count: 0, workflow_runs: [] }));
    expect(await none.github.listWorkflowRuns("o/r", "runner-heartbeat.yml", { branch: "main" })).toEqual({ ok: true, value: [] });
    const queued = setupHeartbeat(() => Response.json({ total_count: 1, workflow_runs: [{ id: 6, status: "queued", conclusion: null, created_at: "2026-12-27T12:00:00Z", updated_at: "2026-12-27T12:00:00Z" }] }));
    expect(await queued.github.listWorkflowRuns("o/r", "runner-heartbeat.yml", { branch: "main" })).toMatchObject({ value: [{ status: "queued", conclusion: null, event: "" }] });
  });

  test("dispatching is one POST to the one workflow, with the ref and nothing else", async () => {
    const { github, calls } = setupHeartbeat(() => new Response(null, { status: 204 }));
    expect(await github.dispatchWorkflow("o/r", "runner-heartbeat.yml", "main")).toEqual({ ok: true });
    expect(calls).toEqual([{ method: "POST", path: "/repos/o/r/actions/workflows/runner-heartbeat.yml/dispatches", body: { ref: "main" } }]);
  });

  test("a cached token issued before the permission was approved is not used to dispatch: a new one is asked for first", async () => {
    const calls: string[] = [];
    // What the credential store holds: a token issued with "Actions: Read-only", until it is forgotten.
    let held = { token: "issued-before", expiresAt: 0, permissions: { actions: "read" } };
    let forgotten = 0;
    const github = createOctokitGitHub(
      {
        installationToken: async () => held,
        forgetToken: () => {
          forgotten++;
          held = { token: "issued-after", expiresAt: 0, permissions: { actions: "write" } };
        },
      },
      {
        fetch: (async (_url: string, init: RequestInit) => {
          const sent = new Headers(init.headers).get("authorization")!;
          calls.push(sent);
          return sent.endsWith("issued-after") ? new Response(null, { status: 204 }) : Response.json({ message: "Resource not accessible by integration" }, { status: 403 });
        }) as typeof fetch,
      }
    );
    expect(await github.dispatchWorkflow("o/r", "runner-heartbeat.yml", "main")).toEqual({ ok: true });
    expect(forgotten).toBe(1);
    expect(calls).toEqual(["token issued-after"]);
    // A token that already says it may write is used as it is.
    expect(await github.dispatchWorkflow("o/r", "runner-heartbeat.yml", "main")).toEqual({ ok: true });
    expect(forgotten).toBe(1);
  });

  test.each([
    ["a path", "../../runners/5"],
    ["a folder", ".github/workflows/x.yml"],
    ["an encoded separator", "a%2Fb.yml"],
    ["a query", "x.yml?a=b"],
    ["nothing", ""],
  ])("a name that is not a plain workflow file (%s) reaches no URL at all", async (_name, file) => {
    const { github, calls } = setupHeartbeat(() => new Response(null, { status: 204 }));
    expect(await github.dispatchWorkflow("o/r", file, "main")).toEqual({ ok: false, failure: "not_dispatchable" });
    expect(await github.listWorkflowRuns("o/r", file, { branch: "main" })).toEqual({ ok: false, failure: "gone" });
    expect(await github.dispatchWorkflow("o/r", "x.yml", "main&x=1")).toEqual({ ok: false, failure: "not_dispatchable" });
    expect(await github.listWorkflowRuns("o/r", "x.yml", { branch: "a b" })).toEqual({ ok: false, failure: "gone" });
    expect(calls).toEqual([]);
  });

  test("a 401 is told apart from a 404: the credential was refused, not the workflow missing (#79)", async () => {
    const unauthorized = setupHeartbeat(() => refused(401, "Bad credentials: secret-detail"));
    expect(await unauthorized.github.listWorkflowRuns("o/r", "runner-heartbeat.yml", { branch: "main" })).toEqual({ ok: false, failure: "gone", credential: true });
    expect(await unauthorized.github.dispatchWorkflow("o/r", "runner-heartbeat.yml", "main")).toEqual({ ok: false, failure: "gone", credential: true });
    const absent = setupHeartbeat(() => refused(404, "Not Found: secret-detail"));
    expect(await absent.github.listWorkflowRuns("o/r", "runner-heartbeat.yml", { branch: "main" })).toEqual({ ok: false, failure: "gone" });
    expect(await absent.github.dispatchWorkflow("o/r", "runner-heartbeat.yml", "main")).toEqual({ ok: false, failure: "gone" });
  });

  test("GitHub's 422 is its own answer: no workflow_dispatch trigger on that ref, or no such ref", async () => {
    const { github, forgotten } = setupHeartbeat(() => refused(422, "Workflow does not have 'workflow_dispatch' trigger"));
    expect(await github.dispatchWorkflow("o/r", "ci.yml", "main")).toEqual({ ok: false, failure: "not_dispatchable" });
    expect(forgotten()).toBe(0);
  });

  test("a refusal for want of the permission is told apart from a rate limit, and the token is asked for again next time", async () => {
    const denied = setupHeartbeat(() => refused(403, "Resource not accessible by integration"));
    expect(await denied.github.dispatchWorkflow("o/r", "runner-heartbeat.yml", "main")).toEqual({ ok: false, failure: "not_permitted" });
    expect(denied.forgotten()).toBe(1);
    const limited = setupHeartbeat(() => refused(403, "You have exceeded a secondary rate limit", { "retry-after": "60" }));
    expect(await limited.github.dispatchWorkflow("o/r", "runner-heartbeat.yml", "main")).toEqual({ ok: false, failure: "rate_limited" });
    expect(limited.forgotten()).toBe(0);
  });

  test("a workflow GitHub does not find is gone; a server error is unreachable; GitHub's words go nowhere", async () => {
    const missing = setupHeartbeat(() => refused(404, "Not Found: secret-detail"));
    const listed = await missing.github.listWorkflowRuns("o/r", "runner-heartbeat.yml", { branch: "main" });
    expect(listed).toEqual({ ok: false, failure: "gone" });
    expect(await missing.github.dispatchWorkflow("o/r", "runner-heartbeat.yml", "main")).toEqual({ ok: false, failure: "gone" });
    expect(JSON.stringify(listed)).not.toContain("secret-detail");
    const down = setupHeartbeat(() => refused(503));
    expect(await down.github.dispatchWorkflow("o/r", "runner-heartbeat.yml", "main")).toEqual({ ok: false, failure: "unreachable" });
    expect(await down.github.listWorkflowRuns("o/r", "runner-heartbeat.yml", { branch: "main" })).toEqual({ ok: false, failure: "unreachable" });
  });
});

describe("the request allowance", () => {
  test("is read from an answer's headers and timed by the clock the client was given, not the machine's", async () => {
    let now = 1_000;
    const github = createOctokitGitHub(
      { installationToken: async () => ({ token: "t", expiresAt: 0, permissions: { administration: "write" } }), forgetToken: () => {}, installationId: () => 7 },
      {
        clock: { now: () => now },
        fetch: (async () =>
          Response.json({ total_count: 0, runners: [] }, { headers: { "x-ratelimit-limit": "5000", "x-ratelimit-remaining": "4990", "x-ratelimit-reset": "1700000000" } })) as unknown as typeof fetch,
      }
    );
    expect(github.rateOf()).toBeNull();
    await github.listRunners("o/r");
    expect(github.rateOf()).toEqual({ limit: 5000, remaining: 4990, resetAt: 1_700_000_000_000, readAt: 1_000 });
    now = 61_000;
    await github.listRunners("o/r");
    expect(github.rateOf()!.readAt).toBe(61_000);
  });
});
