import { randomUUID } from "crypto";
import { getDb, type PoolRow } from "./schema";

export type CreatePoolInput = Omit<PoolRow, "id" | "created_at" | "updated_at" | "disable_update"> & {
  disable_update?: boolean;
};

export type UpdatePoolInput = Partial<Omit<PoolRow, "id" | "created_at" | "updated_at" | "disable_update">> & {
  disable_update?: boolean;
};

export function listPools(): PoolRow[] {
  const db = getDb();
  return db.query<PoolRow, []>("SELECT * FROM pools ORDER BY created_at ASC").all();
}

export function getPool(id: string): PoolRow | null {
  const db = getDb();
  return db.query<PoolRow, [string]>("SELECT * FROM pools WHERE id = ?").get(id);
}

export function createPool(input: CreatePoolInput): PoolRow {
  const db = getDb();
  const id = randomUUID();
  db.run(
    `INSERT INTO pools (id, name, target_type, target, runner_url, runner_name_prefix,
      runner_labels, runner_group, runner_image, desired_count, runner_workdir, disable_update,
      docker_host, docker_tls_ca_path, docker_tls_cert_path, docker_tls_key_path)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      input.name,
      input.target_type,
      input.target,
      input.runner_url,
      input.runner_name_prefix,
      input.runner_labels,
      input.runner_group,
      input.runner_image,
      input.desired_count,
      input.runner_workdir,
      input.disable_update ? 1 : 0,
      input.docker_host ?? null,
      input.docker_tls_ca_path ?? null,
      input.docker_tls_cert_path ?? null,
      input.docker_tls_key_path ?? null,
    ]
  );
  return getPool(id)!;
}

/**
 * Columns a client is allowed to update. The update statement interpolates
 * column names, so every key must come from this list — never from request
 * input — to keep arbitrary SQL out of the SET clause.
 */
const UPDATABLE_COLUMNS = [
  "name",
  "target_type",
  "target",
  "runner_url",
  "runner_name_prefix",
  "runner_labels",
  "runner_group",
  "runner_image",
  "desired_count",
  "runner_workdir",
  "disable_update",
  "docker_host",
  "docker_tls_ca_path",
  "docker_tls_cert_path",
  "docker_tls_key_path",
] as const satisfies readonly (keyof UpdatePoolInput)[];

export function updatePool(id: string, input: UpdatePoolInput): PoolRow | null {
  const db = getDb();
  const fields: string[] = [];
  const values: unknown[] = [];

  const mapped: Record<string, unknown> = { ...input };
  if ("disable_update" in input) {
    mapped.disable_update = input.disable_update ? 1 : 0;
  }

  for (const key of UPDATABLE_COLUMNS) {
    const val = mapped[key];
    if (val !== undefined) {
      fields.push(`${key} = ?`);
      values.push(val);
    }
  }

  if (fields.length === 0) return getPool(id);

  fields.push("updated_at = datetime('now')");
  values.push(id);

  db.run(`UPDATE pools SET ${fields.join(", ")} WHERE id = ?`, values as Parameters<typeof db.run>[1]);
  return getPool(id);
}

export function deletePool(id: string): boolean {
  const db = getDb();
  const result = db.run("DELETE FROM pools WHERE id = ?", [id]);
  return result.changes > 0;
}
