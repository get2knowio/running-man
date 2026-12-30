/**
 * The runner image when the operator has named none: it is the release's own, so a host moves to it when
 * the SERVER is another release, with nothing run on the host. Against a fake GitHub and a stand-in worker.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { nativeFacts } from "../../shared/verification.fixtures";
import { DEFAULT_RUNNER_IMAGE, PULL_REFUSED_FIX, UNSET_RUNNER_IMAGE } from "../../shared/runner-image";
import type { Snapshot } from "../../shared/snapshot";
import { openDatabase } from "../../src/db/schema";
import { bringUp, checkImage, createHarness, enable, pairHost, reconcileMac, record, selectRepo, SESSION, setCapacity, type Harness } from "../support";

const PINNED = `ghcr.io/get2knowio/running-man-runner:99.0.0@sha256:${"d".repeat(64)}`;

/** A server of a release that states its runner image by digest, on the given database. */
function released(db: ReturnType<typeof openDatabase>, earlier?: Harness): Harness {
  const dir = mkdtempSync(join(tmpdir(), "rm-released-"));
  writeFileSync(join(dir, "RUNNER_IMAGE"), `${PINNED}\n`);
  // The same GitHub and the same clock as the server it replaces: only the server is new.
  return createHarness({ db, env: { RELEASE_MANIFEST: join(dir, "SHA256SUMS") }, ...(earlier ? { github: earlier.github, clock: earlier.clock } : {}) });
}

const state = async (h: Harness) => (await h.json(h.operator("GET", "/api/state"))) as Snapshot;
const stored = (h: Harness) => h.db.query<{ runner_image: string }, []>("SELECT runner_image FROM settings WHERE id = 1").get()!.runner_image;
/** One poll exactly as it is answered: nothing is done about the answer. */
const ask = (h: Harness, token: string, running: string[]) =>
  h.json(h.worker("/poll", { workerVersion: "0.4.0", sessionId: SESSION, maxRunners: 2, inventoryOk: true, runners: running.map((runnerId) => ({ runnerId, container: "running" })) }, token));

