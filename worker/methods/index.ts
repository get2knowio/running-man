/**
 * The launch methods this worker has (worker/method.ts). A further one is added here, and nowhere in
 * the run loop. The order is the order in which what the machine offers is said.
 */
import type { OwnerKind } from "../kinds";
import { createMacosKind } from "../macos-cli";
import type { MethodFactory } from "../method";
import { dockerContainer } from "./docker-container";
import { sbxSandbox } from "./sbx";

/**
 * The methods a build for this operating system and architecture has. A container of the machine's own engine
 * everywhere; an engine runner in a Docker Sandboxes sandbox on an Apple Silicon Mac and nowhere else (013).
 */
export const methodsOf = (platform: string, arch: string): readonly MethodFactory[] =>
  platform === "darwin" && arch === "arm64" ? [dockerContainer, sbxSandbox] : [dockerContainer];

/** What this build can start runners with. A Linux build has no `sbx-sandbox`. */
export const METHODS: readonly MethodFactory[] = methodsOf(process.platform, process.arch);

/**
 * What a run loop uses when its caller names no methods: the one every machine has. A method that has to be
 * turned on by the machine's owner is added by whoever read that it was (worker/main.ts), never by default.
 */
export const DEFAULT_METHODS: readonly MethodFactory[] = [dockerContainer];

/**
 * The kinds of runner an owner turns on by a command of their own in THIS build. macOS guests (005) exist in
 * the build for Apple Silicon Macs and in no other: the condition is written out here, on the two constants of
 * the build target, so that the bundler drops the kind, its method and its commands from every other program —
 * a Linux worker does not contain them. For that to hold, nothing of the kind may be named outside this
 * condition, and its modules do nothing when they are loaded (worker/build.test.ts; the four compiled programs
 * are checked the same way when they are built). `methodsOf` above is asked at run time and so cannot drop anything.
 */
export const OWNER_KINDS: readonly OwnerKind[] = process.platform === "darwin" && process.arch === "arm64" ? [createMacosKind()] : [];

export { dockerContainer, sbxSandbox };
