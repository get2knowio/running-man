/**
 * The only argument lists the macOS-guest method may hand to `tart` (specs/005-macos-jobs, contracts/worker-cli.md
 * §2), as an exact ALLOW-list: every call the method makes is checked against the shapes written out here before
 * anything is run, and anything else is refused without running. A list of what must not appear would have to
 * be complete to be worth anything; this has only to be right.
 *
 * A guest is named by this worker's own names and by nothing else: `running-man-<runner id>` for a runner's,
 * `running-man-probe-<letters and digits>` for a test guest. Whether a machine of that name is really this
 * worker's is its ledger's to say (tart-config.ts) — here only the shape is checked, so that no argument can
 * be read as an option and no other machine can be named by accident.
 */
import { RUNNER_ID_PATTERN } from "../../shared/labels";
import { PROBE_OWN_ADDRESSES } from "../../shared/macos";
import { GUEST_PREFIX, IMAGE_NAME, PROBE_PREFIX } from "./tart-config";
import { JOB, LAUNCHER, MEASURE, PROBE } from "./tart-scripts";

/** How every guest that runs a job is started: no window, no sound, no clipboard, on the isolating network with the Mac blocked. Nothing else, ever. */
export const RUN_FLAGS: readonly string[] = ["--no-graphics", "--no-audio", "--no-clipboard", "--net-softnet", "--net-softnet-block=@host"];
/**
 * How a TEST guest alone is also started, for the control of the test by data: the same, without the block, so
 * that its word can arrive and show that the test is able to see an arrival. No runner's guest is ever started
 * this way, and a test guest is given no configuration, no job and nothing of the Mac's.
 */
export const CONTROL_FLAGS: readonly string[] = ["--no-graphics", "--no-audio", "--no-clipboard", "--net-softnet"];

const PROBE_NAME = /^running-man-probe-[a-z0-9]{1,20}$/;
export const isProbeName = (name: string): boolean => PROBE_NAME.test(name);
/** A runner's guest: the prefix and a runner id as the server makes them, and never a test guest's name. */
export const isRunnerGuestName = (name: string): boolean => name.startsWith(GUEST_PREFIX) && !name.startsWith(PROBE_PREFIX) && RUNNER_ID_PATTERN.test(name.slice(GUEST_PREFIX.length));
const isOwnName = (name: string): boolean => isProbeName(name) || isRunnerGuestName(name);

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const PORT = /^[1-9]\d{3,4}$/;
const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((value, index) => value === b[index]);

/**
 * Whether these are arguments the method may give `tart` (without the program itself), for a Mac whose recorded
 * image has this name. Exact: the number of arguments, their order and every constant are part of each shape.
 */
export function allowedTart(args: readonly string[], image: string): boolean {
  if (!IMAGE_NAME.test(image) || !args.every((arg) => typeof arg === "string")) return false;
  const [command, ...rest] = args;
  switch (command) {
    case "--version":
      return rest.length === 0;
    case "list":
      return same(rest, ["--format", "json"]);
    case "get":
      // Read-only, of the image or of a machine that `tart list` named: a name's shape, never an option.
      return rest.length === 3 && IMAGE_NAME.test(rest[0]!) && same(rest.slice(1), ["--format", "json"]);
    case "clone":
      return rest.length === 2 && rest[0] === image && isOwnName(rest[1]!);
    case "run":
      return rest.length >= 1 && ((isOwnName(rest[0]!) && same(rest.slice(1), RUN_FLAGS)) || (isProbeName(rest[0]!) && same(rest.slice(1), CONTROL_FLAGS)));
    case "stop":
    case "delete":
      return rest.length === 1 && isOwnName(rest[0]!);
    case "exec": {
      if (rest[0] !== "-i") return rest.length === 4 && isOwnName(rest[0]!) && rest[1] === "/bin/bash" && rest[2] === "-c" && (rest[3] === MEASURE || (rest[3] === JOB && isRunnerGuestName(rest[0]!)));
      const [, name, shell, flag, script, ...more] = rest;
      if (name === undefined || shell !== "/bin/bash" || flag !== "-c") return false;
      // The one-job configuration goes to a runner's guest, on standard input, with no argument after the text.
      if (script === LAUNCHER) return isRunnerGuestName(name) && more.length === 0;
      if (script !== PROBE || !isProbeName(name)) return false;
      const [zero, mode, port, ...addresses] = more;
      return zero === "probe" && (mode === "full" || mode === "send") && port !== undefined && PORT.test(port) && addresses.length <= PROBE_OWN_ADDRESSES && addresses.every((address) => IPV4.test(address));
    }
    default:
      return false;
  }
}
