/**
 * The commands of the machine's owner for engine runners (013, increment B): turning the kind on and off,
 * its allow list, what its jobs were not allowed to reach, and what `check` and `status` say of it. Everything
 * here that changes anything changes the worker's own files. No command here, and nothing else in the worker,
 * changes a setting of Docker Sandboxes: where one holds the kind, the command to run is printed for its owner.
 */
import type { OwnerKind } from "./kinds";
import { realpath } from "fs/promises";
import { isAbsolute, normalize } from "path";
import { DEFAULT_SLOTS, MAX_SLOTS } from "../shared/capacity";
import { parseOffering } from "../shared/offerings";
import { engineHoldText } from "../shared/reasons";
import { blockedSentence, parseBlocked, type OfferingHold } from "../shared/separation";
import {
  allowList,
  allowProblem,
  blockedKind,
  blockedSummary,
  DEFAULT_CPUS,
  DEFAULT_MEMORY_MB,
  DEFAULT_RUNNER_VERSION,
  DOWNLOAD_ONLY,
  checkAskedPath,
  keptTemplatePath,
  readKeptTemplate,
  writeKeptTemplate,
  engineConfigPath,
  engineRoot,
  noteCheckAsked,
  isRunnerVersion,
  isSha256,
  isLocalAddress,
  isTemplateName,
  LICENCE_CONSTRAINT,
  MIN_SBX_VERSION,
  readBlocked,
  readSbxConfig,
  githubAllowList,
  parseBlockedLog,
  BUILD_GROUPS,
  RESULTS_STORAGE,
  SBX_OFFERING,
  writeSbxConfig,
  type SbxConfig,
  type Wildcards,
} from "./engine-config";
import { readLimit, writeOfferingLimit } from "./limits";
import type { Io } from "./main";
import type { MethodContext } from "./method";
import { createSbxMethod, markOf, type SbxMeasurement, type SbxOptions } from "./methods/sbx";
import { findTemplate, isKit, NOT_RUNNING, parseSandboxes, parseTemplates, shownTemplate, staticCheck, templateForms, type CheckLine, type Held, type ListedTemplate } from "./methods/sbx-check";
import { createArgs, createSbx, PLEASE_SEND, said, startArgs, takeRuleAway, templateName, tokens, toSend } from "./methods/sbx-env";
import { DOWNLOAD_RULES, elfOf, sharedMounts } from "./methods/sbx-probe";
import { makeRoot } from "./methods/sbx-folder";
import type { Platform } from "./platform";
import { readResources } from "./resources";
import { loadState } from "./state";
import { rm } from "fs/promises";
import { lookup } from "dns/promises";

/** Every address a name leads to now; null when it cannot be looked up from here. */
const lookupAll = (name: string): Promise<string[] | null> =>
  lookup(name, { all: true }).then((found) => found.map((entry) => entry.address), () => null);

const OK = 0;
const REFUSED = 2;

export interface EngineValues {
  "sbx-path"?: string;
  cpus?: string;
  "memory-mb"?: string;
  "runner-version"?: string;
  "runner-sha256"?: string;
  template?: string;
  "no-folder"?: boolean;
  "empty-folder"?: boolean;
  remove?: boolean;
  replace?: boolean;
  wildcards?: string;
  "no-lan-probe"?: boolean;
  list?: boolean;
  offering?: string;
  clear?: boolean;
}

export const ENGINE_USAGE = `  running-man-worker engine sbx enable [--sbx-path <file>] [--cpus <n>] [--memory-mb <n>] [--runner-version <x.y.z>] [--runner-sha256 <hex>]
  running-man-worker engine sbx template [--remove | --replace]
  running-man-worker engine disable sbx
  running-man-worker engine allow <name> | --list
  running-man-worker engine blocked
  running-man-worker limit --offering <kind> [<0-8> | --clear]`;

const isAppleSilicon = (io: Io, platform: Platform) => platform.name === "darwin" && io.processArch === "arm64";

/**
 * This host's mark, from its own id. Null where the id cannot be read — not paired, or a state file that does
 * not open: a mark made from nothing would be the same on every such machine, so no `sbx` command is run at all.
 */
async function markHere(io: Io): Promise<string | null> {
  const hostId = (await loadState(io.home).catch(() => null))?.hostId;
  if (typeof hostId === "string" && hostId !== "") return markOf(hostId);
  io.err("This host's own id could not be read: pair it first (`running-man-worker pair`), or see why its state cannot be read (`running-man-worker status`). Nothing was changed.");
  return null;
}

const holdLines = (hold: OfferingHold): string[] => {
  const { sentence, fix } = engineHoldText(hold.code, "note" in hold ? (hold as Held).note : null);
  const observed = [hold.detail, "local" in hold ? (hold as Held).local : null].filter((part) => part).join(" ");
  return [`Held (${hold.code}): ${sentence}`, ...(observed ? [`  Observed: ${observed}`] : []), `  To put it right: ${fix}`];
};
const lineOf = (line: CheckLine) => `${line.ok ? "PASS" : "FAIL"}  ${line.what}: ${line.observed}`;

/** The reserve a maximum of this kind implies: said, and never a refusal (FR-030). */
const reserve = (config: Pick<SbxConfig, "memoryMb">, max: number) =>
  max === 0
    ? `Maximum of this kind: 0 — nothing is started until you raise it: \`running-man-worker limit --offering ${SBX_OFFERING} <n>\`.`
    : `Maximum of this kind: ${max}. Each sandbox may use up to ${config.memoryMb} MB of this host's memory under load (about 800 MB idle, as reported): ${max} × ${config.memoryMb} MB = ${max * config.memoryMb} MB at most.`;

