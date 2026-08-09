import { afterEach, describe, expect, test } from "bun:test";
import { getAuthMode } from "./auth";

const environmentKeys = [
  "FORWARD_AUTH_ENABLED",
] as const;

const originalEnvironment = Object.fromEntries(
  environmentKeys.map((key) => [key, process.env[key]])
);

function clearAuthEnvironment() {
  for (const key of environmentKeys) {
    delete process.env[key];
  }
}

afterEach(() => {
  clearAuthEnvironment();
  for (const [key, value] of Object.entries(originalEnvironment)) {
    if (value !== undefined) process.env[key] = value;
  }
});

describe("authentication configuration", () => {
  test("enables forward auth without GitHub credentials", () => {
    clearAuthEnvironment();
    process.env.FORWARD_AUTH_ENABLED = "true";

    expect(getAuthMode()).toBe("forward");
  });

  test("requires forward auth to enter the application", () => {
    clearAuthEnvironment();

    expect(getAuthMode()).toBe("none");
  });
});
