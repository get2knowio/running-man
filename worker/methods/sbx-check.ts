/**
 * What is read of a Docker Sandboxes installation before any sandbox is made (contracts/sbx-method.md §3):
 * that the tool is the one recorded, answers this account, and is set so that a job cannot be lent anything of
 * the owner's. Every line is read from the tool; none is changed by the worker. Whatever cannot be read holds
 * the offering — an answer that could not be understood is never taken for the safe one.
 */
import { constants } from "fs";
import { access, lstat } from "fs/promises";
import type { OfferingHold } from "../../shared/separation";
import { MIN_SBX_VERSION, type SbxConfig } from "../engine-config";
import { said, type Sbx } from "./sbx-env";

export interface CheckLine {
  what: string;
  ok: boolean;
  observed: string;
}

export interface StaticCheck {
  /** The first thing that holds the offering; null when nothing read here does. */
  hold: OfferingHold | null;
  /** `sbx <version>`, once the tool has said it. */
  tool: string | null;
  egress: "limited" | "not_limited" | "not_measured";
  lines: CheckLine[];
}

const newer = (a: string, b: string): number => {
  const [x, y] = [a.split(".").map(Number), b.split(".").map(Number)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
};

const json = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};
/** A list, whether the tool prints one bare or under a key. */
const listOf = (value: unknown, ...keys: string[]): unknown[] | null => {
  if (Array.isArray(value)) return value;
  if (value === null) return [];
  if (typeof value !== "object" || value === undefined) return null;
  for (const key of keys) if (Array.isArray((value as Record<string, unknown>)[key])) return (value as Record<string, unknown[]>)[key]!;
  return null;
};
const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** The sandboxes the tool lists, by name and whether each is running. Null: it could not be read. */
export function parseSandboxes(stdout: string): Array<{ name: string; running: boolean }> | null {
  const list = listOf(json(stdout.trim() || "[]"), "sandboxes", "items");
  if (list === null) return null;
  const out: Array<{ name: string; running: boolean }> = [];
  for (const entry of list) {
    if (typeof entry !== "object" || entry === null) return null;
    const record = entry as Record<string, unknown>;
    const name = text(record.name) || text(record.Name);
    if (!name) return null;
    const state = (text(record.status) || text(record.state) || text(record.Status) || text(record.State)).toLowerCase();
    out.push({ name, running: state === "running" || state === "up" || state === "active" });
  }
  return out;
}

/**
 * `light`: only what can turn unsafe between a check and a launch — the tool itself, the two SSH-agent settings
 * and the stored credentials. Otherwise everything of §3.
 */
