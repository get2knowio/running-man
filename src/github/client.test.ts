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
});