async function enable(io: Io, platform: Platform, values: EngineValues): Promise<number> {
  if (!isAppleSilicon(io, platform)) {
    io.err("Engine runners in Docker Sandboxes are for an Apple Silicon Mac. Nothing was changed.");
    return REFUSED;
  }
  const mark = await markHere(io);
  if (mark === null) return REFUSED;
  const before = await readSbxConfig(io.home);
  const kept = before.state === "set" ? before.config : null;
  // The template recorded when the kind was last turned off (the tool kept it): taken back, with its runner, unless
  // another is named now. Whether the tool's template is still that image is read below, and at every check.
  const back = before.state !== "set" ? await readKeptTemplate(io.home) : null;
  // Where `sbx` is, found once in the owner's own shell: a login service's PATH does not hold it (reported).
  let asked = values["sbx-path"] ?? null;
  if (asked === null) {
    const found = await io.runner.run(["/bin/sh", "-c", "command -v sbx"]);
    asked = found.exitCode === 0 && found.stdout.trim().startsWith("/") ? found.stdout.trim().split("\n")[0]! : null;
  }
  if (asked === null) {
    io.err("`sbx` was not found in this shell. Install Docker Sandboxes for this account (`brew install docker/tap/sbx`), or name it with --sbx-path <file>. Nothing was changed.");
    return REFUSED;
  }
  // The path as the shell resolved it, not where its links lead today: a package manager moves the target with
  // every upgrade and keeps this path. It must lead to a program now; what it leads to is looked at at every check.
  const sbxPath = isAbsolute(asked) && (await realpath(asked).catch(() => null)) !== null ? normalize(asked) : null;
  if (sbxPath === null || /[\s"'`$\\]/.test(sbxPath)) {
    io.err(`${asked} is not a file whose path the worker can record. Nothing was changed.`);
    return REFUSED;
  }
  const whole = (text: string | undefined, min: number, max: number, otherwise: number): number | null =>
    text === undefined ? otherwise : /^\d{1,7}$/.test(text) && Number(text) >= min && Number(text) <= max ? Number(text) : null;
  const cpus = whole(values.cpus, 1, 64, kept?.cpus ?? DEFAULT_CPUS);
  const memoryMb = whole(values["memory-mb"], 1024, 1024 * 1024, kept?.memoryMb ?? DEFAULT_MEMORY_MB);
  if (cpus === null || memoryMb === null) {
    io.err("--cpus is a whole number from 1 to 64, and --memory-mb a whole number of megabytes, at least 1024. Nothing was changed.");
    return REFUSED;
  }
  // The digest is always the owner's to give: this release pins none. The version defaults to the one reported to work.
  const sha = values["runner-sha256"]?.toLowerCase();
  const version = values["runner-version"] ?? (sha === undefined ? undefined : DEFAULT_RUNNER_VERSION);
  if ((version === undefined) !== (sha === undefined) || (version !== undefined && !(isRunnerVersion(version) && isSha256(sha)))) {
    io.err(`Give --runner-sha256 <64 hex characters>: the SHA-256 of actions-runner-linux-arm64-<x.y.z>.tar.gz as its release page states it, and --runner-version <x.y.z> if it is not ${DEFAULT_RUNNER_VERSION}. Nothing was changed.`);
    return REFUSED;
  }
  if (values.template !== undefined && !isTemplateName(values.template)) {
    io.err("That is not a template name. Nothing was changed.");
    return REFUSED;
  }
  const wildcards = values.wildcards ?? kept?.wildcards ?? "actions";
  if (wildcards !== "none" && wildcards !== "actions") {
    io.err("--wildcards is actions (the two patterns: GitHub's Actions service and GitHub's results storage) or none (those names written out). Nothing was changed.");
    return REFUSED;
  }
  const runner = version !== undefined ? { version, sha256: sha! } : (kept?.runner ?? back?.templateRunner ?? null);
  // A template of the worker's own holds the runner it was saved with. Another runner recorded now is not in it:
  // the template is no longer what sandboxes are made from, and is saved again by its own command.
  const savedWith = kept?.templateRunner ?? back?.templateRunner ?? null;
  const recorded = kept?.template ?? back?.template ?? null;
  const ownTemplate = values.template === undefined && recorded !== null && /^running-man-runner:/.test(recorded);
  const outdated = ownTemplate && (runner === null || savedWith === null || runner.version !== savedWith.version || runner.sha256 !== savedWith.sha256);
  const config: SbxConfig = {
    sbxPath,
    enabledAt: Date.now(),
    cpus,
    memoryMb,
    runner,
    template: outdated ? null : (values.template ?? recorded),
    templateRunner: outdated || values.template !== undefined ? null : savedWith,
    templateImage: outdated || values.template !== undefined ? null : (kept?.templateImage ?? back?.templateImage ?? null),
    // No image of the tool's own is recorded any more: the worker removes none (an earlier release recorded one).
    folder: values["empty-folder"] ? "empty" : values["no-folder"] ? "none" : (kept?.folder ?? "none"),
    wildcards: wildcards as Wildcards,
    allow: kept?.allow ?? [],
    probeLan: values["no-lan-probe"] ? false : (kept?.probeLan ?? true),
  };
  await writeSbxConfig(io.home, config);
  await rm(keptTemplatePath(io.home), { force: true });
  await makeRoot(engineRoot(io.home));

  io.out(`Engine runners in Docker Sandboxes are turned on for this Mac (${SBX_OFFERING}).`);
  io.out(`${LICENCE_CONSTRAINT}.`);
  io.out(`Recorded in ${engineConfigPath(io.home)}: sbx at ${sbxPath}; ${cpus} CPUs and ${memoryMb} MB per sandbox.`);
  if (back !== null && config.template === back.template) io.out(`The template ${back.template} was recorded when this kind was last turned off, and the tool kept it: it is used again, with the runner it was saved with (${back.templateRunner.version}), for as long as the tool lists it with the id and digest it was saved with.`);
  if (outdated) io.out(`The template ${recorded} was saved with another Actions runner than the one recorded now, so sandboxes are no longer made from it. \`running-man-worker engine sbx template\` saves one with this runner; the tool still holds the old one (\`sbx template ls\`); where it has the name of the new one, \`running-man-worker engine sbx template --replace\` removes it and saves again.`);
  io.out(
    config.template !== null
      ? `Sandboxes are made from the template ${config.template}.`
      : config.runner
        ? `Each sandbox downloads the Actions runner ${config.runner.version} and uses it only if its SHA-256 is the one recorded. \`running-man-worker engine sbx template\` saves a template with it inside, so that no sandbox downloads anything.`
        : "No Actions runner is named yet: give --runner-sha256."
  );
  io.out(
    config.folder === "none"
      ? "Sandboxes are made with no folder of this Mac's. Every check, and every sandbox before its runner starts, reads from inside that nothing is shared but /etc/resolv.conf, read-only."
      : "Sandboxes are each given an empty folder of their own (--empty-folder)."
  );
  io.out(
    config.wildcards === "actions"
      ? "The allow list uses two patterns: *.actions.githubusercontent.com, for GitHub's Actions service, and *.blob.core.windows.net, for GitHub's storage of logs, artifacts and caches. The second covers every storage account of that cloud, not GitHub's alone: a job can send data to any of them (the owner's decision of 2027-01-02; SECURITY.md). `--wildcards none` lists GitHub's names one by one instead."
      : `The allow list is written out by name (--wildcards none): a name GitHub adds is not on it. That holds for its storage too, listed as ${RESULTS_STORAGE.length} exact names (productionresultssa0 to 19, 30 to 49 and 100 to 199): a job GitHub sends to another passes and loses its log, and \`running-man-worker engine blocked\` shows the name.`
  );
  io.out(`Besides GitHub, every job can reach Docker Hub, GitHub's container registry, the common package registries and the sandbox image's own package source (${BUILD_GROUPS.reduce((count, group) => count + group.names.length, 0)} names, each written out): \`running-man-worker engine allow --list\` shows them.`);
  const fixed = await staticCheck(createSbx(io.runner, { path: sbxPath, mark }), config, "full", io.env);
  for (const line of fixed.lines) io.out(lineOf(line));
  if (fixed.hold) for (const line of holdLines(fixed.hold)) io.out(line);
  else io.out("Nothing read from the tool holds it. `running-man-worker check` makes the full check with stand-in sandboxes; until one has passed, nothing is started. After that every sandbox made for a job is tested by itself before it is given its runner.");
  const max = (await readLimit(io.home)).offerings?.[SBX_OFFERING] ?? 0;
  io.out(reserve(config, max));
  io.out("Running Man changes no setting of Docker Sandboxes. Restart the worker for the kind to be offered: `running-man-worker service stop`, then `running-man-worker service start`.");
  io.out(`Workflows ask for it with: runs-on: [self-hosted, linux-sandbox, ARM64]`);
  return OK;
}

/**
 * `engine sbx template`: saves a template that holds the verified Actions runner, so that a job's sandbox is
 * made from it in about two seconds and downloads nothing (reported, P-SBX-22). Run by the owner, when they
 * choose. It makes one sandbox of this host's own, and removes it whatever happens.
 */
async function template(io: Io, platform: Platform, values: EngineValues): Promise<number> {
  const stored = await readSbxConfig(io.home);
  if (!isAppleSilicon(io, platform) || stored.state !== "set") {
    io.err(stored.state === "unreadable" ? stored.problem : "Engine runners are not turned on on this host: `running-man-worker engine sbx enable`. Nothing was changed.");
    return REFUSED;
  }
  const { config } = stored;
  const mark = await markHere(io);
  if (mark === null) return REFUSED;
  const root = engineRoot(io.home);
  const sbx = createSbx(io.runner, { path: config.sbxPath, mark, root, template: null, ...(io.signal ? { ending: io.signal } : {}) });
  /** What the tool lists as templates (`parseTemplates`). Null: could not be read. */
  const images = async (): Promise<ListedTemplate[] | null> => {
    const asked = await sbx.run(["template", "ls", "--format", "json"]);
    return asked.exitCode === 0 ? parseTemplates(asked.stdout) : null;
  };
  const lookedFor = (name: string) => templateForms(name).repositories.map((repository) => `${repository}:${templateForms(name).tag}`).join(" or ");

  // With `--force`: the tool's own help lists it for `template rm` ("Skip confirmation prompts"), and a removal
  // was reported to need it where there is no terminal (REPORTED 2027-01-01, from the help and an earlier run;
  // not yet run by the worker). The tool's list is read afterwards: only that says whether the template is gone.
  const takeFromTool = async (name: string) => {
    const removal = ["template", "rm", name, "--force"];
    const removed = await sbx.run(removal).catch(() => null);
    const left = await images().catch(() => null);
    return { left, still: left === null ? null : findTemplate(left, name).length > 0, sent: toSend(removal, removed) };
  };

  if (values.remove && values.replace) {
    io.err("--remove takes the template away; --replace takes it away and saves it again. Give one of them. Nothing was changed.");
    return REFUSED;
  }
  if (values.remove) {
    const recorded = config.template !== null && /^running-man-runner:/.test(config.template) ? config.template : null;
    // With none recorded: the one name this command would save under now. A template of that name with no record
    // here is what `engine disable sbx` left behind through 0.15.0 (it removed the record, and the tool kept the
    // template). It is the worker's by its name, and removing it is all that is done with it.
    const own = recorded ?? (config.runner === null ? null : templateName(config.runner.version));
    const listed = recorded !== null ? null : own === null ? [] : await images().catch(() => null);
    if (own === null || (listed !== null && findTemplate(listed, own).length === 0)) {
      io.err(`No template saved by this command is recorded on this host${own === null ? "" : `, and the tool lists none named ${own}`}. Nothing was changed.`);
      return REFUSED;
    }
    if (recorded === null && listed === null) {
      io.err("No template saved by this command is recorded on this host, and the tool's templates could not be listed. Nothing was changed.");
      return REFUSED;
    }
    // Only a template of the worker's own name is removed. A `sandbox-kit-assembled` image is the tool's own (reported
    // 2027-01-01: its cache of the stock kit a sandbox is made from; one was listed after a run that never saved),
    // so none is removed, whenever it appeared and whatever an earlier release recorded about one.
    const { left, still, sent } = await takeFromTool(own);
    if (recorded !== null) {
      await writeSbxConfig(io.home, { ...config, template: null, templateRunner: null, templateImage: null });
      io.out(`${own} is no longer what sandboxes are made from: each downloads and verifies the runner again.`);
    } else io.out(`${own} was not recorded on this host — sandboxes were not made from it — and the tool listed it under the worker's own name.`);
    io.out(still === null ? "Whether the tool still holds the template could not be read: `sbx template ls`." : still ? `The tool still lists ${own}: \`sbx template rm ${own} --force\`.` : `Removed from the tool: ${own}.`);
    if (still !== false) io.err(`${PLEASE_SEND}: ${sent}.`);
    const kits = left?.filter(isKit) ?? [];
    if (kits.length > 0) io.out(`The tool lists ${kits.length} \`sandbox-kit-assembled\` image(s): ${kits.map(shownTemplate).join(", ")}. Such an image is the tool's own, not something this worker saved, so this command removes none.`);
    return OK;
  }

  if (config.runner === null) {
    io.err("No Actions runner is recorded: `running-man-worker engine sbx enable --runner-sha256 <64 hex characters>` first. Nothing was changed.");
    return REFUSED;
  }
  // No sandbox is made while something read from the tool holds the kind — the owner's SSH agent, a stored credential.
  const fixed = await staticCheck(sbx, { ...config, template: null }, "full", io.env);
  if (fixed.hold) {
    for (const line of holdLines(fixed.hold)) io.err(line);
    io.err("No sandbox was made. Nothing was changed.");
    return REFUSED;
  }
  const name = `rm-${mark}-template-${(io.clocks?.wall ?? Date.now)()}`;
  const saved = templateName(config.runner.version);
  // Before anything is made: a template of that name that is already there is not saved over. Whether the tool
  // would replace it, refuse, or keep the old one under the new record was not reported.
  let before = await images();
  let replaced = false;
  if (before === null) {
    io.err("The tool's templates could not be listed. Nothing was changed.");
    return REFUSED;
  }
  if (findTemplate(before, saved).length > 0) {
    const recorded = config.template === saved;
    if (!values.replace) {
      // A template of that name with no record here is not taken over: the worker did not see it saved, so it
      // cannot say what is in it, and has no id and digest to hold it to.
      io.err(
        recorded
          ? `The tool already holds the template ${saved}, and this host records it as the one sandboxes are made from. \`running-man-worker engine sbx template --replace\` removes it and saves it again; \`--remove\` only removes it. Nothing was changed.`
          : `The tool already holds a template named ${saved}, and this host has no record of saving it (turning the kind off with a release through 0.15.0 removed the record and left the template). The worker cannot know what is in it, so it is not used as it is. \`running-man-worker engine sbx template --replace\` removes it and saves a fresh one; \`--remove\` only removes it. Nothing was changed.`
      );
      return REFUSED;
    }
    // The record goes first: nothing is ever made from a name the worker is about to remove.
    if (recorded) await writeSbxConfig(io.home, { ...config, template: null, templateRunner: null, templateImage: null });
    const { left, still, sent } = await takeFromTool(saved);
    if (left === null || still !== false) {
      io.err(`${left === null ? "Whether the tool still holds" : "The tool still lists"} ${saved} after its removal, so none was saved in its place.${recorded ? " It is no longer what sandboxes are made from: each downloads and verifies the runner again." : ""}`);
      io.err(`${PLEASE_SEND}: ${sent}.`);
      return REFUSED;
    }
    io.out(`Removed from the tool: ${saved}${recorded ? "" : " (it was not recorded on this host)"}. Saving it again…`);
    before = left;
    replaced = true;
  }
  const key = (image: ListedTemplate) => `${image.repository}:${image.tag}@${image.id ?? ""}`;
  const listedBefore = new Set(before.map(key));
  /** Whether the command ended with a template recorded, with the tool's list not showing it (said in full there), or failed at a step. */
  let outcome: "saved" | "unlisted" | "failed" = "failed";
  /** Whether a failure named an answer of the tool's: the owner is then asked to report it. */
  let toldTool = false;
  const failed = (why: string, seen?: string, tool = false): number => {
    toldTool ||= tool;
    io.err(`${why}${seen ? ` (${seen})` : ""}. No template was saved.`);
    if (replaced) io.err(`The template ${saved} that was there before was removed (--replace): sandboxes download and verify the runner until one is saved.`);
    return REFUSED;
  };
  /** One sandbox as the tool's own list gives it, for the owner to report: its entry, or that it is not there. */
  const listedAs = (stdout: string): string => {
    try {
      const list: unknown = JSON.parse(stdout);
      const entry = Array.isArray(list) ? list.find((item) => typeof item === "object" && item !== null && (item as { name?: unknown }).name === name) : undefined;
      return entry === undefined ? "the list does not hold it" : `its entry: ${JSON.stringify(entry).slice(0, 600)}`;
    } catch {
      return `it printed: ${stdout.replace(/\s+/g, " ").trim().slice(0, 200) || "(nothing)"}`;
    }
  };
  /**
   * After a failure, what is left is said as it is. The sandbox first (it is removed before this). Then the
   * tool's images: the only image the worker removes is a template it saved itself, and a run that failed saved
   * none. A `sandbox-kit-assembled:<tag>` image that appeared meanwhile (reported 2027-01-01, after a run that
   * failed before the save) is the tool's own — reported to be its cache of the stock kit a sandbox is made
   * from — so it is named, and left. Anything else that is new is named, and left as well.
   */
  const tidy = async (): Promise<void> => {
    const listed = await sbx.run(["ls", "--json"]).catch(() => null);
    const here = listed && listed.exitCode === 0 ? parseSandboxes(listed.stdout) : null;
    if (here === null) io.err(`Whether the sandbox ${name} is gone could not be read. Look with \`sbx ls\`; if it is still there: \`sbx rm --force ${name}\`.`);
    else if (here.some((sandbox) => sandbox.name === name)) io.err(`The sandbox ${name} is still there: \`sbx rm --force ${name}\`. (The worker's service also removes it once it is thirty minutes old.)`);
    const after = await images().catch(() => null);
    if (after === null) {
      io.err("What the tool lists as templates now could not be read: look with `sbx template ls`. This command saved no template, and removes no image it did not save: a `sandbox-kit-assembled` image is the tool's own.");
      return;
    }
    const fresh = after.filter((image) => !listedBefore.has(key(image)));
    if (fresh.length === 0) {
      if (here !== null && !here.some((sandbox) => sandbox.name === name)) io.err("The sandbox it was made in is removed, and the tool lists the same images as before: nothing is left of this run.");
      return;
    }
    const others = fresh.filter((image) => !isKit(image));
    const kits = fresh.filter(isKit);
    if (kits.length > 0) io.err(`Listed by the tool now and not before this command: ${kits.map(shownTemplate).join(", ")}. Such an image is the tool's own, made when a sandbox is made, and not something this worker saved: this command removes only a template it saved itself, and it saved none, so it is left in place.`);
    if (others.length > 0) io.err(`${kits.length > 0 ? "Also listed" : "Listed by the tool"} now and not before this command: ${others.map(shownTemplate).join(", ")}. This command saved no template and removed none. If they are what this run left behind, and are not in use: ${others.map((image) => `\`sbx template rm ${shownTemplate(image)}\``).join(", ")}.`);
  };
  try {
    const shape = { ...config, template: null };
    const created = await sbx.run(createArgs(shape, name), { cwd: root });
    if (created.exitCode !== 0) return failed("The sandbox to make the template in could not be made", toSend(createArgs(shape, name), created), true);
    const started = await sbx.run(startArgs(name), { cwd: root });
    if (started.exitCode !== 0) return failed("That sandbox could not be started", toSend(startArgs(name), started), true);
    const shared = sharedMounts(await sbx.exec(name, "mounts"), null);
    if (shared === null || shared.shared.length > 0 || shared.resolvWritable) return failed("Something of this Mac's is shared into that sandbox, or what is shared could not be read", shared === null ? "its mounts could not be read to their end" : shared.shared.length > 0 ? `shared in: ${shared.shared.slice(0, 3).join(", ")}` : "/etc/resolv.conf is shared so that it can be written");
    for (const rule of DOWNLOAD_RULES) {
      const allow = ["policy", "allow", "network", "--sandbox", name, rule];
      const allowed = await sbx.run(allow);
      if (allowed.exitCode !== 0) return failed(`${rule} could not be allowed for that sandbox`, toSend(allow, allowed), true);
    }
    io.out(`Downloading the Actions runner ${config.runner.version} in a sandbox of this host's own, and checking its SHA-256…`);
    const fetched = await sbx.exec(name, "download", { args: [config.runner.version, config.runner.sha256], timeoutMs: 15 * 60_000 });
    if (fetched.exitCode !== 0 || tokens(fetched.stdout).get("download") !== "verified") {
      // What the sandbox was not allowed to reach while it downloaded, read before the sandbox goes: GitHub may
      // serve the archive from a name that is not one of the two it is allowed (acceptance row S-20).
      const log = await sbx.run(["policy", "log", name, "--json"]).catch(() => null);
      const blockedNames = log && log.exitCode === 0 ? parseBlockedLog(log.stdout) : null;
      const blockedSaid = blockedNames === null ? "what the tool blocked meanwhile could not be read" : Object.keys(blockedNames).length === 0 ? "the tool blocked no connection of that sandbox meanwhile" : `meanwhile the tool blocked connections of that sandbox to: ${Object.keys(blockedNames).slice(0, 8).join(", ")} — if the archive is served from one of them, that is why; report the name`;
      return failed("The runner could not be downloaded, or its SHA-256 is not the one recorded", `the download ended with exit ${fetched.exitCode} and said: ${said(fetched)}; ${blockedSaid}`);
    }
    const read = await sbx.exec(name, "elf");
    const elf = elfOf(read.stdout, read.exitCode);
    if (elf !== "b7 00") return failed("The runner program in that sandbox is not ARM64", `bytes 18 and 19 of its program: ${elf ?? "not read"}; needed: b7 00`);
    // Nothing of the download is to be carried into what is saved: both rules are taken away, and seen to be gone.
    for (const rule of DOWNLOAD_RULES) {
      const { gone, answered, seen } = await takeRuleAway(sbx, name, rule);
      if (!gone) return failed(`The rule for ${rule} could not be seen to be taken away again`, seen, !answered);
    }
    // The tool saves a stopped sandbox only (reported). `stop <name>` and the list's word "stopped" are as
    // REPORTED 2027-01-01 (by hand; not by this command): what each said is printed when it is not that.
    const stopped = await sbx.run(["stop", name]);
    const after = await sbx.run(["ls", "--json"]);
    const now = after.exitCode === 0 ? parseSandboxes(after.stdout)?.find((sandbox) => sandbox.name === name) : undefined;
    if (now === undefined || now.running !== false) {
      return failed(
        "That sandbox could not be seen to be stopped",
        `${toSend(["stop", name], stopped)}. Then \`sbx ls --json\` exited ${after.exitCode}; ${listedAs(after.stdout)}. A stopped sandbox is known by one of the words ${NOT_RUNNING.join(", ")}`,
        true
      );
    }
    const saving = ["template", "save", name, saved];
    const save = await sbx.run(saving, { timeoutMs: 10 * 60_000 });
    if (save.exitCode !== 0) return failed("The template could not be saved", toSend(saving, save), true);
    const have = await images();
    const fresh = have?.filter((image) => !listedBefore.has(key(image))) ?? [];
    const mine = have === null ? [] : findTemplate(have, saved);
    if (have === null || mine.length !== 1) {
      // The save said it worked, and the tool's list does not show the template where this release looks for it.
      // Under what repository and tag a saved template is listed was never reported: so this is said in full, the
      // template is not recorded, and whatever is new in the list is named for the owner to remove.
      outcome = "unlisted";
      io.err(`\`sbx template save\` exited 0, but ${have === null ? "the tool's templates could not be listed afterwards" : mine.length === 0 ? "the tool's list does not show the template" : "the tool lists it more than once"}. Looked for: ${lookedFor(saved)}.`);
      if (have !== null) io.err(fresh.length > 0 ? `Listed now and not before the save: ${fresh.map(shownTemplate).join(", ")}.` : "Nothing is listed now that was not listed before the save.");
      io.err("No template was recorded: sandboxes go on downloading and verifying the runner, as before.");
      const mineNow = fresh.filter((image) => !isKit(image));
      io.err(have === null || mineNow.length === 0 ? "Look with `sbx template ls`; if the save left a template behind, remove it with `sbx template rm <name>`. A `sandbox-kit-assembled` image is the tool's own: leave it." : `If those are what this save left behind, remove them: ${mineNow.map((image) => `\`sbx template rm ${shownTemplate(image)}\``).join(", ")} (a \`sandbox-kit-assembled\` image is the tool's own: leave it). Please report what was listed: this release does not know that form.`);
      io.err("To report it, send what `sbx template ls --format json` prints now (it holds names and ids of images, no secret).");
      return REFUSED;
    }
    // No second image is recorded: a `sandbox-kit-assembled` image is the tool's own, and the worker removes none.
    await writeSbxConfig(io.home, { ...config, template: saved, templateRunner: { ...config.runner }, templateImage: { id: mine[0]!.id, digest: mine[0]!.digest } });
    outcome = "saved";
    io.out(`Saved ${saved}: the Actions runner ${config.runner.version}, verified by SHA-256, on the tool's stock image.`);
    io.out("Sandboxes are made from it from now on, without a pull and without a download by the worker.");
    io.out("`running-man-worker check` tests a sandbox made from it; until that has passed, nothing is started. `running-man-worker engine sbx template --remove` goes back.");
    return OK;
  } finally {
    await sbx.run(["rm", "--force", name]).catch(() => null);
    if (outcome === "failed") {
      // Also when the command was cut short: what it made is looked for, and what is left is said.
      await tidy().catch(() => io.err(`What this run left behind could not be looked at: \`sbx ls\` and \`sbx template ls\` show it; the sandbox was ${name}.`));
      if (toldTool) io.err("If that is an answer of the tool's that this release does not know, please report it with exactly the command and the output printed above.");
    }
  }
}

