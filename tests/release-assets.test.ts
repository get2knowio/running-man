/**
 * The worker binaries a release carries (#72): every file the build script writes is checksummed and
 * uploaded by the publish workflow, and the x64 worker is also built for CPUs without AVX2.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { RELEASE_FILES } from "../shared/release";
import { VERSION } from "../shared/version";

const root = join(import.meta.dir, "..");
const scripts: Record<string, string> = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts;
const publish = readFileSync(join(root, ".github/workflows/publish.yml"), "utf8");
const built = [...`${scripts["build:worker:darwin"]} ${scripts["build:worker:linux"]}`.matchAll(/--target=(\S+) worker\/main\.ts --outfile dist\/(\S+)/g)].map(
  (match) => ({ target: match[1]!, file: match[2]! })
);

describe("the worker binaries of a release", () => {
  test("the x64 worker is built twice: for AVX2, and as a baseline for any x86-64 CPU", () => {
    expect(built).toEqual([
      { target: "bun-darwin-arm64", file: "running-man-worker" },
      { target: "bun-linux-x64", file: "running-man-worker-linux-x64" },
      { target: "bun-linux-x64-baseline", file: "running-man-worker-linux-x64-baseline" },
      { target: "bun-linux-arm64", file: "running-man-worker-linux-arm64" },
    ]);
    expect(scripts["build:worker"]).toBe("bun run build:worker:darwin && bun run build:worker:linux");
  });

  test("every binary the build writes, and the setup script, is in SHA256SUMS and among the uploaded assets, and nothing else is", () => {
    // 0.8.0 (009): the setup script is published and checksummed with the workers.
    const names = [...built.map((entry) => entry.file), "install.sh"];
    const summed = publish.match(/sha256sum (.+) > SHA256SUMS/)![1]!.split(/\s+/);
    expect(summed).toEqual(names);
    const upload = publish.slice(publish.indexOf('gh release upload "$TAG"'), publish.indexOf("--clobber"));
    const uploaded = [...upload.matchAll(/dist\/(\S+)/g)].map((match) => match[1]!);
    expect(uploaded).toEqual([...names, "SHA256SUMS"]);
    expect([...uploaded].sort()).toEqual([...RELEASE_FILES, "SHA256SUMS"].sort());
    // What the workflow requires the draft to hold before it publishes it.
    expect(publish.match(/want="(.+)"/)![1]!.split(" ")).toEqual([...RELEASE_FILES, "SHA256SUMS"].sort());
  });

  test("the guides name the baseline build and how to tell which one a machine needs", () => {
    for (const guide of ["docs/linux-worker.md", "docs/hosts.md"]) {
      const text = readFileSync(join(root, guide), "utf8");
      expect(text).toContain("running-man-worker-linux-x64-baseline");
      expect(text).toContain("grep -c avx2 /proc/cpuinfo");
    }
    expect(readFileSync(join(root, "docs/releasing.md"), "utf8")).toContain("| `running-man-worker-linux-x64-baseline` |");
  });
});

describe("a release is complete before it is published (009)", () => {
  const release = readFileSync(join(root, ".github/workflows/release.yml"), "utf8");
  const dockerfile = readFileSync(join(root, "Dockerfile"), "utf8");

  test("release.yml creates a draft, and publish.yml no longer runs when a release is published by hand", () => {
    expect(release).toMatch(/gh release create "\$TAG" --repo "\$GITHUB_REPOSITORY" --draft/);
    const triggers = publish.slice(publish.indexOf("\non:"), publish.indexOf("\nenv:"));
    expect(triggers).toContain("workflow_call:");
    expect(triggers).toContain("workflow_dispatch:");
    expect(triggers).not.toMatch(/^\s+release:/m);
    expect(publish).not.toContain("github.event.release");
    // A release that is already published is refused, not changed.
    expect(publish).toContain("is already published");
  });

  test("the files are uploaded to the draft, checked, and only then is it published; nothing is uploaded afterwards", () => {
    const upload = publish.indexOf('gh release upload "$TAG"');
    const check = publish.indexOf("Check that the draft holds exactly those files");
    const published = publish.indexOf('gh release edit "$TAG" --repo "$GITHUB_REPOSITORY" --draft=false');
    expect(upload).toBeGreaterThan(-1);
    expect(check).toBeGreaterThan(upload);
    expect(published).toBeGreaterThan(check);
    expect(publish.match(/gh release upload/g)).toHaveLength(1);
    expect(publish.slice(published)).not.toMatch(/gh release (upload|create)|upload-artifact/);
    // The image is built before the release is published, from the same checksum file.
    expect(publish.indexOf("cp dist/SHA256SUMS release/SHA256SUMS")).toBeGreaterThan(publish.indexOf("sha256sum running-man-worker"));
    // And pushed only once the draft is complete: no image is out for a release whose files are not there.
    const pushed = publish.indexOf("Build and push Docker image");
    expect(pushed).toBeGreaterThan(check);
    expect(pushed).toBeLessThan(published);
    // The runner image is pushed after the draft is complete too, and before the image that names it.
    const runnerPushed = publish.indexOf("Build and push the runner image");
    expect(runnerPushed).toBeGreaterThan(check);
    expect(runnerPushed).toBeLessThan(pushed);
    expect(publish).toMatch(/\n  runner-image:\n    needs: \[draft, assets\]/);
    expect(publish).toMatch(/\n  image:\n    needs: \[draft, worker, assets, runner-image\]/);
    expect(publish).toMatch(/\n  release:\n    needs: \[draft, assets, runner-image, image\]/);
  });

  test("what is on the draft is read back and compared, byte for byte, before the image is pushed or anything is published", () => {
    const back = publish.indexOf('gh release download "$TAG"');
    expect(back).toBeGreaterThan(publish.indexOf("Check that the draft holds exactly those files"));
    expect(back).toBeLessThan(publish.indexOf("Build and push Docker image"));
    const step = publish.slice(back, publish.indexOf("\n  image:"));
    // The checksum file is the one that was built, and every file it lists is there and matches.
    expect(step).toContain("cmp dist/SHA256SUMS from-draft/SHA256SUMS");
    expect(step).toContain("sha256sum --check --strict SHA256SUMS");
    expect(step).not.toContain("--ignore-missing");
  });

  test("a run that failed can be started again: a draft without a tag is taken over for the commit that is built, a tag is never", () => {
    const refuse = release.slice(release.indexOf("Refuse a version that is already released"), release.indexOf("- name: Create the release"));
    // A tag is a published release: refused before anything else is looked at.
    expect(refuse.indexOf("git ls-remote --exit-code --tags")).toBeGreaterThan(-1);
    expect(refuse.indexOf("git ls-remote --exit-code --tags")).toBeLessThan(refuse.indexOf("gh api --paginate"));
    expect(refuse).toMatch(/true\) echo "draft=left"/);
    // Anything but exactly one draft, or none, stops the run — and so does not being able to list them.
    expect(refuse).toMatch(/\*\)\n\s+echo "\$TAG is already published, or has more than one draft/);
    expect(refuse).toContain("could not be listed");
    expect(release).toMatch(/- name: Create the release\n\s+if: steps\.existing\.outputs\.draft == 'none'/);
    expect(release).toMatch(/if: steps\.existing\.outputs\.draft == 'left'[\s\S]+gh release edit "\$TAG" --repo "\$GITHUB_REPOSITORY" --draft --target "\$GITHUB_SHA"/);
    // Never more than one release made by a run, and publishing happens in one place only.
    expect(release.match(/gh release create/g)).toHaveLength(1);
    expect(`${release}${publish}`.match(/--draft=false/g)).toHaveLength(1);
    // Uploading again replaces a file of the same name that an earlier attempt left.
    expect(publish.slice(publish.indexOf('gh release upload "$TAG"'), publish.indexOf("Check that the draft holds exactly those files"))).toContain("--clobber");
  });

  test("no job has more rights than it uses: the checks read, and only the jobs that write a release or push the image may", () => {
    const tests = readFileSync(join(root, ".github/workflows/test.yml"), "utf8");
    expect(tests).toMatch(/\npermissions:\n  contents: read\n/);
    expect(publish).toMatch(/\npermissions:\n  contents: read\n/);
    const jobs = Object.fromEntries(
      publish
        .slice(publish.indexOf("\njobs:"))
        .split(/\n  (?=[a-z-]+:\n)/)
        .slice(1)
        .map((job) => [job.slice(0, job.indexOf(":")), [...(/\n    permissions:\n((?:      .+\n)+)/.exec(job)?.[1] ?? "").matchAll(/^\s+([a-z-]+): write$/gm)].map((match) => match[1])])
    );
    // The image's job also signs and records the image's attestation (0.8.1); no other job gained anything.
    // The runner image's job pushes and attests an image as the image's job does, and has the same rights for it.
    expect(jobs).toEqual({
      draft: ["contents"],
      test: [],
      worker: ["id-token", "attestations"],
      assets: ["contents"],
      "runner-image": ["packages", "id-token", "attestations"],
      image: ["packages", "id-token", "attestations"],
      release: ["contents"],
    });
    expect(publish).toMatch(/\n  image:\n    needs: \[draft, worker, assets, runner-image\]\n    runs-on: ubuntu-latest\n(?:    #.*\n)*    permissions:\n      contents: read\n      packages: write\n      id-token: write\n      attestations: write\n\n/);
    // Called from release.yml, the checks are given no more than reading either.
    expect(release).toMatch(/\n  test:\n    if: github\.ref == 'refs\/heads\/main'\n    permissions:\n      contents: read\n/);
  });

  test("a draft has no tag: every checkout is of the commit the draft names", () => {
    const refs = [...publish.matchAll(/^\s+ref: (\$.+)$/gm)].map((match) => match[1]).filter((ref) => !ref!.includes("steps.draft"));
    expect(refs.length).toBeGreaterThanOrEqual(3);
    expect(new Set(refs)).toEqual(new Set(["${{ needs.draft.outputs.ref }}"]));
  });

  test("each published file but the checksum file has a build attestation, with no secret beyond the workflow's own token", () => {
    const attested = publish.slice(publish.indexOf("actions/attest-build-provenance"), publish.indexOf("Keep the files for the image and the release"));
    expect([...attested.matchAll(/dist\/(\S+)/g)].map((match) => match[1]!).sort()).toEqual([...RELEASE_FILES].sort());
    expect(publish).toContain("id-token: write");
    expect(publish).toContain("attestations: write");
    expect(release).toContain("attestations: write");
    expect([...`${publish}${release}`.matchAll(/secrets\.(\w+)/g)].map((match) => match[1])).toEqual(["GITHUB_TOKEN", "GITHUB_TOKEN"]);
  });

  test("the image has a build attestation at the digest that was pushed, kept in the registry, made after the push and before the release is published", () => {
    const image = publish.slice(publish.indexOf("\n  image:"), publish.indexOf("\n  release:"));
    // The digest is the build step's own output, not something looked up afterwards.
    expect(image).toMatch(/- name: Build and push Docker image\n        id: push\n        uses: docker\/build-push-action@/);
    const attest = image.slice(image.indexOf("- name: Attest where the image was built"));
    expect(attest).toContain("uses: actions/attest-build-provenance@v2\n");
    // The inputs of that major version, as its README names them: the image without a tag, the digest, and the registry.
    expect(attest).toContain("subject-name: ${{ env.REGISTRY }}/${{ env.IMAGE_NAME }}\n");
    expect(attest).toContain("subject-digest: ${{ steps.push.outputs.digest }}\n");
    expect(attest).toContain("push-to-registry: true\n");
    expect(attest).not.toContain("subject-path");
    expect(attest).not.toMatch(/subject-name: .*:(latest|\$\{\{ env\.TAG)/);
    // The name is the one the image is pushed under.
    expect(image).toContain("images: ${{ env.REGISTRY }}/${{ env.IMAGE_NAME }}\n");
    expect(publish).toMatch(/\n  REGISTRY: ghcr\.io\n/);
    expect(publish).toMatch(/\n  IMAGE_NAME: \$\{\{ github\.repository \}\}\n/);
    // Upload, check, image, attestation of the image, publish: in that order, and the release waits for the whole job.
    const order = ['gh release upload "$TAG"', "Check that the draft holds exactly those files", "Build and push Docker image", "Attest where the image was built", 'gh release edit "$TAG" --repo "$GITHUB_REPOSITORY" --draft=false'].map((step) => publish.indexOf(step));
    expect(order.every((at) => at > -1)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(publish).toMatch(/\n  release:\n    needs: \[draft, assets, runner-image, image\]/);
    // Three attestation steps in all: the files', the runner image's, and the image's. None is skipped or allowed to fail.
    expect(publish.match(/uses: actions\/attest-build-provenance@v2/g)).toHaveLength(3);
    expect(publish.slice(publish.indexOf("\n  runner-image:"), publish.indexOf("\n  image:"))).not.toMatch(/continue-on-error|if: /);
    expect(image).not.toMatch(/continue-on-error|if: /);
    // The workflow that calls this one grants what the step needs, and no more than before.
    expect(release).toMatch(/packages: write\n(?:\s+#.*\n)*\s+id-token: write\n\s+attestations: write\n    uses: \.\/\.github\/workflows\/publish\.yml/);
  });

  test("the image carries the checksum file and nothing executable of the worker's", () => {
    expect(dockerfile).toContain("COPY release/ ./release/");
    expect(dockerfile).not.toMatch(/COPY\s+(scripts|dist|worker)\b/);
    // In a checkout the directory holds its explanation only: a development server states no checksum.
    expect(readdirSync(join(root, "release"))).toEqual(["README.md"]);
  });

  test("the setup script names this version, and no route of the server answers with a script or the manifest", () => {
    expect(readFileSync(join(root, "scripts/install.sh"), "utf8")).toContain(`\nVERSION="${VERSION}"\n`);
    const sources = ["src/routes/api.ts", "src/routes/worker.ts", "src/server.ts", "src/app.ts"].filter((file) => existsSync(join(root, file))).map((file) => readFileSync(join(root, file), "utf8")).join("\n");
    expect(sources).not.toMatch(/install\.sh|scripts\//);
    expect(sources).not.toMatch(/text\/x-sh|application\/x-sh/);
  });
});
