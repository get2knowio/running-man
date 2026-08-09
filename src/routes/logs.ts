import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { getPool } from "../db/pools";
import { getDockerClient } from "../docker/client";
import { sseAuthMiddleware } from "../middleware/auth";

export const logsRouter = new Hono();

// GET /api/pools/:id/runners/:slot/logs — SSE log stream
logsRouter.get("/:id/runners/:slot/logs", sseAuthMiddleware, async (c) => {
  const id = c.req.param("id");
  const slotParam = c.req.param("slot");
  if (!id) return c.json({ error: "Pool id required" }, 400);
  if (!slotParam) return c.json({ error: "Slot required" }, 400);

  const pool = getPool(id);
  if (!pool) return c.json({ error: "Pool not found" }, 404);

  const slot = parseInt(slotParam, 10);
  if (isNaN(slot) || slot < 1) {
    return c.json({ error: "Invalid slot number" }, 400);
  }

  return streamSSE(c, async (stream) => {
    let closed = false;
    stream.onAbort(() => {
      closed = true;
    });

    try {
      const docker = getDockerClient(pool);

      const containers = await docker.listContainers({
        all: true,
        filters: {
          label: [
            `running-man.pool_id=${pool.id}`,
            `running-man.slot=${slot}`,
          ],
        },
      });

      if (containers.length === 0) {
        await stream.writeSSE({
          event: "error",
          data: JSON.stringify({
            slot,
            error: `Container for slot ${slot} not found`,
          }),
        });
        return;
      }

      const firstContainer = containers[0];
      if (!firstContainer) {
        await stream.writeSSE({ event: "error", data: JSON.stringify({ slot, error: "Container not found" }) });
        return;
      }

      const container = docker.getContainer(firstContainer.Id);
      const logStream = await container.logs({
        follow: true,
        stdout: true,
        stderr: true,
        tail: 100,
      });

      // Docker multiplexes stdout/stderr: 8-byte header + payload per frame
      const processChunk = async (chunk: Buffer) => {
        let offset = 0;
        while (offset + 8 <= chunk.length) {
          const streamType = chunk[offset]; // 1=stdout, 2=stderr
          const b4 = chunk[offset + 4] ?? 0;
          const b5 = chunk[offset + 5] ?? 0;
          const b6 = chunk[offset + 6] ?? 0;
          const b7 = chunk[offset + 7] ?? 0;
          const size = (b4 << 24) | (b5 << 16) | (b6 << 8) | b7;
          offset += 8;

          if (offset + size > chunk.length) break;
          const line = chunk.slice(offset, offset + size).toString("utf8").trimEnd();
          offset += size;

          if (!closed && line) {
            await stream.writeSSE({
              event: "log",
              data: JSON.stringify({
                slot,
                stream: streamType === 2 ? "stderr" : "stdout",
                line,
              }),
            });
          }
        }
      };

      await new Promise<void>((resolve, reject) => {
        const readable = logStream as unknown as NodeJS.ReadableStream;
        readable.on("data", (chunk: Buffer) => {
          processChunk(chunk).catch(reject);
        });
        readable.on("end", resolve);
        readable.on("error", reject);
        stream.onAbort(() => {
          (readable as { destroy?: () => void }).destroy?.();
          resolve();
        });
      });
    } catch (err) {
      if (!closed) {
        await stream.writeSSE({
          event: "error",
          data: JSON.stringify({
            slot,
            error: err instanceof Error ? err.message : String(err),
          }),
        });
      }
    }
  });
});
