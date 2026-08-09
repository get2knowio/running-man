import Dockerode from "dockerode";
import { readFileSync } from "fs";
import type { PoolRow } from "../db/schema";

/**
 * Returns a Dockerode instance configured for the pool's Docker host.
 *
 * - Local pool (docker_host is null): connects via the Unix socket at
 *   /var/run/docker.sock (or DOCKER_SOCKET env override).
 *
 * - Remote pool (docker_host is "tcp://host:port"): connects over TCP.
 *   If all three TLS path fields are set, mutual TLS is used (recommended
 *   for any host reachable over the internet). Plain TCP is accepted for
 *   trusted LAN environments where TLS is not configured.
 */
export function getDockerClient(pool: Pick<PoolRow, "docker_host" | "docker_tls_ca_path" | "docker_tls_cert_path" | "docker_tls_key_path">): Dockerode {
  if (!pool.docker_host) {
    return new Dockerode({
      socketPath: process.env.DOCKER_SOCKET ?? "/var/run/docker.sock",
    });
  }

  const url = new URL(pool.docker_host);
  const host = url.hostname;
  const port = parseInt(url.port || "2376", 10);
  const protocol = url.protocol.replace(":", "") as "tcp" | "https";

  const hasTls =
    pool.docker_tls_ca_path &&
    pool.docker_tls_cert_path &&
    pool.docker_tls_key_path;

  if (hasTls) {
    return new Dockerode({
      host,
      port,
      protocol: "https",
      ca: readFileSync(pool.docker_tls_ca_path!),
      cert: readFileSync(pool.docker_tls_cert_path!),
      key: readFileSync(pool.docker_tls_key_path!),
    });
  }

  // Plain TCP — only appropriate for localhost tunnels or trusted private networks.
  return new Dockerode({ host, port, protocol: "http" });
}

/**
 * Verifies connectivity to the pool's Docker host. Returns the Docker version
 * string on success, or throws with a descriptive error.
 */
export async function pingDockerHost(
  pool: Pick<PoolRow, "docker_host" | "docker_tls_ca_path" | "docker_tls_cert_path" | "docker_tls_key_path">
): Promise<string> {
  const docker = getDockerClient(pool);
  const info = await docker.version();
  return info.Version;
}
