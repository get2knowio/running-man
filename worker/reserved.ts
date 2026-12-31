/**
 * What every kind of runner on this machine reserves together (013 launch-method contract, S11): per kind the
 * most of it at once and what each is given, beside what the machine has. Read from the owner's own settings
 * and from measurements; nothing is started, held or refused for it.
 */
import { containerReserve, type EngineCapacity, type Reserved, type ReservedKind } from "../shared/resources";
import { SBX_METHOD, parseOffering } from "../shared/offerings";
import type { ActivityReaders } from "./activity";
import { readSbxConfig, SBX_OFFERING } from "./engine-config";
import type { OwnerKind } from "./kinds";
import type { Limit } from "./limits";
import type { Io } from "./main";
import type { StoredResources } from "./resources";

export const CONTAINER_METHOD = "docker-container";

export interface ReservedInputs {
  io: Io;
  /** The owner's maximums, already within each kind's ceiling. */
  limit: Limit;
  stored: StoredResources;
  /** What the container engine has; null where it was not asked (no container limit needs it) or did not answer. */
  engine: EngineCapacity | null;
  kinds: readonly OwnerKind[];
  readers: Pick<ActivityReaders, "totalMemory" | "cpuTimes"> | null;
}

const positive = (value: number | undefined): number | null => (value !== undefined && Number.isSafeInteger(value) && value > 0 ? value : null);

export async function measureReserved({ io, limit, stored, engine, kinds, readers }: ReservedInputs): Promise<Reserved> {
  let hostMemoryBytes: number | null = null;
  let hostCpus: number | null = null;
  try {
    hostMemoryBytes = positive(readers?.totalMemory());
    hostCpus = positive(readers?.cpuTimes().length);
  } catch {
    // Not measured.
  }
  // A maximum of the container kind's own, where its owner stored one, is below the host's.
  const own = Object.entries(limit.offerings ?? {}).filter(([key]) => parseOffering(key)?.method === CONTAINER_METHOD).map(([, max]) => max);
  const containers = Math.min(limit.maxRunners, ...own);
  // Limits that cannot be read start nothing: said as not set, never as a bound.
  const { cpus, memoryBytes } = stored.problem ? { cpus: null, memoryBytes: null } : stored.limits;
  const out: ReservedKind[] = [
    { method: CONTAINER_METHOD, max: containers, cpus, memoryBytes, totalMemoryBytes: containerReserve(memoryBytes, containers, engine?.memoryBytes ?? null, hostMemoryBytes) },
  ];
  const sbx = await readSbxConfig(io.home).catch(() => null);
  if (sbx?.state === "set") {
    const max = limit.offerings?.[SBX_OFFERING] ?? 0;
    const each = sbx.config.memoryMb * 1024 ** 2;
    out.push({ method: SBX_METHOD, max, cpus: sbx.config.cpus, memoryBytes: each, totalMemoryBytes: max * each });
  }
  for (const kind of kinds) {
    const method = parseOffering(kind.offering)?.method;
    if (method === undefined || !kind.reserves || !(await kind.enabled(io.home).catch(() => false))) continue;
    const max = Math.min(limit.offerings?.[kind.offering] ?? 0, kind.ceiling);
    // A kind whose maximum is 0 starts nothing, and nothing of its owner's is run to size it.
    const each = max === 0 ? { cpus: null, memoryBytes: null } : await kind.reserves(io).catch(() => null);
    if (each === null) continue;
    out.push({ method, max, cpus: each.cpus, memoryBytes: each.memoryBytes, totalMemoryBytes: max === 0 ? 0 : each.memoryBytes === null ? null : max * each.memoryBytes });
  }
  return { kinds: out, hostCpus, hostMemoryBytes };
}
