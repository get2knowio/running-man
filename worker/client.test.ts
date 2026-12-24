import { describe, expect, test } from "bun:test";
import { createWorkerClient, WorkerApiError, type FetchLike } from "./client";

function recorder(response = () => Response.json({ command: "none" })) {
  const requests: Array<{ url: string; init: any }> = [];
  const fetch: FetchLike = async (url, init) => {
    requests.push({ url, init });
    return response();
  };
  return { requests, fetch };
}

describe("worker client", () => {
  test.each([["http://rm.example.com"], ["http://192.168.1.10:3000"], ["ftp://rm.example.com"], ["rm.example.com"]])(
    "refuses %s",
    (url) => {
      expect(() => createWorkerClient({ url, allowInsecureLoopback: true })).toThrow("https://");
    }
  );

  test("accepts loopback http only with the flag", () => {
    expect(() => createWorkerClient({ url: "http://127.0.0.1:3000" })).toThrow();
    createWorkerClient({ url: "http://127.0.0.1:3000", allowInsecureLoopback: true });
  });

  test("authenticates, refuses redirects and passes a private CA", async () => {
    const { requests, fetch } = recorder();
    const client = createWorkerClient({ url: "https://rm.example.com/", token: "t0ken", ca: "PEM", fetch });
    await client.poll({ workerVersion: "1" });
    expect(requests[0]!.url).toBe("https://rm.example.com/worker/v1/poll");
    expect(requests[0]!.init.headers.Authorization).toBe("Bearer t0ken");
    expect(requests[0]!.init.redirect).toBe("error");
    expect(requests[0]!.init.tls).toEqual({ ca: "PEM" });
  });

  test("surfaces the server's error", async () => {
    const { fetch } = recorder(() => Response.json({ error: "launch_expired", message: "Expired." }, { status: 410 }));
    const client = createWorkerClient({ url: "https://rm.example.com", fetch });
    const error = await client.claim("rnr_1", { launchId: "l" } as any).catch((e) => e);
    expect(error).toBeInstanceOf(WorkerApiError);
    expect(error).toMatchObject({ status: 410, message: "Expired." });
  });

  test("handles an empty 204", async () => {
    const { fetch } = recorder(() => new Response(null, { status: 204 }));
    const client = createWorkerClient({ url: "https://rm.example.com", fetch });
    expect(await client.report("rnr_1", { type: "container_exited", exitCode: 0 })).toBeUndefined();
  });

  test("does not take a sign-in page for an answer", async () => {
    const { fetch } = recorder(() => new Response("<html>Sign in</html>"));
    const client = createWorkerClient({ url: "https://rm.example.com", fetch });
    expect(client.poll({ workerVersion: "1" })).rejects.toThrow("/worker/v1/");
    expect(client.report("rnr_1", { type: "container_exited", exitCode: 0 })).rejects.toThrow("/worker/v1/");
  });
});
