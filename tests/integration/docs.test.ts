/**
 * What the documents must say, and what a report may not claim (spec 008: FR-035, FR-045, FR-046).
 * These read the files as an operator would; they do not check that the prose is good.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "fs";
import { join } from "path";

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
    expect(back).toMatch(/wait until the scale set has no runner left, remove it, and only then set `SCALE_SETS` back/);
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
    for (const kind of ["darwin/arm64/tart-vm", "linux/arm64/docker-sandbox", "linux/x64/docker-sandbox", "linux/arm64/proxmox-vm", "linux/x64/proxmox-vm"]) {
      const name = scaleSetNameOf(kind);
      expect(name).not.toBeNull();
      expect(guide).toContain(`\`${name}\``);
    }
    expect(scaleSetNameOf("linux/arm64/some-other-way")).toBeNull();
    expect(guide).toMatch(/no name is made up: creating a scale set is refused/);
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
