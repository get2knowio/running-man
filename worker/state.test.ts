import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, statSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { deleteState, loadLastContact, loadState, saveLastContact, saveState, statePath } from "./state";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "rm-worker-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const state = { url: "https://rm.example.com", hostId: "host_1", token: "secret" };

describe("worker state", () => {
  test("is stored in ~/.config/running-man/worker.json, mode 0600", async () => {
    expect(await loadState(home)).toBeNull();
    await saveState(home, state);
    expect(statePath(home)).toBe(join(home, ".config", "running-man", "worker.json"));
    expect(statSync(statePath(home)).mode & 0o777).toBe(0o600);
    expect(await loadState(home)).toEqual(state);
  });

  test("tightens the mode of an existing file", async () => {
    await saveState(home, state);
    chmodSync(statePath(home), 0o644);
    await saveState(home, state);
    expect(statSync(statePath(home)).mode & 0o777).toBe(0o600);
  });

  test("is removed by unpair", async () => {
    await saveState(home, state);
    await saveLastContact(home, { at: 1, ok: true, message: "connected" });
    await deleteState(home);
    expect(await loadState(home)).toBeNull();
    expect(await loadLastContact(home)).toBeNull();
    await deleteState(home);
  });

  test("reports a corrupt file instead of treating it as unpaired", async () => {
    await saveState(home, state);
    await Bun.write(statePath(home), "{");
    expect(loadState(home)).rejects.toThrow("Could not read");
  });
});
