/** Test helper: the CLI against an in-process server and a fake Mac, or a fake Linux machine. */
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import type { Harness } from "../tests/support";
import type { FetchLike } from "./client";
import type { Io } from "./main";
import { FakeLinux, FakeMac } from "./testing";

export function cli(h: Harness, mac = new FakeMac()) {
  const out: string[] = [];
  const err: string[] = [];
  const stop = new AbortController();
  const fetch: FetchLike = async (url, init) => h.app.request(new URL(url).pathname, init);
  const home = mkdtempSync(join(tmpdir(), "rm-cli-"));
  const io: Io = {
    runner: mac,
    env: {},
    // What the program would be on that machine: its own build, on its own operating system.
    processArch: mac instanceof FakeLinux ? mac.arch : "arm64",
    osPlatform: mac instanceof FakeLinux ? "linux" : "darwin",
    home,
    // The machine's own directories (/opt, /etc, /run) begin under a directory of the test's: never the real ones.
    root: join(home, ".machine"),
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    fetch,
    signal: stop.signal,
    delayMs: 5,
    clocks: mac.clocks,
    wakeEveryMs: 5,
  };
  const output = () => [...out, ...err].join("\n");
  return { io, mac, out, err, stop, output };
}

export async function pairingToken(h: Harness): Promise<string> {
  return (await h.json(h.operator("POST", "/api/pairing", {}))).token;
}

/** The same command line with a pairing code to read: what the operator pastes at the prompt, or pipes in. Never an argument. */
export const withCode = (io: Io, code: string | null): Io => ({ ...io, readCode: async () => code });
