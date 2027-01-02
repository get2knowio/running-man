/**
 * What the documents must say, and what a report may not claim (spec 008: FR-035, FR-045, FR-046).
 * These read the files as an operator would; they do not check that the prose is good.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { labelsOf, LINUX_ARM64, LINUX_ARM64_SBX } from "../../shared/offerings";
import { ENGINE_HOLDS } from "../../shared/reasons";
import { RESULTS_STORAGE, RESULTS_STORAGE_RANGES, BUILD_GROUPS, DEFAULT_RUNNER_VERSION, githubAllowList, LICENCE_CONSTRAINT, releaseAllowList } from "../../worker/engine-config";
import { FULL_READ_EVERY_MS, RECHECK_AFTER_MS, sandboxName, STATIC_EVERY_MS } from "../../worker/methods/sbx";
import { ALLOW_CHUNK, INNER_ADDRESS_SOURCES, namedProbeId, runnerRest, INNER_LISTENERS, parseAllowed, RELEASE_PATTERNS, ruleRemoval, SBX_UNSET, SCRIPTS, SHORT_CURL_SECONDS } from "../../worker/methods/sbx-env";
import { VALIDATE_STEP_MS, VALIDATE_WINDOW_MS } from "../../worker/methods/sbx-probe";
import { ownSandboxOf } from "../../worker/methods/sbx-check";
import { blockedSentence, HOLD_NOTES } from "../../shared/separation";
import { ENGINE_USAGE } from "../../worker/engine-cli";

const ROOT = join(import.meta.dir, "..", "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
/** One line per sentence-ish unit, so that a phrase broken over two lines is still found. */
const flat = (text: string) => text.replace(/\s+/g, " ");

