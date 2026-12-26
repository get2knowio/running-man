import { expect, test } from "bun:test";

/** Caddy logs the request it sent upstream, headers included, when a response is cut short. */
test("the reference proxy keeps every secret header it sets out of its log", async () => {
  const caddyfile = await Bun.file(new URL("../deploy/Caddyfile", import.meta.url)).text();
  const secretHeaders = [...caddyfile.matchAll(/header_up\s+([\w-]+)\s+\{\$\w*SECRET\w*\}/g)].map((match) => match[1]!);
  expect(secretHeaders).toEqual(["X-Forward-Auth-Secret"]);
  for (const header of secretHeaders) expect(caddyfile).toContain(`request>headers>${header} delete`);
  // The operator's password stops at the proxy.
  expect(caddyfile).toContain("header_up -Authorization");
});

/** specs/007-worker-menu-bar-app/contracts/packaging.md §5: what every change is held to. */
test("the engine is formatted, linted, tested and run end to end on both Linux architectures, and built on macOS and Windows", async () => {
  const workflow = await Bun.file(new URL("../.github/workflows/test.yml", import.meta.url)).text();
  const job = (name: string) => {
    const start = workflow.indexOf(`\n  ${name}:\n`);
    expect(start).toBeGreaterThan(-1);
    const next = workflow.slice(start + 1).search(/\n  [a-z]+:\n/);
    return workflow.slice(start, next === -1 ? undefined : start + 1 + next);
  };

  const engine = job("engine");
  // arm64, where a job runs to completion, and x64, where the engine must be refused.
  expect(engine).toContain("runner: [ubuntu-latest, ubuntu-24.04-arm]");
  for (const step of [
    "cargo fmt --check",
    "cargo clippy --locked --all-targets -- -D warnings",
    "cargo test --locked",
    "cargo build --locked -p rm-cli",
    "bun test ./tests/e2e-engine/engine.e2e.ts",
  ]) {
    expect(engine).toContain(step);
  }
  expect(engine).toContain("RM_ENGINE_BIN: app/target/debug/running-man-worker");

  expect(job("macos")).toContain("runs-on: macos-latest");
  expect(job("macos")).toContain("cargo test --locked");
  expect(job("windows")).toContain("runs-on: windows-latest");
  expect(job("windows")).toContain("cargo build --locked --workspace");
  // Every cargo call honours the committed lock file; formatting needs none.
  for (const line of workflow.split("\n").filter((line) => /run: cargo (?!fmt)/.test(line))) expect(line).toContain("--locked");
  // The existing job is as it was.
  for (const step of ["bun tsc --noEmit", "bun test", "bun scripts/scan-evidence.ts specs/*/evidence", "bun run build:worker"]) expect(job("test")).toContain(step);
});
