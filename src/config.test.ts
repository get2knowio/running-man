import { describe, expect, test } from "bun:test";
import { ConfigError, loadConfig } from "./config";

const base = { APP_URL: "https://runners.example.com/", APP_SECRET: "s3cret" };

describe("loadConfig", () => {
  test("applies the documented defaults", () => {
    const config = loadConfig(base);
    expect(config.appUrl).toBe("https://runners.example.com");
    expect(config.workerUrl).toBe("https://runners.example.com");
    expect(config.forwardAuth).toEqual({
      enabled: false,
      header: "Remote-User",
      secret: null,
      secretHeader: "X-Forward-Auth-Secret",
    });
    expect(config.port).toBe(3000);
    expect(config.logLevel).toBe("info");
    expect(config.githubAppPublic).toBe(false);
  });

  test("trusts forward auth only when exactly 'true'", () => {
    expect(loadConfig({ ...base, FORWARD_AUTH_ENABLED: "TRUE" }).forwardAuth.enabled).toBe(false);
    expect(loadConfig({ ...base, FORWARD_AUTH_ENABLED: "true" }).forwardAuth.enabled).toBe(true);
  });

  test("reads overrides", () => {
    const config = loadConfig({
      ...base,
      WORKER_URL: "https://worker.example.com",
      FORWARD_AUTH_HEADER: "X-User",
      FORWARD_AUTH_SECRET: "abc",
      FORWARD_AUTH_SECRET_HEADER: "X-Secret",
      PORT: "8080",
      DATA_DIR: "/srv/data",
      LOG_LEVEL: "debug",
    });
    expect(config.workerUrl).toBe("https://worker.example.com");
    expect(config.forwardAuth.header).toBe("X-User");
    expect(config.forwardAuth.secret).toBe("abc");
    expect(config.forwardAuth.secretHeader).toBe("X-Secret");
    expect(config.port).toBe(8080);
    expect(config.dataDir).toBe("/srv/data");
  });

  test("allows loopback http for development only", () => {
    expect(loadConfig({ ...base, APP_URL: "http://localhost:3000" }).workerUrl).toBe("http://localhost:3000");
    expect(() => loadConfig({ ...base, APP_URL: "http://runners.example.com" })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, WORKER_URL: "http://10.0.0.5:3000" })).toThrow(ConfigError);
  });

  test("rejects missing or invalid values", () => {
    expect(() => loadConfig({ APP_SECRET: "x" })).toThrow("APP_URL");
    expect(() => loadConfig({ APP_URL: base.APP_URL })).toThrow("APP_SECRET");
    expect(() => loadConfig({ ...base, PORT: "abc" })).toThrow("PORT");
    expect(() => loadConfig({ ...base, LOG_LEVEL: "loud" })).toThrow("LOG_LEVEL");
  });
});
