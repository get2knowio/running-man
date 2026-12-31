/**
 * The runner image as the repository states it: the Dockerfile, the test it is given, the workflows that
 * build and publish it, and the page that describes it say the same thing. Nothing here builds an image:
 * the checks (.github/workflows/test.yml) and the release do.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { isPullRefused, PULL_REFUSED_FIX, RUNNER_IMAGE_REPOSITORY } from "../../shared/runner-image";
import { nativeFacts, linuxFacts } from "../../shared/verification.fixtures";
import { evaluateNative } from "../../shared/verification";

const root = join(import.meta.dir, "..", "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const dockerfile = read("runner-image/Dockerfile");
const instructions = dockerfile
  .replace(/\\\n/g, " ")
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith("#"));
const from = /^FROM ghcr\.io\/actions\/actions-runner:(\d+\.\d+\.\d+)@sha256:([0-9a-f]{64})$/.exec(instructions[0] ?? "");
const installed = /apt-get install -y --no-install-recommends ([a-z0-9. +-]+?) &&/.exec(instructions.find((line) => line.startsWith("RUN ")) ?? "")?.[1]?.trim().split(/\s+/) ?? [];

describe("runner-image/Dockerfile", () => {
  test("is built from GitHub's runner image, named by version and by digest together", () => {
    expect(from).not.toBeNull();
    expect(instructions.filter((line) => line.startsWith("FROM "))).toHaveLength(1);
  });

  test("becomes root for one step only, and ends as the user the base image runs as", () => {
    expect(instructions.map((line) => line.split(" ")[0])).toEqual(["FROM", "USER", "RUN", "USER"]);
    expect(instructions[1]).toBe("USER root");
    expect(instructions.at(-1)).toBe("USER runner");
  });

  test("changes nothing the worker relies on: no entrypoint, command, working directory, environment or mode of its own", () => {
    expect(instructions.filter((line) => /^(ENTRYPOINT|CMD|WORKDIR|ENV|COPY|ADD|VOLUME|EXPOSE)\b/.test(line))).toEqual([]);
    expect(dockerfile).not.toMatch(/chmod|chown|usermod|adduser/);
  });

  test("installs a short list, without recommended packages, and leaves no package lists behind", () => {
    expect(installed).toEqual(["python3-venv", "zstd", "build-essential", "xz-utils", "zip", "wget", "rsync", "file"]);
    // Node.js stays out, by the owner's decision: a workflow brings its own (`actions/setup-node`).
    expect(installed.filter((name) => /node|npm/.test(name))).toEqual([]);
    const run = instructions.find((line) => line.startsWith("RUN "))!;
    expect(run).toContain("apt-get update");
    expect(run).toContain("rm -rf /var/lib/apt/lists/*");
    // Each package is there for a reason that is written beside it.
    for (const name of installed) expect([name, new RegExp(`^#\\s+${name}\\s+\\S`, "m").test(dockerfile)]).toEqual([name, true]);
  });

  test("writes down every package it holds, with its version, in the same step that installs them: nothing is added after the list", () => {
    const run = instructions.find((line) => line.startsWith("RUN "))!;
    expect(run).toContain("dpkg-query -W -f='${Package}\\t${Version}\\t${Architecture}\\n' > /usr/share/running-man/packages.tsv");
    expect(run.indexOf("apt-get install")).toBeLessThan(run.indexOf("dpkg-query"));
    expect(run.trimEnd().endsWith("> /usr/share/running-man/packages.tsv")).toBe(true);
    // No package is pinned to a version: each build takes the archive's, and says which it took.
    expect(run).not.toMatch(/[a-z0-9]=[0-9]|snapshot\.ubuntu\.com/);
  });

  test("the base is named in the form Dependabot rewrites, and Dependabot is told to look at it each week", () => {
    const config = read(".github/dependabot.yml");
    expect(config).toMatch(/^version: 2$/m);
    expect(config).toMatch(/- package-ecosystem: docker\n\s+directory: \/runner-image\n\s+schedule:\n\s+interval: weekly/);
    // One ecosystem, one directory: nothing else in the repository is changed by it.
    expect(config.match(/package-ecosystem:/g)).toHaveLength(1);
    expect(dockerfile).toContain(".github/dependabot.yml");
  });
});

describe("runner-image/test.sh", () => {
  const script = read("runner-image/test.sh");
  test("runs the image the way a hardened runner is run, as the image's own user, with no network", () => {
    expect(script).toContain("--cap-drop ALL --security-opt no-new-privileges");
    expect(script).toContain("--network none");
    expect(script).not.toMatch(/--user|-u root|--privileged/);
  });

  test("checks what was asked for and what the worker relies on", () => {
    for (const needed of [
      // The four small tools: a round trip, a copy, a named type; `wget` only starts, because there is no network.
      "zip -q ../a.zip f && cd ../out && unzip -q ../a.zip",
      "wget --version",
      "rsync -a /tmp/r/from/ /tmp/r/to/",
      'file -b /home/runner/bin/Runner.Listener | grep -q "^ELF "',
      // The list the build wrote is compared with what is installed in the image that is run.
      'cmp -s - "$l"',
      "/usr/share/running-man/packages.tsv",
    ]) {
      expect([needed, script.includes(needed)]).toEqual([needed, true]);
    }
    // No check needs a network: the image is run with none.
    expect(script).not.toMatch(/wget (-\S+ )*https?:|curl (-\S+ )*https?:/);
    for (const needed of ["python3 -m venv /tmp/v && /tmp/v/bin/pip --version", "zstd --version", "/home/runner/run.sh", "/home/runner/bin/Runner.Listener", 'id -u)" = 1001', "chmod go-w /home/runner"]) {
      expect([needed, script.includes(needed)]).toEqual([needed, true]);
    }
    // The header of the runner program for each platform, as worker/docker.ts reads it.
    expect(script).toContain('linux/amd64) elf="3e 00"');
    expect(script).toContain('linux/arm64) elf="b7 00"');
  });
});

describe("the workflows", () => {
  const checks = read(".github/workflows/test.yml");
  const publish = read(".github/workflows/publish.yml");
  /** One job of a workflow: from its key to the next key at the same depth. */
  const job = (text: string, name: string) => new RegExp(`\\n  ${name}:\\n([\\s\\S]*?)(?=\\n  [a-z][a-z-]*:\\n|$)`).exec(text)?.[1] ?? "";

  test("the checks build the image, run its test and let the worker verify it, and push nothing", () => {
    const built = job(checks, "runner-image");
    expect(built).toContain("docker build --tag running-man-runner:ci runner-image");
    expect(built).toContain("runner-image/test.sh running-man-runner:ci linux/amd64");
    expect(built).toContain("bun worker/main.ts check --image running-man-runner:ci");
    expect(built).not.toMatch(/push|login|packages: write/);
  });

  test("the release tests both platforms before it pushes, pushes both, attests the digest, and has no latest tag", () => {
    const built = job(publish, "runner-image");
    expect(built).toContain("for platform in linux/amd64 linux/arm64; do");
    expect(built).toContain('runner-image/test.sh "running-man-runner:test-${platform#linux/}" "$platform"');
    expect(built.indexOf("runner-image/test.sh")).toBeLessThan(built.indexOf("push: true"));
    expect(built).toContain("platforms: linux/amd64,linux/arm64");
    expect(built).toContain("flavor: latest=false");
    expect(built).not.toContain("value=latest");
    expect(built).toContain("suffix=-runner${{ steps.base.outputs.version }}");
    expect(built).toContain("uses: actions/attest-build-provenance@v2");
    expect(built).toContain("subject-digest: ${{ steps.push.outputs.digest }}");
    expect(built).toContain("push-to-registry: true");
    // The version it reads from the Dockerfile is read with the form the Dockerfile has.
    expect(built).toContain("FROM ghcr\\.io/actions/actions-runner:([0-9]+\\.[0-9]+\\.[0-9]+)@sha256:[0-9a-f]{64}$");
  });

  test("the server's image is built after it, carries its reference by digest, and the release is published after both", () => {
    const image = job(publish, "image");
    expect(image).toContain("needs: [draft, worker, assets, runner-image]");
    expect(image).toContain("RUNNER_IMAGE: ${{ needs.runner-image.outputs.image }}");
    expect(image).toContain("> release/RUNNER_IMAGE");
    expect(image.indexOf("> release/RUNNER_IMAGE")).toBeLessThan(image.indexOf("Build and push Docker image"));
    expect(job(publish, "release")).toContain("needs: [draft, assets, runner-image, image]");
    // What the server's image is built from takes the directory the file is put in.
    expect(read("Dockerfile")).toContain("COPY release/ ./release/");
    expect(job(publish, "runner-image")).toContain('echo "image=$NAME:${TAG#v}@$DIGEST"');
    expect(RUNNER_IMAGE_REPOSITORY).toBe("ghcr.io/get2knowio/running-man-runner");
  });
});

