/**
 * Decision vectors and constants shared by the server (TypeScript) and the
 * engine (Rust): specs/007-worker-menu-bar-app/contracts/protocol-fixtures.md §2, §3.
 *
 * The inputs are written here by hand. The expected values are computed by
 * calling the TypeScript functions, never typed. The Rust tests read the files.
 *
 *   bun scripts/protocol-vectors.ts          writes protocol/vectors/*.json and protocol/constants.json
 *   bun scripts/protocol-vectors.ts --check  fails when a committed file differs from what the functions give now
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { DEFAULT_SLOTS, isSlotCount, MAX_SLOTS, MIN_SLOTS } from "../shared/capacity";
import {
  classifyConnect,
  CONNECT_TIMED_OUT_EXIT,
  ISOLATION_NOT_MEASURED,
  ISOLATION_SENTENCES,
  isolationNotice,
  judgeIsolation,
  parseIsolation,
} from "../shared/isolation";
import { DEFAULT_RUNNER_IMAGE, isValidImageRef, RUNNER_ID_PATTERN, RUNNER_NAME_PATTERN } from "../shared/labels";
import {
  decodePairingToken,
  encodePairingToken,
  isLoopbackUrl,
  isSecureServerUrl,
  MAX_INVENTORY,
  MAX_JOURNAL,
  MAX_RECONCILE_BODY_BYTES,
  MAX_RECONCILE_ITEMS,
  MAX_RECONCILE_JOURNAL_BYTES,
  MAX_WORKER_BODY_BYTES,
  PAIRING_TOKEN_PREFIX,
  RECONCILE_CAUSES,
  WORKER_VERSION_HEADER,
} from "../shared/protocol";
import { RECONNECT_FIRST_MS, RECONNECT_JITTER, RECONNECT_MAX_MS, reconnectDelay, SLEEP_THRESHOLD_MS, WAKE_EVERY_MS } from "../shared/recovery";
import { holdsSecret, HOST_TOKEN_PREFIX, scrubText } from "../shared/scrub";
import { nativeFacts } from "../shared/verification.fixtures";
import {
  CHECK_TITLES,
  ELF_MACHINE_AARCH64,
  evaluate,
  evaluateEngine,
  evaluateHost,
  parseFacts,
  RUNNER_BINARY_PATH,
  type Facts,
} from "../shared/verification";
import {
  HOST_LABEL_KEY,
  JIT_CONFIG_ENV,
  JOB_PROCESS,
  jobProcess,
  parseContainerList,
  parseNetworkList,
  parseProbeList,
  PLATFORM,
  PROBE_CONNECT_SECONDS,
  PROBE_LABEL_KEY,
  PROBE_PORT,
  RUNNER_ENTRY_SCRIPT,
  RUNNER_LABEL_KEY,
} from "../worker/docker";
import { PROBE_STALE_MS } from "../worker/isolation";
import { KEYCHAIN_SERVICE } from "../worker/keychain";
import { ENGINE_EVERY_MS, IMAGE_EVERY_MS } from "../worker/loop";
import { MAX_LOG_BYTES, SERVICE_ENV, SERVICE_LABEL } from "../worker/service";

export const ROOT = join(import.meta.dir, "..");
export const PROTOCOL = join(ROOT, "protocol");

export interface VectorCase {
  name: string;
  input: unknown;
  expected: unknown;
}
export interface VectorFile {
  function: string;
  source: string;
  cases: VectorCase[];
}

/** One group of cases: the expected value of each is whatever the function gives. */
function group<I>(fn: string, source: string, inputs: Array<[string, I]>, call: (input: I) => unknown): VectorFile {
  return {
    function: fn,
    source,
    // Through JSON, so that what is written is what a reader of the file gets (undefined keys vanish).
    cases: inputs.map(([name, input]) => ({ name, input, expected: JSON.parse(JSON.stringify(call(input) ?? null)) })),
  };
}

