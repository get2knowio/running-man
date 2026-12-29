/**
 * The spike script as a real process against a stand-in on a real socket (011, T014): a server's
 * data directory with a sealed App key, the stand-in, and something that plays the operator by
 * reading what the script prints and answering on its input.
 */
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { databasePath, openDatabase } from "../src/db/schema";
import { FakeGitHub } from "../src/github/fake";
import { createCredentialStore } from "../src/github/credentials";
import type { ActionKey } from "../scripts/scale-set-spike";
import { TEST_PRIVATE_KEY } from "./support";

export const ROOT = join(import.meta.dir, "..");
export const APP_SECRET = "a-secret-of-the-server-under-test";
export const ORG = "octo";
export const INSIDE = "private-repo";
export const OUTSIDE = "other-private";

/** Waits as short as they can be and still be waits: minutes, on the script's command line. */
export const QUICK = ["--wait-boundary", "0.002", "--wait-unclaimed", "0.002", "--wait-assigned", "0.002", "--wait-no-listener", "0.002", "--wait-deleted", "0.002", "--wait-dead-session", "0.002", "--wait-operator", "0.5"];

export function standIn() {
  const dir = mkdtempSync(join(tmpdir(), "spike-process-"));
  const dataDir = join(dir, "data");
  // As a running server has it: the database open, the App's key sealed in it, the installation accepted.
  const db = openDatabase(databasePath(dataDir));
  const store = createCredentialStore({ db, appSecret: APP_SECRET });
  store.addApp("12345", "running-man-test", TEST_PRIVATE_KEY);
  store.saveInstallation(7, ORG, "Organization");

  const github = new FakeGitHub();
  // A process of its own has the machine's clock; the stand-in must tell the same time.
  github.now = () => Date.now();
  github.grantOrgRunners();
  github.repos.push({ id: 3, fullName: `${ORG}/${OUTSIDE}`, private: true });
  const fake = github.actions;
  fake.holdMs = 40;
  const server = fake.listen();
  const privateDir = join(dir, "private");
  const reportPath = join(dir, "report.md");
  const base = ["--org", ORG, "--repo", INSIDE, "--outside-repo", OUTSIDE, "--data-dir", dataDir, "--private-dir", privateDir, "--report", reportPath, "--yes"];

  return {
    github,
    fake,
    dir,
    dataDir,
    privateDir,
    reportPath,
    base,
    remains: () => ({ ...fake.leftovers(), groups: [...github.groups.values()].filter((group) => group.name.startsWith("rm-spike-")).length }),
    async stop() {
      await server.stop();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
    /**
     * Runs the script and plays the operator. `at` is called when the script asks for an action,
     * before the usual reaction; returning "stop" leaves the prompt unanswered. For an action named
     * in `idle` the operator presses Enter without having done what was asked. Every answer reaches
     * the script through a pipe, not a terminal.
     */
    async run(args: string[], at: (key: ActionKey | "step", detail: string, child: Bun.Subprocess<"pipe", "pipe", "inherit">) => void | "stop" | Promise<void | "stop"> = () => {}, idle: ActionKey[] = []) {
      const child = Bun.spawn(["bun", join(ROOT, "tests/spike-against-stand-in.ts"), ...args], {
        cwd: dir,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "inherit",
        env: { PATH: process.env.PATH ?? "", HOME: dir, APP_SECRET, SPIKE_STAND_IN: server.origin },
      });
      let name = "";
      let out = "";
      let handled = 0;
      const queued: string[] = [];
      const queue = (repo: string, runsOn: string) => void queued.push(fake.queueJob(`${ORG}/${repo}`, runsOn).requestId);
      const cancelLast = () => fake.cancelJob(queued.at(-1)!);
      const react: Partial<Record<ActionKey, () => void | Promise<void>>> = {
        "start-outside": () => queue(OUTSIDE, name),
        "cancel-outside-start-inside": () => (cancelLast(), queue(INSIDE, name)),
        "start-second": () => queue(INSIDE, name),
        "cancel-second": cancelLast,
        "start-no-listener": () => queue(INSIDE, name),
        "cancel-waiting": cancelLast,
        "start-deleted": () => queue(INSIDE, name),
        "cancel-deleted": cancelLast,
        // Whoever has Docker: reads the pipe once, and a runner comes online with what was in it.
        "run-runner": async () => {
          const pipe = /\$\(cat (\S+)\)/.exec(out.slice(out.lastIndexOf("[run-runner]")))![1]!;
          const jitConfig = await new Response(Bun.spawn(["cat", pipe], { stdout: "pipe" }).stdout).text();
          const runner = fake.runnerOnline(jitConfig);
          if (runner.job) fake.finishJob(runner.job);
        },
      };
      const decoder = new TextDecoder();
      for await (const chunk of child.stdout) {
        out += decoder.decode(chunk, { stream: true });
        for (;;) {
          // A prompt is whole once its last line was printed.
          const rest = out.slice(handled);
          const step = /^Step (\d+): .*\n/m.exec(rest);
          const prompt = />>> (DO NOW|ANSWER) \[([a-z-]+)\]: [^\n]*\n(?:[^\n]*Press Enter when done\. |[^\n]*something else : |[\s\S]*?Waiting for the pipe to be read…\n)/.exec(rest);
          const confirm = /Type yes to go on: /.exec(rest);
          const first = [step, prompt, confirm].filter((match): match is RegExpExecArray => match !== null).sort((a, b) => a.index - b.index)[0];
          if (!first) break;
          handled += first.index + first[0].length;
          if (first === confirm) {
            child.stdin.write("yes\n");
            continue;
          }
          if (first === step) {
            if ((await at("step", step![1]!, child)) === "stop") return { child, out: () => out };
            continue;
          }
          const key = prompt![2] as ActionKey;
          name = /runs_on = (rm-spike-[0-9a-f]+)/.exec(out)?.[1] ?? name;
          if ((await at(key, name, child)) === "stop") return { child, out: () => out };
          if (prompt![1] === "ANSWER") child.stdin.write("q\n");
          else {
            if (!idle.includes(key)) await react[key]?.();
            if (key !== "run-runner") child.stdin.write("\n");
          }
        }
      }
      out += decoder.decode();
      return { child, out: () => out };
    },
  };
}