describe("the documents state the limits of a pool of hosts (FR-045)", () => {
  const LIMITS: Array<[string, RegExp]> = [
    ["a remote Linux machine needs the Linux worker installed on it", /remote Linux machine needs (the Linux|this) worker installed on it/i],
    ["a Mac that is not Apple Silicon is still refused", /Mac that is not Apple Silicon is still refused/i],
    ["one worker per machine, many machines", /one worker per machine, many machines/i],
    ["a host's maximum is set on that host", /host's maximum is set on that host/i],
  ];

  test.each(["docs/hosts.md", "docs/linux-worker.md"])("%s states all four", (path) => {
    const text = flat(read(path));
    for (const [what, pattern] of LIMITS) expect([what, pattern.test(text)]).toEqual([what, true]);
  });

  test("the operator guide's chapter on several hosts states them too, and points at both guides", () => {
    const guide = read("docs/operator-guide.md");
    const chapter = flat(guide.slice(guide.indexOf("## 13. Several hosts")));
    expect(chapter.length).toBeGreaterThan(500);
    for (const [what, pattern] of LIMITS) expect([what, pattern.test(chapter)]).toEqual([what, true]);
    expect(chapter).toContain("./hosts.md");
    expect(chapter).toContain("./linux-worker.md");
  });
});

describe("the documents say how a workflow asks for a host, and who chooses (FR-035)", () => {
  const hosts = flat(read("docs/hosts.md"));

  test("one named host, a kind on any host, and any Linux runner are each given as a runs-on line", () => {
    expect(hosts).toContain("`[self-hosted, <that host's label>]`");
    expect(hosts).toContain("`[self-hosted, linux, ARM64]`");
    expect(hosts).toContain("`[self-hosted, linux, X64]`");
    expect(hosts).toContain("`[self-hosted, linux]`");
  });

  test.each(["docs/hosts.md", "docs/operator-guide.md", "README.md"])("%s says that GitHub chooses among runners that share labels, and that this is not yet observed", (path) => {
    const text = flat(read(path));
    expect(text).toMatch(/GitHub chooses/);
    expect(text).toMatch(/not (yet )?(been )?observed/i);
    // Nothing promises an order.
    expect(text).not.toMatch(/round[- ]robin|load[- ]balanc|evenly (split|spread|distribut)/i);
  });

  test("how two hosts serve one label is said, with the line a workflow writes and that it is changed only while drained (FR-075)", () => {
    expect(hosts).toContain("## Extra labels: several hosts under one label");
    expect(hosts).toContain("`[self-hosted, <extra label>]`");
    expect(hosts).toMatch(/\*\*Drain\*\* the host/);
    expect(hosts).toMatch(/up to 8 per host/);
    // "This host only" stays exact, and the documents say why.
    expect(hosts).toMatch(/any host's own label/);
  });

  test.each(["docs/hosts.md", "docs/operator-guide.md", "docs/linux-worker.md", "README.md"])(
    "%s says that hosts of different architectures under one label mean the job lands on either",
    (path) => {
      const text = flat(read(path));
      expect(text).toMatch(/extra label/i);
      expect(text).toMatch(/either(\*\*)? ?(\*\*)?architecture|lands on (\*\*)?either/i);
      expect(text).toMatch(/must not depend on/);
    }
  );

  test.each(["docs/hosts.md", "docs/operator-guide.md", "docs/linux-worker.md"])("%s names RUNNER_ARCH as the guard for a job that does depend on it", (path) => {
    expect(read(path)).toContain("RUNNER_ARCH");
  });

  test("replacing an existing runner by reusing its label is described both ways: the host's own label, or an extra label", () => {
    const mac = flat(read("docs/mac-worker.md"));
    const section = mac.slice(mac.indexOf("## Replacing an existing self-hosted runner: reuse its label"));
    expect(section).toMatch(/as the host's own \*\*label\*\*/);
    expect(section).toMatch(/as an \*\*extra label\*\*/);
    expect(section).toContain("./hosts.md#extra-labels-several-hosts-under-one-label");
  });

  test("what waits when nobody offers it is said, with that it cannot be served or moved", () => {
    expect(hosts).toMatch(/No host offers this/);
    expect(hosts).toMatch(/cannot serve it and cannot move it/);
  });

  test("every document the worker and the guides point at exists", () => {
    for (const path of ["docs/hosts.md", "docs/linux-worker.md", "docs/mac-worker.md", "docs/proof-workflow/running-man-x64.yml", "docs/proof-workflow/running-man-any.yml"]) {
      expect([path, existsSync(join(ROOT, path))]).toEqual([path, true]);
    }
    // The worker's own pointer on Linux.
    expect(read("worker/platform/linux.ts")).toContain("docs/linux-worker.md");
    expect(read("docs/linux-worker.md")).toContain("/etc/systemd/system/running-man-worker.service");
  });

  test("no guide still says that there is exactly one host", () => {
    // The sentences of the 0.5.0 guides that said so, and the general forms of the claim.
    const SINGLE = [
      /one operator, one repository, one Mac/i,
      /You need one Apple Silicon Mac/i,
      /The runner host is your Apple Silicon Mac/i,
      /The paired Mac is a/i,
      /only one (Mac|host|machine) (can|may) be paired/i,
      /(a|the) single (Mac|host)\b/i,
      /Pair one runner host/i,
    ];
    for (const path of ["README.md", "docs/operator-guide.md", "docs/mac-worker.md", "docs/capacity.md", "docs/recovery.md", "docs/hosts.md", "docs/linux-worker.md", "docs/cloud-runners.md", "SECURITY.md"]) {
      const text = flat(read(path));
      for (const pattern of SINGLE) expect([path, pattern.exec(text)?.[0] ?? null]).toEqual([path, null]);
    }
    // And each of the guides written for one Mac now says that everything in it is per host.
    for (const path of ["docs/capacity.md", "docs/recovery.md"]) expect(flat(read(path))).toMatch(/per host/);
  });
});

describe("a minimum of runners for one repository of a runner group", () => {
  test("is said not to be possible in the group's settings and in the guide, in the same sentence", () => {
    const page = read("frontend/src/components/TargetList.tsx");
    const sentence = /export const NO_MINIMUM_IN_GROUP = '([^']+)'/.exec(page)?.[1] ?? "";
    expect(sentence).toBe("A minimum for one repository of a runner group is not possible: GitHub gives a runner of the group to a job of any of its repositories.");
    // Shown beside the minimum of an organization's row, and only there.
    expect(page).toContain("{organization && ` ${NO_MINIMUM_IN_GROUP}`}");
    const guide = read("docs/several-repositories.md");
    expect(guide).toContain(sentence);
    // The guide does not offer a way out that the product does not have.
    expect(guide).toMatch(/cannot be taken out of its group to be\s+served on its own/);
  });
});

/**
 * The status of a live row of the `sbx` checklist. A row is pending, or it carries what the operator reported from
 * a run of the built worker (2027-01-01, or 2027-01-02 for a row the fifth or the sixth run was the first to answer) and stays
 * pending for the rest. No row reads passed.
 */
const SBX_ROW_PENDING = "| **LIVE VALIDATION PENDING** |";
const SBX_ROW_REPORTED = /\| \*\*REPORTED by the operator, 2027-01-0[12]; not verified by us\*\*: [^|]+ The rest of this row: \*\*LIVE VALIDATION PENDING\*\* \|$/;
/** The rows the reports of 2027-01-01 and 2027-01-02 answered in whole or in part: these, and no others. */
const SBX_ROWS_REPORTED = ["S-01", "S-24", "S-11", "S-13", "S-14", "S-15", "S-17", "S-18", "S-23", "S-26", "S-28", "B-03", "B-13", "B-14", "B-41", "B-47", "S-30", "S-35", "S-40", "B-19", "S-08", "S-25", "S-37", "B-20", "B-21", "B-22", "B-33a", "B-33b", "B-40", "B-53", "B-58", "B-34", "B-43", "B-52", "B-60"];
function sbxRowStatus(row: string): "pending" | "reported" | "other" {
  const line = row.trimEnd();
  if (/PASSED|VERIFIED BY US|\bACCEPTED\b/.test(line.slice(line.lastIndexOf("| **")))) return "other";
  if (SBX_ROW_REPORTED.test(line)) return "reported";
  return line.endsWith(SBX_ROW_PENDING) ? "pending" : "other";
}

describe("engine runners in the documents (013, increment B)", () => {
  const guide = read("docs/engine-runners.md");
  const text = flat(guide);
  const CONSTRAINT = /accepted for now; not for commercial or multi-tenant use until re-read/;

  test("the chapter opens with the constraint on Docker's terms and the date of the reading, before anything else", () => {
    const first = guide.split("\n").filter((line) => line.trim() !== "");
    expect(first[0]).toMatch(/^# Engine runners/);
    expect(first[1]).toBe("> **Docker's terms are accepted for now; not for commercial or multi-tenant use until re-read.**");
    const opening = flat(guide.slice(0, guide.indexOf("## What it is")));
    expect(opening).toMatch(/reported on 2026-12-29/);
    expect(opening).toMatch(/both dated 2026-12-09/);
    expect(opening).toMatch(/Before any commercial use or any multi-tenant use/);
  });

  test("every slot that names the kind says the constraint, and that it was not validated live", () => {
    for (const path of ["docs/engine-runners.md", "docs/hosts.md", "docs/operator-guide.md", "docs/mac-worker.md", "README.md", "SECURITY.md"]) {
      const page = flat(read(path));
      expect([path, page.includes("linux-sandbox") || page.includes("sbx")]).toEqual([path, true]);
      expect([path, (CONSTRAINT.test(page) && page.includes("Docker's terms")) || page.includes("opens with the constraint on Docker's terms")]).toEqual([path, true]);
      expect([path, /not (been )?validated live|Not validated live/.test(page)]).toEqual([path, true]);
    }
    // The words are the worker's own, which prints them when the kind is turned on.
    expect(LICENCE_CONSTRAINT).toMatch(CONSTRAINT);
  });

  test("no document claims a live result for it", () => {
    for (const path of ["docs/engine-runners.md", "SECURITY.md", "specs/013-engine-runners/evidence/acceptance-sbx-mac.md"]) {
      expect([path, /validated live on|was validated live|\bLIVE VALIDATED\b/i.test(read(path))]).toEqual([path, false]);
    }
  });

  test("the routing example is the labels an engine runner registers with, and no container runner has them all", () => {
    expect(text).toContain("runs-on: [self-hosted, linux-sandbox, ARM64]");
    expect(text).toContain("runs-on: [self-hosted, <host label>-sandbox]");
    const workflow = Bun.YAML.parse(read("docs/proof-workflow/running-man-engine.yml")) as { on: Record<string, unknown>; permissions: Record<string, string>; jobs: Record<string, { "runs-on": string[] }> };
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    expect(workflow.permissions).toEqual({});
    const asked = Object.values(workflow.jobs)[0]!["runs-on"];
    expect(asked).toEqual(["self-hosted", "linux-sandbox", "ARM64"]);
    const has = (labels: string[]) => asked.every((label) => labels.some((own) => own.toLowerCase() === label.toLowerCase()));
    expect(has(labelsOf(LINUX_ARM64_SBX, "rm-studio", ["fleet"]))).toBe(true);
    expect(has(labelsOf(LINUX_ARM64, "rm-studio", ["fleet"]))).toBe(false);
  });

  test("what the operator must do is given as the exact commands, and the guide says that the worker does none of it", () => {
    for (const command of [
      "sbx settings set ssh.agentForwardingEnabled false",
      "sbx daemon restart",
      "sbx secret ls --global",
      "sbx policy init deny-all",
      "running-man-worker engine sbx enable",
      "running-man-worker limit --offering linux/arm64/sbx-sandbox 1",
      "running-man-worker engine disable sbx",
      "running-man-worker engine blocked",
    ]) {
      expect([command, guide.includes(command)]).toEqual([command, true]);
    }
    expect(text).toMatch(/Running Man makes none of these changes for you, and never will/);
    expect(text).toMatch(/What it costs:/);
    expect(text).toMatch(/0 until you set it/);
    // Nothing tells anyone to weaken the machine.
    expect(guide).not.toMatch(/csrutil|spctl|sudo |--privileged|docker\.sock/);
  });

  test("every hold the server can show is in the guide's table, and every command the worker's usage names is in the guide", () => {
    for (const code of Object.keys(ENGINE_HOLDS)) expect([code, guide.includes(`\`${code}\``)]).toEqual([code, true]);
    for (const verb of ["engine sbx enable", "engine disable sbx", "engine allow", "engine blocked", "limit --offering"]) {
      expect([verb, ENGINE_USAGE.includes(`running-man-worker ${verb}`) && guide.includes(`running-man-worker ${verb}`)]).toEqual([verb, true]);
    }
  });

  test("what is not measured is said as that: the local network, a worker restart, sleep", () => {
    expect(text).toMatch(/Your local network\.\*\* The worker has nothing listening/);
    expect(text).toMatch(/shown as "not measured", never as "not reached"/);
    expect(text).toMatch(/has not been observed on a Mac/);
    expect(text).toMatch(/A job can pass and have no log/);
  });

  test("SECURITY.md has the section with the seven findings", () => {
    const security = read("SECURITY.md");
    const section = security.slice(security.indexOf("### Engine runners"), security.indexOf("### Where secrets and credentials live"));
    for (const finding of ["F1", "F2", "F3", "F4", "F5", "F6", "F7"]) expect([finding, section.includes(`| ${finding} |`)]).toEqual([finding, true]);
    expect(section).toMatch(/has not been validated live/);
    expect(section).toMatch(/mounts neither, for any kind of runner/);
  });

  test("the by-hand checklist exists, every row of it is pending, and it does not read accepted", () => {
    const report = read("specs/013-engine-runners/evidence/acceptance-sbx-mac.md");
    const rows = report.split("\n").filter((line) => /^\| B-\d+ \|/.test(line));
    expect(rows.length).toBeGreaterThanOrEqual(30);
    // The sleep row is the one exception: the owner chose on 2026-12-31 that no sleep test is run (#157).
    const NOT_APPLICABLE = "| **NOT APPLICABLE by the owner's choice (2026-12-31)** |";
    // Since the first live run (2027-01-01) some rows carry what the operator reported, and stay pending for the
    // rest: exactly the rows named above. Every other row is pending, and none reads passed.
    for (const row of rows) {
      const id = row.slice(2, 6);
      if (id === "B-44") expect([id, row.trimEnd().endsWith(NOT_APPLICABLE)]).toEqual([id, true]);
      else expect([id, sbxRowStatus(row)]).toEqual([id, SBX_ROWS_REPORTED.includes(id) ? "reported" : "pending"]);
    }
    expect(report).not.toMatch(/\| \**PASSED\**[^|]* \|$/m);
    expect(report).toMatch(/^> \*\*Summary: NOT YET ACCEPTED/m);
    // What was reported is a failure of the built worker, and the summary says so: it is not read as a step forward.
    expect(report).toMatch(/^> \*\*Summary: NOT YET ACCEPTED\.\*\*.*the template command failed and the check held the kind/m);
  });

  test("the checklist begins with every shape of `sbx` the build assumes, each with the command that shows it and each pending", () => {
    const report = read("specs/013-engine-runners/evidence/acceptance-sbx-mac.md");
    const first = report.indexOf("\n## ");
    expect(report.slice(first, first + 40)).toContain("## 0. Shapes the build assumes");
    const section = report.slice(first, report.indexOf("\n## 1. "));
    const rows = section.split("\n").filter((line) => /^\| S-\d+ \|/.test(line));
    expect(rows.length).toBeGreaterThanOrEqual(22);
    for (const row of rows) {
      const cells = row.split(/(?<!\\) \| /);
      // An id, what is assumed, a command in code, what the worker does otherwise, and the status.
      const id = row.slice(2, 6);
      expect([cells[0], cells.length >= 5, /`[^`]+`/.test(cells[2] ?? ""), sbxRowStatus(row)]).toEqual([cells[0], true, true, SBX_ROWS_REPORTED.includes(id) ? "reported" : "pending"]);
    }
    // Every assumption the review named has its row.
    for (const named of [
      "sbx ls --json",
      "settings get ssh.agentForwardingEnabled",
      "settings get ssh.agentSocketPath",
      "running daemon",
      "environment variable",
      "secret ls --global --json",
      "policy ls --format json",
      "default-deny-all",
      "diagnose --format json",
      "policy allow network --sandbox",
      "applies to that sandbox alone",
      "host.docker.internal",
      "localhost:<port>",
      "125",
      "127",
      "`-i`",
      "--no-progress",
      "--no-input",
      "--page-size",
      "--skills=off",
      "--pull never",
      "/proc/mounts",
      "virtiofs",
      "--max-time 5",
      "/bin/sh",
      "pgrep -x",
      "policy log",
      "ACTIONS_RUNNER_INPUT_JITCONFIG",
      "`--`",
    ]) {
      expect([named, section.includes(named)]).toEqual([named, true]);
    }
    expect(section).toContain("an output it cannot read is never taken for the safe answer");
  });

  test("the documents say what the review corrected, in the words that are true of the code", () => {
    const security = read("SECURITY.md");
    // The configuration IS in the runner's environment inside the sandbox; it is the host where it is in none.
    expect(security).not.toContain("not an environment variable");
    expect(security).toContain("exports it into the runner's environment as `ACTIONS_RUNNER_INPUT_JITCONFIG`");
    expect(security).toContain("through an allow list");
    expect(security).not.toContain("runs only a fixed list");
    expect(security).toContain("(it does not start it)");
    expect(text).toContain("exports it to the runner's own process");
    expect(text).toContain("never starts it itself");
    // The evidence limit was 20 before this feature, and the listener no longer closes at a fixed 20 seconds.
    const seam = read("specs/013-engine-runners/contracts/launch-method.md");
    expect(seam).toContain("rose from 20 to 32");
    expect(seam).not.toContain("from 16 to 32");
    expect(seam).not.toMatch(/in every case after \*\*20 s\*\*/);
    const method = read("specs/013-engine-runners/contracts/sbx-method.md");
    expect(method).not.toContain("otherwise ready with `egress = not_limited`");
    expect(method).not.toContain("`daemon start` once");
    expect(method).toContain("pgrep -x Runner.Listener");
    expect(method).not.toContain("pgrep -f Runner.Listener'` finding nothing");
    // What the documents say of the code is what the code has.
    expect(SCRIPTS.alive.script).toContain("pgrep -x Runner.Listener");
    expect(SCRIPTS.launcher.script).toContain("export ACTIONS_RUNNER_INPUT_JITCONFIG");
    // Every sandbox is validated before it is given a runner (the owner's decision of 2027-01-01, #189): no age
    // of a test is promised any more, and the numbers the guide gives are the code's.
    expect(text).not.toContain("less than fifteen minutes");
    expect(text).toContain("## Every sandbox is validated before it is given a runner");
    expect(text).toContain("It is **not** made by the clock");
    // The one automatic re-check of a hold (the owner's "Yes to all", 2027-01-01): once, at five minutes, above a maximum of 0.
    expect(RECHECK_AFTER_MS).toBe(5 * 60_000);
    expect(text).toContain("the worker makes **one** full check of such a hold by itself: five minutes or more after the hold");
    expect(text).toContain("**nothing more is tried by itself** for that hold");
    expect(read("specs/013-engine-runners/spec.md")).toContain('"Do you want that retry?" — of "one automatic full check per hold, no sooner than five minutes after it, and only while the kind\'s maximum is above 0". → A (**Owner**): "Yes to all".');
    expect([STATIC_EVERY_MS, FULL_READ_EVERY_MS]).toEqual([60_000, 5 * 60_000]);
    expect(text).toContain("about every 60 seconds");
    expect(text).toContain("about every 5 minutes");
    expect([SHORT_CURL_SECONDS, VALIDATE_STEP_MS, VALIDATE_WINDOW_MS]).toEqual([2, 15_000, 135_000]);
    expect(text).toContain("Each request inside is cut off after 2 seconds and each command after 15, so the test by data waits at most 8 seconds for the four values that must not arrive");
    expect(text).toContain("(135 seconds is only their ceiling)");
    // Per step: what was reported from four launches; and the form the list is made in since, as the sixth run reported it.
    expect(text).toContain("the \"ssh agent\" step 6.4 seconds every time (acceptance row B-58)");
    expect(ALLOW_CHUNK).toBe(40);
    expect(text).toContain("the worker gives it up to 40 names in one command — one command for the 25 names of the default list — and asks the tool after each whether the last name of it is allowed. The two patterns of the list go first, each in a command of its own: whether the tool takes a pattern as one of several is not known. **The form was reported taken on one Mac** (2027-01-02, `sbx` 0.57.0; not verified by us)");
    expect(flat(read("specs/013-engine-runners/contracts/sbx-method.md"))).toContain("**up to 40 names in one command, as ONE argument with a comma between them and no space**");
    expect(SCRIPTS.sendShort.script).toContain(`--max-time ${SHORT_CURL_SECONDS} `);
    for (const path of ["specs/013-engine-runners/spec.md", "specs/013-engine-runners/contracts/launch-method.md", "specs/013-engine-runners/contracts/sbx-method.md", "specs/013-engine-runners/evidence/acceptance-sbx-mac.md"]) {
      expect([path, flat(read(path)).toLowerCase().includes("every sandbox is validated before it is given a runner") || flat(read(path)).toLowerCase().includes("every instance is validated before it is given a runner")]).toEqual([path, true]);
    }
    // The owner's words, where the decision is recorded.
    expect(read("specs/013-engine-runners/spec.md")).toContain('"Can we not build those checks into sandbox creation and validate before we hand it over as a runner?"');
    expect(read("specs/013-engine-runners/spec.md")).toContain('"yes, build it that way after 0.14.1"');
    expect(seam).toContain("within **2 s**");
    expect(seam).toContain("**135 s**");
    expect(seam).not.toContain("no job's sandbox ever gets such a rule");
    expect(githubAllowList({ wildcards: "none" })).toHaveLength(150);
    expect(githubAllowList({ wildcards: "actions" })).toHaveLength(6);
    expect(releaseAllowList({ wildcards: "none", template: null })).toHaveLength(171);
    expect(releaseAllowList({ wildcards: "actions", template: null })).toHaveLength(27);
  });
});

describe("what the operator reported from the Mac is recorded as reported, and the documents say what the build does with it", () => {
  const proof = read("specs/013-engine-runners/evidence/proof-sbx-mac.md");
  const acceptance = read("specs/013-engine-runners/evidence/acceptance-sbx-mac.md");
  const guide = flat(read("docs/engine-runners.md"));
  const security = read("SECURITY.md");

  test("rows P-SBX-18 to 23 read \"reported, not verified by us\"; 14 stays pending and 16 is not applicable by the owner's choice; nothing reads as verified", () => {
    const row = (id: string) => proof.split("\n").find((line) => line.startsWith(`| ${id} |`))!;
    for (const id of ["P-SBX-18", "P-SBX-19", "P-SBX-20", "P-SBX-21", "P-SBX-22", "P-SBX-23"]) {
      expect([id, row(id).trimEnd().endsWith("**REPORTED by the operator; not verified by us.** |"), row(id).includes("LIVE VALIDATION PENDING")]).toEqual([id, true, false]);
    }
    expect(row("P-SBX-14")).toContain("**LIVE VALIDATION PENDING**");
    // Sleep: never run, and by the owner's choice (2026-12-31, #157) not to be. Never a result.
    expect(row("P-SBX-16")).toContain("**NOT APPLICABLE by the owner's choice (2026-12-31)** — never run");
    expect(row("P-SBX-16")).not.toMatch(/PASSED|REPORTED by the operator/);
    expect(proof).toMatch(/^> \*\*Summary: RUN ON 2026-12-29, AS REPORTED BY THE OPERATOR; NOT VERIFIED BY US\.\*\*/m);
    const reported = proof.slice(proof.indexOf("### Reported for P-SBX-18 to P-SBX-23"), proof.indexOf("Additional change these rows make"));
    expect(reported).toContain("**REPORTED by the operator; not verified by us.**");
    // What the report said it did NOT show is kept.
    expect(reported).toContain("never seen working");
    expect(reported).toContain("is **not** recorded");
    expect(reported).toContain("without it the rule STAYS");
    // Placeholders only: no account, no repository, nothing token-shaped.
    expect(reported).not.toMatch(/gh[opsu]_[A-Za-z0-9]{4,}|github\.com\/[a-z0-9-]+\/[a-z0-9-]+\/actions/i);
  });

  test("every assumed shape says whether it was reported or is still unseen, and stays pending either way", () => {
    const section = acceptance.slice(acceptance.indexOf("## 0. Shapes the build assumes"), acceptance.indexOf("\n## 1. "));
    const rows = section.split("\n").filter((line) => /^\| S-\d+ \|/.test(line));
    expect(rows.length).toBeGreaterThanOrEqual(24);
    for (const row of rows) {
      const cells = row.split(/(?<!\\) \| /);
      expect([cells[0], /^(Reported by the operator \(|Partly reported \(|Still unseen)/.test(cells[4] ?? ""), /not verified by us|still unseen|Still unseen|was not said/.test(cells[4] ?? "")]).toEqual([cells[0], true, true]);
    }
    for (const named of ["--force", "policy check network --sandbox", "`allowed`", "requires_restart", "SBX_SSH_AGENT_SOCK", "env_only_count", "`blocked`", "sandbox-kit-assembled", "template save", "sbx stop", "403"]) {
      expect([named, section.includes(named)]).toEqual([named, true]);
    }
    expect(section).toContain("every row stays pending until it is run here");
  });

  test("the guide and the security page say the same as the code: the list, the template, the folder, --force, and what is unproven", () => {
    expect(githubAllowList({ wildcards: "actions" })).toEqual(["github.com", "api.github.com", "codeload.github.com", "release-assets.githubusercontent.com", "*.actions.githubusercontent.com", "*.blob.core.windows.net"]);
    expect(releaseAllowList({ wildcards: "actions", template: null })).toHaveLength(27);
    // Every entry of the default list is in the guide by itself, the two patterns among them.
    for (const entry of releaseAllowList({ wildcards: "actions", template: null })) expect(read("docs/engine-runners.md")).toContain(`\n${entry}\n`);
    // What a build fetches (D11, the owner's decision of 2027-01-01): the guide shows the groups as the worker holds
    // them, in one block, every name; says of each name that was not observed that it is NOT VERIFIED; and says
    // plainly what the list means.
    const page = read("docs/engine-runners.md");
    const block = BUILD_GROUPS.map((group) => [`# ${group.what}`, ...group.names.map((entry) => entry.name)].join("\n")).join("\n");
    expect(page).toContain("```\n" + block + "\n```");
    expect(BUILD_GROUPS.flatMap((group) => group.names)).toHaveLength(21);
    const unverified = page.split("\n\n").join("\n").split("\n- ").filter((item) => item.startsWith("**NOT VERIFIED")).join(" ").replace(/\s+/g, " ");
    for (const entry of BUILD_GROUPS.flatMap((group) => group.names)) expect([entry.name, unverified.includes(`\`${entry.name}\``)]).toEqual([entry.name, entry.seen === "not observed"]);
    expect(unverified).toContain("**NOT VERIFIED — plain HTTP.**");
    expect(unverified).toContain("The worker's rules are **by host name only**");
    for (const said of [
      "**Every job of this kind can reach every one of these hosts**",
      "**A job can therefore send data to them.**",
      "npm and PyPI accept a package from whoever holds a token",
      "**Log storage is a pattern, and it is open too**",
      "**The list cannot be narrowed on one host.**",
      "**A private registry is added by its name**",
      "These names were not tried from inside a sandbox",
    ]) expect([said, page.replace(/\s+/g, " ").includes(said)]).toEqual([said, true]);
    expect(page).not.toContain("the registries a build pulls\nfrom, package registries, your own network");
    expect(guide).toContain("running-man-worker engine sbx template");
    expect(guide).toContain(`another version than ${DEFAULT_RUNNER_VERSION}`);
    expect(guide).toContain("**The digest is always yours to give**");
    expect(guide).toContain("made with **no folder of the Mac's**");
    expect(guide).toContain("is removed with `sbx policy rm network --sandbox <name> --resource <target> --force`");
    expect(guide).toContain("is not known to be a second line of defence");
    expect(guide).toContain("cannot tell the two kinds apart");
    expect(security).toContain("Every removal carries `--force`");
    expect(security).toContain("is necessary and is not proof");
    expect(security).toContain("is **unproven**");
    expect(security).toContain("the two cannot be told apart yet");
    expect(SCRIPTS.launcher.script).toContain("unset GH_TOKEN GITHUB_TOKEN SSH_AUTH_SOCK");
    expect(SBX_UNSET).toEqual(["SSH_AUTH_SOCK", "GH_TOKEN", "GITHUB_TOKEN", "DOCKER_*", "SBX_*"]);
    for (const line of ENGINE_USAGE.split("\n")) if (line.includes("engine sbx template")) expect(line).toBe("  running-man-worker engine sbx template [--remove | --replace]");
  });
});

describe("what the second review corrected in the documents: no sentence promises more than the code does", () => {
  const guideRaw = read("docs/engine-runners.md");
  const guide = flat(guideRaw);
  const hosts = flat(read("docs/hosts.md"));
  const security = read("SECURITY.md");
  const method = read("specs/013-engine-runners/contracts/sbx-method.md");
  const acceptance = read("specs/013-engine-runners/evidence/acceptance-sbx-mac.md");

  test("the sentences the review named are gone, and what stands in their place states its conditions", () => {
    for (const [where, gone] of [
      [hosts, "so no other job is ever given one"],
      [guide, "may connect only to what is on its allow list"],
      [guide, "Everything else is blocked by the tool"],
      [guide, "names of the Mac itself"],
      [guide, "about every 30 seconds"],
      [guide, "your own are never listed"],
      [guide, "is spent once the runner has registered"],
      [guide, "removes both images"],
      [guide, "is never given a container"],
      [guide, "never allowed a download host"],
      [flat(security), "lists anything of any sort"],
      [flat(security), "the offering is held, a runner is not taken for ended, and nothing is removed on it"],
      [flat(read("specs/013-engine-runners/plan.md")), "for seconds, during a check"],
    ] as const) {
      expect([gone, where.includes(gone)]).toEqual([gone, false]);
    }
    // A job that asks for less than `linux` or a host's label matches an engine runner: said, with what to do.
    for (const page of [hosts, guide]) {
      expect(page).toContain("`runs-on: self-hosted` and `runs-on: [self-hosted, ARM64]`");
    }
    expect(hosts).toContain("Give every workflow at least `linux` or a host's label beside `self-hosted`");
    expect(guide).toContain("is not given one of Running Man's containers");
    expect(guide).toContain("**Runners that are not Running Man's.**");
    // The allow list: who enforces it, and on what conditions.
    expect(guide).toContain("it is Docker's tool that enforces them");
    expect(guide).toContain("**and holds no other rule**");
    // The filesystem policy a clean installation was reported to have: recorded, not interpreted, and said so.
    expect(guide).toContain("**The filesystem policy is not interpreted.**");
    expect(security).toContain("The worker does **not** interpret them");
    // What the filesystem rules are by default, and what the control is instead: said in both places.
    for (const page of [guide, flat(security)]) {
      expect(page).toContain("**allow every path, to read and to write**");
      expect(page).toContain("is **given no folder**");
      expect(page).toContain("**read from inside**");
    }
    expect(guide).not.toContain("`local-policy`");
    // The third report is recorded as reported, with the table of every answer of the tool that is read.
    const proof = read("specs/013-engine-runners/evidence/proof-sbx-mac.md");
    expect(proof).toContain("**Third report: a read-only look at what `sbx` 0.57.0 prints (reported by the operator; not verified by us; nothing was made or changed).**");
    expect(proof).toContain("| Command | What is read | Seen on the real tool | If it is absent or otherwise |");
    for (const command of ["`version`", "`daemon status`", "`diagnose --format json`", "`ls --json`", "`policy ls --format json`", "`secret ls --json`", "`template ls --format json`", "`policy check network", "`policy log <name> --json`", "`exec <name>"]) {
      expect([command, proof.split("\n").some((line) => line.startsWith(`| ${command}`))]).toEqual([command, true]);
    }
    expect(read("specs/013-engine-runners/evidence/proof-sbx-mac.md")).toContain("**No wildcard rule is left**");
    expect(guide).toContain("no test of this project decides it in general");
    expect(guide).toContain("covers `broker.actions.githubusercontent.com` and not `a.b.actions.githubusercontent.com`");
    expect(guide).toContain("about every 60 seconds");
    expect(guide).toContain("which includes yours, and reads from it the names and states only");
    expect(guide).toContain("holds this runner's own credentials for as long as its job runs");
    expect(guide).toContain("**cannot be seen this way**");
    expect(guide).toContain("That last look is made once");
    expect(guide).toContain("the service leaves a test sandbox alone until it is five minutes old");
    expect(security).toContain("is **not** seen");
    expect(security).toContain("What no test here decides");
    expect(security).toContain("is taken at its word");
    expect(security).toContain("that is checked once and not again");
    expect(flat(read("specs/013-engine-runners/plan.md"))).toContain("**one on the machine's LAN address**");
  });

  test("log storage is one pattern by the owner's decision, and what it opens is said; exact names, which can go stale, only with --wildcards none", () => {
    // DECIDED by the owner on 2027-01-02: log storage is ONE pattern on the default list, the second of the list's two.
    expect(RELEASE_PATTERNS).toEqual(["*.actions.githubusercontent.com", "*.blob.core.windows.net"]);
    expect(guideRaw).toContain("\n*.blob.core.windows.net\n");
    expect(guide).toContain("two parts: 27 entries in all. The first is what GitHub itself needs, 6 entries — four names and two patterns");
    expect(guide).toContain("**Log storage is on the list by one pattern, `*.blob.core.windows.net`** — the owner's decision of 2027-01-02 (\"Yes, use the wildcard\")");
    // What it opens is said plainly, in the guide and on the security page; and that the tool was REPORTED to take it, on one Mac.
    expect(guide).toContain("**What the pattern opens: every storage account of that cloud, anybody's.**");
    expect(guide).toContain("**Reported taken, on one Mac** (2027-01-02, `sbx` 0.57.0; not verified by us)");
    expect(guide).toContain("No other version of the tool was reported. If a tool refuses it, no job starts");
    const security = flat(read("SECURITY.md"));
    expect(security).toContain("is on the default list as one pattern, `*.blob.core.windows.net` — and that pattern is every storage account of that cloud, not GitHub's.**");
    expect(security).toContain("Why it was accepted: the other entries already allow as much");
    expect(security).toContain("only trusted workflows are to run on this kind; and logs were being lost");
    expect(security).toContain("GitHub's own published guidance for self-hosted runners could not be read from where this was written, so nothing here was compared with it.");
    expect(security).toContain("The tool was reported to take this pattern on one Mac (2027-01-02, `sbx` 0.57.0; not verified by us) and to store it as written");
    // `--wildcards none`: the 140 exact names, from three ranges, 171 entries — and the guide says they can go stale
    // and names the line to look for.
    expect(RESULTS_STORAGE_RANGES).toEqual([[0, 19], [30, 49], [100, 199]]);
    expect(RESULTS_STORAGE).toHaveLength(140);
    expect(releaseAllowList({ wildcards: "none", template: null }).filter((name) => name.includes("*"))).toEqual([]);
    expect(guide).toContain("its storage as 140 exact names: `productionresultssa<number>` for each number from 0 to 19, from 30 to 49 and from 100 to 199");
    expect(guide).toContain("The list is then 171 entries. **These names can go stale**");
    expect(guide).toContain("what looks like GitHub's log storage … blocked in the last jobs. A job's log may be missing.");
    expect(blockedSentence({ logStorage: 1, actionsService: 0, other: 0 })).toContain("what looks like GitHub's log storage was blocked in the last jobs. A job's log may be missing.");
    // No storage account is written out in the guide, and no other pattern for storage is offered to copy.
    expect(guideRaw).not.toMatch(/\nproductionresultssa\d+\.blob\.core\.windows\.net\n/);
    // The spec records the decision in the owner's words, and the one exception it makes.
    const spec = flat(read("specs/013-engine-runners/spec.md"));
    expect(spec).toContain('"Do you want the wildcard?"');
    expect(spec).toContain('→ A (**Owner**, 2027-01-02, **DECIDED**): "Yes, use the wildcard and release 0.15.2". And of exact names: "It seems like we\'re playing whack-a-mole".');
    expect(spec).toContain("**27 in all**");
    expect(spec).toContain("**171 in all**");
    expect(spec).toContain("**D16's \"exact names only\" for log storage now has this one exception, by the owner's choice.**");
    expect(spec).not.toContain("PROPOSED, awaiting the owner");
    expect(flat(read("specs/013-engine-runners/tasks.md"))).toContain("GitHub's published guidance could not be read by any session of this project");
    expect(guideRaw).not.toContain("\nproductionresultssa*.blob.core.windows.net\n");
    expect(guide).toContain("Other patterns for storage, such as `productionresultssa*`, are not accepted in either mode.");
    expect(guide).toContain("It does not call such a name GitHub's and does not print the command to allow it");
    expect(guide).toContain("**`release-assets.githubusercontent.com` is on the list by the owner's decision**");
    expect(guide).toContain("a job can fetch any public release file of any repository");
    expect(security).toContain("is on a job's list by the owner's decision, by its exact name");
    expect(security).toContain("The list has two patterns, both the release's own, and no command of the worker can allow any other (`productionresultssa*.blob.core.windows.net`, say, is refused)");
    expect(method).toContain("**`release-assets.githubusercontent.com` is on it — the owner's decision**");
    expect(method).toContain("**There is no pattern for log storage**");
    expect(read("specs/013-engine-runners/tasks.md")).toContain("30. (Decided by the owner, 2026-12-30: `release-assets.githubusercontent.com` is on the default list, by its exact name.)");
  });

  test("what could not be checked without a real `sbx` has a row each, pending", () => {
    const rows = acceptance.split("\n").filter((line) => /^\| [SB]-\d+ \|/.test(line));
    const row = (id: string) => rows.find((line) => line.startsWith(`| ${id} |`)) ?? "";
    for (const [id, about] of [
      ["S-25", "A rule of **one sandbox** is listed"],
      ["S-26", "`docker.io/library/sandbox-kit-assembled`"],
      ["S-27", "while the daemon restarts"],
      // `nc` was reported absent (2027-01-01): the row keeps what it first assumed, and says what was reported.
      ["S-28", "`pgrep`, `nc`"],
      ["S-38", "`python3` binds port 47631"],
      ["S-39", "never after a pipe"],
      ["S-29", "Where a forwarded SSH agent's socket appears"],
      ["S-30", "`--template <name>` on `create`"],
      ["S-31", "onto a name that already exists"],
      ["S-32", "also when something is stored"],
      ["S-33", "allow every path (`**`) to read and to write"],
      ["S-34", "its name was not reported"],
      ["S-35", "`docker.io/library/running-man-runner`"],
      ["S-36", "ls -ld /home/agent /home/agent/actions-runner"],
      ["S-37", "python3 -m venv"],
      ["B-53", "A rule of your own for all sandboxes"],
      ["B-54", "`sbx daemon restart`"],
      ["B-55", "another digest"],
      ["B-56", "engine allow nas.lan"],
      ["B-57", "`runs-on: self-hosted` only"],
    ] as const) {
      expect([id, row(id).includes(about), sbxRowStatus(row(id))]).toEqual([id, true, SBX_ROWS_REPORTED.includes(id) ? "reported" : "pending"]);
    }
    expect(read("specs/013-engine-runners/tasks.md")).toContain("A deciding test for a route from a sandbox to the host that goes past the tool's proxy: none exists");
  });
});

describe("an acceptance report cannot read accepted while a required check is pending (FR-046)", () => {
  /** The rows of the live-checks table: id, class and status. */
  function liveRows(report: string) {
    const from = report.indexOf("Live checks");
    const to = report.indexOf("Simulated checks");
    return report
      .slice(from, to === -1 ? undefined : to)
      .split("\n")
      .filter((line) => /^\| [A-Z]+-\d+ \|/.test(line))
      .map((line) => line.split("|").map((cell) => cell.trim()))
      .map((cells) => ({ id: cells[1]!, klass: cells[6]!, status: cells[7]! }));
  }
  /** What a report's summary may say, given its rows. */
  function summaryAllowed(report: string): { accepted: boolean; pending: string[] } {
    const summary = /^> \*\*Summary: ([^*]+)\*\*/m.exec(report)?.[1] ?? "";
    const pending = liveRows(report)
      .filter((row) => /^Required/.test(row.klass) && !/^\**PASSED\**$/.test(row.status) && !/^\**BLOCKED\**/.test(row.status))
      .map((row) => row.id);
    return { accepted: /\bACCEPTED\b/.test(summary) && !/\bNOT (YET )?ACCEPTED\b/.test(summary), pending };
  }

  const report = read("specs/008-runner-host-pool/evidence/acceptance-report-a.md");

  test("report A: its summary says not accepted, and every live row is still pending", () => {
    const rows = liveRows(report);
    expect(rows.map((row) => row.id)).toEqual(Array.from({ length: 26 }, (_, i) => `A-${String(i + 1).padStart(2, "0")}`));
    for (const row of rows) expect([row.id, row.status]).toEqual([row.id, "**LIVE VALIDATION PENDING**"]);
    const { accepted, pending } = summaryAllowed(report);
    expect(accepted).toBe(false);
    expect(pending.length).toBeGreaterThan(10);
    expect(report).toMatch(/^> \*\*Summary: NOT YET ACCEPTED/m);
  });

  test("the rule itself: accepted with a required row pending is caught; with all required rows passed it is allowed", () => {
    const claimed = report.replace(/^> \*\*Summary: [^*]+\*\*/m, "> **Summary: ACCEPTED.**");
    expect(summaryAllowed(claimed)).toMatchObject({ accepted: true });
    expect(summaryAllowed(claimed).pending.length).toBeGreaterThan(0);
    const passed = claimed.replaceAll("**LIVE VALIDATION PENDING**", "PASSED");
    expect(summaryAllowed(passed)).toEqual({ accepted: true, pending: [] });
    // "Not yet accepted" is never read as accepted.
    expect(summaryAllowed(report.replace(/^> \*\*Summary: [^*]+\*\*/m, "> **Summary: NOT YET ACCEPTED — every check passed in simulation.**")).accepted).toBe(false);
  });

  test("every report of this feature obeys it, and no simulated row stands in for a live one", () => {
    for (const name of ["acceptance-report-a.md", "acceptance-report-b.md"]) {
      const text = read(`specs/008-runner-host-pool/evidence/${name}`);
      const { accepted, pending } = summaryAllowed(text);
      expect([name, accepted && pending.length > 0]).toEqual([name, false]);
      // A live row never carries a simulated result.
      for (const row of liveRows(text)) expect([row.id, /simulat/i.test(row.status)]).toEqual([row.id, false]);
    }
    expect(read("specs/008-runner-host-pool/evidence/README.md")).toMatch(/no simulated row may stand in for a live one/);
  });

  test("the simulated rows of report A name suites that exist", () => {
    const section = report.slice(report.indexOf("## 3. Simulated checks"), report.indexOf("## 4."));
    const files = [...section.matchAll(/`((?:tests|shared|worker|src|frontend)\/[^`]+\.tsx?)`/g)].map((match) => match[1]!);
    expect(files.length).toBeGreaterThanOrEqual(5);
    for (const file of files) expect([file, existsSync(join(ROOT, file))]).toEqual([file, true]);
  });
});

describe("deferred work of the host lifecycle (009) is an issue, never a note in the code", () => {
  test("no lifecycle source, script or contract file holds an inline deferral", () => {
    const { readdirSync } = require("node:fs") as typeof import("node:fs");
    const root = join(import.meta.dir, "..", "..");
    const files = [
      ...readdirSync(join(root, "worker/lifecycle")).map((name) => `worker/lifecycle/${name}`),
      ...readdirSync(join(root, "scripts")).map((name) => `scripts/${name}`),
      "shared/lifecycle.ts",
      "shared/proposal.ts",
      "shared/release.ts",
      "worker/service-systemd.ts",
      "src/core/setup-command.ts",
      "src/core/leave.ts",
    ];
    const marks = new RegExp(`\\b(${["TO" + "DO", "FIX" + "ME", "X" + "XX", "HA" + "CK"].join("|")})\\b`);
    expect(files.filter((file) => marks.test(readFileSync(join(root, file), "utf8")))).toEqual([]);
  });
});

describe("the scale-set guide says what is and is not validated, how to turn it on and how to go back (011, T059)", () => {
  // A quotation's marker at the start of a line is not part of its sentence.
  const guide = flat(read("docs/scale-sets.md").replace(/^> ?/gm, ""));

  test("it is marked experimental and not validated live, and says whose reports the rest rests on", () => {
    expect(guide).toContain("Experimental. Not validated live.");
    expect(guide).toMatch(/reported by the operator, not verified by us/);
    expect(guide).toMatch(/Do not put work that matters on a scale set yet/);
    // Nowhere does it say that anything was validated live: every mention of it is a denial.
    const mentions = guide.match(/.{0,12}validated (live|against GitHub)/gi) ?? [];
    expect(mentions.length).toBeGreaterThan(0);
    for (const mention of mentions) expect([mention, /not (yet )?validated/i.test(mention)]).toEqual([mention, true]);
  });

  test("the workflow line is one word, the same in every organization, and follows from the kind alone", () => {
    expect(read("docs/scale-sets.md")).toContain("runs-on: running-man-linux-arm64\n");
    expect(guide).toMatch(/It is the same word in every organization/);
    expect(guide).toMatch(/not from the account, a host, the runner group, or anything random/);
    expect(guide).toContain("SCALE_SET_NAME_PREFIX");
    expect(guide).toMatch(/Running Man did not create is never adopted, changed or deleted/);
  });

  test("turning it on for one organization, in order: the switch, room, create, listen, one workflow", () => {
    const steps = ["SCALE_SETS=true", "Leave room.", "Create the scale set.", "Start listening.", "Move one workflow."];
    const at = steps.map((step) => guide.indexOf(step));
    expect(at.every((index) => index > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  test("the way back: one workflow, the organization, removing it, and the order for switching the feature off", () => {
    const back = guide.slice(guide.indexOf("## Going back"), guide.indexOf("## What to know"));
    expect(back).toMatch(/change its `runs-on` back/);
    expect(back).toMatch(/Go back to standing runners only/);
    expect(back).toMatch(/a job that is running finishes/);
    // The order for switching off, since Remove takes the runners with it (review finding S4).
    expect(back).toMatch(/\*Remove\* each scale set, wait until its row is\s+gone, and only then set `SCALE_SETS` back/);
    // And what happens if it is switched off with scale sets still there: nothing held, nothing deleted, and it is said.
    expect(back).toMatch(/closes a session it had left open, withdraws their runners that have no job,\s+and lets a running job finish/);
    expect(back).toMatch(/It does \*\*not\*\* delete the scale sets at\s+GitHub/);
    expect(back).toMatch(/at the\s+top of the home page, with each scale set that is left and what to do/);
    // An organization that stops being served: its scale sets first, its runner group only then.
    expect(back).toMatch(/its scale sets are removed first, as by \*Remove\*,\s+and its runner group at GitHub is deleted only when they are gone/);
  });

  test("several organizations: the default offers free slots to everybody, says what that costs, and names the stricter option with its gaps (2026-12-31)", () => {
    const raw = read("docs/scale-sets.md");
    const sharing = raw.slice(raw.indexOf("## Several organizations on the same slots"), raw.indexOf("## Hosts that are updated, held or testing")).replace(/^ *> ?/gm, "").replace(/\s+/g, " ");
    expect(sharing).toContain("Free slots are offered to every organization at once. A job that GitHub has assigned is never left waiting while a slot of its kind is free.");
    expect(sharing).toContain("two organizations can each be assigned a job for the same slot");
    expect(sharing).toContain("**One runs. The other waits, assigned, with no runner.**");
    expect(sharing).toContain("**The job that waits is started first when a slot of its kind frees**: before any standing runner that is due");
    // What GitHub does with it is reported, not verified, and said so with the numbers.
    expect(sharing).toMatch(/\*Reported\* from the run of 2026-12-30 with one organization, and \*\*not verified\*\* with two: an assigned job with no runner is taken back after 300 seconds/);
    expect(sharing).toContain("three assignments in all, and after the third the job stays assigned");
    // The words the row shows are the words of the code.
    expect(sharing).toContain("1 job assigned and waiting for a slot");
    expect(sharing).toContain("Waited for a slot; GitHub took it back once");
    // The stricter option: off by default, and its two gaps in so many words.
    expect(sharing).toContain("### The stricter option: `SCALE_SET_OFFER=one_at_a_time`");
    expect(sharing).toContain("**off by default: stricter, slower, and with the known gaps below.**");
    expect(sharing).toContain("**Known gaps, not closed.**");
    expect(sharing).toContain("**A lower number that does not arrive is given up on after a time** (#256).");
    expect(sharing).toContain("**Across a restart** (#257).");
    // Nothing of the promise is claimed for the default any more.
    expect(sharing.slice(0, sharing.indexOf("### The stricter option"))).not.toMatch(/never promised|never broken/);
    // Every live check is pending, and the rows are in the evidence under the same names.
    expect(sharing).toContain("Every check below is LIVE VALIDATION PENDING.");
    const evidence = read("specs/011-scale-sets/evidence/README.md");
    for (let n = 1; n <= 20; n++) {
      const id = `S-${String(n).padStart(2, "0")}`;
      expect([id, sharing.includes(`**${id},`)]).toEqual([id, true]);
      const row = evidence.split("\n").find((line) => line.startsWith(`| ${id} |`));
      expect([id, row?.includes("**LIVE VALIDATION PENDING**")]).toEqual([id, true]);
    }
    // The settings table and the environment contract give the same default.
    expect(raw).toContain("| `SCALE_SET_OFFER` | `all` |");
    expect(read("specs/002-first-arm64-job/contracts/env.md")).toContain("| `SCALE_SET_OFFER` | No | `all` |");
  });

  test("what a job does not do by itself, and what is not visible", () => {
    expect(guide).toMatch(/A job does not move to a GitHub-hosted runner by itself/);
    expect(guide).toMatch(/A job GitHub has queued for the scale set and not assigned is not shown/);
    expect(guide).toMatch(/A job waits when no slot is free/);
  });

  test("every behaviour that was not measured is marked as such, with the setting that stands in for it", () => {
    expect(guide.match(/Not measured:/g)!.length).toBeGreaterThanOrEqual(6);
    const env = read("specs/002-first-arm64-job/contracts/env.md");
    for (const setting of ["SCALE_SETS", "SCALE_SET_NAME_PREFIX", "SCALE_SET_IDLE_WITHDRAW_SECONDS", "SCALE_SET_CLAIM_AFTER_TAKE_BACK", "SCALE_SET_RENEW_POLL", "SCALE_SET_GAP_NOTICE_SECONDS", "SCALE_SET_ASSIGNED_NOTICE_SECONDS"]) {
      expect([setting, guide.includes(`\`${setting}`)]).toEqual([setting, true]);
      expect([setting, env.includes(`| \`${setting}\` |`)]).toEqual([setting, true]);
    }
  });

  test("the name the guide gives is the name the code derives", async () => {
    const { scaleSetNameOf } = await import("../../src/core/scale-sets");
    expect(scaleSetNameOf("linux/arm64/docker-container")).toBe("running-man-linux-arm64");
    expect(guide).toContain("`running-man-linux-x64`");
    expect(scaleSetNameOf("linux/x64/docker-container")).toBe("running-man-linux-x64");
    expect(scaleSetNameOf("linux/arm64/docker-container", "lab-")).toBe("lab-running-man-linux-arm64");
    expect(guide).toContain("lab-running-man-linux-arm64");
    // Every name in the guide's table is one the code gives, and the code gives no other for those ways of running.
    for (const kind of ["macos/arm64/tart-vm", "linux/arm64/sbx-sandbox", "linux/x64/sbx-sandbox", "linux/arm64/proxmox-vm", "linux/x64/proxmox-vm"]) {
      const name = scaleSetNameOf(kind);
      expect(name).not.toBeNull();
      expect(guide).toContain(`\`${name}\``);
    }
    expect(scaleSetNameOf("linux/arm64/some-other-way")).toBeNull();
    expect(guide).toMatch(/no name is made up: creating a scale set is refused/);
  });

  test("what main brought after scale sets were written: an update's drain, held kinds, the kinds that have none, the image, and the upgrade (R27)", async () => {
    // Emphasis is not part of a sentence.
    const plain = guide.replaceAll("**", "");
    // A host drained for an update, in the words the line itself shows.
    expect(plain).toMatch(/A host drained for an update of its worker/);
    expect(plain).toMatch(/no scale-set runner is started on it, and its slots are offered to nobody/);
    expect(plain).toMatch(/a scale-set runner that has a job there finishes it/);
    expect(plain).toMatch(/a job GitHub gave in the instant before the drain began has no slot/);
    const { noHostText } = await import("../../frontend/src/components/scaleSetText");
    for (const because of ["updating", "held"] as const) expect(plain).toContain(noHostText({ noHostBecause: because }));
    // The kinds that have no scale set yet, by the code the server refuses with.
    expect(plain).toMatch(/Only the two container kinds can be created in this release/);
    expect(plain).toContain("`kind_not_yet`");
    expect(plain).toMatch(/at most two macOS guests on a Mac/);
    // One image for every runner, and the configuration's one way to the host.
    expect(plain).toMatch(/a scale-set runner is started from the same image as the standing runners beside it/);
    expect(plain).toMatch(/it is not stored, logged or put on a command line/);
    // What the operator does at GitHub, and nothing more.
    expect(plain).toMatch(/organization permission "Self-hosted runners: Read and write"/);
    expect(plain).toMatch(/You do not create a group, a scale set or a runner at GitHub by hand/);
    // The upgrade: the number the schema has, the release that carries it, server first.
    const { SCHEMA_VERSION } = await import("../../src/db/schema");
    expect(plain).toContain(`0.13.0 has one stored-data change (${SCHEMA_VERSION})`);
    expect(plain).toMatch(/Server first, workers whenever/);
    const upgrade = flat(read("docs/operator-guide.md"));
    expect(upgrade).toContain(`Coming to 0.13.0 from 0.12.0: **one stored-data change (${SCHEMA_VERSION})**`);
    expect(upgrade).toMatch(/\*\*Server first\*\*, workers whenever: nothing a host sends or is sent changes for scale sets/);
    // The live checks for it exist, and none is claimed.
    const evidence = read("specs/011-scale-sets/evidence/README.md");
    for (const row of ["S-09", "S-10", "S-11"]) {
      expect(plain).toContain(`${row},`);
      expect(evidence.split("\n").find((line) => line.startsWith(`| ${row} |`))).toContain("LIVE VALIDATION PENDING");
    }
  });

  test("what the full run was reported to show is said as reported, with what to do about a job that has no runner", () => {
    expect(guide).toMatch(/three assignments in all, and after the\s+third nothing more was seen to happen/);
    expect(guide).toMatch(/GitHub will\s+not offer the job again; free a slot of that kind, or cancel the run/);
    expect(guide).toMatch(/Run one server\./);
    expect(guide.match(/Reported:/g)!.length).toBeGreaterThanOrEqual(5);
    // Nothing in the guide claims the feature was validated.
    expect(guide).toMatch(/Experimental\. Not validated live\./);
    expect(guide).not.toMatch(/(?<!not )validated live/i);
    expect(guide).not.toMatch(/(?<!not )verified by us/i);
  });
});

describe("the first run of the built worker against a real `sbx` is recorded as reported, and the documents say what the build reads since", () => {
  const live = read("specs/013-engine-runners/evidence/live-run-2027-01-01.md");
  const proof = read("specs/013-engine-runners/evidence/proof-sbx-mac.md");
  const method = read("specs/013-engine-runners/contracts/sbx-method.md");
  const guide = flat(read("docs/engine-runners.md"));

  test("the record says who reported it, that nothing in it was observed by this project, and that the run failed", () => {
    expect(live).toMatch(/^> \*\*Summary: REPORTED by the operator, 2027-01-01; not verified by us\.\*\*/m);
    expect(live).toContain("This project observed none of it.");
    expect(live).toContain("**`engine sbx template` failed (exit 2) and `running-man-worker check` held the kind (`separation_not_measured`)**");
    expect(live).toContain("**none of that was run against a real `sbx` either.**");
    // Seen and inferred are kept apart, and so is what was not shown.
    for (const heading of ["### 4. Cause A — the exit status of `sbx policy check` (seen)", "the consequence inferred)", "### Reported as not shown", "## Read from the code (this project's own reading; nothing here was observed on a Mac)"]) {
      expect([heading, live.includes(heading)]).toEqual([heading, true]);
    }
    expect(live).not.toMatch(/\b[Ww]e (saw|observed|measured|verified)\b|\bPASSED\b|\bVERIFIED BY US\b/);
    expect(read("specs/013-engine-runners/evidence/README.md")).toContain("[live-run-2027-01-01.md](./live-run-2027-01-01.md) | **REPORTED by the operator, 2027-01-01; not verified by us**");
  });

  test("the status that was wrong is corrected where it stood, and no document still says the check exits 0 either way", () => {
    const row = proof.split("\n").find((line) => line.startsWith("| P-SBX-21 |") && line.includes("`policy check network --json`"))!;
    expect(row).toContain("~~exits 0 either way~~ — **corrected by the operator on 2027-01-01: that was wrong.**");
    expect(row).toContain("**and exits 1**");
    for (const text of [method, guide, read("specs/013-engine-runners/contracts/launch-method.md"), read("SECURITY.md")]) {
      expect(text).not.toMatch(/exits 0 (either way|whatever the answer) \(reported|the exit status says nothing/);
    }
    expect(method).toContain("only when `policy check` printed a JSON object whose `allowed` is `false`, **at exit status 0 or 1**");
    expect(guide).toContain('Only the tool\'s explicit "not allowed" counts as removed: its JSON answer with `"allowed": false`, at exit status 0 or 1.');
    // And that is what the code reads.
    const said = (stdout: string, exitCode: number) => parseAllowed({ exitCode, stdout, stderr: "" });
    expect([said('{"allowed":false}', 1), said('{"allowed":false}', 0), said('{"allowed":true}', 0), said('{"allowed":true}', 1), said('{"allowed":false}', 2)]).toEqual([false, false, true, null, null]);
  });

  test("every exit status the worker reads has its row, and what no report gives says NOT SEEN", () => {
    const table = live.slice(live.indexOf("## Every exit status the worker reads from `sbx`"), live.indexOf("## What the build did with it"));
    for (const command of ["`version`", "`daemon status`", "`diagnose --format json`", "`ls --json`", "`policy ls --format json`", "`settings get <key> --json`", "`secret ls [--global] --json`", "`template ls --format json`", "`policy check network --sandbox <name> <target> --json`", "`policy allow network --sandbox <name> <target>`", "`policy rm network --sandbox <name> <target> --force`", "`policy log <name> --json`", "`create … shell`", "`run -d --name <name>`", "`exec [-i] --no-progress <name> <shell> -c <script>`", "`stop <name>`", "`template save <sandbox> <name>`", "`template rm <name>`", "`rm --force <name>`"]) {
      expect([command, table.split("\n").some((line) => line.startsWith(`| ${command} |`) || line.startsWith(`| **${command}** |`))]).toEqual([command, true]);
    }
    const row = (command: string) => table.split("\n").find((line) => line.startsWith(`| ${command} |`) || line.startsWith(`| **${command}** |`))!;
    for (const unseen of ["`stop <name>`", "`template save <sandbox> <name>`", "`template rm <name>`", "`policy check network --sandbox <name> <target> --json`", "`exec [-i] --no-progress <name> <shell> -c <script>`"]) {
      expect([unseen, row(unseen).includes("NOT SEEN")]).toEqual([unseen, true]);
    }
  });

  test("the listener's programs and the address's sources are in the documents in the order the code tries them", () => {
    expect([...INNER_LISTENERS]).toEqual(["python3", "socat", "nc"]);
    expect([...INNER_ADDRESS_SOURCES]).toEqual(["python3", "ip", "hosts", "hostname"]);
    expect(guide).toContain("`python3` first, then `socat`, then `nc`; and the sandbox's own address is read with `python3`, then `ip`, then from `/etc/hosts`, then with `hostname`");
    expect(method).toContain("is the first of `python3`, `socat`, `nc` that the image holds and that starts, and B's address the first answer of `python3`, `ip -4 -o addr show scope global`, `/etc/hosts` (the line of the sandbox's own name), `hostname -i`");
    for (const note of ["no_inner_listener", "inner_address_unread", "inner_listener_unread", "inner_listener_deaf"]) {
      expect([note, method.includes(`\`${note}\``), note in HOLD_NOTES]).toEqual([note, true, true]);
    }
    // What was never run is said so, where the operator will read it.
    expect(live).toContain("**Only the `python3` listener was run at all — on a Linux machine of this project's, outside any sandbox; `socat` and `nc` were never run.**");
    expect(guide).toContain("it is never counted as \"not reached\"");
  });

  test("the third run is recorded as reported: what passed without its shapes, and the name the tool refused", () => {
    const third = read("specs/013-engine-runners/evidence/live-run-2027-01-01-third.md");
    expect(third).toMatch(/^> \*\*Summary: REPORTED by the operator, 2027-01-01; not verified by us\.\*\*/m);
    expect(third).toContain("This project observed none of it.");
    expect(third).toContain("**none of that was run against a real `sbx` either.**");
    expect(third).not.toMatch(/\b[Ww]e (saw|observed|measured|verified)\b|\bPASSED\b|\bVERIFIED BY US\b/);
    for (const heading of ["## As reported", "### Reported as not shown", "## Read from the code and the earlier records (this project's own reading; nothing here was observed on a Mac)", "## What the next run will be the first to reach"]) {
      expect([heading, third.includes(heading)]).toEqual([heading, true]);
    }
    expect(third).toContain("sandbox name cannot contain underscores: ");
    expect(third).toContain("**The shapes were not received.**");
    expect(read("specs/013-engine-runners/evidence/README.md")).toContain("[live-run-2027-01-01-third.md](./live-run-2027-01-01-third.md) | **REPORTED by the operator, 2027-01-01; not verified by us**");
    expect(read("specs/013-engine-runners/evidence/live-run-2027-01-01-second.md")).toContain("[live-run-2027-01-01-third.md](./live-run-2027-01-01-third.md)");
    // The name the documents give is the name the worker makes, and the rows that a report answered say that their shapes are missing.
    const name = sandboxName("<mark>", "rnr_w0rLRtOnszhbaJxh");
    expect(name).toHaveLength("rm-<mark>-".length + 32);
    expect(third).toContain(`\`${name}\``);
    const rows = read("specs/013-engine-runners/evidence/acceptance-sbx-mac.md").split("\n");
    for (const id of ["S-23", "S-24", "S-30", "S-35"]) expect([id, rows.find((line) => line.startsWith(`| ${id} |`))!.includes("REPORTED as passing; shapes not yet received")]).toEqual([id, true]);
    const row = rows.find((line) => line.startsWith("| S-40 |"))!;
    expect(row).toContain(`rm-00000000-${runnerRest(namedProbeId(1798815363162))}`);
    expect(row).toMatch(/\*\*LIVE VALIDATION PENDING\*\* \|$/);
    for (const text of [read("specs/013-engine-runners/contracts/sbx-method.md"), read("docs/engine-runners.md")]) expect(text).toContain("hexadecimal");
  });

  test("the fourth run — the first real jobs — is recorded as reported: what was not received is said, and the rows and the documents follow", () => {
    const fourth = read("specs/013-engine-runners/evidence/live-run-2027-01-01-fourth.md");
    expect(fourth).toMatch(/^> \*\*Summary: REPORTED by the operator, 2027-01-01; not verified by us\.\*\*/m);
    expect(fourth).toContain("This project observed none of it.");
    expect(fourth).toContain("the operator's full report has not.");
    expect(fourth).toContain("**none of that was run against a real `sbx` either.**");
    expect(fourth).not.toMatch(/\b[Ww]e (saw|observed|measured|verified)\b|\bPASSED\b|\bVERIFIED BY US\b/);
    for (const heading of ["## As reported", "### Reported as not run", "### Reported as not shown", "## Read from the code (this project's own reading; nothing here was observed on a Mac)", "## What the build did with it (none of it run against a real `sbx` by this project)", "## To learn next"]) {
      expect([heading, fourth.includes(heading)]).toEqual([heading, true]);
    }
    // No mark of a real host; the question of several targets in one command is asked, not answered.
    expect(fourth).not.toMatch(/rm-[0-9a-f]{8}-|sha256:[0-9a-f]{8}/);
    expect(fourth).toContain("`sbx policy allow network --help`");
    expect(fourth).toContain("Nothing is built on a guess of it.");
    expect(read("specs/013-engine-runners/evidence/README.md")).toContain("[live-run-2027-01-01-fourth.md](./live-run-2027-01-01-fourth.md) | **REPORTED by the operator, 2027-01-01; not verified by us**");
    const rows = read("specs/013-engine-runners/evidence/acceptance-sbx-mac.md").split("\n");
    for (const id of ["S-08", "S-24", "S-25", "S-37", "B-13", "B-19", "B-20", "B-21", "B-22", "B-33a", "B-33b", "B-40", "B-41", "B-53", "B-58"]) {
      const row = rows.find((line) => line.startsWith(`| ${id} |`))!;
      expect([id, row.includes("**The fourth run of the same day** (server and workers 0.15.0; [live-run-2027-01-01-fourth.md](./live-run-2027-01-01-fourth.md); REPORTED by the operator, a short account only — the full report has not been received; not verified by us)"), /The rest of this row: \*\*LIVE VALIDATION PENDING\*\* \|$/.test(row)]).toEqual([id, true, true]);
    }
    // The shape a rule of one sandbox was reported in is what the worker reads, and the documents say so.
    const one = "rm-<mark>-abc";
    expect(ownSandboxOf({ scope: `sandbox:${one}`, applies_to: `sandbox:${one}`, sandbox_id: one })).toBe(one);
    expect(ownSandboxOf({ scope: "global", applies_to: "all" })).toBeNull();
    for (const text of [read("specs/013-engine-runners/contracts/sbx-method.md"), read("SECURITY.md"), read("docs/engine-runners.md")]) expect(text.replace(/\s+/g, " ")).toContain("the plain name in `sandbox_id`");
    // The lines a launch says of its steps are in the guide in the worker's own form.
    expect(read("docs/engine-runners.md")).toContain("<runner>: sandbox step: 27 of 27 allowed name(s), 4 command(s), 2.0 s");
  });

  test("the fifth run — the first real jobs that pass — is recorded as reported: what was not received is said, and the rows follow", () => {
    const fifth = read("specs/013-engine-runners/evidence/live-run-2027-01-02-fifth.md");
    expect(fifth).toMatch(/^> \*\*Summary: REPORTED by the operator, 2027-01-02; not verified by us\.\*\*/m);
    expect(fifth).toContain("This project observed none of it.");
    expect(fifth).toContain("the operator's full report has not.");
    expect(fifth).toContain("**none of that was run against a real `sbx` either.**");
    expect(fifth).not.toMatch(/\b[Ww]e (saw|observed|measured|verified)\b|\bPASSED\b|\bVERIFIED BY US\b/);
    for (const heading of ["## As reported", "### Reported as not run", "### Reported as not shown", "## Read from the code (this project's own reading; nothing here was observed on a Mac)", "## What the build did with it (none of it run against a real `sbx` by this project)", "## To learn next"]) {
      expect([heading, fifth.includes(heading)]).toEqual([heading, true]);
    }
    // No mark of a real host: it is written `<mark>` wherever it is written at all.
    expect(fifth).not.toMatch(/rm-[0-9a-f]{8}-/);
    // The figures, as they were reported.
    for (const figure of ["18.6 s | 20.8 s | 19.3 s | 19.2 s", "36.9 s | 37.6 s | 37.0 s | 36.0 s", "6.4 s | 6.4 s | 6.4 s | 6.4 s", "`productionresultssa30.blob.core.windows.net`", "numbers **0 to 19, 30 to 49 and 100 to 199**", "`memory.swap.max` reads **`max`**, not `0`", "**The form with several names was not tried.**"]) {
      expect([figure, fifth.includes(figure)]).toEqual([figure, true]);
    }
    expect(read("specs/013-engine-runners/evidence/README.md")).toContain("[live-run-2027-01-02-fifth.md](./live-run-2027-01-02-fifth.md) | **REPORTED by the operator, 2027-01-02; not verified by us**");
    const rows = read("specs/013-engine-runners/evidence/acceptance-sbx-mac.md").split("\n");
    for (const id of ["S-08", "S-25", "S-26", "S-37", "B-03", "B-13", "B-19", "B-20", "B-21", "B-22", "B-33a", "B-34", "B-40", "B-41", "B-43", "B-47", "B-52", "B-53", "B-58"]) {
      const row = rows.find((line) => line.startsWith(`| ${id} |`))!;
      expect([id, row.includes("**The fifth run** (2027-01-01 and 02, server and workers 0.15.1; [live-run-2027-01-02-fifth.md](./live-run-2027-01-02-fifth.md); REPORTED by the operator — the full report has not been received; not verified by us)"), /The rest of this row: \*\*LIVE VALIDATION PENDING\*\* \|$/.test(row)]).toEqual([id, true, true]);
    }
  });

  test("the sixth run — the pattern taken, several names in one command, both logs visible — is recorded as reported, and the rows follow", () => {
    const sixth = read("specs/013-engine-runners/evidence/live-run-2027-01-02-sixth.md");
    expect(sixth).toMatch(/^> \*\*Summary: REPORTED by the operator, 2027-01-02; not verified by us\.\*\*/m);
    expect(sixth).toContain("This project observed none of it.");
    expect(sixth).toContain("**none of that was run against a real `sbx` either.**");
    expect(sixth).toContain("**The operator filled no row of the checklist**, and no row is accepted.");
    expect(sixth).not.toMatch(/\b[Ww]e (saw|observed|measured|verified)\b|\bPASSED\b|\bVERIFIED BY US\b/);
    for (const heading of ["## As reported", "### Reported as not run", "### Reported as not shown", "## Read from the code (this project's own reading; nothing here was observed on a Mac)", "## What the build did with it (none of it run against a real `sbx` by this project)", "## To learn next"]) {
      expect([heading, sixth.includes(heading)]).toEqual([heading, true]);
    }
    // No mark of a real host, and no run of a repository.
    expect(sixth).not.toMatch(/rm-[0-9a-f]{8}-|actions\/runs\/\d/);
    // The figures and the two lines, as they were reported.
    for (const figure of [
      "PASS  the tool takes the patterns of a job's allow list: *.actions.githubusercontent.com, *.blob.core.windows.net: each by a command of its own",
      "PASS  a job's allow list is made with several names in one command: 24 names in 2 commands, each command asked about afterwards",
      "\"27 of 27 allowed name(s), 4 command(s), 1.9 s\"",
      "| 1.9 s | 1.8 s | 1.9 s |",
      "| 21.5 s | 20.9 s | 21.0 s |",
      "**The kind had no runner for 2 minutes 46 seconds** (04:34:09 to 04:36:55).",
      "**One command with 25 names becomes 25 rules, each with one name and an id of its own.**",
      "**what removed the other four is not known**",
      "(issue #333)",
      "Scale-set row S-21.",
    ]) {
      expect([figure, sixth.includes(figure)]).toEqual([figure, true]);
    }
    expect(read("specs/013-engine-runners/evidence/README.md")).toContain("[live-run-2027-01-02-sixth.md](./live-run-2027-01-02-sixth.md) | **REPORTED by the operator, 2027-01-02; not verified by us**");
    const rows = read("specs/013-engine-runners/evidence/acceptance-sbx-mac.md").split("\n");
    for (const id of ["S-08", "S-25", "S-26", "B-13", "B-19", "B-20", "B-22", "B-33a", "B-34", "B-40", "B-53", "B-58", "B-60"]) {
      const row = rows.find((line) => line.startsWith(`| ${id} |`))!;
      expect([id, row.includes("**The sixth run** (2027-01-02, server and workers 0.15.2; [live-run-2027-01-02-sixth.md](./live-run-2027-01-02-sixth.md); REPORTED by the operator; not verified by us)"), /The rest of this row: \*\*LIVE VALIDATION PENDING\*\* \|$/.test(row)]).toEqual([id, true, true]);
    }
    // The row the run did not reach is as it was.
    expect(rows.find((line) => line.startsWith("| S-21 |"))!.includes("sixth")).toBe(false);
    // The guide: what an update costs, how the tool keeps the list, and the times.
    const guide = flat(read("docs/engine-runners.md"));
    expect(guide).toContain("On one Mac it had no runner for about 2 minutes 46 seconds (reported, 2027-01-02; not verified by us)");
    expect(guide).toContain("**Update the worker when no sandbox job is due**");
    expect(guide).toContain("**The tool keeps such a command as one rule for each name, each with an id of its own**");
    expect(guide).toContain("all the steps took 20.9 to 21.5 seconds, of which the allow list — 27 names in 4 commands — took 1.8 to 1.9 seconds");
    expect(guide).toContain("about jobs from before it: issue #333.");
  });

  test("after the fifth run no document says that no job ran on a real machine, and none says more than was reported", () => {
    const guide = flat(read("docs/engine-runners.md"));
    expect(guide).toContain("> **Experimental. Not validated live.** Everything in this chapter was built and tested against a");
    expect(guide).toContain("real jobs were reported to run to their end and pass in a");
    expect(guide).toContain("(2027-01-01 and 02) — reported, and not observed by this project.");
    expect(guide).toContain("no row of it is accepted; the rows a");
    const security = flat(read("SECURITY.md"));
    expect(security).toContain("**This kind is experimental and has not been validated live.**");
    expect(security).toContain("this project observed none of it, and no row of the by-hand checklist is accepted.");
    // The two statements of how log storage is listed no longer contradict each other, and the known gap is said.
    expect(security).not.toContain("the one name a run recorded");
    expect(security).toContain("what the second of them opens is in the next paragraph");
    expect(security).toContain("two real jobs passed and lost their logs to accounts that were not listed (numbers 9 and 30, reported)");
    const notes = flat(read("docs/deploy/standalone.md"));
    for (const text of [guide, security, notes, flat(read("README.md"))]) expect(text).not.toMatch(/has not run a job on a real machine|not yet run on a real machine/);
    expect(notes).toContain("The kind is still experimental and not validated live. Real jobs were reported by the operator to pass in a sandbox on this release, on one Mac");
  });

  test("the tool's own images that pile up are said to be the operator's to remove, and no command is given that nobody reported", () => {
    const guide = flat(read("docs/engine-runners.md"));
    expect(guide).toContain("**Each rebuild of the template was reported (2027-01-02) to leave one more of them**");
    expect(guide).toContain("you may remove them by hand with the tool's own command if you wish. The tool's help was reported (2027-01-02, `sbx` 0.57.0; not verified by us) to give `sbx template rm TAG|DIGEST|ID`, which removes one image, and `sbx template prune --dry-run`, which only previews; nobody has reported either run on such an image");
    // The one command that is warned against, and never recommended: by its own help it can take the worker's template.
    expect(guide).toContain("**Do not run `sbx template prune --all` on a host that serves this kind**: its help says that it also removes unused tagged images, including saved templates");
    expect(guide).toContain("what removed the other four is not known (issue #330)");
    expect(guide).toContain("**The worker never removes it**");
  });

  test("the guide says, as reported, that the sandbox's engine enforces no swap limit, and what that means for a job", () => {
    const guide = flat(read("docs/engine-runners.md"));
    expect(guide).toContain("as reported by the operator from a workflow that probes the engine inside a sandbox (2027-01-02, `sbx` 0.57.0; not verified by us)");
    expect(guide).toContain("the sandbox's engine does not enforce a swap limit.**");
    expect(guide).toContain("a container's `memory.swap.max` reads `max`, not `0`");
    expect(guide).toContain("The sandbox has no swap at all (`/proc/swaps` is empty)");
    expect(guide).toContain("**a job that asserts that `memory.swap.max` is `0` fails there**");
  });

  test("the shapes of the third run are recorded as reported, in a file of their own: what was not captured is said, and the rows and the documents follow", () => {
    const shapes = read("specs/013-engine-runners/evidence/live-run-2027-01-01-third-shapes.md");
    expect(shapes).toMatch(/^> \*\*Summary: REPORTED by the operator, 2027-01-01; not verified by us\.\*\*/m);
    expect(shapes).toContain("**This project observed none of it.**");
    expect(shapes).not.toMatch(/\b[Ww]e (saw|observed|measured|verified)\b|\bPASSED\b|\bVERIFIED BY US\b/);
    for (const heading of ["## As reported", "### Reported as not captured", "## Read from the code afterwards (this project's own reading; nothing here was observed on a Mac)", "## What the build did with it (none of it run against a real `sbx` by this project)"]) {
      expect([heading, shapes.includes(heading)]).toEqual([heading, true]);
    }
    expect(shapes).toContain("The exit status and the printed text of the worker's own `stop`, `template save`, `policy rm` and `rm --force`: only their effect on the lists.");
    // No mark of a real host, and no id of an image.
    expect(shapes).not.toMatch(/rm-[0-9a-f]{8}-|sha256:[0-9a-f]{8}/);
    expect(read("specs/013-engine-runners/evidence/live-run-2027-01-01-third.md")).toContain("[live-run-2027-01-01-third-shapes.md](./live-run-2027-01-01-third-shapes.md)");
    expect(read("specs/013-engine-runners/evidence/README.md")).toContain("[live-run-2027-01-01-third-shapes.md](./live-run-2027-01-01-third-shapes.md) | **REPORTED by the operator, 2027-01-01; not verified by us**");
    const rows = read("specs/013-engine-runners/evidence/acceptance-sbx-mac.md").split("\n");
    for (const id of ["S-01", "S-11", "S-23", "S-24", "S-26", "S-30", "S-35", "B-13", "B-41"]) {
      const row = rows.find((line) => line.startsWith(`| ${id} |`))!;
      expect([id, row.includes("**The shapes of the third run, received afterwards** ([live-run-2027-01-01-third-shapes.md](./live-run-2027-01-01-third-shapes.md); REPORTED by the operator"), /The rest of this row: \*\*LIVE VALIDATION PENDING\*\* \|$/.test(row)]).toEqual([id, true, true]);
    }
    // The full check is said with the sandbox it makes first, in the row and in both of the worker's lines.
    expect(rows.find((line) => line.startsWith("| B-13 |"))!).toContain("a full check, with one sandbox named as a runner's is, then one stand-in sandbox");
    expect(read("specs/013-engine-runners/contracts/launch-method.md")).not.toContain("first 8 characters of the host id,");
    // The guide and the contract say what turning the kind off keeps, and the way out of a template with no record.
    const guide = read("docs/engine-runners.md");
    expect(guide).toContain("**a template you saved stays in the tool**");
    expect(guide).toContain("`engine sbx template --replace` removes that one name");
    expect(guide).toContain("No `sbx` command has to be typed by hand for any of this.");
    expect(read("specs/013-engine-runners/contracts/sbx-method.md")).toContain("**keeps the worker's record of its own template**");
  });

  test("the second run is recorded as reported, and the documents have the removal in the form the tool was reported to take", () => {
    const second = read("specs/013-engine-runners/evidence/live-run-2027-01-01-second.md");
    expect(second).toMatch(/^> \*\*Summary: REPORTED by the operator, 2027-01-01; not verified by us\.\*\*/m);
    expect(second).toContain("This project observed none of it.");
    expect(second).toContain("**none of that was run against a real `sbx` either.**");
    expect(second).not.toMatch(/\b[Ww]e (saw|observed|measured|verified)\b|\bPASSED\b|\bVERIFIED BY US\b/);
    for (const heading of ["## As reported", "### Reported as not shown", "## Read from the code and the earlier records (this project's own reading; nothing here was observed on a Mac)", "## Every `sbx` command the worker runs, and what shows its form", "## What the next run will be the first to reach"]) {
      expect([heading, second.includes(heading)]).toEqual([heading, true]);
    }
    expect(second).toContain('error: unexpected argument "github.com": the sandbox name is no longer positional.');
    expect(second).toContain("**REPORTED from the tool's help and an earlier run; not yet run by the worker**");
    expect(read("specs/013-engine-runners/evidence/README.md")).toContain("[live-run-2027-01-01-second.md](./live-run-2027-01-01-second.md) | **REPORTED by the operator, 2027-01-01; not verified by us**");
    expect(live).toContain("[live-run-2027-01-01-second.md](./live-run-2027-01-01-second.md)");
    // The form the worker sends is the form every document gives, and the old one is nowhere given as the worker's.
    const form = "policy rm network --sandbox <name> --resource <target> --force";
    expect(ruleRemoval("<name>", "<target>").join(" ")).toBe(form);
    for (const text of [method, guide, second, read("specs/013-engine-runners/research.md"), read("specs/013-engine-runners/evidence/acceptance-sbx-mac.md").split("\n").find((line) => line.startsWith("| S-23 |"))!]) expect(text).toContain(form);
    expect(method).not.toContain("policy rm network --sandbox <name> <target> --force");
    expect(read("specs/013-engine-runners/contracts/launch-method.md")).toContain("`policy rm network --sandbox <probe A> --resource localhost:<L1 port> --force`");
    // The image the tool keeps for itself is never the worker's to remove, and the documents say so.
    expect(guide).toContain("**The worker never removes it**");
    expect(method).toContain("**The worker removes no image it did not save as its template.**");
    expect(method).toContain("`rules_left_after_test`");
    expect("rules_left_after_test" in HOLD_NOTES).toBe(true);
  });

  test("a failed template command is documented as it behaves: its sandbox is removed, and it no longer says nothing was changed", () => {
    expect(guide).toContain("**If the command fails after it made its sandbox, it removes that sandbox, and says what is left.**");
    expect(method).toContain("It never says that nothing was changed once a sandbox was made.");
    expect(read("worker/engine-cli.ts")).not.toContain("and nothing was changed");
  });

  // Changed with the owner's decision of 2027-01-01 (#189). This test read: "the check at maximum 0 is left as the
  // spec has it" — the deferred item ended "— #189", and the guide said the check is made "also while the kind's
  // maximum on the host is 0". The report stands as it was written; the item is built; the guide says the opposite.
  test("the check at maximum 0, which the report left to the owner, was decided: the report stands, the deferred item is marked built with its numbers, and the guide says no check is made by the clock", () => {
    expect(live).toContain("That is a change of what the spec promises, so it was not made here. It belongs with deferred item 24 (#189)");
    expect(live).toContain("**Answered by the owner the same day, after 0.14.1**");
    const item = read("specs/013-engine-runners/tasks.md").split("\n").find((line) => line.startsWith("24. "))!;
    expect(item).toContain("Reported from the first live run (2027-01-01)");
    expect(item).toContain("— #189 — **built, 2027-01-01, by the owner's decision of that day**");
    expect(item).toContain("a check of 54 s; two test sandboxes for about thirty seconds about every five minutes");
    expect(guide).not.toContain("also while the kind's maximum on the host is 0 and nothing can be started");
    expect(flat(guide)).toContain("It is **not** made by the clock — not every five minutes, and never while the maximum is 0 and nothing can start.");
    // The row that was to measure the timer's cost is closed with what was reported, not left pending.
    const closed = read("specs/013-engine-runners/evidence/acceptance-sbx-mac.md").split("\n").find((line) => line.startsWith("| B-16a |"))!;
    expect(closed).toContain("**CLOSED AS OVERTAKEN, 2027-01-01**");
    expect(closed).toContain("**54 seconds**");
    expect(closed).toContain("two test sandboxes about every five minutes, for about thirty seconds each time");
    // The four rows the report named are reworded, and say that they were.
    for (const id of ["B-05", "B-18", "B-38", "B-47"]) {
      const row = read("specs/013-engine-runners/evidence/acceptance-sbx-mac.md").split("\n").find((line) => line.startsWith(`| ${id} |`))!;
      expect([id, /\*\(Reworded 2027-01-01[^)]*issue #189/.test(row)]).toEqual([id, true]);
    }
    // And what is not known of the new rule is a row of its own, pending.
    expect(read("specs/013-engine-runners/evidence/acceptance-sbx-mac.md")).toMatch(/^\| B-58 \| \*\*What validating each sandbox adds to a job's start\.\*\*.*\*\*Not measured on a real machine by anybody\*\* beyond the two totals in this row's status\..*\| \*\*REPORTED by the operator, 2027-01-01; not verified by us\*\*: .*The rest of this row: \*\*LIVE VALIDATION PENDING\*\* \|$/m);
  });
});

describe("check S-21 on 0.15.2 is recorded as reported, and nothing is claimed beyond the Drain button", () => {
  const run = read("specs/011-scale-sets/evidence/live-run-2027-01-02-s21.md");
  const evidence = read("specs/011-scale-sets/evidence/README.md");

  test("the record says whose account it is, and names no run, host or address", () => {
    expect(run).toContain("**Status: REPORTED by the operator, 2027-01-02; not verified by us. No row of [README.md](./README.md) changes its status because of this file.**");
    expect(run).not.toMatch(/rm-[0-9a-f]{8}-|actions\/runs\/\d|https?:\/\//);
    for (const figure of [
      "**0, sent 14:30:03.704**",
      "**3 minutes 31 seconds at a number of 0.**",
      "**assigned at 14:34:51.632**",
      "\"Listening, and no host that offers this kind can start a runner now.\"",
      "**Neither has an annotation**",
      "**Not an update of a worker**",
      "**The operator filled no acceptance row**",
    ]) {
      expect([figure, run.includes(figure)]).toEqual([figure, true]);
    }
  });

  test("the row says what was reported and stays pending; the update's drain is not claimed", () => {
    const row = evidence.split("\n").find((line) => line.startsWith("| S-21 |"))!;
    expect(row).toContain("**LIVE VALIDATION PENDING** — **REPORTED by the operator, 2027-01-02; not verified by us** ([live-run-2027-01-02-s21.md](./live-run-2027-01-02-s21.md)");
    expect(row).toContain("The rest of this row: **LIVE VALIDATION PENDING** — the same with an update of the host's worker in place of the button was not run");
    for (const id of ["S-09", "S-10"]) {
      const other = evidence.split("\n").find((line) => line.startsWith(`| ${id} |`))!;
      expect([id, other.includes("**LIVE VALIDATION PENDING**"), other.includes("s21")]).toEqual([id, true, false]);
    }
    const spec = read("specs/011-scale-sets/spec.md");
    expect(spec).toContain("is met for the **Drain** button, on one organization and one host. The variant with the update button was not run, and the row stays LIVE VALIDATION PENDING.");
    const guide = flat(read("docs/scale-sets.md"));
    expect(guide).toContain("S-21 has been reported for the **Drain** button only (2027-01-02; not verified by us): make it once more with **Update**.");
    expect(guide).toContain("*Not measured:* that the same holds for the drain of an update (check S-21);");
  });
});
