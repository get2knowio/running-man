/** One structured (JSON) line per event, filtered by LOG_LEVEL. */
import type { LogLevel } from "../config";
import { scrubText } from "../db/events";

export type LogFields = Record<string, string | number | boolean | null | undefined>;

export type Logger = Record<LogLevel, (message: string, fields?: LogFields) => void>;

const RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

export function createLogger(level: LogLevel, write: (line: string) => void = (line) => console.log(line)): Logger {
  const at = (severity: LogLevel) => (message: string, fields: LogFields = {}) => {
    if (RANK[severity] < RANK[level]) return;
    // Scrub the finished line so no field can carry a credential into the log.
    write(scrubText(JSON.stringify({ time: new Date().toISOString(), level: severity, message, ...fields })));
  };
  return { debug: at("debug"), info: at("info"), warn: at("warn"), error: at("error") };
}

export const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));
