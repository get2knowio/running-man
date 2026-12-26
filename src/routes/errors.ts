import type { Context } from "hono";
import { AppError, type Core } from "../core/context";
import { errorMessage } from "../core/log";
import { CloudInputError } from "../db/cloud";
import { CapacityEnabledError, InvalidSettingError, RunnerActiveError } from "../db/settings";

export const errorHandler = (core: Core) => (error: Error, c: Context) => {
  if (error instanceof AppError) return c.json(error.toJSON(), error.status);
  if (error instanceof CloudInputError) return c.json({ error: error.code, message: error.message, field: error.field, reason: error.reason }, error.status);
  if (error instanceof CapacityEnabledError) return c.json({ error: "capacity_enabled", message: error.message }, 409);
  if (error instanceof RunnerActiveError) return c.json({ error: "runner_active", message: error.message }, 409);
  if (error instanceof InvalidSettingError) return c.json({ error: error.code, message: error.message }, 422);
  core.log.error("request_failed", { path: c.req.path, error: errorMessage(error) });
  return c.json({ error: "internal_error", message: "The request could not be completed." }, 500);
};
