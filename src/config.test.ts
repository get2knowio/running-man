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

describe("scale sets", () => {
  test("off unless SCALE_SETS is exactly true; the defaults of each setting", () => {
    expect(loadConfig(base).scaleSets.enabled).toBe(false);
    expect(loadConfig({ ...base, SCALE_SETS: "TRUE" }).scaleSets.enabled).toBe(false);
    expect(loadConfig({ ...base, SCALE_SETS: "true" }).scaleSets).toMatchObject({
      enabled: true,
      namePrefix: "",
      // A late runner is refused when its job was taken back and not given again: the default, kept after the run of 2026-12-30.
      claimAfterTakeBack: "refuse",
      // The capacity was reported to be an immediate gate, so a freed slot is sent at once.
      renewPollOnCapacityChange: true,
      gapNoticeMs: 60_000,
      assignedNoticeMs: 60_000,
      // The owner's decision of 2026-12-30: a free slot is never promised to two organizations at once, in turns of about ten seconds.
      offer: "one_at_a_time",
      offerTurnMs: 10_000,
      // An assigned job is always started first: nothing gives way unless it is asked for.
      yieldInTurn: false,
    });
  });

  test("how free slots are shared between organizations: the rule, the length of a turn, and whether a job gives way", () => {
    for (const rule of ["one_at_a_time", "all", "turns", "all_then_turns"]) expect(loadConfig({ ...base, SCALE_SET_OFFER: rule }).scaleSets.offer).toBe(rule as never);
    expect(() => loadConfig({ ...base, SCALE_SET_OFFER: "everyone" })).toThrow("SCALE_SET_OFFER");
    expect(loadConfig({ ...base, SCALE_SET_OFFER_TURN_SECONDS: "30" }).scaleSets.offerTurnMs).toBe(30_000);
    expect(loadConfig({ ...base, SCALE_SET_OFFER_TURN_SECONDS: "1" }).scaleSets.offerTurnMs).toBe(1_000);
    for (const bad of ["0", "601", "2.5", "soon"]) expect(() => loadConfig({ ...base, SCALE_SET_OFFER_TURN_SECONDS: bad })).toThrow("SCALE_SET_OFFER_TURN_SECONDS");
    expect(loadConfig({ ...base, SCALE_SET_YIELD: "in_turn" }).scaleSets.yieldInTurn).toBe(true);
    expect(loadConfig({ ...base, SCALE_SET_YIELD: "never" }).scaleSets.yieldInTurn).toBe(false);
    expect(() => loadConfig({ ...base, SCALE_SET_YIELD: "always" })).toThrow("SCALE_SET_YIELD");
  });

  test("the time after which a job with no runner is a finding: whole seconds from 0 (never) to an hour", () => {
    expect(loadConfig({ ...base, SCALE_SET_ASSIGNED_NOTICE_SECONDS: "0" }).scaleSets.assignedNoticeMs).toBe(0);
    expect(loadConfig({ ...base, SCALE_SET_ASSIGNED_NOTICE_SECONDS: " 240 " }).scaleSets.assignedNoticeMs).toBe(240_000);
    expect(loadConfig({ ...base, SCALE_SET_ASSIGNED_NOTICE_SECONDS: "3600" }).scaleSets.assignedNoticeMs).toBe(3_600_000);
    for (const bad of ["-1", "3601", "1.5", "soon"]) expect(() => loadConfig({ ...base, SCALE_SET_ASSIGNED_NOTICE_SECONDS: bad })).toThrow("SCALE_SET_ASSIGNED_NOTICE_SECONDS");
  });

  test("the other settings are refused when they are not what they may be", () => {
    expect(() => loadConfig({ ...base, SCALE_SET_CLAIM_AFTER_TAKE_BACK: "maybe" })).toThrow(ConfigError);
    expect(loadConfig({ ...base, SCALE_SET_CLAIM_AFTER_TAKE_BACK: "register" }).scaleSets.claimAfterTakeBack).toBe("register");
    expect(loadConfig({ ...base, SCALE_SET_RENEW_POLL: "false" }).scaleSets.renewPollOnCapacityChange).toBe(false);
    expect(() => loadConfig({ ...base, SCALE_SET_NAME_PREFIX: "has space" })).toThrow("SCALE_SET_NAME_PREFIX");
  });
});
