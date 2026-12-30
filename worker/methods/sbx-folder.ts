/**
 * The empty folder a sandbox is given (contracts/sbx-method.md §5 step 1 and §7). `sbx run -d` shares the
 * current folder with the sandbox, read-write (reported), so each sandbox gets one that holds nothing:
 * `<state>/engine-sbx/<id>/ws`, made here and by nobody else, seen empty at the moment of use, and deleted
 * afterwards without following a link, without reading or running anything a job left in it.
 */
import { lstat, mkdir, readdir, realpath, rmdir, unlink } from "fs/promises";
import { join, sep } from "path";

export class FolderRefused extends Error {}

const ID = /^[A-Za-z0-9_.-]{1,100}$/;
const mode = (value: number) => value & 0o777;

/** The directory every sandbox folder lives under. Made once, by `engine sbx enable`; `0700`. */
export async function makeRoot(root: string): Promise<void> {
  await mkdir(root, { recursive: true, mode: 0o700 });
  await assertOurs(root, process.getuid?.() ?? -1, "the directory for sandbox folders");
}

async function assertOurs(path: string, uid: number, what: string): Promise<void> {
  const found = await lstat(path).catch(() => null);
  if (!found) throw new FolderRefused(`${what} is not there`);
  if (found.isSymbolicLink()) throw new FolderRefused(`${what} is a symbolic link`);
  if (!found.isDirectory()) throw new FolderRefused(`${what} is not a directory`);
  if (found.uid !== uid) throw new FolderRefused(`${what} belongs to another account`);
  if ((mode(found.mode) & 0o022) !== 0) throw new FolderRefused(`${what} can be written by others`);
}

/**
 * Makes `<root>/<id>/ws` and returns it. Both are made exclusively: one that is already there is never adopted,
 * whatever is in it. `uid` is the worker's account; a test names another to see a foreign folder refused.
 */
export async function makeWorkspace(root: string, id: string, uid: number = process.getuid?.() ?? -1): Promise<string> {
  if (!ID.test(id) || id === "." || id === "..") throw new FolderRefused("not a name for a sandbox folder");
  await assertOurs(root, uid, "the directory for sandbox folders");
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
  await assertOurs(root, uid, "the directory for sandbox folders");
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
      // Each directory is checked where it really is before anything in it is touched.
      const real = await realpath(path);
      if (!real.startsWith(realRoot + sep)) throw new FolderRefused("a folder that is not inside the worker's own");
      for (const entry of await readdir(path)) {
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
