/**
 * `scripts/install.sh`, run for real: by `dash` and by `bash --posix`, with a private HOME and
 * temporary directory, and a file server on this machine standing in for the GitHub release.
 * The worker it downloads is a stand-in that records what it was started with; the commands the
 * script asks about the machine (`uname`, `sysctl`, `docker`) are small programs on a PATH that
 * holds nothing else but the tools the script needs.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { sentence, stepLine, type ReasonCode, type StepRecord } from "../shared/lifecycle";
import { VERSION } from "../shared/version";
import { createHarness } from "../tests/support";

const SCRIPT = join(import.meta.dir, "install.sh");
/** The system's own tools, wherever the caller's PATH would have led. */
const which = (tool: string) => Bun.which(tool, { PATH: "/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin" });
const TEXT = readFileSync(SCRIPT, "utf8");
const SHELLS = [["dash"], ["bash", "--posix"]].filter(([shell]) => which(shell!) !== null);
const TOKEN = "rmpair1.aHR0cHM6Ly9ybS5leGFtcGxlLmNvbQ.c2VjcmV0LWNvZGUtZm9yLXRoZS10ZXN0";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const ASSETS = ["running-man-worker", "running-man-worker-linux-arm64", "running-man-worker-linux-x64", "running-man-worker-linux-x64-baseline"];

/** The stand-in worker: says its version; for `setup`, writes down its arguments, its environment and its standard input. */
const worker = (version = VERSION, exit = 0) => `#!/bin/sh
if [ "$1" = "--version" ]; then echo "${version}"; exit ${exit}; fi
{ printf 'argv:'; for a in "$@"; do printf ' [%s]' "$a"; done; echo; echo "pair-in-env:\${RUNNING_MAN_PAIR-unset}"; printf 'stdin:'; if [ -t 0 ]; then echo; else cat; fi; } > "$RECORD"
echo "worker setup started"
`;

interface Scene {
  uname?: [string, string];
  sysctl?: Record<string, string>;
  cpuFlags?: string;
  systemd?: boolean;
  docker?: "answers" | "denied" | "broken" | "absent";
  tools?: string[];
  release?: Record<string, string> | null;
  env?: Record<string, string>;
  /** In place of `curl`: the body of a small program of that name. */
  curl?: string;
}

const served: string[] = [];
let release: Record<string, string> | null = {};
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const path = new URL(request.url).pathname;
    served.push(path);
    const file = release?.[path.replace(`/v${VERSION}/`, "")];
    return file === undefined ? new Response("Not Found", { status: 404 }) : new Response(file);
  },
});
afterAll(() => server.stop(true));

const TOOLS = ["sed", "head", "awk", "curl", "mktemp", "chmod", "rm", "tail", "tr", "sha256sum", "cat", "env"];
const goodRelease = (text = worker()): Record<string, string> => ({
  ...Object.fromEntries(ASSETS.map((asset) => [asset, text])),
  SHA256SUMS: ASSETS.map((asset) => `${sha(text)}  ${asset}\n`).join("") + `${sha(TEXT)}  install.sh\n`,
});

