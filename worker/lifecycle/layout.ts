/**
 * The managed layout (research R4): the program kept per version beside two links.
 *
 *   <root>/versions/<v>/running-man-worker
 *   <root>/current     -> versions/<v>     what the service starts
 *   <root>/known-good  -> versions/<v>     what last had an accepted contact with the server
 *   <root>/install.json                    what setup created, for repair and removal
 *
 * A link is switched by renaming a freshly made one over it: it happened or it did not.
 */
import { chmod, copyFile, lstat, mkdir, readdir, readFile, readlink, rename, rm, symlink, writeFile } from "fs/promises";
import { basename, join } from "path";
import { LIFECYCLE } from "../../shared/lifecycle";
import { isReleaseVersion } from "../../shared/release";

export const PROGRAM = LIFECYCLE.program;
export type Link = "current" | "known-good";

export interface InstallRecord {
  layout: 1;
  /** The account the service runs as; null on a Mac, where it is the user. */
  account: string | null;
  /** Whether setup created that account, so that removal deletes only its own. */
  createdAccount: boolean;
  /** The unit or the login item setup wrote. */
  service: string | null;
  installedBy: string;
  installedAt: number;
}

export const versionsDir = (root: string) => join(root, "versions");
export const versionDir = (root: string, version: string) => join(versionsDir(root), version);
export const programIn = (root: string, version: string) => join(versionDir(root, version), PROGRAM);
/**
 * Who stages a version. The running service (an update the server asked for) and the `update` command typed on
 * the machine each stage under a name of their own, and each removes only its own: a command typed while the
 * service has a version staged for the server's update does not take that copy away (issue #119).
 */
export type Stager = "service" | "cli";
const STAGING_SUFFIX: Record<Stager, string> = { service: ".staging", cli: ".cli.staging" };
const stagerOf = (name: string): Stager | null => (name.endsWith(STAGING_SUFFIX.cli) ? "cli" : name.endsWith(STAGING_SUFFIX.service) ? "service" : null);
export const stagingDir = (root: string, version: string, by: Stager = "service") => join(versionsDir(root), `${version}${STAGING_SUFFIX[by]}`);
export const linkPath = (root: string, link: Link) => join(root, link);
export const programOf = (root: string, link: Link) => join(root, link, PROGRAM);
export const installPath = (root: string) => join(root, "install.json");

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

export async function readInstall(root: string): Promise<InstallRecord | null> {
  try {
    const parsed = JSON.parse(await readFile(installPath(root), "utf8")) as InstallRecord;
    return parsed && parsed.layout === 1 ? parsed : null;
  } catch (error) {
    if (missing(error) || error instanceof SyntaxError) return null;
    throw error;
  }
}

export async function writeInstall(root: string, record: InstallRecord): Promise<void> {
  const partial = `${installPath(root)}.${process.pid}.tmp`;
  await writeFile(partial, JSON.stringify(record, null, 2) + "\n", { mode: 0o644 });
  await rename(partial, installPath(root));
}

/** The version a link points at; null when the link is absent or points at nothing that is there. */
export async function pointed(root: string, link: Link): Promise<string | null> {
  try {
    const version = basename(await readlink(linkPath(root, link)));
    if (!isReleaseVersion(version)) return null;
    await lstat(programIn(root, version));
    return version;
  } catch {
    return null;
  }
}

/** Repoints a link in one step. */
export async function point(root: string, link: Link, version: string): Promise<void> {
  const fresh = `${linkPath(root, link)}.${process.pid}.new`;
  await rm(fresh, { force: true });
  await symlink(join("versions", version), fresh);
  await rename(fresh, linkPath(root, link));
}

/** Puts a program into `versions/<v>/`, through a staging directory, so that a version directory is always whole. */
export async function place(root: string, version: string, source: string): Promise<string> {
  const staged = await stage(root, version);
  await copyFile(source, join(staged, PROGRAM));
  await chmod(join(staged, PROGRAM), 0o755);
  return promote(root, version);
}

/** An empty staging directory for a version; what an earlier attempt left there is removed. */
export async function stage(root: string, version: string, by: Stager = "service"): Promise<string> {
  const staged = stagingDir(root, version, by);
  await rm(staged, { recursive: true, force: true });
  await mkdir(staged, { recursive: true, mode: 0o755 });
  return staged;
}

/** The staged version takes its place. A version already there is replaced. */
export async function promote(root: string, version: string, by: Stager = "service"): Promise<string> {
  const target = versionDir(root, version);
  await rm(target, { recursive: true, force: true });
  await rename(stagingDir(root, version, by), target);
  return join(target, PROGRAM);
}

/** Removes what one stager left staged, of every version, and nothing of the other's. */
export async function discardStaging(root: string, by: Stager): Promise<string[]> {
  const removed: string[] = [];
  for (const name of await versions(root, true)) {
    if (stagerOf(name) !== by) continue;
    await rm(join(versionsDir(root), name), { recursive: true, force: true });
    removed.push(name);
  }
  return removed;
}

async function versions(root: string, all = false): Promise<string[]> {
  try {
    const names = await readdir(versionsDir(root));
    return all ? names : names.filter(isReleaseVersion);
  } catch (error) {
    if (missing(error)) return [];
    throw error;
  }
}
export const installedVersions = (root: string) => versions(root);

/** Removes every version but those named: after a confirmed update, the running one and the one before. */
export async function prune(root: string, keep: readonly string[]): Promise<string[]> {
  const removed: string[] = [];
  for (const version of await versions(root)) {
    if (keep.includes(version)) continue;
    await rm(versionDir(root, version), { recursive: true, force: true });
    removed.push(version);
  }
  return removed;
}

/** Whether a program path is the managed one of this root: what `run` asks about itself. */
export const isManagedProgram = (root: string, program: string): boolean => program.startsWith(`${versionsDir(root)}/`) || program.startsWith(`${root}/current/`) || program.startsWith(`${root}/known-good/`);