async function disable(io: Io): Promise<number> {
  const stored = await readSbxConfig(io.home);
  if (stored.state === "absent") {
    io.out("Engine runners were not turned on on this host. Nothing was changed.");
    return OK;
  }
  if (stored.state === "set") {
    // Sandboxes of this pairing still there are a runner's: they are ended from the dashboard (Drain), not here.
    const mark = await markHere(io);
    if (mark === null) return REFUSED;
    const listed = await createSbx(io.runner, { path: stored.config.sbxPath, mark }).run(["ls", "--json"]).catch(() => null);
    const here = listed && listed.exitCode === 0 ? parseSandboxes(listed.stdout) : null;
    // Turned off only when the tool was seen to hold nothing of this host's: a list that cannot be read is not an empty one.
    if (here === null) {
      io.err("The sandboxes here could not be listed, so it cannot be seen that none of this host's is left. Nothing was changed. Once `sbx ls` answers for this account, run this again.");
      return REFUSED;
    }
    if (here.some((sandbox) => sandbox.name.startsWith(`rm-${mark}-`))) {
      io.err("Sandboxes of this host are still there. Drain this kind on the dashboard and wait until none is left, then run this again. Nothing was changed.");
      return REFUSED;
    }
  }
  // Nothing of the tool's is changed here, so a template this host saved stays in it — and the record of it stays
  // with the worker, beside the settings that go: turning the kind on again takes it back, and every check reads
  // that the tool's template still has the id and digest it was saved with.
  const config = stored.state === "set" ? stored.config : null;
  const keeps = config !== null && config.template !== null && /^running-man-runner:/.test(config.template) && config.templateRunner !== null;
  if (keeps) await writeKeptTemplate(io.home, { template: config.template!, templateRunner: config.templateRunner!, templateImage: config.templateImage });
  await rm(engineConfigPath(io.home), { force: true });
  await rm(checkAskedPath(io.home), { force: true });
  io.out("Engine runners are turned off on this host: the kind is no longer offered, and the worker runs no `sbx` command. Nothing of Docker Sandboxes itself was changed.");
  if (keeps) io.out(`The tool still holds the template ${config.template}, and this host keeps its record of it: \`running-man-worker engine sbx enable\` uses it again, for as long as it has the id and digest it was saved with. To have it removed instead, turn the kind on, run \`running-man-worker engine sbx template --remove\`, and turn it off again.`);
  return OK;
}

