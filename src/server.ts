/**
 * One Hono app with two separate halves: the operator app (behind the proxy's
 * sign-in) and the worker app (authenticated by host token only).
 */
import { Hono } from "hono";
import { serveStatic } from "hono/bun";
import { join } from "path";
import { VERSION } from "../shared/version";
import { systemClock } from "./clock";
import { loadConfig, type Env } from "./config";
import { createCore, type CoreDeps } from "./core/context";
import { createLogger } from "./core/log";
import { createReconciler } from "./core/reconciler";
import { LEFT_AT_GITHUB_ACTION, leftAtGitHubView } from "./core/scale-set-off";
import { createScaleSetService } from "./core/scale-set-session";
import { anyScaleSet } from "./db/scale-sets";
import { createScaleSetPort } from "./github/scale-sets";
import { DatabaseNewerError, databasePath, openDatabase } from "./db/schema";
import { createOctokitGitHub } from "./github/client";
import { createCredentialStore } from "./github/credentials";
import { createOperatorAuth } from "./middleware/auth";
import { createApiRouter } from "./routes/api";
import { createAuthRouter } from "./routes/auth";
import { createGitHubAppRouter } from "./routes/github-app";
import { createWorkerRouter } from "./routes/worker";
import { appendHostEvent } from "./db/host-events";
import { listActiveHosts, markAllReconcileRequired } from "./db/hosts";
import { defaultRunnerImage, getSettings, setReleasedRunnerImage } from "./db/settings";
import { readReleasedRunnerImage } from "./core/setup-command";

export interface AppDeps extends CoreDeps {
  pollHoldMs?: number;
  pingMs?: number;
  frontendDist?: string;
  /** For the unauthenticated App manifest conversion call. */
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
}

export function createApp(deps: AppDeps) {
  const core = createCore(deps);
  // What a released server starts runners from when no image is named: its own runner image, by the digest
  // the release pushed. A checkout has no such file, and names the image by its version's tag.
  setReleasedRunnerImage(core.db, readReleasedRunnerImage(core.config.releaseManifest));
  core.log.info("runner_image", { image: getSettings(core.db).runnerImage, default: getSettings(core.db).runnerImage === defaultRunnerImage(core.db) });
  // A restart is a loss of contact seen from here: nothing starts until the host has reported.
  markAllReconcileRequired(core.db);
  for (const host of listActiveHosts(core.db)) appendHostEvent(core.db, host.id, "server_started", core.clock.now());
  const auth = createOperatorAuth(core);
  const app = new Hono();

  app.get("/health", (c) => c.json({ status: "ok", version: VERSION }));

  // Worker app: no operator middleware, ever.
  app.route("/worker/v1", createWorkerRouter(core, { pollHoldMs: deps.pollHoldMs }));
  app.all("/worker/*", (c) => c.json({ error: "not_found" }, 404));

  // Operator app. /auth handles authentication itself.
  app.route("/auth", createAuthRouter(auth));
  app.use("/github-app/*", auth.middleware);
  app.route("/github-app", createGitHubAppRouter(core, deps.fetch));
  app.route("/api", createApiRouter(core, auth, { pingMs: deps.pingMs }));
  app.all("/api/*", (c) => c.json({ error: "not_found" }, 404));

  // Frontend build, with an SPA fallback for client-side routes.
  const dist = deps.frontendDist ?? join(import.meta.dir, "../frontend/dist");
  app.use("/*", serveStatic({ root: dist }));
  app.get("/*", async (c) => c.html(await Bun.file(join(dist, "index.html")).text()));

  // One session per scale set (011). Without the switch there is no port, and `start()` on this begins nothing.
  return { app, core, auth, reconciler: createReconciler(core), scaleSets: createScaleSetService(core) };
}

/** Longer than a held long poll and the SSE ping interval. */
const IDLE_TIMEOUT_SECONDS = 120;

/** The server would not start, and has said why in one line. */
export class StartRefused extends Error {}

/** `write` receives the log lines; the console's by default. */
export function start(env: Env = process.env, write?: (line: string) => void) {
  const config = loadConfig(env);
  const log = createLogger(config.logLevel, write);
  let db;
  try {
    db = openDatabase(databasePath(config.dataDir));
  } catch (error) {
    if (!(error instanceof DatabaseNewerError)) throw error;
    // One line, naming both versions and what to do. The database was not touched.
    log.error("database_newer", { reason: error.message, databaseSchema: error.databaseVersion, serverSchema: error.serverVersion, version: VERSION });
    throw new StartRefused(error.message);
  }
  const credentials = createCredentialStore({ db, appSecret: config.appSecret });
  const { app, auth, reconciler, scaleSets } = createApp({
    config,
    db,
    clock: systemClock,
    // What is timed in memory is timed by a clock that only goes forward.
    monotonic: () => performance.now(),
    credentials,
    github: createOctokitGitHub(credentials, { clock: systemClock }),
    log,
    // Asked of GitHub directly from here, with the App's own credentials. Not built at all while the switch is off,
    // unless scale sets are recorded from when it was on: then it is there to take away what they left held
    // (`scale-set-off.ts`), and for nothing else.
    scaleSetPort: config.scaleSets.enabled || anyScaleSet(db)
      ? createScaleSetPort({
          credentials,
          version: VERSION,
          clock: systemClock,
          // Method, shape of the path, status and request ids: never a header's value or a body.
          log: (entry) => log.debug("scale_set_call", { ...entry }),
        })
      : null,
  });

  reconciler.start();
  // A setting of scale sets that was ignored, and what the stricter rule of offering means: said once, at the start.
  for (const note of config.scaleSets.warnings) log.warn("scale_set_setting", { note });
  if (!config.scaleSets.enabled) {
    const left = leftAtGitHubView({ db });
    // Off leaves the scale sets themselves at GitHub: a workflow that names one waits there. Said, with what to do.
    if (left.length > 0) log.warn("scale_sets_left_at_github", { count: left.length, scaleSetIds: left.map((set) => set.id).join(" "), action: LEFT_AT_GITHUB_ACTION });
  }
  if (config.scaleSets.enabled) {
    scaleSets.start();
    log.warn("scale_sets_enabled", { note: "experimental: not validated live" });
    // A session left open blocks the next start until GitHub forgets it: it is closed on the way out.
    let leaving = false;
    for (const signal of ["SIGTERM", "SIGINT"] as const) {
      process.once(signal, () => {
        if (leaving) return;
        leaving = true;
        void scaleSets
          .shutdown()
          .catch(() => undefined)
          .finally(() => process.exit(0));
      });
    }
  }
  auth.pruneExpiredSessions();
  setInterval(() => auth.pruneExpiredSessions(), 60 * 60 * 1000);

  const server = Bun.serve({ port: config.port, fetch: app.fetch, idleTimeout: IDLE_TIMEOUT_SECONDS });
  log.info("started", { port: server.port, version: VERSION });
  return server;
}

if (import.meta.main) {
  try {
    start();
  } catch (error) {
    if (!(error instanceof StartRefused)) throw error;
    process.exit(1);
  }
}
