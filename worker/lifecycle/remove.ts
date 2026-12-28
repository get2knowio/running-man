/**
 * `remove`: steps X1 to X9 of the host lifecycle (research R10). Drains the host, waits for its job,
 * unpairs it at the server, stops the service, and removes what setup and the worker created — and
 * nothing else: never the container engine, its group, other containers, or an account setup did not create.
 * Safe to run again; cleans the machine also when the server cannot be asked.
 */
import { existsSync } from "fs";
import { lstat, mkdtemp, readFile, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { LIFECYCLE } from "../../shared/lifecycle";
import { isLoopbackUrl, type LeaveDrainResponse } from "../../shared/protocol";
import { cleanup } from "../cleanup";
import { createWorkerClient, WorkerApiError } from "../client";
import { loadCredential } from "../credential";
import { createDocker, parseContainerList } from "../docker";
import { createKeychain } from "../keychain";
import type { Io } from "../main";
import type { Platform } from "../platform";
import { createService, logDirectory, plistPath } from "../service";
import { accountHomeOf, createSystemdService, isAccountName, systemPaths } from "../service-systemd";
import { directory, loadState, readJson } from "../state";
import { readInstall } from "./layout";
import { createReporter } from "./report";
import { asAccount, leaveMarker, logical, programRootOf, uidOf } from "./setup";

export interface RemoveOptions {
  /** Do not wait for running jobs: name them, ask, and only then end them. */
  now: boolean;
  /** Answers the ordinary question, never the one `--now` asks. */
  yes: boolean;
  keepImages: boolean;
  json: boolean;
  system: boolean;
  /** Asked of the server as the account that holds the credential: one answer, as JSON. */
  hostStage?: "drain" | "unpair" | "unpair-force";
  marker?: string;
}

export const pulledImagesPath = (home: string) => join(directory(home), "pulled-images.json");
/** What must be typed for `--now` to end running jobs. */
export const REMOVE_NOW_PHRASE = "end these jobs";

type Left = { ok: true; drain?: LeaveDrainResponse } | { ok: false; why: "not_paired" | "refused" | "unreachable" | "not_drained"; message: string };

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** One request to the server with this host's own credential. */
export async function leave(io: Io, action: "drain" | "unpair" | "unpair-force"): Promise<Left> {
  let credential;
  try {
    credential = await loadCredential(io.home, io.runner);
  } catch (error) {
    return { ok: false, why: "refused", message: message(error) };
  }
  if (!credential) return { ok: false, why: "not_paired", message: "this machine holds no pairing" };
  try {
    const ca = credential.caCertPath ? await readFile(credential.caCertPath, "utf8") : undefined;
    const client = createWorkerClient({ url: credential.url, token: credential.token, ca, allowInsecureLoopback: isLoopbackUrl(credential.url), fetch: io.fetch });
    if (action === "drain") return { ok: true, drain: await client.leaveDrain() };
    await client.leaveUnpair(action === "unpair-force");
    return { ok: true };
  } catch (error) {
    if (error instanceof WorkerApiError && (error.status === 401 || error.status === 403)) return { ok: false, why: "refused", message: "the server no longer accepts this pairing" };
    if (error instanceof WorkerApiError && error.status === 409) return { ok: false, why: "not_drained", message: message(error) };
    if (error instanceof WorkerApiError && error.status === 404) return { ok: false, why: "unreachable", message: "this server is older and has no removal request" };
    return { ok: false, why: "unreachable", message: message(error) };
  }
}

/**
 * Whether the system's own record of an account is what setup makes: its home where setup puts it, and no login.
 * The install record alone never decides that an account is deleted — an account of a person is neither.
 */
async function isSetupsAccount(io: Io, account: string): Promise<boolean> {
  const entry = await io.runner.run(["getent", "passwd", account]);
  const fields = entry.stdout.trim().split("\n")[0]?.split(":") ?? [];
  return entry.exitCode === 0 && fields[0] === account && fields[5] === accountHomeOf(account) && /\/(nologin|false)$/.test(fields[6] ?? "");
}

export async function remove(io: Io, platform: Platform, options: RemoveOptions): Promise<number> {
  if (options.hostStage) {
    io.out(JSON.stringify(await leave(io, options.hostStage)));
    return 0;
  }
  const report = createReporter("remove", io.out, options.json);
  const linux = platform.name === "linux";
  const paths = systemPaths(io.root);
  const programRoot = programRootOf(platform, io);
  const install = await readInstall(programRoot);
  // `install.json` lies in a directory the service account owns, and this command runs with the administrator's
  // rights: what it takes from the record is a user name or nothing — never part of a path, never a reason by
  // itself to delete an account (X8 asks the system what that account is).
  const recorded = install?.account ?? null;
  const account = isAccountName(recorded) ? recorded : LIFECYCLE.account;
  const home = linux ? accountHomeOf(account, io.root) : io.home;
  const sleep = io.sleep ?? Bun.sleep;
  const program = io.program ?? process.execPath;

  if (linux && (await uidOf(io)) !== 0) {
    if (options.system) {
      report.refuse("drain", "privileges_declined");
      return report.exitCode();
    }
    const command = [program, "remove", ...(options.now ? ["--now"] : []), ...(options.yes ? ["--yes"] : []), ...(options.keepImages ? ["--keep-images"] : []), ...(options.json ? ["--json"] : [])];
    if ((await io.runner.run(["sudo", "-V"])).exitCode !== 0 || !io.escalate) {
      report.refuse("drain", "privileges_unavailable", { command: `\`${command.join(" ")}\`` });
      return report.exitCode();
    }
    report.note("Removing the service, the program and the service account needs administrator rights, asked for once.");
    const scratch = await mkdtemp(join(tmpdir(), "running-man-remove-"));
    const marker = join(scratch, ".rights-given");
    const exit = await io.escalate(["sudo", "--", ...command, "--system", "--marker", marker]);
    const given = existsSync(marker);
    await rm(scratch, { recursive: true, force: true });
    if (!given) {
      report.refuse("drain", "privileges_declined");
      return report.exitCode();
    }
    return exit;
  }
  if (options.marker) await leaveMarker(options.marker);

  const systemd = createSystemdService({ runner: io.runner, paths });
  const agent = createService({ runner: io.runner, home: io.home });
  const paired = (await loadState(home).catch(() => null)) !== null;
  const serviceThere = linux ? systemd.installed() : agent.installed();
  if (!install && !paired && !serviceThere && !existsSync(directory(home))) {
    for (const step of ["drain", "unpair"]) report.step(step, "not_applicable", "this machine is not a host");
    for (const step of ["stop", "containers", "service", "credential", "files"]) report.step(step, "already", "nothing to remove");
    report.step("account", linux ? "already" : "not_applicable", linux ? "no account of Running Man's" : "a Mac has no service account");
    report.step("report", "done", "there is nothing of Running Man's to remove on this machine");
    return report.exitCode();
  }

  /** Asked as the account that holds the credential: by a child on Linux, here on a Mac. */
  const ask = async (action: "drain" | "unpair" | "unpair-force"): Promise<Left> => {
    if (!linux) return leave(io, action);
    const child = await io.runner.run(asAccount(account, logical(io, home), [program.startsWith(programRoot) ? logical(io, program) : program, "remove", "--host-stage", action]));
    try {
      return JSON.parse(child.stdout.trim().split("\n").at(-1) ?? "") as Left;
    } catch {
      return { ok: false, why: "unreachable", message: (child.stderr.trim() || `exit code ${child.exitCode}`).split("\n").at(-1)! };
    }
  };

  /**
   * The server did not say that this host is empty, so the machine itself is looked at: a runner that is running
   * here may be in the middle of a job, and stopping the service ends it. It is named, and ended only with
   * `--now` and the typed confirmation (FR-053). False: refused, nothing was changed.
   */
  const unasked = async (why: string): Promise<boolean> => {
    const listed = await createDocker(io.runner).list();
    const here = listed.exitCode === 0 ? parseContainerList(listed.stdout).filter((container) => container.state === "running").map((container) => container.runnerId || container.containerId.slice(0, 12)) : [];
    if (here.length === 0) {
      report.step("drain", "not_applicable", why);
      return true;
    }
    const names = here.join(", ");
    report.note(`${here.length} runner(s) are running on this machine and may be in the middle of a job: ${names}`);
    if (!options.now) {
      report.refuse("drain", "busy_declined");
      report.note(`The server was not asked (${why}), so it is not known whether their jobs have ended. Wait for them, or run \`remove --now\`, which asks before it ends them.`);
      return false;
    }
    const typed = (await io.ask?.(`Type "${REMOVE_NOW_PHRASE}" to end them: `)) ?? "";
    if (typed.trim() !== REMOVE_NOW_PHRASE) {
      report.refuse("drain", "busy_declined");
      return false;
    }
    report.step("drain", "warning", `${why}; not waiting, as confirmed: ${names}`);
    return true;
  };

  // X1: drain, and wait for what is running.
  let force = false;
  let serverGone: string | null = null;
  if (!paired) {
    if (!(await unasked("this machine holds no pairing"))) return report.exitCode();
    serverGone = "";
  } else {
    let named = "";
    for (;;) {
      const answer = await ask("drain");
      if (!answer.ok) {
        serverGone = answer.message;
        if (!(await unasked(`the server could not be asked: ${answer.message}`))) return report.exitCode();
        break;
      }
      const { runners, busy } = answer.drain!;
      if (runners === 0) {
        report.step("drain", "done", "the host is drained and holds no runner");
        break;
      }
      const jobs = busy.map((job) => job.jobUrl ?? job.runnerName).join(", ");
      if (options.now) {
        report.note(busy.length > 0 ? `Running now, and ended if you go on: ${jobs}` : `${runners} idle runner(s) are still being withdrawn.`);
        const typed = busy.length === 0 ? REMOVE_NOW_PHRASE : ((await io.ask?.(`Type "${REMOVE_NOW_PHRASE}" to end them: `)) ?? "");
        if (typed.trim() !== REMOVE_NOW_PHRASE) {
          report.refuse("drain", "busy_declined");
          return report.exitCode();
        }
        force = true;
        report.step("drain", "warning", busy.length > 0 ? `not waiting, as confirmed: ${jobs}` : "not waiting for idle runners to be withdrawn");
        break;
      }
      const waiting = busy.length > 0 ? `Waiting for: ${jobs}` : `Waiting: ${runners} idle runner(s) are being withdrawn.`;
      if (waiting !== named) report.note(waiting);
      named = waiting;
      await sleep(5000);
    }
  }

  // X2: unpair at the server.
  if (serverGone !== null) report.step("unpair", "not_applicable", paired ? "the server could not be asked" : "this machine holds no pairing");
  else {
    const answer = await ask(force ? "unpair-force" : "unpair");
    if (answer.ok) report.step("unpair", "done", "the server unpaired this host and revoked its credential; its records are kept");
    else {
      serverGone = answer.message;
      report.step("unpair", "not_applicable", `the server did not unpair this host: ${answer.message}`);
    }
  }

  // X3: stop the service. It removes its runners first.
  const running = linux ? serviceThere && (await systemd.active()) : serviceThere && (await agent.state().catch(() => "not loaded")) === "running";
  if (!running) report.step("stop", "already", "the service was not running");
  else {
    try {
      await (linux ? systemd.stop() : agent.stop());
      report.step("stop", "done", "the service has ended");
    } catch (error) {
      report.step("stop", "warning", message(error));
    }
  }

  // X4: everything that carries Running Man's mark, and the runner images the worker used.
  const said: string[] = [];
  const result = await cleanup({ runner: io.runner, out: (line) => said.push(line), confirm: async () => true, noun: platform.noun });
  const images = options.keepImages ? [] : ((await readJson<{ images: string[] }>(pulledImagesPath(home)).catch(() => null))?.images ?? []);
  const docker = createDocker(io.runner);
  const kept: string[] = [];
  let removedImages = 0;
  for (const image of images.filter((id) => /^sha256:[0-9a-f]{64}$/.test(id))) {
    if ((await docker.imageRemove(image)).exitCode === 0) removedImages++;
    else kept.push(image.slice(0, 19));
  }
  const last = said.at(-1) ?? "";
  if (result === "done") report.step("containers", kept.length ? "warning" : "done", `${last}${removedImages ? ` ${removedImages} runner image(s) removed.` : ""}${kept.length ? ` Left, because the engine would not remove them: ${kept.join(", ")}.` : ""}`);
  else report.step("containers", "warning", `${last} Run \`running-man-worker cleanup\` when the engine answers.`);

  // X5: the service's definition.
  if (linux) report.step("service", (await systemd.uninstall()) ? "done" : "already", serviceThere ? `removed ${logical(io, paths.unitPath)}` : "there was no unit", serviceThere ? [`file:${logical(io, paths.unitPath)}`] : []);
  else if (serviceThere) {
    await agent.uninstall();
    report.step("service", "done", "the login service is removed", [`file:${plistPath(io.home)}`]);
  } else report.step("service", "already", "there was no login service");

  // X6: the credential.
  const state = await loadState(home).catch(() => null);
  if (!state) report.step("credential", "already", "there was no credential");
  else {
    if (!linux && state.tokenStore !== "file") await createKeychain(io.runner).remove(state.hostId);
    await rm(join(directory(home), "worker.json"), { force: true });
    report.step("credential", "done", !linux && state.tokenStore !== "file" ? "removed from the login Keychain" : "the credential file is removed");
  }

  // X7: state, logs, the program.
  const gone: string[] = [];
  const drop = async (path: string, only?: () => Promise<boolean>) => {
    if (!existsSync(path) && !(await lstat(path).catch(() => null))) return;
    if (only && !(await only())) return;
    await rm(path, { recursive: true, force: true });
    gone.push(`file:${logical(io, path)}`);
  };
  await drop(directory(home));
  await drop(programRoot);
  if (linux) await drop(paths.binLink, async () => (await lstat(paths.binLink)).isSymbolicLink());
  else await drop(logDirectory(io.home));
  report.step("files", gone.length ? "done" : "already", gone.length ? "state, logs and the program are removed" : "nothing was left", gone);

  // X8: the account, only where setup made it.
  if (!linux) report.step("account", "not_applicable", "a Mac has no service account");
  else if (install?.createdAccount && recorded === account && (await isSetupsAccount(io, account))) {
    const deleted = await io.runner.run(["userdel", "--remove", account]);
    if (deleted.exitCode === 0) report.step("account", "done", `${account} and its home are removed`, [`account:${account}`]);
    else report.step("account", "warning", `${account} could not be removed: ${(deleted.stderr.trim() || `exit code ${deleted.exitCode}`).split("\n").at(-1)}`);
  } else if ((await io.runner.run(["getent", "passwd", account])).exitCode === 0) report.step("account", "already", `${account} was not created by setup and is left`);
  else report.step("account", "already", "there was no service account");

  // X9: what was left on purpose.
  const left = `Left on purpose: the container engine${linux ? " and its `docker` group" : ""}, images the worker did not use, and this host's records on the server.`;
  if (serverGone !== null && paired) report.step("report", "warning", `${left} The server was not told: revoke this host in the dashboard if it is still listed.`);
  else report.step("report", "done", left);
  return report.exitCode();
}