async function run(shell: string[], scene: Scene = {}, script = SCRIPT, line?: string) {
  const home = mkdtempSync(join(tmpdir(), "rm-install-"));
  const [bin, root, tmp] = [join(home, "bin"), join(home, "root"), join(home, "tmp")];
  for (const dir of [bin, tmp, join(root, "proc")]) mkdirSync(dir, { recursive: true });
  if (scene.systemd !== false) mkdirSync(join(root, "run/systemd/system"), { recursive: true });
  writeFileSync(join(root, "proc/cpuinfo"), `model name\t: Test CPU @ 2.10GHz\nflags\t\t: ${scene.cpuFlags ?? "fpu sse sse2 sse4_2 popcnt avx avx2"}\n`);
  for (const tool of scene.tools ?? TOOLS) if (!(tool === "curl" && scene.curl !== undefined)) symlinkSync(which(tool)!, join(bin, tool));
  const program = (name: string, body: string) => (writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`), chmodSync(join(bin, name), 0o755));
  const [os, arch] = scene.uname ?? ["Linux", "x86_64"];
  program("uname", `if [ "$1" = "-s" ]; then echo ${os}; else echo ${arch}; fi`);
  program("sysctl", Object.entries(scene.sysctl ?? {}).map(([key, value]) => `if [ "$2" = "${key}" ]; then echo ${value}; exit 0; fi`).join("\n") + "\nexit 1");
  if (scene.curl !== undefined) program("curl", scene.curl);
  const docker = scene.docker ?? "answers";
  if (docker === "answers") program("docker", "echo 29.1.0");
  if (docker === "denied") program("docker", 'echo "permission denied while trying to connect to the Docker daemon socket" >&2; exit 1');
  if (docker === "broken") program("docker", 'echo "Cannot connect to the Docker daemon at unix:///var/run/docker.sock" >&2; exit 1');
  release = scene.release === undefined ? goodRelease() : scene.release;
  served.length = 0;
  const record = join(home, "record");
  // The dashboard's line starts the script with `sh`: here the shell under test.
  if (line !== undefined) program("sh", `exec ${which(shell[0]!)} ${shell.slice(1).join(" ")} "$@"`);
  const child = Bun.spawn(line === undefined ? [which(shell[0]!)!, ...shell.slice(1), script] : [which(shell[0]!)!, ...shell.slice(1), "-c", line], {
    env: { PATH: bin, HOME: home, TMPDIR: tmp, RECORD: record, RUNNING_MAN_ROOT: root, RUNNING_MAN_RELEASE_BASE: `http://127.0.0.1:${server.port}`, ...scene.env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { exitCode, stdout, stderr, lines: stdout.trim().split("\n"), record: existsSync(record) ? readFileSync(record, "utf8") : null, left: readdirSync(tmp), tmp, served: [...served] };
}

const refusal = (index: number, step: string, code: ReasonCode, measured: Record<string, string>) =>
  stepLine({ procedure: "setup", step, index, of: 14, result: "refused", code, detail: sentence(code, measured), changed: [] } as StepRecord);

describe("the script itself", () => {
  test("names the version of this release once, is short, and declares the shell it is written for", () => {
    expect(TEXT.match(/^VERSION="(.*)"$/gm)).toEqual([`VERSION="${VERSION}"`]);
    expect(TEXT.startsWith("#!/bin/sh\n")).toBe(true);
    expect(TEXT.split("\n").length).toBeLessThan(250);
    // The last line starts everything; nothing runs before it.
    expect(TEXT.trimEnd().split("\n").at(-1)).toBe('main "$@"');
  });

  test("asks for no administrator rights, and never names the Running Man server or prints the token", () => {
    const code = TEXT.split("\n").filter((line) => !line.trimStart().startsWith("#")).join("\n");
    expect(code).not.toMatch(/\bsudo\b|\bsu\b|\bdoas\b/);
    expect(code).not.toMatch(/echo[^\n]*\$code|printf[^\n]*\$code/);
    // The token is used in one place: the here-document that becomes the worker's standard input.
    expect(code.match(/\$code\b/g)).toHaveLength(2);
    expect(code).toContain('exec "$worker" setup --staged "$d" --code-stdin "$@" $args <<TOKEN\n$code\nTOKEN');
    expect(code).toContain("unset RUNNING_MAN_PAIR");
  });

  test.each(SHELLS)("%s %s reads it without a syntax error", async (...shell) => {
    const child = Bun.spawn([...shell.filter(Boolean), "-n", SCRIPT], { stdout: "pipe", stderr: "pipe" });
    expect(await child.exited).toBe(0);
    expect(await new Response(child.stderr).text()).toBe("");
  });

  test("it is tested under two shells here", () => {
    expect(SHELLS.map(([shell]) => shell)).toEqual(["dash", "bash"]);
  });
});

describe.each(SHELLS)("install.sh under %s %s", (...given) => {
  const shell = given.filter(Boolean) as string[];

  test("Linux x64 with AVX2: five steps, then the worker's setup with the token on standard input and nowhere else", async () => {
    const result = await run(shell, { env: { RUNNING_MAN_PAIR: TOKEN, RUNNING_MAN_SUMS: sha(goodRelease().SHA256SUMS!) } });
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    expect(result.lines).toEqual([
      "[ 1/14] Platform: done — Linux on x64, the processor has AVX2: this machine takes running-man-worker-linux-x64",
      "[ 2/14] Engine: done — the container engine answers",
      `[ 3/14] Fetch: done — running-man-worker-linux-x64 and SHA256SUMS of v${VERSION} from http://127.0.0.1:${server.port}`,
      `[ 4/14] Checksum: done — running-man-worker-linux-x64 matches SHA256SUMS of v${VERSION}, and SHA256SUMS is the one this server was built with`,
      `[ 5/14] Runs here: done — it runs here and is ${VERSION}`,
      "worker setup started",
    ]);
    expect(result.served).toEqual([`/v${VERSION}/SHA256SUMS`, `/v${VERSION}/running-man-worker-linux-x64`]);
    const [directory] = result.left;
    expect(result.left).toHaveLength(1);
    expect(directory).toMatch(/^running-man\.[A-Za-z0-9]{6}$/);
    expect(result.record).toBe(`argv: [setup] [--staged] [${join(result.tmp, directory!)}] [--code-stdin]\npair-in-env:unset\nstdin:${TOKEN}\n`);
    expect(result.stdout).not.toContain(TOKEN);
  });

  test("with no token it starts setup with the terminal as it is, and says the release alone was checked when no checksum came with the command", async () => {
    const result = await run(shell, { env: { RUNNING_MAN_SETUP_ARGS: "--max 2 --cpus 4", RUNNING_MAN_CA_CERT: "/etc/ssl/my ca.pem" } });
    expect(result.exitCode).toBe(0);
    expect(result.lines[3]).toBe(`[ 4/14] Checksum: warning — running-man-worker-linux-x64 matches SHA256SUMS of v${VERSION}. No checksum was given with the command, so it was checked against the release only`);
    expect(result.record).toContain("[--ca-cert] [/etc/ssl/my ca.pem] [--max] [2] [--cpus] [4]\n");
    expect(result.record).not.toContain("--code-stdin");
  });

  test.each([
    ["no AVX2", { cpuFlags: "fpu sse sse2 sse4_2 popcnt" }, "running-man-worker-linux-x64-baseline", "Linux on x64, the processor has no AVX2"],
    ["ARM64", { uname: ["Linux", "aarch64"] as [string, string] }, "running-man-worker-linux-arm64", "Linux on ARM64"],
    ["a Mac", { uname: ["Darwin", "arm64"] as [string, string], sysctl: { "hw.optional.arm64": "1", "sysctl.proc_translated": "0" }, systemd: false }, "running-man-worker", "macOS on Apple Silicon"],
  ])("%s: the asset is chosen from what was measured", async (_, scene, asset, why) => {
    const result = await run(shell, scene);
    expect(result.exitCode).toBe(0);
    expect(result.lines[0]).toBe(`[ 1/14] Platform: done — ${why}: this machine takes ${asset}`);
    expect(result.served).toEqual([`/v${VERSION}/SHA256SUMS`, `/v${VERSION}/${asset}`]);
  });

  test("it checks with shasum where there is no sha256sum, and downloads with wget where there is no curl", async () => {
    const tools = TOOLS.filter((tool) => tool !== "sha256sum" && tool !== "curl").concat(["shasum", "wget"]).filter((tool) => which(tool) !== null);
    expect(tools).toContain("shasum");
    expect(tools).toContain("wget");
    const result = await run(shell, { tools, env: { RUNNING_MAN_PAIR: TOKEN } });
    expect(result.exitCode).toBe(0);
    expect(result.record).toContain(`stdin:${TOKEN}`);
    const tampered = await run(shell, { tools, release: { ...goodRelease(), "running-man-worker-linux-x64": "tampered" } });
    expect(tampered.exitCode).toBe(2);
    expect(tampered.lines.at(-1)).toContain("[checksum_mismatch]");
    const missing = await run(shell, { tools, release: {} });
    expect(missing.lines.at(-1)).toContain("[release_not_found]");
  });

  test("an engine that refuses this user is not a refusal; one that does not answer, or is not there, is", async () => {
    const denied = await run(shell, { docker: "denied" });
    expect(denied.exitCode).toBe(0);
    expect(denied.lines[1]).toBe("[ 2/14] Engine: done — the container engine is here; this user may not use it, so it is checked as the service account");
    const broken = await run(shell, { docker: "broken" });
    expect(broken.exitCode).toBe(2);
    expect(broken.lines.at(-1)).toBe(refusal(2, "engine", "engine_not_answering", { message: "Cannot connect to the Docker daemon at unix:///var/run/docker.sock" }));
    const absent = await run(shell, { docker: "absent" });
    expect(absent.exitCode).toBe(2);
    expect(absent.lines.at(-1)).toBe(refusal(2, "engine", "engine_missing", {}));
    for (const result of [broken, absent]) expect(result.served).toEqual([]);
  });

  test.each([
    ["an operating system that is neither", { uname: ["FreeBSD", "amd64"] as [string, string] }, "unsupported_os", { os: "FreeBSD" }],
    ["a processor family that is neither", { uname: ["Linux", "riscv64"] as [string, string] }, "unsupported_arch", { arch: "riscv64" }],
    ["a processor too old for the baseline worker", { cpuFlags: "fpu sse sse2 popcnt" }, "cpu_too_old", { model: "Test CPU @ 2.10GHz", flags: "sse4_2" }],
    ["no systemd", { systemd: false }, "no_service_manager", {}],
    ["an Intel Mac", { uname: ["Darwin", "x86_64"] as [string, string], sysctl: { "sysctl.proc_translated": "0" } }, "not_apple_silicon", { measured: "uname -m says x86_64" }],
    ["a translated terminal", { uname: ["Darwin", "x86_64"] as [string, string], sysctl: { "sysctl.proc_translated": "1", "hw.optional.arm64": "1" } }, "translated", { measured: "sysctl.proc_translated is 1" }],
  ])("%s is refused in the contract's words, before anything is downloaded", async (_, scene, code, measured) => {
    const result = await run(shell, scene);
    expect(result.exitCode).toBe(2);
    expect(result.lines).toEqual([refusal(1, "platform", code as ReasonCode, measured)]);
    expect(result.served).toEqual([]);
    expect(result.left).toEqual([]);
    expect(result.record).toBeNull();
  });

  const X64 = "running-man-worker-linux-x64";
  test.each([
    ["no such release", {}, {}, 3, "fetch", "release_not_found", { version: VERSION }],
    ["a release without this machine's worker", { SHA256SUMS: goodRelease().SHA256SUMS! }, {}, 3, "fetch", "asset_missing", { version: VERSION, asset: X64 }],
    ["a checksum file that is not the one the server stated", goodRelease(), { RUNNING_MAN_SUMS: "0".repeat(64) }, 4, "verify", "server_checksum_mismatch", { asset: "SHA256SUMS", version: VERSION }],
    ["a worker that does not match the checksum file", { ...goodRelease(), [X64]: "tampered" }, {}, 4, "verify", "checksum_mismatch", { asset: X64, version: VERSION }],
    ["a checksum file that does not list the worker", { ...goodRelease(), SHA256SUMS: `${sha(worker())}  another-file\n` }, {}, 4, "verify", "checksum_missing", { asset: X64, version: VERSION }],
    ["a worker of another version", goodRelease(worker("9.9.9")), {}, 5, "runnable", "wrong_version", { actual: "9.9.9", expected: VERSION }],
    ["a worker that does not run", goodRelease(worker("Illegal instruction", 132)), {}, 5, "runnable", "not_runnable", { message: "Illegal instruction" }],
  ])("%s is refused, the download is deleted and the worker's setup never starts", async (_, files, env, index, step, code, measured) => {
    const result = await run(shell, { release: files as Record<string, string>, env: { RUNNING_MAN_PAIR: TOKEN, ...env } });
    expect(result.exitCode).toBe(2);
    expect(result.lines.at(-1)).toBe(refusal(index, step, code as ReasonCode, measured));
    expect(result.left).toEqual([]);
    expect(result.record).toBeNull();
    expect(result.stdout + result.stderr).not.toContain(TOKEN);
  });

  test("a release address that is neither https nor this machine is refused; one that cannot be reached is said to be unreachable", async () => {
    const plain = await run(shell, { env: { RUNNING_MAN_RELEASE_BASE: "http://example.com/releases" } });
    expect(plain.exitCode).toBe(2);
    expect(plain.lines.at(-1)).toContain("[download_failed]");
    expect(plain.served).toEqual([]);
    const closed = await run(shell, { env: { RUNNING_MAN_RELEASE_BASE: "http://127.0.0.1:1" } });
    expect(closed.exitCode).toBe(2);
    expect(closed.lines.at(-1)).toBe(refusal(3, "fetch", "no_route_to_release", {}));
    expect(closed.left).toEqual([]);
  });

  test("interrupted or ended while it downloads, it leaves no temporary directory behind", async () => {
    for (const [signal, status] of [["INT", 130], ["TERM", 143], ["HUP", 129]] as const) {
      // The download is what the shell waits for when the signal arrives: here the program that stands for it sends it.
      // The shell that runs the script is the one this test started: the program's parent, or (where the shell forks to capture output) its parent's parent.
      const sends = `p=$PPID; pp=$(${which("ps")} -o ppid= -p "$p" | ${which("tr")} -d ' '); if [ "$pp" = "${process.pid}" ]; then kill -${signal} "$p"; else kill -${signal} "$pp"; fi`;
      const result = await run(shell, { curl: sends });
      expect(result.exitCode).toBe(status);
      expect(result.left).toEqual([]);
      expect(result.record).toBeNull();
    }
  });

  test("a release at an https address is fetched over https only, redirects included; the connection is given half a minute", async () => {
    const said = 'printf "%s\\n" "$*" >> "$HOME/curl-said"; printf 000; exit 7';
    const https = await run(shell, { curl: said, env: { RUNNING_MAN_RELEASE_BASE: "https://releases.example/download" } });
    expect(https.lines.at(-1)).toBe(refusal(3, "fetch", "no_route_to_release", {}));
    const asked = readFileSync(join(https.tmp, "../curl-said"), "utf8").trim().split("\n");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toStartWith("-sSL --proto =https --proto-redir =https --connect-timeout 30 -o ");
    expect(asked[0]).toEndWith(` -w %{http_code} https://releases.example/download/v${VERSION}/SHA256SUMS`);
    // On this machine itself, plain http is what a test serves.
    const local = await run(shell, { curl: said });
    expect(readFileSync(join(local.tmp, "../curl-said"), "utf8")).toStartWith("-sSL --proto =http,https --proto-redir =http,https --connect-timeout 30 -o ");
  });

  test("--json: each step is one record of the contract", async () => {
    const result = await run(shell, { env: { RUNNING_MAN_SETUP_ARGS: "--json" }, docker: "broken" });
    const records = result.lines.map((line) => JSON.parse(line) as StepRecord);
    expect(records.map((record) => [record.procedure, record.step, record.index, record.of, record.result, record.code])).toEqual([
      ["setup", "platform", 1, 14, "done", undefined],
      ["setup", "engine", 2, 14, "refused", "engine_not_answering"],
    ]);
    expect(records[1]!.detail).toBe(sentence("engine_not_answering", { message: "Cannot connect to the Docker daemon at unix:///var/run/docker.sock" }));
    expect(records.map(stepLine)).toEqual((await run(shell, { docker: "broken" })).lines);
  });

  test("cut off anywhere before its last line, it does nothing at all", async () => {
    const lines = TEXT.trimEnd().split("\n");
    const home = mkdtempSync(join(tmpdir(), "rm-cut-"));
    for (const at of [1, 20, 60, 100, 140, lines.length - 20, lines.length - 1]) {
      const cut = join(home, `cut-${at}.sh`);
      writeFileSync(cut, lines.slice(0, at).join("\n") + "\n");
      const result = await run(shell, { env: { RUNNING_MAN_PAIR: TOKEN } }, cut);
      // A file cut inside a function is a syntax error to the shell, which then runs nothing either.
      expect(result.stdout).toBe("");
      expect(result.served).toEqual([]);
      expect(result.left).toEqual([]);
      expect(result.record).toBeNull();
    }
  });

  describe("the line the dashboard shows", () => {
    const offer = async (files: Record<string, string>) => {
      const manifest = join(mkdtempSync(join(tmpdir(), "rm-manifest-")), "SHA256SUMS");
      writeFileSync(manifest, files.SHA256SUMS!);
      const h = createHarness({ env: { RELEASE_MANIFEST: manifest } });
      const made = await h.json(h.operator("POST", "/api/pairing", {}));
      // The line names the project's release; here the same path on this machine's file server.
      const local = (text: string) => text.replace("https://github.com/get2knowio/running-man/releases/download", `http://127.0.0.1:${server.port}`);
      return { token: made.token as string, setup: made.setup, line: local(made.setup.oneLine.linux), ask: local(made.setup.askOnMachine.linux) };
    };

    test("fetches the script, checks it against the checksum the server states, and only then runs it — to a paired worker's standard input", async () => {
      const files: Record<string, string> = { ...goodRelease(), "install.sh": TEXT };
      const { token, setup, line } = await offer(files);
      expect(setup).toMatchObject({ available: true, version: VERSION, scriptSha256: sha(TEXT), sumsSha256: sha(files.SHA256SUMS!) });
      expect(setup.scriptUrl).toBe(`https://github.com/get2knowio/running-man/releases/download/v${VERSION}/install.sh`);
      // The line holds no address of the Running Man server: nothing executable comes from it.
      expect(line).not.toContain("rm.example.com");
      const result = await run(shell, { release: files }, SCRIPT, line);
      expect(result.stderr).toBe("");
      expect(result.exitCode).toBe(0);
      expect(result.served).toEqual([`/v${VERSION}/install.sh`, `/v${VERSION}/SHA256SUMS`, `/v${VERSION}/running-man-worker-linux-x64`]);
      expect(result.lines[3]).toContain("SHA256SUMS is the one this server was built with");
      expect(result.record).toContain(`pair-in-env:unset\nstdin:${token}\n`);
      expect(result.record).toContain("[--code-stdin]");
      expect(result.record).not.toContain(`[${token}]`);
      expect(result.stdout).not.toContain(token);
    });

    test("a script that is not the one the server's checksum names is never run", async () => {
      const files: Record<string, string> = { ...goodRelease(), "install.sh": TEXT };
      const { line } = await offer(files);
      const result = await run(shell, { release: { ...files, "install.sh": `${TEXT}\necho tampered\n` } }, SCRIPT, line);
      expect(result.exitCode).not.toBe(0);
      expect(result.served).toEqual([`/v${VERSION}/install.sh`]);
      expect(result.stdout).toBe("");
      expect(result.record).toBeNull();
    });

    test("a release whose checksum file is not the one the server was built with is refused by the script", async () => {
      const files: Record<string, string> = { ...goodRelease(), "install.sh": TEXT };
      const { line } = await offer(files);
      const other = goodRelease(worker() + "# rebuilt\n");
      const result = await run(shell, { release: { ...other, "install.sh": TEXT } }, SCRIPT, line);
      expect(result.exitCode).toBe(2);
      expect(result.lines.at(-1)).toContain("[server_checksum_mismatch]");
      expect(result.record).toBeNull();
    });

    test("the form without the token leaves the asking to the worker", async () => {
      const files: Record<string, string> = { ...goodRelease(), "install.sh": TEXT };
      const { token, ask } = await offer(files);
      expect(ask).not.toContain(token);
      expect(ask).not.toContain("RUNNING_MAN_PAIR");
      const result = await run(shell, { release: files }, SCRIPT, ask);
      expect(result.exitCode).toBe(0);
      expect(result.record).not.toContain("--code-stdin");
    });
  });
});
