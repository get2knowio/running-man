/**
 * What the hosts are doing over time (specs/012-activity-graphs/data-model.md): one row per host, resolution and
 * point. A sample is added to its point in every resolution as it arrives, so nothing is ever recomputed; rows older
 * than a resolution keeps are deleted. No secret, and nothing about what a job did.
 */
import type { Database } from "bun:sqlite";
import { bucketOf, TIERS, type ParsedActivity, type ParsedSample, type Tier } from "../../shared/activity";

export interface HostState {
  hostId: string;
  inContact: boolean;
  slots: number;
  busy: number;
  idle: number;
  starting: number;
}

/** The server's own record of one host at one tick: its runners, and whether it was in contact. */
export function addHostState(db: Database, state: HostState, at: number): void {
  for (const tier of TIERS) {
    db.run(
      `INSERT INTO activity_points (host_id, tier, at, ticks, contact, slots_sum, busy_sum, busy_max, idle_sum, starting_sum)
         VALUES (?1, ?2, ?3, 1, ?4, ?5, ?6, ?6, ?7, ?8)
       ON CONFLICT (host_id, tier, at) DO UPDATE SET
         ticks = ticks + 1, contact = contact + excluded.contact, slots_sum = slots_sum + excluded.slots_sum,
         busy_sum = busy_sum + excluded.busy_sum, busy_max = MAX(busy_max, excluded.busy_max),
         idle_sum = idle_sum + excluded.idle_sum, starting_sum = starting_sum + excluded.starting_sum`,
      [state.hostId, tier.id, bucketOf(at, tier.bucketMs), state.inContact ? 1 : 0, state.slots, state.busy, state.idle, state.starting]
    );
  }
}

/** One measurement a host made of itself, in the points that hold `at` by the server's clock. */
export function addHostSample(db: Database, hostId: string, sample: ParsedSample, at: number): void {
  const [cpu, mem, disk] = [sample.cpu, sample.mem?.used ?? null, sample.disk?.used ?? null];
  for (const tier of TIERS) {
    db.run(
      `INSERT INTO activity_points (host_id, tier, at, cpu_n, cpu_sum, cpu_max, mem_n, mem_sum, mem_max, disk_n, disk_sum)
         VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6, ?7, ?7, ?8, ?9)
       ON CONFLICT (host_id, tier, at) DO UPDATE SET
         cpu_n = cpu_n + excluded.cpu_n, cpu_sum = cpu_sum + excluded.cpu_sum, cpu_max = MAX(cpu_max, excluded.cpu_max),
         mem_n = mem_n + excluded.mem_n, mem_sum = mem_sum + excluded.mem_sum, mem_max = MAX(mem_max, excluded.mem_max),
         disk_n = disk_n + excluded.disk_n, disk_sum = disk_sum + excluded.disk_sum`,
      [hostId, tier.id, bucketOf(at, tier.bucketMs), cpu === null ? 0 : 1, cpu ?? 0, mem === null ? 0 : 1, mem ?? 0, disk === null ? 0 : 1, disk ?? 0]
    );
  }
}

/** The start of the newest finest point that holds a measurement of this host; null when there is none. */
export function newestMeasuredPoint(db: Database, hostId: string): number | null {
  return (
    db
      .query<{ at: number }, [string, number]>("SELECT at FROM activity_points WHERE host_id = ? AND tier = ? AND cpu_n + mem_n + disk_n > 0 ORDER BY at DESC LIMIT 1")
      .get(hostId, TIERS[0]!.id)?.at ?? null
  );
}

/** The fleet at one tick: runners busy at once over every host, and jobs waiting (`null` when the server did not know). */
export function addFleetState(db: Database, waiting: number | null, busy: number, at: number): void {
  for (const tier of TIERS) {
    db.run(
      `INSERT INTO activity_fleet (tier, at, ticks, busy_max, waiting_n, waiting_sum, waiting_max) VALUES (?1, ?2, 1, ?5, ?3, ?4, ?4)
       ON CONFLICT (tier, at) DO UPDATE SET ticks = ticks + 1, busy_max = MAX(busy_max, excluded.busy_max), waiting_n = waiting_n + excluded.waiting_n,
         waiting_sum = waiting_sum + excluded.waiting_sum, waiting_max = MAX(waiting_max, excluded.waiting_max)`,
      [tier.id, bucketOf(at, tier.bucketMs), waiting === null ? 0 : 1, waiting ?? 0, busy]
    );
  }
}

export interface HostFacts {
  hostId: string;
  reportedAt: number;
  /** When the newest sample taken from this host was made, by the server's clock. */
  lastSampleAt: number | null;
  cores: number | null;
  memTotalBytes: number | null;
  diskTotalBytes: number | null;
  engine: { cpus: number | null; memoryBytes: number | null };
  sources: { cpu: string | null; memory: string | null; disk: string | null };
}

