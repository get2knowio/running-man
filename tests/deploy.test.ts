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
  for (const line of workflow.split("\n").filter((line) => /^\s*(?:run: )?cargo (?!fmt)/.test(line))) expect(line).toContain("--locked");
  // The existing job is as it was.
  for (const step of ["bun tsc --noEmit", "bun test", "bun scripts/scan-evidence.ts specs/*/evidence", "bun run build:worker"]) expect(job("test")).toContain(step);
});

/** specs/007-worker-menu-bar-app quickstart B: the gate's tester gets a build without installing Rust. */
test("the evaluation build is made in release mode on Apple Silicon and uploaded as archives named UNSIGNED", async () => {
  const workflow = await Bun.file(new URL("../.github/workflows/test.yml", import.meta.url)).text();
  const start = workflow.indexOf("\n  evaluation:\n");
  expect(start).toBeGreaterThan(-1);
  const job = workflow.slice(start, start + 1 + workflow.slice(start + 1).search(/\n  [a-z]+:\n/));

  expect(job).toContain("runs-on: macos-latest");
  expect(job).toContain('test "$(uname -m)" = arm64');
  for (const step of [
    "cargo build --locked --release -p rm-cli",
    "cargo fmt --check",
    "cargo clippy --locked --all-targets -- -D warnings",
    "cargo test --locked",
    "cargo build --locked --release",
    "./bundle.sh --out dist",
    "./bundle.sh --runtime --out dist-runtime",
    "./make-dmg.sh --out dist",
    "uses: actions/upload-artifact@v4",
    "if-no-files-found: error",
  ]) {
    expect(job).toContain(step);
  }
  // Both build directories are cached, under a key of both lock files.
  expect(job).toContain("app/spikes/evaluation/target");
  expect(job).toContain("hashFiles('app/Cargo.lock', 'app/spikes/evaluation/Cargo.lock', 'app/rust-toolchain.toml')");
  // What is uploaded says what it is, and is never the bare bundle (an artefact loses executable bits).
  expect(job).toContain("name: running-man-evaluation-UNSIGNED-macos-arm64");
  const uploaded = job.slice(job.indexOf("uses: actions/upload-artifact@v4"));
  expect(uploaded.split("\n").filter((line) => line.includes("app/spikes/evaluation/dist/")).map((line) => line.trim())).toEqual([
    "app/spikes/evaluation/dist/*.dmg",
    "app/spikes/evaluation/dist/*.zip",
    "app/spikes/evaluation/dist/SHA256SUMS",
  ]);
  for (const archive of job.match(/dist\/[\w-]+\.(?:zip|dmg)/g) ?? []) expect(archive).toContain("UNSIGNED");
  // No signing identity, no secret: this job cannot make anything but an ad-hoc signature.
  expect(job).not.toContain("secrets.");
});

test("the evaluation bundle is an accessory app marked UNSIGNED, and nothing beside it tells anyone to lower macOS's protections", async () => {
  const spike = new URL("../app/spikes/evaluation/", import.meta.url);
  const plist = await Bun.file(new URL("Info.plist", spike)).text();
  expect(plist).toMatch(/<key>LSUIElement<\/key>\s*<true\/>/);
  expect(plist).toMatch(/<key>CFBundleExecutable<\/key>\s*<string>Running Man Evaluation<\/string>/);
  // Its own identifier: never the product's, never the installed worker's label.
  expect(plist).toMatch(/<key>CFBundleIdentifier<\/key>\s*<string>io\.get2know\.running-man\.evaluation<\/string>/);
  expect(plist).toContain("UNSIGNED");

  const bundle = await Bun.file(new URL("bundle.sh", spike)).text();
  const image = await Bun.file(new URL("make-dmg.sh", spike)).text();
  // Ad hoc only, with and without the hardened runtime; the executable is named as the property list names it.
  expect(bundle).toContain('codesign --force --options runtime --sign - "$app"');
  expect(bundle).toContain('codesign --force --sign - "$app"');
  expect(bundle).toContain('"$app/Contents/MacOS/Running Man Evaluation"');
  expect(bundle).not.toMatch(/--sign (?!-)/);
  expect(image).toContain('name="Running-Man-Evaluation-UNSIGNED"');
  for (const script of [bundle, image]) expect(script).toContain("set -euo pipefail");

  // FR-066, and the list contracts/packaging.md §7 gives for the documents check.
  const forbidden = ["com.apple.quarantine", "xattr -d", "xattr -c", "spctl --master-disable", "--global-disable", "Open Anyway", "csrutil"];
  const written = [
    ...["README.md", "bundle.sh", "make-dmg.sh", "Info.plist"].map((name) => new URL(name, spike)),
    new URL("../specs/007-worker-menu-bar-app/quickstart.md", import.meta.url),
    new URL("../specs/007-worker-menu-bar-app/evidence/library-evaluation.md", import.meta.url),
  ];
  const sources = new Bun.Glob("{app,engine,native}/**/*.rs");
  for await (const path of sources.scan({ cwd: spike.pathname })) written.push(new URL(path, spike));
  expect(written.length).toBeGreaterThan(20);
  for (const file of written) {
    const text = await Bun.file(file).text();
    for (const phrase of forbidden) expect(`${file.pathname}: ${text.includes(phrase)}`).toBe(`${file.pathname}: false`);
  }
});