export async function staticCheck(sbx: Sbx, config: SbxConfig, scope: "full" | "light"): Promise<StaticCheck> {
  const lines: CheckLine[] = [];
  let hold: OfferingHold | null = null;
  let tool: string | null = null;
  let egress: StaticCheck["egress"] = "not_measured";
  const note = (what: string, problem: OfferingHold | null, observed: string) => {
    lines.push({ what, ok: problem === null, observed });
    hold ??= problem;
    return problem === null;
  };
  const done = (): StaticCheck => ({ hold, tool, egress, lines });

  // The program: the file that was recorded, a regular file only its owner can change.
  const file = await lstat(sbx.path).catch(() => null);
  const runnable = file ? await access(sbx.path, constants.X_OK).then(() => true, () => false) : false;
  const fileProblem = !file
    ? "nothing is there"
    : file.isSymbolicLink() || !file.isFile()
      ? "it is not a regular file"
      : (file.mode & 0o022) !== 0
        ? "others can write it"
        : file.uid !== 0 && file.uid !== (process.getuid?.() ?? file.uid)
          ? "it belongs to another account"
          : !runnable
            ? "it cannot be run"
            : null;
  if (!note("the `sbx` program", fileProblem ? { code: "engine_tool_missing", detail: `${sbx.path}: ${fileProblem}` } : null, sbx.path)) return done();

  const version = await sbx.run(["version"]);
  const found = /(\d+\.\d+\.\d+)/.exec(version.stdout)?.[1] ?? null;
  if (version.exitCode !== 0 || found === null) {
    note("its version", { code: "engine_tool_missing", detail: `\`${sbx.path} version\` did not answer: ${said(version)}` }, said(version));
    return done();
  }
  tool = `sbx ${found}`;
  if (!note("its version", newer(found, MIN_SBX_VERSION) < 0 ? { code: "engine_tool_too_old", detail: `${found}; at least ${MIN_SBX_VERSION} is needed` } : null, found)) return done();

  if (scope === "full") {
    let daemon = await sbx.run(["daemon", "status"]);
    if (daemon.exitCode !== 0) {
      // Started once where it is stopped; never restarted, never configured.
      await sbx.run(["daemon", "start"]);
      daemon = await sbx.run(["daemon", "status"]);
    }
    if (!note("its daemon answers this account", daemon.exitCode === 0 ? null : { code: "engine_tool_not_usable", detail: said(daemon) }, daemon.exitCode === 0 ? "running" : said(daemon))) return done();

    const diagnose = await sbx.run(["diagnose", "--format", "json"]);
    const checks = listOf(json(diagnose.stdout), "checks", "results");
    const virtual = checks?.find((entry) => typeof entry === "object" && entry !== null && /virtuali[sz]ation/i.test(text((entry as Record<string, unknown>).id)));
    const verdict = virtual ? Object.values(virtual as Record<string, unknown>).filter((value) => typeof value === "string").join(" ").toLowerCase() : "";
    const supported = /\bsupported\b|\bok\b|\bpass(ed)?\b/.test(verdict) && !/unsupported|not supported|fail|unavailable/.test(verdict);
    if (checks === null || !virtual) {
      if (!note("hardware virtualisation", { code: "engine_tool_not_usable", detail: `\`sbx diagnose\` could not be read: ${said(diagnose)}` }, "not read")) return done();
    } else if (!note("hardware virtualisation", supported ? null : { code: "virtualisation_unavailable", detail: verdict.slice(0, 200) }, supported ? "supported" : verdict.slice(0, 80))) return done();

    const listed = await sbx.run(["ls", "--json"]);
    if (listed.exitCode !== 0 || parseSandboxes(listed.stdout) === null) {
      const signIn = /log ?in|sign ?in|unauthori[sz]ed|not authenticated|401/i.test(`${listed.stderr} ${listed.stdout}`);
      note("signed in", { code: signIn ? "engine_sign_in_needed" : "engine_tool_not_usable", detail: said(listed) }, said(listed));
      return done();
    }
    note("signed in", null, "sandboxes can be listed");

    const policy = await sbx.run(["policy", "ls", "--format", "json"]);
    const rules = policy.exitCode === 0 ? listOf(json(policy.stdout.trim() || "[]"), "rules", "policies") : null;
    if (rules === null || rules.length === 0) {
      if (!note("a network policy is set", { code: "engine_policy_not_set", detail: rules === null ? said(policy) : "no rule is set" }, "none")) return done();
    } else {
      const names = rules.map((rule) => (typeof rule === "object" && rule !== null ? text((rule as Record<string, unknown>).name) || text((rule as Record<string, unknown>).id) : ""));
      egress = names.includes("default-deny-all") ? "limited" : "not_limited";
      note("a network policy is set", null, egress === "limited" ? "deny by default" : "set, and not deny by default: nothing limits what a sandbox connects to");
    }
  }

  // The owner's SSH agent. On by default; a setting of the whole installation, which the worker never changes.
  const forwarding = await sbx.run(["settings", "get", "ssh.agentForwardingEnabled"]);
  const value = forwarding.stdout.trim().toLowerCase();
  note(
    "SSH agent forwarding is off",
    forwarding.exitCode === 0 && value === "false" ? null : { code: "host_agent_forwarded", detail: forwarding.exitCode === 0 ? `ssh.agentForwardingEnabled = ${value.slice(0, 40) || "(nothing)"}` : `the setting could not be read: ${said(forwarding)}` },
    forwarding.exitCode === 0 ? value.slice(0, 40) || "(nothing)" : "not read"
  );
  const socket = await sbx.run(["settings", "get", "ssh.agentSocketPath"]);
  const path = socket.stdout.trim();
  const unset = socket.exitCode === 0 && (path === "" || path === '""' || path === "null");
  note(
    "no SSH agent socket is set to be forwarded",
    unset ? null : { code: "host_agent_forwarded", detail: socket.exitCode === 0 ? "ssh.agentSocketPath is set" : `the setting could not be read: ${said(socket)}` },
    unset ? "unset" : socket.exitCode === 0 ? "set" : "not read"
  );

  // Credentials stored for all sandboxes: the tool's proxy would add them to a job's requests. Names only.
  const secrets = await sbx.run(["secret", "ls", "--global", "--json"]);
  const stored = secrets.exitCode === 0 ? listOf(json(secrets.stdout.trim() || "[]"), "secrets", "items") : null;
  note(
    "no credential is stored for all sandboxes",
    stored !== null && stored.length === 0 ? null : { code: "host_credential_injectable", detail: stored === null ? `the list could not be read: ${said(secrets)}` : `${stored.length} stored for all sandboxes` },
    stored === null ? "not read" : `${stored.length} stored`
  );

  if (scope === "full") {
    if (config.template !== null) {
      const templates = await sbx.run(["template", "ls", "--format", "json"]);
      const list = templates.exitCode === 0 ? listOf(json(templates.stdout.trim() || "[]"), "templates", "items") : null;
      const there = (list ?? []).some((entry) => typeof entry === "object" && entry !== null && [text((entry as Record<string, unknown>).name), text((entry as Record<string, unknown>).tag), text((entry as Record<string, unknown>).reference)].includes(config.template!));
      note("the runner's template is there", there ? null : { code: "template_missing", detail: `no template named ${config.template}` }, there ? config.template : "missing");
    } else {
      note("the runner to download is named", config.runner ? null : { code: "template_missing", detail: "no runner version and SHA-256 are recorded" }, config.runner ? `${config.runner.version}, verified by SHA-256` : "missing");
    }
  }
  return done();
}
