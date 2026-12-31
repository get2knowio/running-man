import { describe, expect, test } from "bun:test";
import { ConfigError, loadConfig, ONE_AT_A_TIME_GAPS } from "./config";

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

const on = { ...base, SCALE_SETS: "true" };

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
      // The owner's decision of 2026-12-31: every scale set is told the free places of its kind. No turns.
      offer: "all",
      offerTurnMs: 10_000,
      // An assigned job is always started first: nothing gives way unless it is asked for.
      yieldInTurn: false,
    });
  });

  test("how free slots are shared between organizations: the rule, the length of a turn, and whether a job gives way", () => {
    for (const rule of ["one_at_a_time", "all", "turns", "all_then_turns"]) expect(loadConfig({ ...on, SCALE_SET_OFFER: rule }).scaleSets.offer).toBe(rule as never);
    expect(() => loadConfig({ ...on, SCALE_SET_OFFER: "everyone" })).toThrow("SCALE_SET_OFFER");
    expect(loadConfig({ ...on, SCALE_SET_OFFER_TURN_SECONDS: "30" }).scaleSets.offerTurnMs).toBe(30_000);
    expect(loadConfig({ ...on, SCALE_SET_OFFER_TURN_SECONDS: "1" }).scaleSets.offerTurnMs).toBe(1_000);
    for (const bad of ["0", "601", "2.5", "soon"]) expect(() => loadConfig({ ...on, SCALE_SET_OFFER_TURN_SECONDS: bad })).toThrow("SCALE_SET_OFFER_TURN_SECONDS");
    expect(loadConfig({ ...on, SCALE_SET_OFFER: "one_at_a_time", SCALE_SET_YIELD: "in_turn" }).scaleSets.yieldInTurn).toBe(true);
    expect(loadConfig({ ...on, SCALE_SET_YIELD: "never" }).scaleSets.yieldInTurn).toBe(false);
    expect(() => loadConfig({ ...on, SCALE_SET_YIELD: "always" })).toThrow("SCALE_SET_YIELD");
  });

  test("giving way belongs to turns: with any rule but one_at_a_time it is ignored, and the start is told", () => {
    for (const offer of [undefined, "all", "turns", "all_then_turns"]) {
      const config = loadConfig({ ...on, ...(offer ? { SCALE_SET_OFFER: offer } : {}), SCALE_SET_YIELD: "in_turn" }).scaleSets;
      expect(config.yieldInTurn).toBe(false);
      expect(config.warnings.join(" ")).toContain("SCALE_SET_YIELD=in_turn");
    }
    expect(loadConfig(on).scaleSets.warnings).toEqual([]);
  });

  test("choosing one_at_a_time is told what it is: stricter, slower, and with gaps that are known and open", () => {
    const { warnings } = loadConfig({ ...on, SCALE_SET_OFFER: "one_at_a_time" }).scaleSets;
    expect(warnings).toEqual([ONE_AT_A_TIME_GAPS]);
    expect(ONE_AT_A_TIME_GAPS).toContain("not the default");
    expect(ONE_AT_A_TIME_GAPS).toContain("Known gaps");
  });

  test("the time after which a job with no runner is a finding: whole seconds from 0 (never) to an hour", () => {
    expect(loadConfig({ ...on, SCALE_SET_ASSIGNED_NOTICE_SECONDS: "0" }).scaleSets.assignedNoticeMs).toBe(0);
    expect(loadConfig({ ...on, SCALE_SET_ASSIGNED_NOTICE_SECONDS: " 240 " }).scaleSets.assignedNoticeMs).toBe(240_000);
    expect(loadConfig({ ...on, SCALE_SET_ASSIGNED_NOTICE_SECONDS: "3600" }).scaleSets.assignedNoticeMs).toBe(3_600_000);
    for (const bad of ["-1", "3601", "1.5", "soon"]) expect(() => loadConfig({ ...on, SCALE_SET_ASSIGNED_NOTICE_SECONDS: bad })).toThrow("SCALE_SET_ASSIGNED_NOTICE_SECONDS");
  });

  test("the other settings are refused when they are not what they may be", () => {
    expect(() => loadConfig({ ...on, SCALE_SET_CLAIM_AFTER_TAKE_BACK: "maybe" })).toThrow(ConfigError);
    expect(loadConfig({ ...on, SCALE_SET_CLAIM_AFTER_TAKE_BACK: "register" }).scaleSets.claimAfterTakeBack).toBe("register");
    expect(loadConfig({ ...on, SCALE_SET_RENEW_POLL: "false" }).scaleSets.renewPollOnCapacityChange).toBe(false);
    expect(() => loadConfig({ ...on, SCALE_SET_NAME_PREFIX: "has space" })).toThrow("SCALE_SET_NAME_PREFIX");
  });

  test("with SCALE_SETS unset a setting of scale sets that cannot be read does not stop the server: it is said and the defaults are used", () => {
    const typos: Array<[string, string]> = [
      ["SCALE_SET_OFFER", "everyone"],
      ["SCALE_SET_OFFER_TURN_SECONDS", "0"],
      ["SCALE_SET_YIELD", "always"],
      ["SCALE_SET_ASSIGNED_NOTICE_SECONDS", "soon"],
      ["SCALE_SET_IDLE_WITHDRAW_SECONDS", "-1"],
      ["SCALE_SET_GAP_NOTICE_SECONDS", "1.5"],
      ["SCALE_SET_CLAIM_AFTER_TAKE_BACK", "maybe"],
      ["SCALE_SET_NAME_PREFIX", "has space"],
    ];
    const defaults = loadConfig(base).scaleSets;
    expect(defaults.warnings).toEqual([]);
    for (const [name, value] of typos) {
      for (const unset of [{}, { SCALE_SETS: "false" }, { SCALE_SETS: "TRUE" }]) {
        const config = loadConfig({ ...base, ...unset, [name]: value }).scaleSets;
        expect({ ...config, warnings: [] as string[] }).toEqual(defaults);
        expect(config.warnings).toHaveLength(1);
        expect(config.warnings[0]).toContain(name);
        expect(config.warnings[0]).toContain("SCALE_SETS is not set");
      }
      // The same mistake with the feature on stops the start, as before.
      expect(() => loadConfig({ ...on, [name]: value })).toThrow(name);
    }
    // And what can be read while it is off says nothing and changes nothing that runs.
    expect(loadConfig({ ...base, SCALE_SET_OFFER: "one_at_a_time" }).scaleSets.warnings).toEqual([]);
  });
});