async function allow(io: Io, name: string | undefined, values: EngineValues): Promise<number> {
  const stored = await readSbxConfig(io.home);
  if (stored.state !== "set") {
    io.err(stored.state === "absent" ? "Engine runners are not turned on on this host: `running-man-worker engine sbx enable`." : stored.problem);
    return REFUSED;
  }
  const { config } = stored;
  if (values.list || name === undefined) {
    io.out(`A job's sandbox is given rules for these ${allowList(config).length} names and patterns, and for nothing else (the \`*\` stands for one label, never for a dot). That this keeps a job from everything else rests on the tool's own policy denying by default, which every check measures.`);
    io.out("With this release, for GitHub itself:");
    for (const entry of githubAllowList(config)) io.out(`  ${entry}`);
    io.out("With this release, for what a build fetches and what the sandbox's own image installs from (every job of this kind can reach these, and so can send data to them):");
    for (const group of BUILD_GROUPS) {
      io.out(`  ${group.what}:`);
      for (const entry of group.names) io.out(`    ${entry.name}`);
    }
    io.out("A name of this release cannot be taken off on one host: the list can only be added to.");
    io.out(config.allow.length ? "Added on this host:" : "Added on this host: none");
    for (const entry of config.allow) io.out(`  ${entry}`);
    return OK;
  }
  const lower = name.toLowerCase();
  const problem = allowProblem(lower);
  if (problem) {
    io.err(`${problem} Nothing was changed.`);
    return REFUSED;
  }
  if (allowList(config).includes(lower)) {
    io.out(`${lower} is already allowed.`);
    return OK;
  }
  // Once, now: a public-looking name that leads to this machine or to a private network is a way into it.
  const resolved = await (io.sbx?.lookup ?? lookupAll)(lower);
  if (resolved !== null && resolved.some(isLocalAddress)) {
    io.err(`${lower} leads, as looked up just now, to an address of this machine or of a private network. The worker never allows such a name. Nothing was changed.`);
    return REFUSED;
  }
  await writeSbxConfig(io.home, { ...config, allow: [...config.allow, lower] });
  io.out(`${lower} is allowed for the sandboxes of jobs started from now on. It is a rule of each such sandbox alone, and goes with it.`);
  io.out(resolved === null ? "Where that name leads could not be looked up from here just now, so it was not checked." : "Where it leads was looked up once, now: none of its addresses is this machine's or a private network's. That is not looked at again, and whoever runs that name's DNS can change it.");
  return OK;
}

