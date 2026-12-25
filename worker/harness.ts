/** Test helper: the CLI against an in-process server and a fake Mac. */
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import type { Harness } from "../tests/support";
import type { FetchLike } from "./client";
import type { Io } from "./main";
import { FakeMac } from "./testing";

export function cli(h: Harness, mac = new FakeMac()) {
  const out: string[] = [];
  const err: string[] = [];
  const stop = new AbortController();
  const fetch: FetchLike = async (url, init) => h.app.request(new URL(url).pathname, init);
  const io: Io = {
    runner: mac,
    env: {},
    processArch: "arm64",
    home: mkdtempSync(join(tmpdir(), "rm-cli-")),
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
