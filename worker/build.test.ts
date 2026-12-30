/**
 * What each worker program contains (005): macOS guests exist in the program for Apple Silicon Macs and in no
 * other. Bundled here as `bun build --compile --target=…` bundles it — with the target's operating system and
 * architecture as constants — and read as text. The four compiled programs themselves are checked the same way
 * after `bun run build:worker`.
 */
import { expect, test } from "bun:test";
import { join } from "node:path";

/** Text that only the kind's own modules hold: its method, its scripts, its commands, its reasons. */
const ONLY_IN_THE_KIND = ["--net-softnet-block=@host", "probe=done", "job=unknown", "not one of the tart commands", "control_before_missing", "TART_NO_AUTO_PRUNE", "running-man-runner.log", "licence_not_acknowledged", "macos enable", "vms.json", "sent_live=", "udp53=", "test_pending", "guests_present", "/usr/bin/shasum", "TART_HOME"];

async function bundled(platform: string, arch: string): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "main.ts")],
    target: "bun",
    define: { "process.platform": JSON.stringify(platform), "process.arch": JSON.stringify(arch) },
  });
  expect(built.success).toBe(true);
  return built.outputs[0]!.text();
}

test.each([
  ["linux", "x64"],
  ["linux", "arm64"],
  ["darwin", "x64"],
])("the worker for %s/%s contains nothing of macOS guests: not the method, its scripts, its commands or its reasons", async (platform, arch) => {
  const text = await bundled(platform, arch);
  for (const marker of ONLY_IN_THE_KIND) expect(text.includes(marker), marker).toBe(false);
  // It is a whole worker all the same.
  expect(text).toContain("docker-container");
});

test("the worker for an Apple Silicon Mac contains it", async () => {
  const text = await bundled("darwin", "arm64");
  for (const marker of ONLY_IN_THE_KIND) expect(text.includes(marker), marker).toBe(true);
});
