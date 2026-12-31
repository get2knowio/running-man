/**
 * The only place that reads server environment variables
 * (specs/002-first-arm64-job/contracts/env.md). Everything else receives the
 * typed `Config`.
 */
import { join } from "path";
import { isSecureServerUrl } from "../shared/protocol";

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface Config {
  appUrl: string;
  appSecret: string;
  workerUrl: string;
  /** The checksums of the files published with this server's release; the image is built with it (009). */
  releaseManifest: string;
  forwardAuth: {
    enabled: boolean;
    header: string;
    secret: string | null;
    secretHeader: string;
  };
  githubAppPublic: boolean;
  port: number;
  dataDir: string;
  logLevel: LogLevel;
  /** Runner scale sets (011). Off unless `SCALE_SETS=true`: then no route of the feature answers and no session is held. */
  scaleSets: ScaleSetConfig;
}

/**
 * Runner scale sets (011, slice B1). Experimental: nothing of it has been validated against GitHub by this project.
 * Each member other than `enabled` and `namePrefix` stands in for something GitHub does that has not been measured
 * live; its default is the cautious one, and the other value is there so that a measurement needs no new release.
 */
export interface ScaleSetConfig {
  enabled: boolean;
  /** Put before every scale set's name, for two installations of Running Man that serve one organization. None by default. */
  namePrefix: string;
  /**
   * How long a registered runner of a scale set may wait with no job before its registration is removed through the
   * scale set interface, in milliseconds; 0: never asked. Not measured: that GitHub lets an unused registration be removed.
   */
  idleWithdrawMs: number;
  /**
   * What a host's claim is answered when GitHub has taken the assignment back meanwhile. `refuse`: nothing is registered
   * (never more runners than assigned jobs). `register`: the runner registers and waits for the job to be assigned again.
   * Not measured: when GitHub takes an assignment back, and how soon it gives the job again.
   */
  claimAfterTakeBack: "refuse" | "register";
  /**
   * Whether a held poll is ended and made again when the capacity to report changes. Off: the new number goes with the
   * next poll, up to a poll's length later. Not measured: how quickly GitHub acts on a changed capacity.
   */
  renewPollOnCapacityChange: boolean;
  /**
   * A time without a session longer than this is written down and shown, in milliseconds. Not measured: whether jobs
   * queued while nobody listened are assigned when a session opens again.
   */
  gapNoticeMs: number;
  /**
   * A job that has been assigned to a scale set for longer than this with no runner started is written down and shown,
   * in milliseconds; 0: never. A job should not sit assigned without a runner: GitHub takes it back after about 300
   * seconds and, after its third assignment, leaves it assigned (as reported on 2026-12-30; not verified by us).
   */
  assignedNoticeMs: number;
  /**
   * How free places are offered when several organizations' scale sets of one kind could use them (slice B2).
   * `all`, the default, is the owner's decision of 2026-12-31: every scale set is told the free places of its kind,
   * so two organizations can each be given a job for one place; the one without a place waits, assigned, and is
   * started first when a place frees. `one_at_a_time` (the decision of 2026-12-30, relaxed the day after) never
   * promises one free place to two organizations, at the price of turns, and has known gaps (`ONE_AT_A_TIME_GAPS`).
   * `turns` and `all_then_turns` are the other rules weighed, kept as tested alternatives.
   */
  offer: "one_at_a_time" | "all" | "turns" | "all_then_turns";
  /** How long one organization holds a free slot nobody uses before it passes to the next, in milliseconds. */
  offerTurnMs: number;
  /**
   * Only with `offer: "one_at_a_time"`; false under every other rule, whatever `SCALE_SET_YIELD` says.
   * Whether a job GitHub gave on the slot its scale set's last job ended on gives way, once, to an organization that
   * has not been served since. `never`, the default: an assigned job is always started first, and a busy organization
   * keeps its slots while it has jobs queued. `in_turn`: no organization is starved, at the price of a job sitting
   * assigned without a runner. Not measured: whether a job taken back meanwhile is held by a capacity of 0.
   */
  yieldInTurn: boolean;
  /** What the start says once, as warnings: a setting that was ignored, and what choosing `one_at_a_time` means. */
  warnings: string[];
}

export type Env = Record<string, string | undefined>;

export class ConfigError extends Error {}

const LOG_LEVELS: readonly LogLevel[] = ["debug", "info", "warn", "error"];

function required(env: Env, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new ConfigError(`${name} is required.`);
  return value;
}

function serverUrl(value: string, name: string): string {
  if (!isSecureServerUrl(value, true)) {
    throw new ConfigError(`${name} must be an https:// URL (http:// is allowed for loopback development only).`);
  }
  return value.replace(/\/+$/, "");
}

/** A whole number of seconds from the environment, as milliseconds. */
function seconds(env: Env, name: string, fallback: number, max: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback * 1000;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > max) throw new ConfigError(`${name} must be a whole number of seconds from 0 to ${max}.`);
  return value * 1000;
}

/** The settings of scale sets as they are with nothing set. A server that has `SCALE_SETS` unset runs on these whatever else is written. */
const scaleSetDefaults = (): ScaleSetConfig => ({
  enabled: false,
  namePrefix: "",
  idleWithdrawMs: 120_000,
  claimAfterTakeBack: "refuse",
  renewPollOnCapacityChange: true,
  gapNoticeMs: 60_000,
  assignedNoticeMs: 60_000,
  offer: "all",
  offerTurnMs: 10_000,
  yieldInTurn: false,
  warnings: [],
});

