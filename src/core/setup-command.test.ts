import { describe, expect, test } from "bun:test";
import { createHash } from "crypto";
import { mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { WORKER_ASSETS } from "../../shared/release";
import { DEFAULT_RUNNER_IMAGE } from "../../shared/runner-image";
import { VERSION } from "../../shared/version";
import { createHarness, pairHost } from "../../tests/support";
import { readManifest, setupOffer, workerChecksums } from "./setup-command";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const SUMS = [...WORKER_ASSETS, "install.sh"].map((name) => `${sha(name)}  ${name}\n`).join("");
function manifestFile(text = SUMS): string {
  const path = join(mkdtempSync(join(tmpdir(), "rm-manifest-")), "SHA256SUMS");
  writeFileSync(path, text);
  return path;
}
const TOKEN = "rmpair1.abc.def";

describe("the release manifest the image carries", () => {
  test("is read as the checksums of the published files, and its own checksum", () => {
    const manifest = readManifest(manifestFile())!;
    expect(manifest.sums.get("install.sh")).toBe(sha("install.sh"));
    expect(manifest.sumsSha256).toBe(sha(SUMS));
    expect(workerChecksums(manifest)).toEqual(Object.fromEntries(WORKER_ASSETS.map((name) => [name, sha(name)])));
  });

  test("a checkout has none, and a file that is not a checksum list is none", () => {
    expect(readManifest(join(tmpdir(), "no-such-directory", "SHA256SUMS"))).toBeNull();
    expect(readManifest(manifestFile("<html>not found</html>\n"))).toBeNull();
    expect(workerChecksums(null)).toBeUndefined();
  });
});

describe("the setup command", () => {
  test("names the script of this version on the project's release, its checksum, the manifest's checksum and the token — and no address of this server", () => {
    const offer = setupOffer(readManifest(manifestFile()), { token: TOKEN, workerUrl: "https://rm.example.com" });
    if (!offer.available) throw new Error("expected a setup offer");
    const url = `https://github.com/get2knowio/running-man/releases/download/v${VERSION}/install.sh`;
    expect(offer.scriptUrl).toBe(url);
    expect(offer.oneLine.linux).toBe(
      `d=$(mktemp -d) && curl -fsSL -o "$d/install.sh" ${url} && echo "${sha("install.sh")}  $d/install.sh" | sha256sum -c - >/dev/null && RUNNING_MAN_SUMS=${sha(SUMS)} RUNNING_MAN_PAIR='${TOKEN}' sh "$d/install.sh"`
    );
    expect(offer.oneLine.macos).toBe(offer.oneLine.linux.replace("sha256sum -c -", "shasum -a 256 -c -"));
    expect(offer.askOnMachine.linux).toBe(offer.oneLine.linux.replace(`RUNNING_MAN_PAIR='${TOKEN}' `, ""));
    for (const line of [offer.oneLine.linux, offer.oneLine.macos]) {
      expect(line).not.toContain("rm.example.com");
      // The script runs only after its checksum was checked: `&&` all the way, and no pipe into a shell.
      expect(line).not.toMatch(/\|\s*(ba)?sh\b/);
      expect(line.indexOf("-c - >/dev/null &&")).toBeLessThan(line.indexOf('sh "$d/install.sh"'));
      // The token is in the script's environment, never an argument of any program.
      expect(line.endsWith(`RUNNING_MAN_PAIR='${TOKEN}' sh "$d/install.sh"`)).toBe(true);
    }
  });

  test("a server on plain HTTP on this machine passes the option the worker needs for it", () => {
    const offer = setupOffer(readManifest(manifestFile()), { token: TOKEN, workerUrl: "http://127.0.0.1:3000" });
    expect(offer.available && offer.oneLine.linux).toContain("RUNNING_MAN_SETUP_ARGS=--allow-insecure-loopback RUNNING_MAN_SUMS=");
  });

  test("without a manifest, or with one that does not list the script, there is no line and a reason", () => {
    for (const manifest of [null, readManifest(manifestFile(`${sha("x")}  running-man-worker\n`))]) {
      expect(setupOffer(manifest, { token: TOKEN, workerUrl: "https://rm.example.com" })).toEqual({ available: false, unavailableReason: expect.stringContaining("not built from a release"), version: VERSION });
    }
  });
});

describe("the server's routes", () => {
  test("POST /api/pairing carries the setup line, is not cached, and the by-hand command holds no token", async () => {
    const h = createHarness({ env: { RELEASE_MANIFEST: manifestFile() } });
    const res = await h.operator("POST", "/api/pairing", {});
    expect(res.headers.get("cache-control")).toBe("no-store");
    const offer = await h.json(res);
    expect(offer.command).toBe("running-man-worker pair");
    expect(offer.setup.oneLine.linux).toContain(`RUNNING_MAN_PAIR='${offer.token}'`);
    expect(offer.setup.scriptSha256).toBe(sha("install.sh"));
    // Neither the token nor the line is logged.
    expect(h.logs.join("\n")).not.toContain(offer.token);
  });

  test("GET /worker/v1/hello tells a host who it is and which checksum each worker must have; nobody else is answered", async () => {
    const h = createHarness({ env: { RELEASE_MANIFEST: manifestFile() } });
    const { token, hostId } = await pairHost(h);
    const hello = await (await h.app.request("/worker/v1/hello", { headers: { authorization: `Bearer ${token}` } })).json();
    expect(hello).toEqual({ serverVersion: VERSION, hostId, name: "Build Mac", deploymentLabel: "running-man-mac", runnerImage: DEFAULT_RUNNER_IMAGE, checksums: Object.fromEntries(WORKER_ASSETS.map((name) => [name, sha(name)])), supports: ["update_drain"] });
    expect((await h.app.request("/worker/v1/hello")).status).toBe(401);
    expect((await h.app.request("/worker/v1/hello", { headers: { authorization: "Bearer nonsense" } })).status).toBe(401);
    // A server with no manifest states no checksum rather than an invented one.
    const bare = createHarness();
    const other = await pairHost(bare);
    expect(await (await bare.app.request("/worker/v1/hello", { headers: { authorization: `Bearer ${other.token}` } })).json()).not.toHaveProperty("checksums");
  });

  test("no route answers with the manifest or a script", async () => {
    const h = createHarness({ env: { RELEASE_MANIFEST: manifestFile() } });
    for (const path of ["/api/release", "/api/release/SHA256SUMS", "/api/install.sh", "/worker/v1/install.sh", "/worker/v1/SHA256SUMS"]) {
      const res = await h.operator("GET", path);
      expect(await res.text()).not.toContain(sha("install.sh"));
    }
  });
});
