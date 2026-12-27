/**
 * Measures whether two runners on this Mac could reach each other: an idle
 * container on one network, and attempts to connect to it from its own network
 * (the control) and from another. Run with the checks, never for each launch.
 * Whatever it makes carries the probe mark and is removed again, also on failure.
 */
import { randomBytes } from "crypto";
import { judgeIsolation, type Isolation } from "../shared/isolation";
import { parseProbeList, type Docker } from "./docker";
import type { CommandResult } from "./exec";

/** Probe leftovers older than this belong to a probe that was cut short. */
export const PROBE_STALE_MS = 5 * 60 * 1000;

const IPV4 = /^(\d{1,3})(\.\d{1,3}){3}$/;

const said = (result: CommandResult) =>
  (result.stderr.trim() || result.stdout.trim() || `exit code ${result.exitCode}`).split("\n").at(-1)!.slice(0, 200);

const unknown = (observed: string): Isolation => ({ result: "unknown", observed });

/** Removes what an earlier probe left when it was cut short. One under way elsewhere is recent, and is left alone. */
export async function sweepProbes(docker: Docker, now: number, olderThanMs = PROBE_STALE_MS): Promise<void> {
  const stale = (entry: { stamp: number | null }) => entry.stamp === null || now - entry.stamp >= olderThanMs;
  const containers = await docker.probeContainers();
  if (containers.exitCode === 0) {
    for (const entry of parseProbeList(containers.stdout).filter(stale)) await docker.remove(entry.id);
  }
  const networks = await docker.probeNetworks();
  if (networks.exitCode === 0) {
    for (const entry of parseProbeList(networks.stdout).filter(stale)) await docker.networkRemove(entry.id);
  }
}

export interface IsolationOptions {
  /** The image that has just been verified; the probe runs nothing else. */
  imageId: string;
  /** The engine platform that image was verified for. */
  platform: string;
  now: () => number;
  /** Makes the names of this probe's networks its own. */
  tag?: string;
}

export async function measureIsolation(docker: Docker, options: IsolationOptions): Promise<Isolation> {
  const stamp = options.now();
  const tag = options.tag ?? randomBytes(4).toString("hex");
  const names = [`rm-probe-${tag}-a`, `rm-probe-${tag}-b`] as const;
  const networkIds: string[] = [];
  let peer: string | null = null;

  await sweepProbes(docker, stamp);
  try {
    for (const name of names) {
      const created = await docker.probeNetworkCreate(name, stamp);
      const id = created.stdout.trim();
      if (created.exitCode !== 0 || !id) return unknown(`docker network create: ${said(created)}`);
      networkIds.push(id);
    }

    const started = await docker.probePeer(names[0], stamp, options.imageId, options.platform);
    peer = started.stdout.trim().split("\n").at(-1) || null;
    if (started.exitCode !== 0 || !peer) return unknown(`docker run (peer): ${said(started)}`);

    const inspected = await docker.containerAddress(peer);
    const address = inspected.stdout.trim();
    // It reaches a command line, so only the shape of an address is accepted.
    if (inspected.exitCode !== 0 || !IPV4.test(address)) {
      return unknown(`docker inspect (peer address): ${inspected.exitCode === 0 ? `unexpected "${address.slice(0, 60)}"` : said(inspected)}`);
    }

    const control = await docker.probeConnect(names[0], stamp, options.imageId, address, options.platform);
    const across = await docker.probeConnect(names[1], stamp, options.imageId, address, options.platform);
    const text = (result: CommandResult) => `${result.stdout}\n${result.stderr}`;
    return judgeIsolation(text(control), text(across));
  } finally {
    // By id, and the container first: a network in use cannot be removed.
    if (peer) await docker.remove(peer);
    for (const id of networkIds) await docker.networkRemove(id);
  }
}
