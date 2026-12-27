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
  };
}