const outcome = <T>(call: () => T): { ok: T } | { error: string } => {
  try {
    return { ok: call() };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
};

// ── verification ────────────────────────────────────────────────────────────

const facts = (change: (facts: Facts) => void = () => {}): Facts => {
  const made = nativeFacts();
  change(made);
  return made;
};

const FACT_CASES: Array<[string, Facts]> = [
  ["native Apple Silicon, arm64 engine and image", facts()],
  ["an Intel Mac", facts((f) => Object.assign(f.host, { hwOptionalArm64: null, unameM: "x86_64", procTranslated: null, processArch: "x64" }))],
  ["an Intel Mac that answers 0", facts((f) => Object.assign(f.host, { hwOptionalArm64: "0", unameM: "x86_64" }))],
  ["the worker under Rosetta", facts((f) => Object.assign(f.host, { unameM: "x86_64", procTranslated: "1", processArch: "x64" }))],
  ["an x64 worker process on Apple Silicon", facts((f) => Object.assign(f.host, { processArch: "x64" }))],
  ["uname missing on Apple Silicon", facts((f) => Object.assign(f.host, { unameM: null }))],
  ["nothing known about the host", facts((f) => Object.assign(f.host, { hwOptionalArm64: null, unameM: null, procTranslated: null, processArch: null, chip: null }))],
  ["uname says arm64 and the sysctl is absent", facts((f) => Object.assign(f.host, { hwOptionalArm64: null }))],
  ["proc_translated not reported", facts((f) => Object.assign(f.host, { procTranslated: null }))],
  ["a remote engine by context", facts((f) => Object.assign(f.engine, { endpoint: "tcp://10.0.0.5:2376" }))],
  ["a remote engine by DOCKER_HOST", facts((f) => Object.assign(f.engine, { dockerHostEnv: "ssh://build@elsewhere" }))],
  ["a local DOCKER_HOST", facts((f) => Object.assign(f.engine, { dockerHostEnv: "unix:///var/run/docker.sock" }))],
  ["no endpoint reported", facts((f) => Object.assign(f.engine, { endpoint: null, contextName: null }))],
  ["an amd64 engine", facts((f) => Object.assign(f.engine, { architecture: "x86_64" }))],
  ["an engine that reports arm64", facts((f) => Object.assign(f.engine, { architecture: "arm64" }))],
  ["a Windows engine", facts((f) => Object.assign(f.engine, { osType: "windows" }))],
  ["an engine that reports no platform", facts((f) => Object.assign(f.engine, { osType: null, architecture: null }))],
  ["no arm64 image to pull", facts((f) => Object.assign(f.image, { present: false, id: null, os: null, architecture: null, pullError: "no matching manifest for linux/arm64" }))],
  ["an amd64 image", facts((f) => Object.assign(f.image, { architecture: "amd64" }))],
  ["an image that was not inspected", facts((f) => Object.assign(f.image, { present: null, id: null, os: null, architecture: null }))],
  ["an image absent with no pull error", facts((f) => Object.assign(f.image, { present: false, id: null }))],
  ["an image with no id", facts((f) => Object.assign(f.image, { id: null }))],
  ["an amd64 runner program", facts((f) => Object.assign(f.runnerBinary, { elfMachine: "3e 00" }))],
  ["a runner program that was not read", facts((f) => Object.assign(f.runnerBinary, { elfMachine: null, path: null }))],
  ["a container that reports x86_64", facts((f) => Object.assign(f.runnerBinary, { containerUnameM: "x86_64" }))],
  ["a container that reports nothing", facts((f) => Object.assign(f.runnerBinary, { containerUnameM: null }))],
  ["a command that failed turns a pass into incomplete", facts((f) => f.errors.push({ check: "engine_architecture", message: "docker info: Cannot connect to the Docker daemon" }))],
  ["a failed host command", facts((f) => f.errors.push({ check: "host", message: "uname -m: exit code 1" }))],
  [
    "dependent checks are skipped after a failure",
    facts((f) => {
      Object.assign(f.engine, { architecture: "x86_64" });
      Object.assign(f.image, { present: null, id: null, os: null, architecture: null });
      Object.assign(f.runnerBinary, { path: null, containerUnameM: null, elfMachine: null });
    }),
  ],
  [
    "an image error after an engine failure is still reported",
    facts((f) => {
      Object.assign(f.engine, { architecture: "x86_64" });
      Object.assign(f.image, { present: null, id: null, os: null, architecture: null });
      f.errors.push({ check: "image", message: "docker image inspect: boom" });
    }),
  ],
  ["non-ASCII in what was observed", facts((f) => Object.assign(f.host, { chip: "Apple M2 — Größe ✓" }))],
];

const PARSE_FACTS_CASES: Array<[string, unknown]> = [
  ["a complete object", nativeFacts()],
  ["nothing", null],
  ["a string", "facts"],
  ["an array", [1, 2]],
  ["an empty object", {}],
  ["wrong types everywhere", { host: { hwOptionalArm64: 1, unameM: true, chip: "" }, engine: [], image: { present: "yes", repoDigests: "x", id: 5 }, runnerBinary: null, errors: "none" }],
  ["an oversized field", { host: { chip: "c".repeat(600) } }],
  ["too many digests and odd ones", { image: { repoDigests: [...Array.from({ length: 12 }, (_, i) => `d${i}`), 7, ""] } }],
  ["odd digests among the first ten", { image: { repoDigests: ["a", 7, "", "b"] } }],
  ["errors with unknown checks and missing messages", { errors: [{ check: "nonsense", message: "m" }, { check: "image" }, 5, { check: "emulation", message: "e".repeat(700) }] }],
  ["more than twenty errors", { errors: Array.from({ length: 25 }, (_, i) => ({ check: "host", message: `e${i}` })) }],
  ["unknown keys are dropped", { host: { unameM: "arm64", extra: 1 }, extra: true }],
];

const ENGINE_CASES: Array<[string, { engine: Facts["engine"]; errors: Facts["errors"] }]> = [
  ["a local arm64 engine", { engine: nativeFacts().engine, errors: [] }],
  ["an engine that does not answer", { engine: { ...nativeFacts().engine, osType: null, architecture: null, serverVersion: null }, errors: [{ check: "engine_architecture", message: "docker info: Cannot connect" }] }],
  ["a remote engine", { engine: { ...nativeFacts().engine, endpoint: "tcp://1.2.3.4:2375" }, errors: [] }],
  ["an amd64 engine", { engine: { ...nativeFacts().engine, architecture: "x86_64" }, errors: [] }],
  ["an unrelated error is ignored", { engine: nativeFacts().engine, errors: [{ check: "host", message: "x" }] }],
];

const HOST_CASES: Array<[string, { host: Facts["host"]; errors: Facts["errors"] }]> = [
  ["a native Mac", { host: nativeFacts().host, errors: [] }],
  ["under Rosetta", { host: { ...nativeFacts().host, unameM: "x86_64", procTranslated: "1", processArch: "x64" }, errors: [] }],
  ["an Intel Mac", { host: { hwOptionalArm64: null, unameM: "x86_64", procTranslated: null, processArch: "x64", chip: "Intel" }, errors: [] }],
  ["a failed command", { host: nativeFacts().host, errors: [{ check: "worker", message: "sysctl: exit code 1" }] }],
];

// ── isolation ───────────────────────────────────────────────────────────────

const REFUSED = "172.30.0.2: connect: Connection refused\nline 1: /dev/tcp/172.30.0.2/9: Connection refused\nexit=1\n";
const NO_ROUTE = "bash: connect: No route to host\nexit=1\n";
const CONNECT_CASES: Array<[string, string]> = [
  ["connected", "exit=0\n"],
  ["refused", REFUSED],
  ["refused, in capitals", "CONNECTION REFUSED\nexit=1\n"],
  ["no route", NO_ROUTE],
  ["network unreachable", "connect: Network is unreachable\nexit=1"],
  ["timed out", "exit=124\n"],
  ["timed out, with a leading zero", "exit=0124\n"],
  ["another exit", "bash: something else\nexit=2\n"],
  ["another exit with nothing said", "exit=7"],
  ["did not run", "docker: Error response from daemon: boom\n"],
  ["empty", ""],
  ["exit not on its own line", "status exit=0 ok\n"],
  ["exit with trailing spaces", "exit=0   \n"],
  ["two exit lines", "exit=1\nexit=0\n"],
  ["a long last line", `${"x".repeat(300)}\nexit=3\n`],
  ["windows line ends", "Connection refused\r\nexit=1\r\n"],
];

const ISOLATION_CASES: Array<[string, { same: string; other: string }]> = [
  ["blocked across, reached within", { same: REFUSED, other: "exit=124\n" }],
  ["reached across", { same: REFUSED, other: REFUSED }],
  ["connected across", { same: "exit=0\n", other: "exit=0\n" }],
  ["no route across", { same: REFUSED, other: NO_ROUTE }],
  ["the control did not reach", { same: "exit=124\n", other: "exit=124\n" }],
  ["the attempt did not run", { same: "", other: "exit=124\n" }],
  ["unclear across", { same: REFUSED, other: "odd\nexit=5\n" }],
];

const PARSE_ISOLATION_CASES: Array<[string, unknown]> = [
  ["isolated", { result: "isolated", observed: "same network: x; other network: y" }],
  ["not isolated with extra keys", { result: "not_isolated", observed: "o", at: 5, engine: { contextName: "c" } }],
  ["unknown with no words", { result: "unknown" }],
  ["an unknown result", { result: "maybe", observed: "o" }],
  ["not an object", "isolated"],
  ["null", null],
  ["an array", []],
  ["observed of another type", { result: "isolated", observed: 5 }],
  ["a long observation", { result: "unknown", observed: "o".repeat(600) }],
];

const NOTICE_CASES: Array<[string, { isolation: { result: string; observed: string } | null; wanted: number }]> = [
  ["one runner, nothing measured", { isolation: null, wanted: 1 }],
  ["two runners, nothing measured", { isolation: null, wanted: 2 }],
  ["two runners, isolated", { isolation: { result: "isolated", observed: "o" }, wanted: 2 }],
  ["two runners, not isolated", { isolation: { result: "not_isolated", observed: "o" }, wanted: 2 }],
  ["eight runners, unknown", { isolation: { result: "unknown", observed: "o" }, wanted: 8 }],
  ["one runner, not isolated", { isolation: { result: "not_isolated", observed: "o" }, wanted: 1 }],
];

// ── scrub ───────────────────────────────────────────────────────────────────

const LONG = "A1b2".repeat(30);
const SCRUB_CASES: Array<[string, string]> = [
  ["nothing secret", "Start requested: rm-build-mac-ab12cd. Checking this Mac..."],
  ["empty", ""],
  ["an installation token", "token ghs_abcDEF123456 was used"],
  ["a token of several parts", "ghs_abc123.def-456.ghi_789 end"],
  ["a token inside a word is left", "xghs_abc123"],
  ["a personal token", "github_pat_11ABCDEFG0_abcdef"],
  ["a pairing token", `paste ${"rmpair1."}eyJ1cmwiOiJodHRwczovL3gifQ here`],
  ["a host token", `Authorization for ${"rmh_"}${"k".repeat(24)} refused`],
  ["a short host-token look-alike is left", `${"rmh_"}short`],
  ["a bearer header", `Authorization: Bearer ${"t".repeat(30)}`],
  ["a bearer header with several spaces", `Bearer    ${"Zz09._~+/=-".repeat(3)}`],
  ["a short bearer is left", "Bearer abc"],
  ["a private key header", "-----BEGIN RSA PRIVATE KEY-----"],
  ["a bare private key header", "-----BEGIN PRIVATE KEY-----"],
  ["a launch configuration", `jit=${LONG} done`],
  ["exactly one hundred", "x".repeat(100)],
  ["ninety-nine is left", "x".repeat(99)],
  ["a rule of dashes is left", "-".repeat(120)],
  ["a rule of equals signs is left", "=".repeat(150)],
  ["dashes then letters", `${"-".repeat(110)}abc`],
  ["dashes, a break, then a long run", `${"-".repeat(50)} ${"y".repeat(101)}`],
  ["two secrets on one line", `ghs_one1 and ${LONG} and ghp_two2`],
  ["a token followed by a long run", `ghs_ab.${"Q".repeat(120)}`],
  ["a long run holding a token prefix", `${"Q".repeat(60)}ghs_${"R".repeat(60)}`],
  ["non-ASCII around a token", "é ghs_abc123 ü — ✓"],
  ["a token after a non-ASCII letter", "éghs_abc123"],
  ["url-safe base64 of 100", "-_".repeat(49) + "ab"],
  ["several lines", `first ghs_aaa111\nsecond ${"z".repeat(100)}\nthird`],
];

// ── recovery ────────────────────────────────────────────────────────────────

const DELAY_CASES: Array<[string, { failures: number; random: number }]> = [];
for (const failures of [0, 1, 2, 3, 4, 5, 6, 7, 30, 100]) {
  for (const random of [0, 0.25, 0.5, 0.75, 0.999999]) DELAY_CASES.push([`${failures} failure(s), random ${random}`, { failures, random }]);
}

// ── labels ──────────────────────────────────────────────────────────────────

const IMAGE_REF_CASES: Array<[string, unknown]> = [
  ["the default image", DEFAULT_RUNNER_IMAGE],
  ["a digest", `ghcr.io/actions/actions-runner@sha256:${"a".repeat(64)}`],
  ["a registry with a port", "localhost:5000/runner:1"],
  ["looks like an option", "--privileged"],
  ["starts with a dash", "-v"],
  ["empty", ""],
  ["a space", "image name"],
  ["a newline at the end", "image\n"],
  ["255 characters", "a".repeat(255)],
  ["256 characters", "a".repeat(256)],
  ["non-ASCII", "ghcr.io/ünï/runner"],
  ["a shell character", "image;rm"],
  ["not a string", 5],
  ["null", null],
  ["starts with a dot", ".hidden"],
  ["one character", "a"],
];

const NAME_CASES: Array<[string, string]> = [
  ["a generated name", "rm-build-mac-ab12cd"],
  ["the shortest", "rm-a"],
  ["no prefix", "build-mac"],
  ["capitals", "rm-Build"],
  ["sixty after the prefix", `rm-${"a".repeat(60)}`],
  ["sixty-one after the prefix", `rm-${"a".repeat(61)}`],
  ["an option look-alike", "--rm"],
  ["empty after the prefix", "rm-"],
  ["a trailing newline", "rm-abc\n"],
  ["an underscore", "rm-a_b"],
  ["non-ASCII", "rm-ü"],
];

const ID_CASES: Array<[string, string]> = [
  ["a runner id", "rnr_AbC123_-x"],
  ["no prefix", "AbC123"],
  ["empty after the prefix", "rnr_"],
  ["sixty-four", `rnr_${"a".repeat(64)}`],
  ["sixty-five", `rnr_${"a".repeat(65)}`],
  ["a slash", "rnr_a/b"],
  ["a space", "rnr_a b"],
  ["a trailing newline", "rnr_abc\n"],
  ["a probe id", "p12"],
  ["non-ASCII", "rnr_é"],
];

// ── pairing ─────────────────────────────────────────────────────────────────

const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64url");
const TOKEN_CASES: Array<[string, string]> = [
  ["a token", encodePairingToken({ url: "https://rm.example.com", code: "abc123" })],
  ["a loopback token", encodePairingToken({ url: "http://127.0.0.1:3000", code: "xyz" })],
  ["no prefix", b64(JSON.stringify({ url: "https://x", code: "c" }))],
  ["another prefix", `rmpair2.${b64(JSON.stringify({ url: "https://x", code: "c" }))}`],
  ["nothing after the prefix", PAIRING_TOKEN_PREFIX],
  ["characters outside the alphabet", `${PAIRING_TOKEN_PREFIX}ab+/=`],
  ["not JSON", PAIRING_TOKEN_PREFIX + b64("not json")],
  ["a JSON string", PAIRING_TOKEN_PREFIX + b64('"text"')],
  ["a JSON null", PAIRING_TOKEN_PREFIX + b64("null")],
  ["an array", PAIRING_TOKEN_PREFIX + b64("[1,2]")],
  ["no code", PAIRING_TOKEN_PREFIX + b64(JSON.stringify({ url: "https://x" }))],
  ["an empty url", PAIRING_TOKEN_PREFIX + b64(JSON.stringify({ url: "", code: "c" }))],
  ["a numeric code", PAIRING_TOKEN_PREFIX + b64(JSON.stringify({ url: "https://x", code: 5 }))],
  ["extra keys are dropped", PAIRING_TOKEN_PREFIX + b64(JSON.stringify({ url: "https://x", code: "c", more: 1 }))],
  ["non-ASCII in the url", PAIRING_TOKEN_PREFIX + b64(JSON.stringify({ url: "https://exämple.com", code: "ç" }))],
  ["a length base64 cannot have", `${PAIRING_TOKEN_PREFIX}${b64(JSON.stringify({ url: "https://x", code: "c" }))}A`],
  ["a trailing newline", `${encodePairingToken({ url: "https://x", code: "c" })}\n`],
];

const URL_CASES: Array<[string, { url: string; allowInsecureLoopback: boolean }]> = [];
for (const url of [
  "https://rm.example.com",
  "HTTPS://RM.EXAMPLE.COM/path",
  "http://rm.example.com",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "http://[::1]:3000",
  "http://127.0.0.2:3000",
  "http://localhost.example.com",
  "http://LOCALHOST",
  "https://user:secret@rm.example.com",
  "https://user@rm.example.com",
  "http://user@localhost",
  "ftp://localhost",
  "not a url",
  "",
  "localhost:3000",
  "https://",
  "http://0x7f.1",
]) {
  for (const allowInsecureLoopback of [false, true]) URL_CASES.push([`${url || "(empty)"} ${allowInsecureLoopback ? "with" : "without"} the flag`, { url, allowInsecureLoopback }]);
}

// ── docker ──────────────────────────────────────────────────────────────────

const LIST_CASES: Array<[string, string]> = [
  ["nothing", ""],
  ["one running", "c1\trnr_a\trunning\thost_1\tUp 5 minutes\n"],
  ["one exited", "c2\trnr_b\texited\thost_1\tExited (137) 1 minute ago\n"],
  ["dead, no code readable", "c3\trnr_c\tdead\t\tDead\n"],
  ["created counts as running", "c4\trnr_d\tcreated\thost_1\tCreated\n"],
  ["no host mark", "c5\trnr_e\trunning\t\tUp 1 second\n"],
  ["no host mark and no status", "c6\trnr_f\trunning\n"],
  ["an id alone", "c7\n"],
  ["several, with blank lines and spaces", "  c1\trnr_a\trunning\th\tUp\n\n c2\trnr_b\texited\th\tExited (0) now  \n"],
  ["an unmarked look-alike", "c8\t\trunning\t\tUp 2 hours\n"],
  ["exited with a status that is not one", "c9\trnr_g\texited\th\tRemoval In Progress\n"],
  ["a running one whose status mentions Exited", "c10\trnr_h\trunning\th\tExited (3) just now\n"],
];

const NETWORK_CASES: Array<[string, string]> = [
  ["nothing", ""],
  ["one", "n1\trnr_a\n"],
  ["no mark", "n2\n"],
  ["several", "n1\trnr_a\nn2\trnr_b\n\n"],
];

const PROBE_CASES: Array<[string, string]> = [
  ["nothing", ""],
  ["with a time", "p1\t1700000000000\n"],
  ["with no time", "p2\t\n"],
  ["with a mark that is not a time", "p3\tyesterday\n"],
  ["several", "p1\t5\np2\tx\np3\n"],
];

const TOP_HEADER = "UID   PID   PPID  C  STIME  TTY  TIME      CMD";
const LISTENER = "1001  501   480   0  10:00  ?    00:00:01  /home/runner/bin/Runner.Listener run";
const WORKER = "1001  622   501   3  10:01  ?    00:00:05  /home/runner/bin/Runner.Worker spawnclient 88 91";
const TOP_CASES: Array<[string, { exitCode: number; stdout: string }]> = [
  ["an idle listener", { exitCode: 0, stdout: `${TOP_HEADER}\n${LISTENER}\n` }],
  ["a job process", { exitCode: 0, stdout: `${TOP_HEADER}\n${LISTENER}\n${WORKER}\n` }],
  ["the command failed", { exitCode: 1, stdout: "" }],
  ["a header and no rows", { exitCode: 0, stdout: `${TOP_HEADER}\n` }],
  ["nothing", { exitCode: 0, stdout: "" }],
  ["no header", { exitCode: 0, stdout: `${LISTENER}\n` }],
  ["a COMMAND header", { exitCode: 0, stdout: `PID USER COMMAND\n1 root ${"/bin/sh"}\n` }],
  ["a header without PID", { exitCode: 0, stdout: "USER CMD\nroot sh\n" }],
  ["PID inside another word", { exitCode: 0, stdout: "PPID CMD\n1 sh\n" }],
  ["failed although it printed a job", { exitCode: 2, stdout: `${TOP_HEADER}\n${WORKER}\n` }],
];

// ── capacity ────────────────────────────────────────────────────────────────

const SLOT_CASES: Array<[string, unknown]> = [
  ["one", 1],
  ["eight", 8],
  ["zero", 0],
  ["nine", 9],
  ["a fraction", 1.5],
  ["a whole number written as a fraction", 2.0],
  ["negative", -1],
  ["a string", "3"],
  ["null", null],
  ["true", true],
  ["an array", [1]],
];

export function vectors(): Record<string, VectorFile[]> {
  return {
    "verification.json": [
      group("evaluate", "shared/verification.ts#evaluate", FACT_CASES, evaluate),
      group("parseFacts", "shared/verification.ts#parseFacts", PARSE_FACTS_CASES, parseFacts),
      group("evaluateEngine", "shared/verification.ts#evaluateEngine", ENGINE_CASES, (i) => evaluateEngine(i.engine, i.errors)),
      group("evaluateHost", "shared/verification.ts#evaluateHost", HOST_CASES, (i) => evaluateHost(i.host, i.errors)),
    ],
    "isolation.json": [
      group("classifyConnect", "shared/isolation.ts#classifyConnect", CONNECT_CASES, classifyConnect),
      group("judgeIsolation", "shared/isolation.ts#judgeIsolation", ISOLATION_CASES, (i) => judgeIsolation(i.same, i.other)),
      group("parseIsolation", "shared/isolation.ts#parseIsolation", PARSE_ISOLATION_CASES, parseIsolation),
      group("isolationNotice", "shared/isolation.ts#isolationNotice", NOTICE_CASES, (i) => isolationNotice(i.isolation as never, i.wanted)),
    ],
    "scrub.json": [
      group("scrubText", "shared/scrub.ts#scrubText", SCRUB_CASES, scrubText),
      group("holdsSecret", "shared/scrub.ts#holdsSecret", SCRUB_CASES, holdsSecret),
    ],
    "recovery.json": [group("reconnectDelay", "shared/recovery.ts#reconnectDelay", DELAY_CASES, (i) => reconnectDelay(i.failures, () => i.random))],
    "labels.json": [
      group("isValidImageRef", "shared/labels.ts#isValidImageRef", IMAGE_REF_CASES, isValidImageRef),
      group("RUNNER_NAME_PATTERN", "shared/labels.ts#RUNNER_NAME_PATTERN", NAME_CASES, (i) => RUNNER_NAME_PATTERN.test(i)),
      group("RUNNER_ID_PATTERN", "shared/labels.ts#RUNNER_ID_PATTERN", ID_CASES, (i) => RUNNER_ID_PATTERN.test(i)),
    ],
    "pairing.json": [
      group("decodePairingToken", "shared/protocol.ts#decodePairingToken", TOKEN_CASES, (i) => outcome(() => decodePairingToken(i))),
      group("isSecureServerUrl", "shared/protocol.ts#isSecureServerUrl", URL_CASES, (i) => isSecureServerUrl(i.url, i.allowInsecureLoopback)),
      group("isLoopbackUrl", "shared/protocol.ts#isLoopbackUrl", URL_CASES, (i) => isLoopbackUrl(i.url)),
    ],
    "docker.json": [
      group("parseContainerList", "worker/docker.ts#parseContainerList", LIST_CASES, parseContainerList),
      group("parseNetworkList", "worker/docker.ts#parseNetworkList", NETWORK_CASES, parseNetworkList),
      group("parseProbeList", "worker/docker.ts#parseProbeList", PROBE_CASES, parseProbeList),
      group("jobProcess", "worker/docker.ts#jobProcess", TOP_CASES, (i) => jobProcess({ ...i, stderr: "" })),
    ],
    "capacity.json": [group("isSlotCount", "shared/capacity.ts#isSlotCount", SLOT_CASES, isSlotCount)],
  };
}

/**
 * A constant the old worker keeps to itself. Read from its source rather than
 * exported from it, so that `worker/` is not edited by this feature at all.
 */
function privateConstant(file: string, name: string): number {
  const source = readFileSync(join(ROOT, file), "utf8");
  const found = new RegExp(`^(?:export )?const ${name} = ([0-9_ *]+);`, "m").exec(source)?.[1];
  if (!found) throw new Error(`${file} no longer declares ${name} as a plain number.`);
  return found
    .split("*")
    .map((factor) => Number(factor.trim().replaceAll("_", "")))
    .reduce((product, factor) => product * factor, 1);
}

export function constants(): Record<string, unknown> {
  return {
    WORKER_VERSION_HEADER,
    MAX_WORKER_BODY_BYTES,
    MAX_RECONCILE_BODY_BYTES,
    MAX_INVENTORY,
    MAX_RECONCILE_ITEMS,
    MAX_RECONCILE_JOURNAL_BYTES,
    MAX_JOURNAL,
    MIN_SLOTS,
    MAX_SLOTS,
    DEFAULT_SLOTS,
    RECONNECT_FIRST_MS,
    RECONNECT_MAX_MS,
    RECONNECT_JITTER,
    WAKE_EVERY_MS,
    SLEEP_THRESHOLD_MS,
    RECONCILE_CAUSES: [...RECONCILE_CAUSES],
    PAIRING_TOKEN_PREFIX,
    HOST_TOKEN_PREFIX,
    DEFAULT_RUNNER_IMAGE,
    RUNNER_BINARY_PATH,
    ELF_MACHINE_AARCH64,
    CHECK_TITLES,
    ISOLATION_SENTENCES,
    ISOLATION_NOT_MEASURED,
    CONNECT_TIMED_OUT_EXIT,
    // The worker's own.
    PLATFORM,
    RUNNER_LABEL_KEY,
    HOST_LABEL_KEY,
    PROBE_LABEL_KEY,
    JIT_CONFIG_ENV,
    RUNNER_ENTRY_SCRIPT,
    JOB_PROCESS,
    PROBE_PORT,
    PROBE_CONNECT_SECONDS,
    PROBE_STALE_MS,
    ENGINE_EVERY_MS,
    IMAGE_EVERY_MS,
    KEYCHAIN_SERVICE,
    SERVICE_LABEL,
    SERVICE_ENV,
    MAX_LOG_BYTES,
    OUTAGE_RECONCILE_MS: privateConstant("worker/loop.ts", "OUTAGE_RECONCILE_MS"),
    REPORT_ATTEMPTS: privateConstant("worker/loop.ts", "REPORT_ATTEMPTS"),
    REWAIT_UNITS: privateConstant("worker/loop.ts", "REWAIT_UNITS"),
    EXIT_KNOWN_UNITS: privateConstant("worker/loop.ts", "EXIT_KNOWN_UNITS"),
    REQUEST_TIMEOUT_MS: privateConstant("worker/client.ts", "REQUEST_TIMEOUT_MS"),
    PROBE_PEER_SECONDS: privateConstant("worker/docker.ts", "PROBE_PEER_SECONDS"),
    MAX_OUTPUT_BYTES: privateConstant("worker/exec.ts", "MAX_OUTPUT"),
    SERVICE_EXIT_TIMEOUT_S: privateConstant("worker/service.ts", "EXIT_TIMEOUT_S"),
    SERVICE_STATE_EVERY_MS: privateConstant("worker/service.ts", "STATE_EVERY_MS"),
  };
}

const text = (value: unknown) => JSON.stringify(value, null, 2) + "\n";

/** Every file this script owns, as it should be now. */
export function generated(): Map<string, string> {
  const files = new Map<string, string>();
  for (const [name, groups] of Object.entries(vectors())) files.set(join("vectors", name), text(groups));
  files.set("constants.json", text(constants()));
  return files;
}

/** The files that differ from what is committed. */
export function stale(directory = PROTOCOL): string[] {
  return [...generated()].filter(([name, content]) => !existsSync(join(directory, name)) || readFileSync(join(directory, name), "utf8") !== content).map(([name]) => name);
}

if (import.meta.main) {
  if (process.argv.includes("--check")) {
    const differing = stale();
    for (const name of differing) console.error(`protocol/${name} is stale: run \`bun scripts/protocol-vectors.ts\`.`);
    console.log(differing.length ? `${differing.length} file(s) stale.` : "Vectors and constants are up to date.");
    process.exit(differing.length ? 1 : 0);
  }
  mkdirSync(join(PROTOCOL, "vectors"), { recursive: true });
  for (const [name, content] of generated()) writeFileSync(join(PROTOCOL, name), content);
  console.log(`Wrote ${generated().size} file(s) under protocol/.`);
}