function readScaleSetConfig(env: Env): ScaleSetConfig {
  const namePrefix = env.SCALE_SET_NAME_PREFIX?.trim() ?? "";
  if (namePrefix && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,15}$/.test(namePrefix)) {
    throw new ConfigError("SCALE_SET_NAME_PREFIX must be 1 to 16 of A-Z, a-z, 0-9, '.', '_' and '-', and begin with a letter or digit.");
  }
  const claim = env.SCALE_SET_CLAIM_AFTER_TAKE_BACK?.trim() || "refuse";
  if (claim !== "refuse" && claim !== "register") throw new ConfigError("SCALE_SET_CLAIM_AFTER_TAKE_BACK must be refuse or register.");
  const offer = env.SCALE_SET_OFFER?.trim() || "all";
  if (offer !== "one_at_a_time" && offer !== "all" && offer !== "turns" && offer !== "all_then_turns") throw new ConfigError("SCALE_SET_OFFER must be all, one_at_a_time, turns or all_then_turns.");
  const giveWay = env.SCALE_SET_YIELD?.trim() || "never";
  if (giveWay !== "never" && giveWay !== "in_turn") throw new ConfigError("SCALE_SET_YIELD must be never or in_turn.");
  const offerTurnMs = seconds(env, "SCALE_SET_OFFER_TURN_SECONDS", 10, 600);
  if (offerTurnMs < 1000) throw new ConfigError("SCALE_SET_OFFER_TURN_SECONDS must be a whole number of seconds from 1 to 600.");
  const warnings: string[] = [];
  // Giving way is a rule about turns, and only `one_at_a_time` has turns a job could give way to.
  if (giveWay === "in_turn" && offer !== "one_at_a_time") warnings.push("SCALE_SET_YIELD=in_turn has a meaning only with SCALE_SET_OFFER=one_at_a_time. It is ignored.");
  if (offer === "one_at_a_time") warnings.push(ONE_AT_A_TIME_GAPS);
  return {
    offer,
    offerTurnMs,
    yieldInTurn: giveWay === "in_turn" && offer === "one_at_a_time",
    enabled: env.SCALE_SETS === "true",
    namePrefix,
    idleWithdrawMs: seconds(env, "SCALE_SET_IDLE_WITHDRAW_SECONDS", 120, 3600),
    claimAfterTakeBack: claim,
    renewPollOnCapacityChange: env.SCALE_SET_RENEW_POLL !== "false",
    gapNoticeMs: seconds(env, "SCALE_SET_GAP_NOTICE_SECONDS", 60, 86_400),
    assignedNoticeMs: seconds(env, "SCALE_SET_ASSIGNED_NOTICE_SECONDS", 60, 3600),
    warnings,
  };
}

/**
 * What choosing `SCALE_SET_OFFER=one_at_a_time` is told, at the start and on the page: it is the stricter rule, it
 * is slower, and two ways in which its promise can still be broken are known and not closed.
 */
export const ONE_AT_A_TIME_GAPS =
  "SCALE_SET_OFFER=one_at_a_time is the stricter rule and is not the default: free places go round the organizations in turns, so a job can wait for its organization's turn. Known gaps: its promise is given up on timers while GitHub may still hold the higher number (a lowering poll that fails; a session not heard for two minutes), across a restart before the new session's first totals are read, and if GitHub assigns a job in the very answer to the poll that lowers a number. See docs/scale-sets.md.";

/**
 * With `SCALE_SETS` unset nothing of the feature runs, so nothing written for it may stop the server: a setting
 * that cannot be read is said in a warning and the defaults are used. With it set, the same mistake stops the start.
 */
function scaleSetConfig(env: Env): ScaleSetConfig {
  if (env.SCALE_SETS === "true") return readScaleSetConfig(env);
  try {
    return { ...readScaleSetConfig(env), warnings: [] };
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return { ...scaleSetDefaults(), warnings: [`${error.message} Ignored: SCALE_SETS is not set, so no setting of scale sets is used.`] };
  }
}

export function loadConfig(env: Env): Config {
  const appUrl = serverUrl(required(env, "APP_URL"), "APP_URL");
  const appSecret = required(env, "APP_SECRET");
  const workerUrl = env.WORKER_URL?.trim() ? serverUrl(env.WORKER_URL.trim(), "WORKER_URL") : appUrl;

  const port = Number(env.PORT?.trim() || "3000");
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigError("PORT must be a port number.");
  }

  const logLevel = (env.LOG_LEVEL?.trim().toLowerCase() || "info") as LogLevel;
  if (!LOG_LEVELS.includes(logLevel)) {
    throw new ConfigError(`LOG_LEVEL must be one of ${LOG_LEVELS.join(", ")}.`);
  }

  return {
    appUrl,
    appSecret,
    workerUrl,
    releaseManifest: env.RELEASE_MANIFEST?.trim() || join(import.meta.dir, "..", "release", "SHA256SUMS"),
    forwardAuth: {
      enabled: env.FORWARD_AUTH_ENABLED === "true",
      header: env.FORWARD_AUTH_HEADER?.trim() || "Remote-User",
      secret: env.FORWARD_AUTH_SECRET || null,
      secretHeader: env.FORWARD_AUTH_SECRET_HEADER?.trim() || "X-Forward-Auth-Secret",
    },
    githubAppPublic: env.GITHUB_APP_PUBLIC === "true",
    port,
    dataDir: env.DATA_DIR?.trim() || join(import.meta.dir, "../data"),
    logLevel,
    scaleSets: scaleSetConfig(env),
  };
}
