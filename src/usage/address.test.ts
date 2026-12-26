import { describe, expect, test } from "bun:test";
import { isForbiddenAddress, isForbiddenHost } from "./address";

describe("addresses a usage address may not be", () => {
  test.each([
    "127.0.0.1", "127.8.9.10", "0.0.0.0", "0.1.2.3", "169.254.169.254", "169.254.0.1", "224.0.0.1", "255.255.255.255",
    "::1", "::", "fe80::1", "febf::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:169.254.169.254", "::127.0.0.1",
    "64:ff9b::7f00:1", "[::1]", "fe80::1%eth0", "not-an-address", "",
  ])("%s is refused", (address) => {
    expect(isForbiddenAddress(address)).toBe(true);
  });

  test.each(["192.168.1.20", "10.0.0.5", "172.16.4.4", "100.64.0.1", "93.184.216.34", "fd00::20", "2001:db8::1", "::ffff:192.168.1.20", "64:ff9b::c0a8:114"])(
    "%s is allowed: a machine of the operator's may have a private address",
    (address) => {
      expect(isForbiddenAddress(address)).toBe(false);
    }
  );

  test("a host is refused by name or by address before anything is resolved", () => {
    for (const url of ["https://localhost/u", "https://LOCALHOST./u", "https://api.localhost/u", "https://127.0.0.1/u", "https://2130706433/u", "https://0x7f.1/u", "https://[::1]/u", "https://[::ffff:127.0.0.1]/u", "https://169.254.169.254/latest", "https://[fe80::1]/u"]) {
      expect([url, isForbiddenHost(new URL(url).hostname)]).toEqual([url, true]);
    }
    for (const url of ["https://usage.example/u", "https://192.168.1.20:8443/u", "https://[fd00::20]/u", "https://nas.lan/u"]) {
      expect([url, isForbiddenHost(new URL(url).hostname)]).toEqual([url, false]);
    }
  });
});
