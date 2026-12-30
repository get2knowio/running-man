/**
 * The empty folder a sandbox is given (contracts/sbx-method.md §5 step 1 and §7). `sbx run -d` shares the
 * current folder with the sandbox, read-write (reported), so each sandbox gets one that holds nothing:
 * `<state>/engine-sbx/<id>/ws`, made here and by nobody else, seen empty at the moment of use, and deleted
 * afterwards without following a link, without reading or running anything a job left in it.
 */
import { lstat, mkdir, readdir, realpath, rmdir, stat, unlink } from "fs/promises";
import { dirname, join, sep } from "path";

export class FolderRefused extends Error {}

const ID = /^[A-Za-z0-9_.-]{1,100}$/;
const mode = (value: number) => value & 0o777;

/** The directory every sandbox folder lives under. Made once, by `engine sbx enable`; `0700`. */
export async function makeRoot(root: string): Promise<void> {
  await mkdir(root, { recursive: true, mode: 0o700 });
  await assertRoot(root, process.getuid?.() ?? -1);
}

/**
 * Why a path could be swapped from under whoever uses it: a folder above it — as written, and as it really is
 * once every link is followed — that is not the system's or this account's, or that anybody at all may write
 * with nothing to stop them replacing what is in it. Null when no folder above it is like that.
 */
export async function looseAbove(path: string, uid: number): Promise<string | null> {
  const real = await realpath(dirname(path)).catch(() => null);
  if (real === null) return "a folder above it is not there";
  for (const start of new Set([dirname(path), real])) {
    for (let folder = start; ; folder = dirname(folder)) {
      const found = await stat(folder).catch(() => null);
      if (!found || !found.isDirectory()) return "a folder above it is not there";
      if (found.uid !== 0 && found.uid !== uid) return "a folder above it belongs to another account";
      if ((found.mode & 0o002) !== 0 && (found.mode & 0o1000) === 0) return "a folder above it can be written by anybody";
      if (folder === dirname(folder)) break;
    }
  }
  return null;
}

async function assertOurs(path: string, uid: number, what: string): Promise<void> {
  const found = await lstat(path).catch(() => null);
  if (!found) throw new FolderRefused(`${what} is not there`);
  if (found.isSymbolicLink()) throw new FolderRefused(`${what} is a symbolic link`);
  if (!found.isDirectory()) throw new FolderRefused(`${what} is not a directory`);
  if (found.uid !== uid) throw new FolderRefused(`${what} belongs to another account`);
  if ((mode(found.mode) & 0o022) !== 0) throw new FolderRefused(`${what} can be written by others`);
}

/** The directory for sandbox folders is this account's, private, and under nothing another account could swap. */
async function assertRoot(root: string, uid: number): Promise<void> {
  await assertOurs(root, uid, "the directory for sandbox folders");
  const loose = await looseAbove(root, uid);
  if (loose) throw new FolderRefused(`the directory for sandbox folders cannot be trusted: ${loose}`);
}

/**
 * Makes `<root>/<id>/ws` and returns it. Both are made exclusively: one that is already there is never adopted,
 * whatever is in it. `uid` is the worker's account; a test names another to see a foreign folder refused.
 */
export async function makeWorkspace(root: string, id: string, uid: number = process.getuid?.() ?? -1): Promise<string> {
  if (!ID.test(id) || id === "." || id === "..") throw new FolderRefused("not a name for a sandbox folder");
  await assertRoot(root, uid);
  const own = join(root, id);
  try {
    await mkdir(own, { mode: 0o700 });
    await mkdir(join(own, "ws"), { mode: 0o700 });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new FolderRefused(code === "EEXIST" ? "a folder for this runner is already there, and is never taken over" : `the folder could not be made (${code ?? "error"})`);
  }
  return assertWorkspace(root, id, uid);
}

/** Immediately before a sandbox is made with it: still ours, still `0700`, still not a link, still empty. */
export async function assertWorkspace(root: string, id: string, uid: number = process.getuid?.() ?? -1): Promise<string> {
  const own = join(root, id);
  const ws = join(own, "ws");
  await assertRoot(root, uid);
  for (const [path, what] of [[own, "the runner's folder"], [ws, "the sandbox's folder"]] as const) {
    await assertOurs(path, uid, what);
    if (mode((await lstat(path)).mode) !== 0o700) throw new FolderRefused(`${what} is not private to the worker's account`);
  }
  if ((await readdir(ws)).length !== 0) throw new FolderRefused("the sandbox's folder is not empty");
  if ((await readdir(own)).some((entry) => entry !== "ws")) throw new FolderRefused("the runner's folder holds something else");
  return ws;
}

/** The ids that have a folder now. */
export async function listWorkspaces(root: string): Promise<string[]> {
  return (await readdir(root).catch(() => [] as string[])).filter((entry) => ID.test(entry));
}

/**
 * Deletes `<root>/<id>` and everything in it, entry by entry: a symbolic link is unlinked and never followed, a
 * directory on another filesystem is left, and nothing is touched unless its real parent is inside `root`.
 * Nothing in it is read as data or run.
 *
 * ONLY for a folder whose sandbox is known to be gone — the caller has listed the sandboxes and it is not among
 * them. While a sandbox lives, a job in it can change this folder under the walk; so a folder whose sandbox may
 * be alive is left where it is, for a later sweep. Each directory is looked at before and after it is listed,
 * and a directory that became something else in between ends the walk.
 */
export async function removeWorkspace(root: string, id: string): Promise<{ removed: boolean; detail?: string }> {
  if (!ID.test(id) || id === "." || id === "..") return { removed: false, detail: "not a name for a sandbox folder" };
  const own = join(root, id);
  const top = await lstat(own).catch(() => null);
  if (!top) return { removed: true };
  try {
    const realRoot = await realpath(root);
    const device = (await lstat(realRoot)).dev;
    if (top.isSymbolicLink() || !top.isDirectory()) {
      // Not a folder we made: the name itself is taken away, and nothing it points at.
      await unlink(own);
      return { removed: true };
    }
    const walk = async (path: string): Promise<void> => {
      const before = await lstat(path);
      if (before.isSymbolicLink() || !before.isDirectory() || before.dev !== device) throw new FolderRefused("a folder that changed while it was being deleted");
      // Where it really is, before anything in it is touched.
      const real = await realpath(path);
      if (!real.startsWith(realRoot + sep)) throw new FolderRefused("a folder that is not inside the worker's own");
      const entries = await readdir(path);
      const after = await lstat(path);
      if (after.ino !== before.ino || after.dev !== before.dev || (await realpath(path)) !== real) throw new FolderRefused("a folder that changed while it was being deleted");
      for (const entry of entries) {
        const child = join(path, entry);
        const found = await lstat(child);
        if (found.isDirectory() && !found.isSymbolicLink()) {
          if (found.dev !== device) throw new FolderRefused("a folder on another filesystem, which is left as it is");
          await walk(child);
          await rmdir(child);
        } else await unlink(child);
      }
    };
    await walk(own);
    await rmdir(own);
    return { removed: true };
  } catch (error) {
    return { removed: false, detail: `the sandbox's folder could not be deleted: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300) };
  }
}