async function blocked(io: Io): Promise<number> {
  const jobs = await readBlocked(io.home);
  const names = new Map<string, number>();
  for (const job of jobs) for (const [name, count] of Object.entries(job.names)) names.set(name, (names.get(name) ?? 0) + count);
  if (names.size === 0) {
    io.out(`No connection of the last ${jobs.length} job(s) here was blocked.`);
    return OK;
  }
  const summary = parseBlocked(blockedSummary(jobs));
  if (summary) io.out(blockedSentence(summary)!.replace(/ On the host:.*$/, ""));
  for (const [name, count] of [...names].sort((a, b) => b[1] - a[1])) {
    const kind = blockedKind(name);
    // Only a name under GitHub's own domain is called GitHub's. A storage name is shown as what it is: a blocked host.
    io.out(`  ${name}: ${count}${kind === "actions_service" ? `  — GitHub's Actions service; to allow it: running-man-worker engine allow ${name}` : ""}`);
  }
  io.out("A name is allowed only if you decide a job should reach it, by its exact name: `running-man-worker engine allow <name>`.");
  io.out("GitHub stores job logs, artifacts and caches under names that begin with productionresultssa. Such a name is GitHub's only if GitHub lists it: anybody can register a storage account under a name like it, and a job could send data there. Compare it with GitHub's own list before you allow it.");
  return OK;
}

export async function engineCommand(io: Io, platform: Platform, positionals: string[], values: EngineValues): Promise<number | null> {
  const [, first, second] = positionals;
  if (first === "sbx" && second === "enable" && positionals.length === 3) return enable(io, platform, values);
  if (first === "sbx" && second === "template" && positionals.length === 3) return template(io, platform, values);
  if (first === "disable" && second === "sbx" && positionals.length === 3) return disable(io);
  if (first === "allow" && positionals.length <= 3) return allow(io, second, values);
  if (first === "blocked" && positionals.length === 2) return blocked(io);
  return null;
}

/**
 * `limit --offering <kind> [<n> | --clear]`: the maximum of one kind of runner alone, stored beside the host's.
 * A kind that may never have more than a number of its own at once (`kinds`: macOS guests, 2) is refused above it.
 */
export async function limitOffering(io: Io, key: string, value: string | undefined, clear: boolean, kinds: readonly OwnerKind[] = []): Promise<number> {
  const offering = key.toLowerCase();
  const kind = kinds.find((candidate) => candidate.offering === offering);
  const ceiling = kind?.ceiling ?? MAX_SLOTS;
  if (!parseOffering(offering)) {
    io.err("That is not a kind of runner (for example linux/arm64/sbx-sandbox). Nothing was changed.");
    return REFUSED;
  }
  const current = await readLimit(io.home);
  if (value === undefined && !clear) {
    const own = current.offerings?.[offering];
    io.out(own === undefined ? `${offering} has no maximum of its own on this host${offering === SBX_OFFERING || kind ? ", so none is started (0)" : `: it may have what the host maximum (${current.maxRunners}) leaves it`}.` : `This host allows at most ${Math.min(own, ceiling)} runner(s) of ${offering} at once.`);
    return OK;
  }
  if (clear) {
    await writeOfferingLimit(io.home, offering, null);
    io.out(`${offering} has no maximum of its own on this host any more.`);
    for (const line of (await kind?.afterLimit(io, null)) ?? []) io.out(line);
    return OK;
  }
  if (!/^[0-8]$/.test(value!) || Number(value) > ceiling) {
    io.err(`The maximum of ${kind ? offering : "a kind"} is a whole number from 0 to ${ceiling}. Nothing was changed.`);
    return REFUSED;
  }
  const max = Number(value);
  await writeOfferingLimit(io.home, offering, max);
  io.out(`This host now allows at most ${max} runner(s) of ${offering} at once.`);
  if (max > current.maxRunners) io.out(`The host maximum is ${current.maxRunners}, for every kind together: no more than that run at once. \`running-man-worker limit <1-8>\` changes it.`);
  if (offering === SBX_OFFERING) {
    const stored = await readSbxConfig(io.home);
    if (stored.state === "set") io.out(reserve(stored.config, max));
    else io.out("Engine runners are not turned on on this host yet: `running-man-worker engine sbx enable`.");
  }
  for (const line of (await kind?.afterLimit(io, max)) ?? []) io.out(line);
  return OK;
}

/** What `check` adds for a host where the kind is turned on. Null where it is not: `check` then says what it always said. */
export async function engineCheck(io: Io, platform: Platform, imageRef: string, options: SbxOptions = {}): Promise<{ lines: string[]; json: Record<string, unknown> } | null> {
  if (!isAppleSilicon(io, platform) || (await readSbxConfig(io.home)).state === "absent") return null;
  const state = await loadState(io.home).catch(() => null);
  const context: MethodContext = {
    runner: io.runner,
    env: io.env,
    processArch: io.processArch,
    platform,
    now: io.clocks?.wall ?? Date.now,
    ...(io.clocks ? { monotonic: io.clocks.monotonic } : {}),
    log: () => {},
    delayMs: io.delayMs ?? 1000,
    signal: io.signal ?? new AbortController().signal,
    maxRunners: async () => (await readLimit(io.home)).maxRunners,
    resources: () => readResources(io.home),
    home: io.home,
    hostId: state?.hostId ?? "",
    offeringMax: async (offering) => (await readLimit(io.home)).offerings?.[offering] ?? null,
  };
  const method = createSbxMethod(context, { ...options, probeAlways: true });
  const measurement = (await method.measure({ offering: SBX_OFFERING, imageRef, purpose: "check" })) as SbxMeasurement;
  // Told to the running worker, which is another process: it makes a full check of its own when it sees this, and
  // that check — not this one — is what lifts a hold there. Only the time is written; nothing found here is taken over.
  const told = await noteCheckAsked(io.home, context.now()).then(() => true, () => false);
  const stored = await readSbxConfig(io.home);
  const max = (await readLimit(io.home)).offerings?.[SBX_OFFERING] ?? 0;
  const lines = [`Engine runners (${SBX_OFFERING}): ${measurement.hold ? "HELD — no job is given one" : "every gate measured true"}`, `  ${LICENCE_CONSTRAINT}.`];
  for (const line of measurement.lines) lines.push(`  ${lineOf(line)}`);
  if (measurement.hold) for (const line of holdLines(measurement.hold)) lines.push(`  ${line}`);
  const measured = measurement.facts.measured ?? {};
  lines.push(
    `  This was the full check, with one sandbox named as a runner's is and then ${measured["sep.peer"] === "not_applicable" ? "one stand-in sandbox (one sandbox at a time: there is no neighbour to test)" : "stand-in sandboxes"}, made and removed. Every sandbox made for a job is tested again by itself before it is given its runner; one that fails is removed, is given nothing, and holds this kind until a full check passes.`
  );
  lines.push(
    told
      ? "  The running worker was told of this check: it makes a full check of its own within seconds, and a hold there lifts when that one passes."
      : "  The running worker could not be told of this check (its state directory could not be written): restart the service to have it make a full check of its own."
  );
  lines.push(`  This host's own network: not measured (this method answers connections itself; reported once, by hand, in the proof).`);
  const blockedNow = parseBlocked(measured.egress_blocked);
  if (blockedNow && blockedSentence(blockedNow)) lines.push(`  ${blockedSentence(blockedNow)}`);
  if (stored.state === "set") lines.push(`  ${reserve(stored.config, max)}`);
  lines.push(`  Asked for with: runs-on: [self-hosted, linux-sandbox, ARM64]`);
  return { lines, json: { offering: SBX_OFFERING, held: measurement.hold !== null, hold: measurement.hold, measured, max, licence: LICENCE_CONSTRAINT } };
}

/** One line for `status`; null where the kind is not turned on. */
export async function engineStatus(io: Io): Promise<string | null> {
  const stored = await readSbxConfig(io.home);
  if (stored.state === "absent") return null;
  const max = (await readLimit(io.home)).offerings?.[SBX_OFFERING] ?? 0;
  return stored.state === "unreadable"
    ? `Engine runners (sbx-sandbox): turned on, and held: ${stored.problem}`
    : `Engine runners (sbx-sandbox): turned on; maximum ${max}${max === 0 ? " (nothing is started; `limit --offering` raises it)" : ""}. ${LICENCE_CONSTRAINT}. \`check\` says whether it is held.`;
}

export { DEFAULT_SLOTS, MIN_SBX_VERSION };
