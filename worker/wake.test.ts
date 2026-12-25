import { describe, expect, test } from "bun:test";
import { createWakeDetector } from "./wake";
import { FakeMac } from "./testing";

describe("wake detection", () => {
  const detector = () => {
    const mac = new FakeMac();
    return { mac, wake: createWakeDetector(mac.clocks, 5000, 30000) };
  };

  test("says nothing while time passes normally", () => {
    const { mac, wake } = detector();
    for (let i = 0; i < 5; i++) {
      mac.elapse(5000);
      expect(wake.check()).toBeNull();
    }
  });

  test("reports how long the wall clock ran on its own, once", () => {
    const { mac, wake } = detector();
    mac.elapse(5000);
    mac.sleep(600_000);
    expect(wake.check()).toBe(600_000);
    expect(wake.check()).toBeNull();
  });

  test("also believes a timer that fired very late", () => {
    const { mac, wake } = detector();
    mac.elapse(120_000);
    expect(wake.check()).toBe(115_000);
  });

  test("ignores a gap under the threshold", () => {
    const { mac, wake } = detector();
    mac.sleep(29_000);
    expect(wake.check()).toBeNull();
  });
});
