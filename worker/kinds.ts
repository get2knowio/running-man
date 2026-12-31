/**
 * A kind of runner that a machine's owner has to turn on, on the machine, before the worker starts any: its
 * launch method, its own commands, and the most of it there may ever be at once. The run loop knows none of
 * this; `worker/main.ts` asks each kind of this build whether it was turned on, and adds its method to the
 * run where it was. A kind that was never turned on is no part of a run at all.
 */
import type { Io } from "./main";
import type { MethodFactory } from "./method";
import type { Platform } from "./platform";

export interface OwnerKind {
  /** The word of its commands: `running-man-worker <command> …`. */
  command: string;
  /** The one offering it provides. */
  offering: string;
  /** The most of it one machine may run at once, whatever its owner asks for: a constant of the kind. */
  ceiling: number;
  usage: string;
  /** Whether the owner turned it on here. An unreadable record counts as turned on: the method then says why it starts nothing. */
  enabled(home: string): Promise<boolean>;
  method(io: Io): MethodFactory;
  /** Its commands. Null: not one of them, and the usage is shown. */
  run(io: Io, platform: Platform, positionals: string[], values: Record<string, unknown>): Promise<number | null>;
  /**
   * A check of its own, asked for by an option of `check` that is this kind's (`check --macos-image <name>`).
   * Null: none of its options was given, and `check` is the worker's own.
   */
  check?(io: Io, platform: Platform, values: Record<string, unknown>): Promise<number | null>;
  /** One or more lines for `status`, where it is turned on; none where it is not. */
  status(io: Io): Promise<string[]>;
  /**
   * What each of its runners is given, where the owner turned it on; null where they did not, or its record cannot
   * be read. A size it cannot read is null inside. Left out by a kind that reserves nothing it can name.
   */
  reserves?(io: Io): Promise<{ cpus: number | null; memoryBytes: number | null } | null>;
  /** Said after its own maximum was changed with `limit --offering`. */
  afterLimit(io: Io, max: number | null): Promise<string[]>;
}