const factsOf = (row: any): HostFacts => ({
  hostId: row.host_id,
  reportedAt: row.reported_at,
  lastSampleAt: row.last_sample_at,
  cores: row.cores,
  memTotalBytes: row.mem_total_bytes,
  diskTotalBytes: row.disk_total_bytes,
  engine: { cpus: row.engine_cpus, memoryBytes: row.engine_memory_bytes },
  sources: { cpu: row.cpu_source, memory: row.memory_source, disk: row.disk_source },
});

export function getHostFacts(db: Database, hostId: string): HostFacts | null {
  const row = db.query("SELECT * FROM host_activity WHERE host_id = ?").get(hostId);
  return row ? factsOf(row) : null;
}

/** What the report says of the machine replaces what the last one said; totals are those of its newest sample that has them. */
export function storeHostFacts(db: Database, hostId: string, report: ParsedActivity, lastSampleAt: number | null, now: number): void {
  const newest = <T>(pick: (sample: ParsedSample) => T | null): T | null => report.samples.map(pick).filter((value) => value !== null).at(-1) ?? null;
  db.run(
    `INSERT INTO host_activity (host_id, reported_at, last_sample_at, cores, mem_total_bytes, disk_total_bytes, engine_cpus, engine_memory_bytes, cpu_source, memory_source, disk_source)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
     ON CONFLICT (host_id) DO UPDATE SET reported_at = excluded.reported_at, last_sample_at = COALESCE(excluded.last_sample_at, last_sample_at),
       cores = excluded.cores, mem_total_bytes = COALESCE(excluded.mem_total_bytes, mem_total_bytes),
       disk_total_bytes = excluded.disk_total_bytes, engine_cpus = excluded.engine_cpus, engine_memory_bytes = excluded.engine_memory_bytes,
       cpu_source = excluded.cpu_source, memory_source = excluded.memory_source, disk_source = excluded.disk_source`,
    [
      hostId,
      now,
      lastSampleAt,
      report.cores,
      newest((sample) => sample.mem?.totalBytes ?? null),
      newest((sample) => sample.disk?.totalBytes ?? null),
      report.engine.cpus,
      report.engine.memoryBytes,
      report.sources.cpu,
      report.sources.memory,
      report.sources.disk,
    ]
  );
}

export interface PointRow {
  hostId: string;
  at: number;
  ticks: number;
  contact: number;
  slotsSum: number;
  busySum: number;
  busyMax: number;
  idleSum: number;
  startingSum: number;
  cpuN: number;
  cpuSum: number;
  cpuMax: number;
  memN: number;
  memSum: number;
  memMax: number;
  diskN: number;
  diskSum: number;
}

export function listPoints(db: Database, tier: Tier, from: number, to: number): PointRow[] {
  return db
    .query<any, [number, number, number]>("SELECT * FROM activity_points WHERE tier = ? AND at >= ? AND at < ? ORDER BY host_id, at")
    .all(tier.id, from, to)
    .map((row) => ({
      hostId: row.host_id,
      at: row.at,
      ticks: row.ticks,
      contact: row.contact,
      slotsSum: row.slots_sum,
      busySum: row.busy_sum,
      busyMax: row.busy_max,
      idleSum: row.idle_sum,
      startingSum: row.starting_sum,
      cpuN: row.cpu_n,
      cpuSum: row.cpu_sum,
      cpuMax: row.cpu_max,
      memN: row.mem_n,
      memSum: row.mem_sum,
      memMax: row.mem_max,
      diskN: row.disk_n,
      diskSum: row.disk_sum,
    }));
}

export interface FleetRow {
  at: number;
  busyMax: number;
  waitingN: number;
  waitingSum: number;
  waitingMax: number;
}

export function listFleet(db: Database, tier: Tier, from: number, to: number): FleetRow[] {
  return db
    .query<any, [number, number, number]>("SELECT * FROM activity_fleet WHERE tier = ? AND at >= ? AND at < ? ORDER BY at")
    .all(tier.id, from, to)
    .map((row) => ({ at: row.at, busyMax: row.busy_max, waitingN: row.waiting_n, waitingSum: row.waiting_sum, waitingMax: row.waiting_max }));
}

/**
 * Deletes what each resolution no longer keeps, what is known of hosts that are no longer paired, and any point that
 * starts later than now: such a point was written while the server's clock ran ahead, and would be served as the
 * record of a time that has not come yet when it does.
 */
export function pruneActivity(db: Database, now: number): void {
  for (const tier of TIERS) {
    db.run("DELETE FROM activity_points WHERE tier = ?1 AND (at < ?2 OR at > ?3)", [tier.id, now - tier.keepMs, now]);
    db.run("DELETE FROM activity_fleet WHERE tier = ?1 AND (at < ?2 OR at > ?3)", [tier.id, now - tier.keepMs, now]);
  }
  db.run("DELETE FROM host_activity WHERE host_id IN (SELECT id FROM hosts WHERE revoked_at IS NOT NULL)");
}
