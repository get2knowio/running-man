/**
 * `setup`: steps S6 to S14 of the host lifecycle (and S1, S2, S4 on itself when the script did not
 * start it). One procedure for a new machine, a machine that is already a host, and one paired by hand.
 *
 * On Linux it runs in three parts, whoever typed the command (FR-101):
 *   1. as that user: what is here, and what administrator rights are for; then itself, once, through `sudo`;
 *   2. as the administrator: the account, the program, the service;
 *   3. as the service account, started by the second with a clean environment: the engine check, the
 *      pairing, the limits — so the credential is that account's from the start and nobody else's.
 * The pairing token travels between them on standard input and is never an argument or in an environment.
 * On a Mac everything is one part and nothing needs rights.
 */
import { randomBytes } from "crypto";
import { existsSync } from "fs";
import { chmod, copyFile, lstat, mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { basename, dirname, join, resolve } from "path";
import { LIFECYCLE, ROOT_EQUIVALENCE, STEPS, type ReasonCode, type StepRecord } from "../../shared/lifecycle";
import { offeringKey } from "../../shared/offerings";
import { fitsMeasurement, propose, reserveOf, type Proposal } from "../../shared/proposal";
import { decodePairingToken, isLoopbackUrl } from "../../shared/protocol";
import { assetFor, cpuFlagsOf, SUMS_FILE, type MeasuredMachine } from "../../shared/release";
import { DEFAULT_RUNNER_LIMITS, formatBytes, isCpuCount, isMemoryBytes, parseMemory, runnerLimitsText } from "../../shared/resources";
import { evaluateEngine, isEnginePermissionRefusal, type Facts } from "../../shared/verification";
import { VERSION } from "../../shared/version";
import { createWorkerClient, WorkerApiError } from "../client";
import { loadCredential, type TokenStore } from "../credential";
import { createDocker, parseContainerList } from "../docker";
import { measureEngine } from "../facts";
import { createKeychain } from "../keychain";
import { limitPath, readLimit, writeLimit } from "../limits";
import type { Io } from "../main";
import { measureOfferings, type Platform } from "../platform";
import { measureCapacity, readResources, resourcesPath, writeResources } from "../resources";
import { createService, findOnPath, plistPath } from "../service";
import { accountHomeOf, createSystemdService, systemPaths } from "../service-systemd";
import { acquireRunLock, directory, loadLastContact, loadState, saveState, statePath } from "../state";
import { installPath, linkPath, place, point, pointed, programIn, programOf, prune, readInstall, writeInstall, type InstallRecord } from "./layout";
import { ReleaseRefusal, sha256, verify } from "./release";
import { createReporter, parseRecords, type Reporter } from "./report";

export interface SetupOptions {
  /** The part that runs as the administrator, started through `sudo` by the first. */
  system: boolean;
  /** The part that runs as the service account. */
  hostStage: boolean;
  account: string;
  max?: string;
  cpus?: string;
  memory?: string;
  caCert?: string;
  allowInsecureLoopback: boolean;
  tokenStore?: TokenStore;
  json: boolean;
  /** The directory the script downloaded into: this program and `SHA256SUMS`, already checked by it. */
  staged?: string;
  /** The pairing token is on standard input. */
  codeStdin: boolean;
  /** The configuration directory of a pairing made by hand, to be moved to the service account. */
  adopt?: string;
  /** Written first by the administrator's part, so that the first part knows rights were given. */
  marker?: string;
}

/** What a child run as the service account is given: nothing of the caller's environment. */
export const SERVICE_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
export const asAccount = (account: string, home: string, argv: string[]): string[] => [
  "runuser",
  "-u",
  account,
  "--",
  "/usr/bin/env",
  "-i",
  `HOME=${home}`,
  `PATH=${SERVICE_PATH}`,
  ...argv,
];

export const macProgramRoot = (home: string) => join(home, "Library", "Application Support", "running-man");
export const programRootOf = (platform: Platform, io: Pick<Io, "home" | "root">) =>
  platform.name === "linux" ? systemPaths(io.root).programRoot : macProgramRoot(io.home);
/** What a path is called on the machine itself: without the directory a test puts the machine under. */
export const logical = (io: Pick<Io, "root">, path: string) => (io.root && path.startsWith(io.root) ? path.slice(io.root.length) || "/" : path);

const lastLine = (text: string) => text.trim().split("\n").at(-1)?.slice(0, 300) ?? "";
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const now = (io: Io) => (io.clocks?.wall ?? Date.now)();

export async function uidOf(io: Io): Promise<number | null> {
  const result = await io.runner.run(["id", "-u"]);
  const uid = result.stdout.trim();
  return result.exitCode === 0 && /^\d+$/.test(uid) ? Number(uid) : null;
}

/** What this machine is, as its own programs say: the measurement the asset is chosen from, at setup and again at update. */
export async function measureMachine(io: Io): Promise<MeasuredMachine & { model: string }> {
  const said = async (argv: string[]) => {
    const result = await io.runner.run(argv);
    return result.exitCode === 0 ? result.stdout.trim() : "";
  };
  const os = await said(["uname", "-s"]);
  const arch = await said(["uname", "-m"]);
  if (os === "Darwin") {
    return { os, arch, appleSilicon: (await said(["sysctl", "-n", "hw.optional.arm64"])) === "1", translated: (await said(["sysctl", "-n", "sysctl.proc_translated"])) === "1", model: arch };
  }
  const cpuinfo = os === "Linux" ? await said(["cat", "/proc/cpuinfo"]) : "";
  return { os, arch, cpuFlags: cpuFlagsOf(cpuinfo), model: /^model name\s*:\s*(.+)$/m.exec(cpuinfo)?.[1]?.trim() ?? arch };
}

/** The options a later part is started with. None of them is a secret. */
function passedOn(options: SetupOptions): string[] {
  return [
    ...(options.account !== LIFECYCLE.account ? ["--account", options.account] : []),
    ...(options.max !== undefined ? ["--max", options.max] : []),
    ...(options.cpus !== undefined ? ["--cpus", options.cpus] : []),
    ...(options.memory !== undefined ? ["--memory", options.memory] : []),
    ...(options.caCert !== undefined ? ["--ca-cert", options.caCert] : []),
    ...(options.allowInsecureLoopback ? ["--allow-insecure-loopback"] : []),
    ...(options.tokenStore ? ["--token-store", options.tokenStore] : []),
    ...(options.json ? ["--json"] : []),
  ];
}

const sameBytes = async (a: string, b: string): Promise<boolean> => {
  try {
    return resolve(a) === resolve(b) || sha256(await readFile(a)) === sha256(await readFile(b));
  } catch {
    return false;
  }
};

export async function setup(io: Io, platform: Platform, options: SetupOptions): Promise<number> {
  const report = createReporter("setup", io.out, options.json || options.hostStage);
  try {
    if (options.hostStage) {
      await hostStage(io, platform, options, report, options.codeStdin ? ((await io.readCode?.("stdin")) ?? null) : null);
      return report.exitCode();
    }
    const exit = await run(io, platform, options, report);
    await discardStaged(options);
    return exit;
  } catch (error) {
    // Something the contract did not foresee: reported as the step that was under way, never as a stack.
    const next = STEPS.setup.find((step) => !report.records.some((record) => record.step === step.step) && (options.staged || options.system ? step.by === "worker" : true));
    report.step(next?.step ?? "contact", "failed", message(error));
    return report.exitCode();
  }
}

/**
 * The script's temporary directory, removed at the end of the part the script started. Only a directory
 * that is what the script makes — its name, and nothing in it but what the script and this command put there.
 */
const STAGED_FILES = new Set([LIFECYCLE.program, SUMS_FILE, "error", ".rights-given"]);
async function discardStaged(options: SetupOptions): Promise<void> {
  if (!options.staged || options.system || options.hostStage) return;
  const entries = await readdir(options.staged).catch(() => null);
  if (!entries || !/^running-man\.[A-Za-z0-9]{6,}$/.test(basename(options.staged)) || entries.some((entry) => !STAGED_FILES.has(entry))) return;
  await rm(options.staged, { recursive: true, force: true });
}

async function run(io: Io, platform: Platform, options: SetupOptions, report: Reporter): Promise<number> {
  const linux = platform.name === "linux";
  const program = io.program ?? process.execPath;
  const programRoot = programRootOf(platform, io);
  const uid = await uidOf(io);

  if (options.system) {
    // The first thing the administrator's part does: the part that asked for it reads this, not an exit code.
    if (options.marker) await leaveMarker(options.marker);
    if (uid !== 0) {
      report.refuse("privileges", "privileges_declined");
      return report.exitCode();
    }
    // S7's one result, said by the part that has the rights: the part that asked reports only a refusal.
    report.step("privileges", "done", "given, once (`sudo`)");
    return system(io, platform, options, report, options.codeStdin ? ((await io.readCode?.("stdin")) ?? null) : null);
  }

  // S1 to S5, when the script did not do them: a program carried here by hand, or the installed one run again.
  if (!options.staged && !(await ownChecks(io, platform, program, programRoot, report))) return report.exitCode();

  // S6: what is already here. Only what anyone may read.
  const install = await readInstall(programRoot);
  const current = install ? await pointed(programRoot, "current") : null;
  const byHand = !install && (await loadState(io.home)) !== null;
  if (byHand) {
    // A worker started by hand holds its run lock: it is not this command's to stop.
    const lock = await acquireRunLock(io.home).catch(() => null);
    if (!lock && !(await handWrittenService(io, platform))) {
      report.refuse("existing", "other_worker_running", { pid: "its run lock is held" });
      return report.exitCode();
    }
    lock?.release();
  }
  // The by-hand unit of earlier releases, with its pairing in another account's home: going on would replace the unit,
  // stop that worker and its runners, and pair this machine a second time beside a host that never comes back.
  if (!install && !byHand && linux && (await handWrittenService(io, platform))) {
    const unit = logical(io, systemPaths(io.root).unitPath);
    report.refuse("existing", "other_worker_running", { pid: `the service ${unit}, whose pairing is not in this account's home` });
    report.note(`To keep that pairing, run \`setup\` as the user that unit names (\`User=\`), with rights to use \`sudo\`.`);
    report.note(`Or retire that host first: drain and unpair it in the dashboard, then \`sudo systemctl disable --now ${LIFECYCLE.program}\` and \`sudo rm ${unit}\`; then run this again with a new code.`);
    return report.exitCode();
  }
  if (install) report.step("existing", "already", `a managed install is here (version ${current ?? "unknown"}${install.account ? `, account ${install.account}` : ""})`);
  else if (byHand) report.step("existing", "done", "found a pairing made by hand; it is kept and moved into the managed install");
  else report.step("existing", "done", "nothing installed");

  // The code is read before rights are asked for, while the terminal is still this command's own.
  const code = options.codeStdin ? ((await io.readCode?.("stdin")) ?? null) : !install && !byHand ? ((await io.readCode?.("prompt")) ?? null) : null;
  const adopt = byHand ? directory(io.home) : undefined;

  if (!linux) {
    report.step("privileges", "not_applicable", "nothing on a Mac needs administrator rights");
    return system(io, platform, { ...options, adopt }, report, code);
  }
  if (uid === 0) {
    report.step("privileges", "already", "already the administrator");
    return system(io, platform, { ...options, adopt }, report, code);
  }

  // S7: said first, asked once.
  const command = [program, "setup", "--system", ...passedOn(options)];
  const sudo = await io.runner.run(["sudo", "-V"]);
  if (sudo.exitCode !== 0 || !io.escalate) {
    // What the administrator runs is the whole procedure again, as root: it then asks for nothing. The script's
    // download is deleted when this ends, so a program inside it is not something to name.
    const asRoot = options.staged ? "the same line again, in a shell of the administrator's (`su -`)" : `\`${[program, "setup", ...passedOn(options)].join(" ")}\``;
    report.refuse("privileges", "privileges_unavailable", { command: asRoot });
    return report.exitCode();
  }
  report.note("Administrator rights are needed once, for: the service account, the program directory, and the systemd service.");
  report.note(ROOT_EQUIVALENCE(options.account));
  report.note("Pairing and every engine command run as that account, not as root and not as you.");
  const scratch = options.staged ?? (await mkdtemp(join(tmpdir(), "running-man-setup-")));
  const marker = join(scratch, ".rights-given");
  await rm(marker, { force: true });
  report.note("Asking for them now, once (`sudo`).");
  const exit = await io.escalate(
    ["sudo", "--", ...command, "--marker", marker, ...(adopt ? ["--adopt", adopt] : []), ...(code !== null ? ["--code-stdin"] : [])],
    code !== null ? `${code}\n` : undefined
  );
  const given = existsSync(marker);
  if (!options.staged) await rm(scratch, { recursive: true, force: true });
  if (!given) {
    report.refuse("privileges", "privileges_declined");
    return report.exitCode();
  }
  return exit;
}

/**
 * The administrator's part says that it ran by creating this file, which the part that asked for rights made a
 * private directory for. Created and never opened for writing: where the name already exists — a file, or a link
 * to one somewhere else — nothing is written, so a path given to a command run with rights cannot empty a file.
 */
export const leaveMarker = (path: string): Promise<void> => writeFile(path, "", { mode: 0o644, flag: "wx" }).catch(() => {});

/** A unit of the service's name that setup did not write: the documented by-hand unit of 0.6.x. It is replaced, not refused. */
async function handWrittenService(io: Io, platform: Platform): Promise<boolean> {
  return platform.name === "linux" ? existsSync(systemPaths(io.root).unitPath) : existsSync(plistPath(io.home));
}

/** S1, S2, then S4 on this program itself (contract §2 "By hand, without the script"). */
async function ownChecks(io: Io, platform: Platform, program: string, programRoot: string, report: Reporter): Promise<boolean> {
  const machine = await measureMachine(io);
  const choice = assetFor(machine);
  if ("refused" in choice) {
    report.refuse("platform", choice.refused as ReasonCode, {
      os: machine.os,
      arch: machine.arch,
      model: machine.model,
      flags: choice.lacks?.join(", "),
      measured: machine.translated ? "sysctl.proc_translated is 1" : `uname -m says ${machine.arch}`,
    });
    return false;
  }
  if (platform.name === "linux" && !createSystemdService({ runner: io.runner, paths: systemPaths(io.root) }).present()) {
    report.refuse("platform", "no_service_manager");
    return false;
  }
  report.step("platform", "done", `${choice.why}: this machine takes ${choice.asset}`);

  const info = await createDocker(io.runner).info();
  const said = `${info.stderr}\n${info.stdout}`;
  if (info.exitCode === 127) {
    report.refuse("engine", "engine_missing");
    return false;
  }
  if (info.exitCode !== 0 && !isEnginePermissionRefusal(said)) {
    report.refuse("engine", "engine_not_answering", { message: lastLine(said) });
    return false;
  }
  report.step("engine", "done", info.exitCode === 0 ? "the container engine answers" : "the container engine is here; this user may not use it, so it is checked as the service account");

  const installed = resolve(program).startsWith(`${resolve(programRoot)}/`);
  if (installed) {
    report.step("fetch", "already", "this is the installed worker");
    report.step("verify", "already", "checked when it was installed");
  } else {
    report.step("fetch", "not_applicable", "this program was carried here");
    const sums = await readFile(join(dirname(program), SUMS_FILE), "utf8").catch(() => null);
    if (sums === null) {
      report.refuse("verify", "checksum_missing", { asset: choice.asset, version: VERSION });
      return false;
    }
    try {
      verify(choice.asset, await readFile(program), sums, VERSION);
    } catch (error) {
      if (!(error instanceof ReleaseRefusal)) throw error;
      report.refuse("verify", error.code, error.measured);
      return false;
    }
    report.step("verify", "done", `${choice.asset} matches ${SUMS_FILE} beside it`);
  }
  report.step("runnable", "done", `it runs here and is ${VERSION}`);
  return true;
}

/** S8 to S14: as the administrator on Linux, as the user on a Mac. */
async function system(io: Io, platform: Platform, options: SetupOptions, report: Reporter, code: string | null): Promise<number> {
  const linux = platform.name === "linux";
  const paths = systemPaths(io.root);
  const programRoot = programRootOf(platform, io);
  const source = io.program ?? process.execPath;
  const account = options.account;
  const home = linux ? accountHomeOf(account, io.root) : io.home;
  const before = await readInstall(programRoot);
  /** What this run created, undone in reverse on a refusal before the pairing. A repair adds nothing to it. */
  const undo: Array<() => Promise<unknown>> = [];
  const run = (argv: string[]) => io.runner.run(argv);
  const must = async (argv: string[]) => {
    const result = await run(argv);
    if (result.exitCode !== 0) throw new Error(`${argv[0]} failed: ${lastLine(result.stderr || result.stdout) || `exit code ${result.exitCode}`}`);
    return result;
  };
  const record = (): InstallRecord => ({
    layout: 1,
    account: linux ? account : null,
    createdAccount: before?.createdAccount ?? createdAccount,
    service: linux ? logical(io, paths.unitPath) : plistPath(io.home),
    installedBy: VERSION,
    installedAt: now(io),
  });
  let createdAccount = false;
  const backOut = async () => {
    for (const step of undo.reverse()) await step().catch(() => {});
    if (undo.length > 0) report.note("Nothing was left installed: what this run created has been removed.");
  };

  /** Until the machine is paired, anything unexpected undoes what this run created, as a refusal does (contract §6). */
  let paired = false;
  try {
    // S8: the service account.
    if (!linux) report.step("account", "not_applicable", "the worker runs as this user on a Mac");
    else {
      const group = await run(["getent", "group", LIFECYCLE.engineGroup]);
      if (group.exitCode !== 0) {
        report.refuse("account", "engine_group_missing", { measured: "`getent group docker` found none" });
        return report.exitCode();
      }
      const socket = await run(["stat", "-c", "%G", "/var/run/docker.sock"]);
      if (socket.exitCode === 0 && socket.stdout.trim() !== LIFECYCLE.engineGroup) {
        report.refuse("account", "engine_group_missing", { measured: `/var/run/docker.sock belongs to the group ${socket.stdout.trim().slice(0, 60)}` });
        return report.exitCode();
      }
      const exists = (await run(["getent", "passwd", account])).exitCode === 0;
      if (exists && before?.account !== account) {
        report.refuse("account", "account_exists", { name: account });
        return report.exitCode();
      }
      const changed: string[] = [];
      if (!exists) {
        await must(["useradd", "--system", "--user-group", "--home-dir", logical(io, home), "--create-home", "--shell", "/usr/sbin/nologin", account]);
        createdAccount = true;
        undo.push(() => run(["userdel", "--remove", account]));
        changed.push(`account:${account}`);
      }
      // Written at once, so that a run cut short here is known to have made this account.
      if (!before) {
        await mkdir(programRoot, { recursive: true, mode: 0o755 });
        undo.push(() => rm(programRoot, { recursive: true, force: true }));
        await writeInstall(programRoot, record());
      }
      await mkdir(home, { recursive: true });
      await chmod(home, 0o700);
      const groups = (await run(["id", "-nG", account])).stdout.trim().split(/\s+/);
      if (!groups.includes(LIFECYCLE.engineGroup)) {
        await must(["usermod", "-aG", LIFECYCLE.engineGroup, account]);
        changed.push(`group:${LIFECYCLE.engineGroup}`);
      }
      report.step("account", changed.length ? "done" : "already", changed.length ? `${account}, a member of the ${LIFECYCLE.engineGroup} group; it cannot log in` : `${account} exists and is in the ${LIFECYCLE.engineGroup} group`, changed);
    }

    // S9: the program, in the managed layout.
    const have = await pointed(programRoot, "current");
    const changed: string[] = [];
    if (!(have === VERSION && (await sameBytes(programIn(programRoot, VERSION), source)) && (await pointed(programRoot, "known-good")) !== null)) {
      // Another version's program, or a worker that ran by hand under a unit of its own: the service is started again
      // on what is put here, and a worker that is stopped removes its runners. Not while one of them is running (FR-032).
      if ((have !== null && have !== VERSION) || options.adopt) {
        const listed = await createDocker(io.runner).list();
        const held = listed.exitCode === 0 ? parseContainerList(listed.stdout).filter((container) => container.state === "running") : [];
        if (held.length > 0) {
          report.refuse("program", "busy", { job: `${held.length} runner container(s)` });
          await backOut();
          return report.exitCode();
        }
      }
      if (!existsSync(programRoot)) {
        await mkdir(programRoot, { recursive: true, mode: 0o755 });
        undo.push(() => rm(programRoot, { recursive: true, force: true }));
      }
      const placed = await place(programRoot, VERSION, source);
      if (!linux) {
        // Apple Silicon runs only signed code; an ad-hoc signature made here, on a file already verified, is enough.
        const signed = await run(["codesign", "--verify", placed]);
        if (signed.exitCode !== 0) {
          const signing = await run(["codesign", "--force", "--sign", "-", placed]);
          if (signing.exitCode !== 0) {
            report.refuse("program", "cannot_sign", { message: lastLine(signing.stderr || signing.stdout) });
            await backOut();
            return report.exitCode();
          }
        }
      }
      await point(programRoot, "current", VERSION);
      await point(programRoot, "known-good", VERSION);
      await prune(programRoot, [VERSION, ...(have ? [have] : [])]);
      await writeInstall(programRoot, record());
      changed.push(`file:${logical(io, placed)}`, `link:${logical(io, linkPath(programRoot, "current"))}`);
      if (linux) await must(["chown", "-R", `${account}:${account}`, logical(io, programRoot)]);
    }
    // The name people type: a link to the current program. Made where there is nothing; something else of that
    // name — the program a by-hand install put there — is not setup's to delete, and is said, because it is what
    // the name then starts.
    let earlier = "";
    if (linux) {
      const wanted = logical(io, programOf(programRoot, "current"));
      const there = await lstat(paths.binLink).catch(() => null);
      if (!there) {
        await mkdir(dirname(paths.binLink), { recursive: true });
        await symlink(wanted, paths.binLink);
        undo.push(() => rm(paths.binLink, { force: true }));
        changed.push(`link:${logical(io, paths.binLink)}`);
      } else if (!there.isSymbolicLink() || (await readlink(paths.binLink)) !== wanted) {
        earlier = `. ${logical(io, paths.binLink)} is an earlier program that setup did not put there, and it is what the name \`${LIFECYCLE.program}\` starts: remove it (\`sudo rm ${logical(io, paths.binLink)}\`) and run this again`;
      }
    }
    const placedNow = changed.some((entry) => entry.startsWith("file:"));
    report.step(
      "program",
      earlier ? "warning" : changed.length ? "done" : "already",
      `${VERSION} ${placedNow ? "in" : "is installed in"} ${logical(io, programRoot)}${placedNow && have && have !== VERSION ? ` (was ${have})` : ""}${earlier}`,
      changed
    );

    // A pairing made by hand moves to the account the service runs as. On a Mac it is already where it belongs.
    let adopted: string[] = [];
    if (linux && options.adopt && resolve(options.adopt) !== resolve(directory(home))) adopted = await adoptPairing(io, options.adopt, home, account, must);

    // S10 to S12: as the account the service will run as.
    let caCert = options.caCert;
    if (linux && caCert) {
      // The service account must be able to read it later, wherever it was.
      await mkdir(directory(home), { recursive: true, mode: 0o700 });
      await copyFile(caCert, join(directory(home), "ca.pem"));
      await must(["chown", "-R", `${account}:${account}`, logical(io, home)]);
      caCert = logical(io, join(directory(home), "ca.pem"));
    }
    if (linux) {
      const argv = asAccount(account, logical(io, home), [
        logical(io, programOf(programRoot, "current")),
        "setup",
        "--host-stage",
        "host",
        ...passedOn({ ...options, caCert, json: false }),
        ...(code !== null ? ["--code-stdin"] : []),
      ]);
      const child = await io.runner.run(argv, code !== null ? { stdin: `${code}\n` } : {});
      const { records, other } = parseRecords(child.stdout);
      for (const entry of records) report.relay(entry);
      if (!report.ended() && (child.exitCode !== 0 || !records.some((entry) => entry.step === "defaults"))) {
        report.step("offer", "failed", `the part run as ${account} did not finish: ${lastLine(child.stderr) || lastLine(other.join("\n")) || `exit code ${child.exitCode}`}`);
      }
    } else await hostStage(io, platform, options, report, code);

    if (report.ended()) {
      paired = report.records.some((entry) => entry.step === "pair" && entry.result !== "refused" && entry.result !== "failed");
      if (paired) report.note("The pairing is kept. Run the same command again to complete the setup; no code is needed.");
      else await backOut();
      return report.exitCode();
    }
    // From here the machine is paired: nothing is undone any more.
    paired = true;
    for (const path of adopted) await rm(path, { force: true });

    // S13: the service.
    try {
      if (linux) {
        const changed = await createSystemdService({ runner: io.runner, paths }).install({ account, home: logical(io, home), dockerDirectory: findOnPath("docker", io.env.PATH) });
        report.step("service", changed.length ? "done" : "already", changed.length ? "a systemd service that starts at boot, as the service account" : "installed, enabled and running", changed.map((entry) => logical(io, entry)));
      } else {
        const agent = createService({ runner: io.runner, home: io.home });
        const launcher = join(programRoot, "start");
        const text = launcherText();
        const wasThere = agent.installed() && (await readFile(launcher, "utf8").catch(() => null)) === text && (await agent.state()) === "running";
        if (wasThere) report.step("service", "already", "installed and running; it starts when this user logs in");
        else {
          const dockerDirectory = findOnPath("docker", io.env.PATH);
          if (!dockerDirectory) throw new Error("`docker` is not on this terminal's PATH, so the service could not find it either");
          await writeFile(launcher, text, { mode: 0o755 });
          await agent.install({ program: launcher, dockerDirectory, launcher: true });
          report.step("service", "done", "a login service: it starts when this user logs in", [`file:${plistPath(io.home)}`, `file:${launcher}`]);
        }
      }
    } catch (error) {
      report.refuse("service", "service_install_failed", { message: message(error) });
      report.note("The pairing is kept. Run the same command again to complete the setup; no code is needed.");
      return report.exitCode();
    }

    // S14: the service's first accepted contact.
    // The service stamps its contacts with the machine's clock, so this does too.
    const since = Date.now();
    const sleep = io.sleep ?? Bun.sleep;
    let heard = false;
    for (let waited = 0; waited <= LIFECYCLE.contactWaitMs; waited += 1000) {
      const contact = await loadLastContact(home).catch(() => null);
      if (contact?.ok && contact.at >= since - 1000) {
        heard = true;
        break;
      }
      await sleep(1000);
    }
    const prefix = linux ? `sudo -u ${account} ` : "";
    if (heard) report.step("contact", "done", "the server has heard from the service");
    else report.step("contact", "warning", `the service has not reported within ${LIFECYCLE.contactWaitMs / 1000} s; look at \`${linux ? "sudo " : ""}running-man-worker service logs\``);
    const said = (step: string) => report.records.find((entry: StepRecord) => entry.step === step)?.detail ?? "";
    report.note("");
    report.note(`This host: ${said("pair")}`);
    report.note(`Offers: ${said("offer")}`);
    report.note(`Limits: ${said("defaults")}`);
    report.note(`State: \`${prefix}running-man-worker status\` · Logs: \`${linux ? "sudo " : ""}running-man-worker service logs\` · Remove: \`${linux ? "sudo " : ""}running-man-worker remove\``);
    return report.exitCode();
  } catch (error) {
    if (!paired) await backOut();
    throw error;
  }
}

/** What the Mac's login service starts (worker-cli "Files"): the guard by the known-good program, then the current worker. */
export const launcherText = (): string => `#!/bin/sh
root="$HOME/Library/Application Support/running-man"
"$root/known-good/${LIFECYCLE.program}" update guard
exec "$root/current/${LIFECYCLE.program}" run
`;

/** The files of a pairing: the credential's, the limits, the unsent outcomes. Copied, then owned by the account. */
const PAIRING_FILES = ["worker.json", "limits.json", "resources.json", "journal.json"];
async function adoptPairing(io: Io, from: string, home: string, account: string, must: (argv: string[]) => Promise<unknown>): Promise<string[]> {
  const to = directory(home);
  await mkdir(to, { recursive: true, mode: 0o700 });
  const moved: string[] = [];
  for (const name of PAIRING_FILES) {
    if (!existsSync(join(from, name)) || existsSync(join(to, name))) continue;
    await copyFile(join(from, name), join(to, name));
    await chmod(join(to, name), 0o600);
    moved.push(join(from, name));
  }
  await must(["chown", "-R", `${account}:${account}`, logical(io, home)]);
  return moved;
}

/** S10 to S12, as the account the service runs as. */
async function hostStage(io: Io, platform: Platform, options: SetupOptions, report: Reporter, code: string | null): Promise<void> {
  const docker = createDocker(io.runner);
  const who = platform.name === "linux" ? options.account : "this user";

  // S10: what this machine offers, asked of the engine as the account that will use it.
  const errors: Facts["errors"] = [];
  const host = await platform.measureHost(io.runner, io.processArch, errors);
  const engine = await measureEngine(docker, io.env, errors);
  const arch = platform.nativeArch(host);
  const engineSaid = errors.filter((error) => error.check.startsWith("engine")).map((error) => error.message).join("; ");
  if (engine.osType === null) return void report.refuse("offer", "engine_denied", { name: who, message: engineSaid || "the engine did not answer" });
  if (arch === null) return void report.refuse("offer", "nothing_offered");
  const verdict = evaluateEngine(engine, errors, arch);
  if (!verdict.pass) {
    if (verdict.code === "engine_remote") return void report.refuse("offer", "engine_remote", { measured: verdict.observed });
    if (isEnginePermissionRefusal(engineSaid)) return void report.refuse("offer", "engine_denied", { name: who, message: engineSaid });
    return void report.refuse("offer", "engine_not_native", { arch, measured: verdict.observed });
  }
  const offered = measureOfferings(platform, host, engine) ?? [];
  if (offered.length === 0) return void report.refuse("offer", "nothing_offered");
  const capacity = await measureCapacity(docker);
  const has = capacity.cpus !== null && capacity.memoryBytes !== null ? `${capacity.cpus} CPUs, ${formatBytes(capacity.memoryBytes)}` : "the engine did not say what it has";
  report.step("offer", "done", `${offered.map((offering) => offeringKey(offering)).join(", ")} (Docker ${engine.serverVersion ?? "unknown"}, ${has})`);

  // S12's check of values that were given comes before the code is spent: a refusal then costs nothing.
  const limits = await chooseLimits(io, options, capacity);
  if ("refusal" in limits) return void report.refuse("defaults", "limits_exceed_measurement", { message: limits.refusal });

  // S11: pair once; never twice.
  const stored = await loadState(io.home);
  if (stored) {
    let credential;
    try {
      credential = (await loadCredential(io.home, io.runner))!;
    } catch (error) {
      return void report.step("pair", "failed", message(error));
    }
    const ca = credential.caCertPath ? await readFile(credential.caCertPath, "utf8") : undefined;
    const client = createWorkerClient({ url: credential.url, token: credential.token, ca, allowInsecureLoopback: isLoopbackUrl(credential.url), fetch: io.fetch });
    try {
      const hello = await client.hello();
      report.step("pair", "already", `paired as "${hello.name}" with ${credential.url}; its runners carry the label ${hello.deploymentLabel}`);
    } catch (error) {
      if (error instanceof WorkerApiError && (error.status === 401 || error.status === 403)) return void report.refuse("pair", "credential_refused", { host: stored.hostId });
      const why = error instanceof WorkerApiError && error.status === 404 ? "this server is older and could not be asked" : `the server could not be asked now (${message(error)})`;
      report.step("pair", "warning", `paired as ${stored.hostId} with ${stored.url}; ${why}`);
    }
  } else {
    if (code === null || code.trim() === "") return void report.refuse("pair", "code_missing");
    let payload;
    let client;
    const caCertPath = options.caCert ? resolve(options.caCert) : undefined;
    try {
      payload = decodePairingToken(code.trim());
      client = createWorkerClient({ url: payload.url, ca: caCertPath ? await readFile(caCertPath, "utf8") : undefined, allowInsecureLoopback: options.allowInsecureLoopback, fetch: io.fetch });
    } catch (error) {
      return void report.refuse("pair", "pairing_invalid", { message: message(error) });
    }
    const store = options.tokenStore ?? platform.tokenStores[0]!;
    const keychain = createKeychain(io.runner);
    if (store === "keychain") {
      // Looked at before the single-use code is spent.
      const probe = `probe_${randomBytes(6).toString("hex")}`;
      try {
        await keychain.write(probe, probe);
        await keychain.remove(probe);
      } catch (error) {
        return void report.refuse("pair", "credential_store_unusable", { message: `${message(error)} Nothing was paired. \`--token-store file\` keeps the credential in a private file instead.` });
      }
    }
    try {
      const described = await platform.describeHost(io.runner);
      const paired = await client.pair({ code: payload.code, host: described });
      const state = { url: payload.url, hostId: paired.hostId, caCertPath, tokenStore: store };
      if (store === "keychain") await keychain.write(paired.hostId, paired.token);
      await saveState(io.home, store === "file" ? { ...state, token: paired.token } : state);
      report.step("pair", "done", `paired as "${paired.name ?? described.displayName}" with ${payload.url}${paired.deploymentLabel ? `; its runners carry the label ${paired.deploymentLabel}` : ""}`, [
        store === "keychain" ? "keychain:the host credential" : `file:${statePath(io.home)}`,
      ]);
    } catch (error) {
      const refusal = error instanceof WorkerApiError ? error.body.error : null;
      const known = STEPS.setup.find((step) => step.step === "pair")!.refusals.find((candidate) => candidate === refusal);
      if (known) return void report.refuse("pair", known, { message: message(error) });
      return void report.refuse("pair", "server_unreachable", { url: payload.url, message: message(error) });
    }
  }

  // S12: limits from what was measured, where the host has none.
  if (limits.kept) report.step("defaults", "already", `kept: at most ${limits.kept.maxRunners} runner(s); per runner: ${limits.kept.text}`);
  else if (!limits.values) report.step("defaults", "warning", `${limits.measured ? `the engine has ${limits.measured}, too little to propose limits from` : "the engine did not say what it has, so nothing was proposed"}: at most 1 runner, with no limits. Set them with \`limit\` and \`resources\``);
  else {
    await writeLimit(io.home, limits.values.maxRunners);
    await writeResources(io.home, { ...DEFAULT_RUNNER_LIMITS, cpus: limits.values.cpus, memoryBytes: limits.values.memoryBytes });
    report.step(
      "defaults",
      limits.values.warning ? "warning" : "done",
      `set at most ${limits.values.maxRunners} runner(s), each with ${limits.values.cpus} CPU(s) and ${formatBytes(limits.values.memoryBytes)} — from the engine's ${limits.measured}, with ${formatBytes(limits.reserve)} left to the machine${limits.values.warning ? `. ${limits.values.warning}` : ""}`,
      [`file:${limitPath(io.home)}`, `file:${resourcesPath(io.home)}`]
    );
  }
}

type ChosenLimits =
  | { refusal: string }
  | { kept: { maxRunners: number; text: string } | null; values: Proposal | null; measured: string; reserve: number };

/** The proposal, or the values given in its place, checked against what the engine has. A host that has values keeps them. */
async function chooseLimits(io: Io, options: SetupOptions, capacity: { cpus: number | null; memoryBytes: number | null }): Promise<ChosenLimits> {
  const given = {
    max: options.max === undefined ? undefined : /^[1-8]$/.test(options.max) ? Number(options.max) : null,
    cpus: options.cpus === undefined ? undefined : /^\d+$/.test(options.cpus) && isCpuCount(Number(options.cpus)) ? Number(options.cpus) : null,
    memory: options.memory === undefined ? undefined : parseMemory(options.memory),
  };
  if (given.max === null) return { refusal: "`--max` is a whole number from 1 to 8." };
  if (given.cpus === null) return { refusal: "`--cpus` is a whole number of CPUs, 1 or more." };
  if (given.memory === null || (given.memory !== undefined && !isMemoryBytes(given.memory))) return { refusal: "`--memory` is a size such as 8g or 512m." };
  if (existsSync(limitPath(io.home)) || existsSync(resourcesPath(io.home))) {
    const stored = await readResources(io.home);
    return { kept: { maxRunners: (await readLimit(io.home)).maxRunners, text: runnerLimitsText(stored.limits) }, values: null, measured: "", reserve: 0 };
  }
  if (capacity.cpus === null || capacity.memoryBytes === null) return { kept: null, values: null, measured: "", reserve: 0 };
  const measured = { cpus: capacity.cpus, memoryBytes: capacity.memoryBytes };
  const proposed = propose(measured, given.max);
  if (!proposed) return { kept: null, values: null, measured: `${measured.cpus} CPUs and ${formatBytes(measured.memoryBytes)}`, reserve: 0 };
  const values: Proposal = { ...proposed, cpus: given.cpus ?? proposed.cpus, memoryBytes: given.memory ?? proposed.memoryBytes };
  const refusal = fitsMeasurement(values, measured);
  if (refusal) return { refusal };
  return { kept: null, values, measured: `${measured.cpus} CPUs and ${formatBytes(measured.memoryBytes)}`, reserve: reserveOf(measured.memoryBytes) };
}

export { installPath };