describe("docs/runner-image.md", () => {
  const page = read("docs/runner-image.md");

  test("lists exactly the packages the Dockerfile installs, each with its reason", () => {
    const rows = [...page.matchAll(/^\| `([a-z0-9.+-]+)` \| (.+) \|$/gm)].map((match) => [match[1]!, match[2]!.length > 20]);
    expect(rows).toEqual(installed.map((name) => [name, true]));
  });

  test("names the runner version the Dockerfile is built from, and no other", () => {
    const versions = new Set([...page.matchAll(/\b2\.\d{3}\.\d+\b/g)].map((match) => match[0]));
    expect([...versions]).toEqual([from![1]!]);
  });

  test("says what an operator needs: how to add to it, how a host comes to use it, how to keep GitHub's image, and what it is not", () => {
    for (const needed of [
      "FROM ghcr.io/get2knowio/running-man-runner:<version>",
      "USER runner",
      "Settings → Runner image",
      "Upgrading the **server**",
      "ghcr.io/actions/actions-runner:latest` is refused",
      "It is **not** a copy of a GitHub-hosted runner's image",
      "There is no `latest` tag.",
      "gh attestation verify oci://ghcr.io/get2knowio/running-man-runner:<version>",
      // Which packages, at which versions: in the image, and how to read it.
      "docker run --rm --entrypoint cat ghcr.io/get2knowio/running-man-runner:<version> /usr/share/running-man/packages.tsv",
      "not reproducible",
      // What stays out, and the rule for what comes in.
      "Node.js is left out on purpose",
      // How an operator learns that GitHub no longer takes the runner inside.
      "actions/runners/deprecations/",
    ]) {
      expect([needed, page.includes(needed)]).toEqual([needed, true]);
    }
  });

  test("the guides point at it", () => {
    for (const path of ["docs/mac-worker.md", "docs/linux-worker.md", "docs/hosts.md", "docs/operator-guide.md", "docs/releasing.md"]) {
      expect([path, /\]\(\.\/runner-image\.md[)#]/.test(read(path))]).toEqual([path, true]);
    }
  });
});

describe("a pull the registry refused is said as that", () => {
  test("what an engine prints for a refusal is told from what it prints for a missing build", () => {
    for (const refused of [
      'Error response from daemon: Head "https://ghcr.io/v2/someone/runner/manifests/1": denied',
      "Error response from daemon: pull access denied for runner, repository does not exist or may require 'docker login'",
      'Error response from daemon: Head "https://ghcr.io/v2/someone/runner/manifests/1": unauthorized',
      "Error response from daemon: unauthorized: authentication required",
    ]) {
      expect([refused, isPullRefused(refused)]).toEqual([refused, true]);
    }
    for (const other of [null, undefined, "", "Error response from daemon: no matching manifest for linux/arm64 in the manifest list entries", "Error response from daemon: manifest unknown", "net/http: TLS handshake timeout"]) {
      expect([other, isPullRefused(other)]).toEqual([other, false]);
    }
  });

  test("the verdict keeps its code and its observed value, and its sentence says what to do about access", () => {
    for (const [facts, arch, code] of [[nativeFacts("r.example/i:1"), "arm64", "image_missing_arm64"], [linuxFacts("x64", "r.example/i:1"), "x64", "image_missing_native"]] as const) {
      const said = 'Error response from daemon: Head "https://r.example/v2/i/manifests/1": denied';
      facts.image = { ...facts.image, present: false, id: null, repoDigests: [], os: null, architecture: null, pullError: said };
      const reason = evaluateNative(arch, facts).reasons[0]!;
      expect(reason.code).toBe(code);
      expect(reason.observed).toContain(said);
      expect(reason.message).toBe(`This host could not pull r.example/i:1 (${said}). ${PULL_REFUSED_FIX}`);
    }
  });
});
