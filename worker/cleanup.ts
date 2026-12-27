/**
 * `cleanup`: the Mac owner removing everything that carries Running Man's mark,
 * with no server and no pairing (FR-031). Only what the label finds, only by id.
 * That includes what an isolation probe that was cut short left behind.
 */
import { createDocker, parseContainerList, parseNetworkList, parseProbeList } from "./docker";
import type { CommandRunner } from "./exec";

export interface CleanupOptions {
  runner: CommandRunner;
  out: (line: string) => void;
  /** Asked before anything is removed; `--yes` answers it. */
  confirm: () => Promise<boolean>;
  /** What the machine is called in a sentence: a Mac unless said otherwise. */
  noun?: "Mac" | "host";
}

export type CleanupResult = "done" | "declined" | "incomplete" | "engine_unavailable";

export async function cleanup({ runner, out, confirm, noun = "Mac" }: CleanupOptions): Promise<CleanupResult> {
  const docker = createDocker(runner);
  async function marked() {
    const [containers, networks] = [await docker.list(), await docker.networks()];
    const [probeContainers, probeNetworks] = [await docker.probeContainers(), await docker.probeNetworks()];
    if ([containers, networks, probeContainers, probeNetworks].some((listed) => listed.exitCode !== 0)) return null;
    const probe = (kind: "container" | "network") => (entry: { id: string }) => ({ kind, id: entry.id });
    return {
      containers: parseContainerList(containers.stdout),
      networks: parseNetworkList(networks.stdout),
      probes: [
        ...parseProbeList(probeContainers.stdout).map(probe("container")),
        ...parseProbeList(probeNetworks.stdout).map(probe("network")),
      ],
    };
  }

  const found = await marked();
  if (!found) {
    out("The container engine did not answer, so nothing could be listed or removed.");
    return "engine_unavailable";
  }
  if (!found.containers.length && !found.networks.length && !found.probes.length) {
    out(`Nothing on this ${noun} carries Running Man's mark.`);
    return "done";
  }
  for (const c of found.containers) out(`container ${c.containerId}  ${c.state}  runner ${c.runnerId}`);
  for (const n of found.networks) out(`network   ${n.networkId}  runner ${n.runnerId}`);
  for (const p of found.probes) out(`${p.kind.padEnd(9)} ${p.id}  isolation probe`);
  if (!(await confirm())) {
    out("Nothing was removed.");
    return "declined";
  }
  for (const c of found.containers) await docker.remove(c.containerId);
  for (const n of found.networks) await docker.networkRemove(n.networkId);
  // Containers first: a network in use cannot be removed.
  for (const p of found.probes.filter((p) => p.kind === "container")) await docker.remove(p.id);
  for (const p of found.probes.filter((p) => p.kind === "network")) await docker.networkRemove(p.id);

  const count = (kind: "container" | "network", of: NonNullable<typeof found>) =>
    (kind === "container" ? of.containers.length : of.networks.length) + of.probes.filter((p) => p.kind === kind).length;
  const left = await marked();
  if (!left || count("container", left) || count("network", left)) {
    out(left ? `Still present: ${count("container", left)} container(s), ${count("network", left)} network(s).` : "Could not confirm the removal.");
    return "incomplete";
  }
  out(`Removed ${count("container", found)} container(s) and ${count("network", found)} network(s).`);
  return "done";
}
