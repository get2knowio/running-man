import type { Context } from "hono";
import { AppError, type Core } from "../core/context";
import { errorMessage } from "../core/log";
import { CloudInputError } from "../db/cloud";
import { HostConflictError } from "../db/hosts";
import { CapacityEnabledError, HostsNotDrainedError, InvalidSettingError, RunnerActiveError } from "../db/settings";

export const errorHandler = (core: Core) => (error: Error, c: Context) => {
  if (error instanceof AppError) return c.json(error.toJSON(), error.status);
  if (error instanceof CloudInputError) return c.json({ error: error.code, message: error.message, field: error.field, reason: error.reason }, error.status);
  if (error instanceof HostsNotDrainedError) return c.json({ error: "hosts_not_drained", message: error.message, hosts: error.hosts }, 409);
  if (error instanceof HostConflictError) {
    const status = error.code === "label_invalid" || error.code === "name_invalid" || error.code === "extra_labels_invalid" ? 400 : 409;
    return c.json({ error: error.code, message: error.message, ...(error.holder ? { host: error.holder } : {}) }, status);
  }
  if (error instanceof CapacityEnabledError) return c.json({ error: "capacity_enabled", message: error.message }, 409);
  if (error instanceof RunnerActiveError) return c.json({ error: "runner_active", message: error.message }, 409);
  if (error instanceof InvalidSettingError) return c.json({ error: error.code, message: error.message }, 422);
  core.log.error("request_failed", { path: c.req.path, error: errorMessage(error) });
  return c.json({ error: "internal_error", message: "The request could not be completed." }, 500);
};