describe("a host that never had an image named moves with the server", () => {
  /** One host with a busy runner, started from the default of the server that is running; then that server is replaced. */
  async function upgradedWhileBusy() {
    const db = openDatabase(":memory:");
    const before = createHarness({ db });
    await selectRepo(before);
    const { token } = await pairHost(before);
    await enable(before, token, 1, 2);
    const [busy] = await bringUp(before, token, 2);
    expect((await record(before, busy!.id)).runner).toMatchObject({ imageRef: DEFAULT_RUNNER_IMAGE });
    expect(stored(before)).toBe(UNSET_RUNNER_IMAGE);
    const running = (await state(before)).runners.map((runner) => runner.id);
    return { h: released(db, before), token, busy: busy!, running };
  }

  test("the new server names its own image, and wrote nothing to do so", async () => {
    const { h } = await upgradedWhileBusy();
    expect((await state(h)).settings).toMatchObject({ runnerImage: PINNED, defaultRunnerImage: PINNED });
    expect(stored(h)).toBe(UNSET_RUNNER_IMAGE);
  });

  test("runners that were running go on from the image they were started with; the host is asked to check the new one, and nothing is started on it until that passes", async () => {
    const { h, token, busy, running } = await upgradedWhileBusy();
    const registered = h.github.jitCalls.length;
    expect((await ask(h, token, running)).command).toBe("resync");
    const decided = await reconcileMac(h, token, { maxRunners: 2, running });
    expect(decided.decisions).toMatchObject(running.map((runnerId) => ({ runnerId, action: "keep" })));
    // The check that is asked for is of the image of the server that asks.
    expect(await ask(h, token, running)).toMatchObject({ command: "check", imageRef: PINNED });
    // While the host pulls and measures: the runners stay, and nothing new is registered or sent.
    for (let i = 0; i < 5; i++) {
      await h.reconciler.tick();
      h.clock.advance(5_000);
      expect((await ask(h, token, running)).command).not.toBe("start");
    }
    expect(h.github.jitCalls.length).toBe(registered);
    expect((await record(h, busy.id)).runner).toMatchObject({ imageRef: DEFAULT_RUNNER_IMAGE });
    expect((await record(h, busy.id)).runner.state).not.toBe("failed");
    // A check of the image the earlier server named does not count for this one: it is asked again.
    expect((await checkImage(h, token, DEFAULT_RUNNER_IMAGE)).status).toBe(204);
    h.clock.advance(60_000);
    expect(await ask(h, token, running)).toMatchObject({ command: "check", imageRef: PINNED });
    // Passed: what is started next is started from the new image.
    expect((await checkImage(h, token, PINNED)).status).toBe(204);
    // A second place is asked for, so that there is something to start.
    expect((await setCapacity(h, { enabled: true, target: 2 })).status).toBe(200);
    const left = running;
    let started: any = null;
    for (let i = 0; i < 20 && !started; i++) {
      await h.reconciler.tick();
      h.clock.advance(5_000);
      const answer = await ask(h, token, left);
      if (answer.command === "start") started = answer.runner;
    }
    expect(started).toMatchObject({ imageRef: PINNED });
  });

  test("a registry that refuses the pull holds the host with what the engine said and a fix that is about access, not about the image", async () => {
    const { h, token, running } = await upgradedWhileBusy();
    await ask(h, token, running);
    await reconcileMac(h, token, { maxRunners: 2, running });
    expect(await ask(h, token, running)).toMatchObject({ command: "check", imageRef: PINNED });
    const facts = nativeFacts(PINNED);
    const said = `Error response from daemon: Head "https://ghcr.io/v2/get2knowio/running-man-runner/manifests/99.0.0": denied`;
    facts.image = { ...facts.image, present: false, id: null, repoDigests: [], os: null, architecture: null, pullError: said };
    expect((await checkImage(h, token, PINNED, facts)).status).toBe(204);
    const hold = (await state(h)).hosts[0]!.offerings[0]!.capacity!.hold!;
    expect(hold).toMatchObject({ kind: "image", code: "image_missing_arm64", action: PULL_REFUSED_FIX });
    expect(hold.detail).toContain(said);
    expect(hold.reason).toContain(PULL_REFUSED_FIX);
    expect(hold.reason).not.toContain("choose a runner image");
  });

  test("an image that has no build for the host keeps the guidance it had", async () => {
    const { h, token, running } = await upgradedWhileBusy();
    await ask(h, token, running);
    await reconcileMac(h, token, { maxRunners: 2, running });
    await ask(h, token, running);
    const facts = nativeFacts(PINNED);
    const said = "Error response from daemon: no matching manifest for linux/arm64 in the manifest list entries";
    facts.image = { ...facts.image, present: false, id: null, repoDigests: [], os: null, architecture: null, pullError: said };
    expect((await checkImage(h, token, PINNED, facts)).status).toBe(204);
    const hold = (await state(h)).hosts[0]!.offerings[0]!.capacity!.hold!;
    expect(hold).toMatchObject({ kind: "image", code: "image_missing_arm64" });
    expect(hold.action).toContain("choose a runner image that has a linux/arm64 build");
    expect(hold.action).not.toContain("registry refused");
  });
});

describe("an image the operator named stays through an upgrade", () => {
  test("the new server asks the host to check that image, and says which is the default it is not using", async () => {
    const db = openDatabase(":memory:");
    const before = createHarness({ db });
    await selectRepo(before);
    expect((await before.operator("PUT", "/api/settings", { runnerImage: "registry.example/team/runner:7" })).status).toBe(200);
    const { token } = await pairHost(before);
    const h = released(db, before);
    expect((await state(h)).settings).toMatchObject({ runnerImage: "registry.example/team/runner:7", defaultRunnerImage: PINNED });
    expect((await ask(h, token, [])).command).toBe("resync");
    await reconcileMac(h, token, { maxRunners: 2 });
    expect(await ask(h, token, [])).toMatchObject({ command: "check", imageRef: "registry.example/team/runner:7" });
  });

  test("the settings route refuses the old default's name with what to write instead, and takes the default by its name", async () => {
    const h = released(openDatabase(":memory:"));
    await selectRepo(h);
    const refused = await h.operator("PUT", "/api/settings", { runnerImage: UNSET_RUNNER_IMAGE });
    expect(refused.status).toBe(422);
    const body = (await refused.json()) as { error: string; message: string };
    expect(body.error).toBe("invalid_image");
    expect(body.message).toContain(`it would mean ${PINNED}`);
    expect((await h.operator("PUT", "/api/settings", { runnerImage: "registry.example/team/runner:7" })).status).toBe(200);
    expect((await h.operator("PUT", "/api/settings", { runnerImage: PINNED })).status).toBe(200);
    expect(stored(h)).toBe(UNSET_RUNNER_IMAGE);
    expect((await state(h)).settings.runnerImage).toBe(PINNED);
  });
});
