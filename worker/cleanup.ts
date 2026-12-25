/**
 * `cleanup`: the Mac owner removing everything that carries Running Man's mark,
 * with no server and no pairing (FR-031). Only what the label finds, only by id.
 */
import { createDocker, parseContainerList, parseNetworkList } from "./docker";
import type { CommandRunner } from "./exec";

export interface CleanupOptions {
  runner: CommandRunner;
  out: (line: string) => void;
  /** Asked before anything is removed; `--yes` answers it. */
  confirm: () => Promise<boolean>;
}

export type CleanupResult = "done" | "declined" | "incomplete" | "engine_unavailable";

export async function cleanup({ runner, out, confirm }: CleanupOptions): Promise<CleanupResult> {
  const docker = createDocker(runner);
  async function marked() {
    const [containers, networks] = [await docker.list(), await docker.networks()];
    if (containers.exitCode !== 0 || networks.exitCode !== 0) return null;
    return { containers: parseContainerList(containers.stdout), networks: parseNetworkList(networks.stdout) };
  }

  const found = await marked();
  if (!found) {
    out("The container engine did not answer, so nothing could be listed or removed.");
    return "engine_unavailable";
  }
  if (!found.containers.length && !found.networks.length) {
    out("Nothing on this Mac carries Running Man's mark.");
    return "done";
  }
  for (const c of found.containers) out(`container ${c.containerId}  ${c.state}  runner ${c.runnerId}`);
  for (const n of found.networks) out(`network   ${n.networkId}  runner ${n.runnerId}`);
  if (!(await confirm())) {
    out("Nothing was removed.");
    return "declined";
  }
  for (const c of found.containers) await docker.remove(c.containerId);
  for (const n of found.networks) await docker.networkRemove(n.networkId);

  const left = await marked();
  if (!left || left.containers.length || left.networks.length) {
    out(left ? `Still present: ${left.containers.length} container(s), ${left.networks.length} network(s).` : "Could not confirm the removal.");
    return "incomplete";
  }
  out(`Removed ${found.containers.length} container(s) and ${found.networks.length} network(s).`);
  return "done";
}
