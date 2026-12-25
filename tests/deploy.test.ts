import { expect, test } from "bun:test";

/** Caddy logs the request it sent upstream, headers included, when a response is cut short. */
test("the reference proxy keeps every secret header it sets out of its log", async () => {
  const caddyfile = await Bun.file(new URL("../deploy/Caddyfile", import.meta.url)).text();
  const secretHeaders = [...caddyfile.matchAll(/header_up\s+([\w-]+)\s+\{\$\w*SECRET\w*\}/g)].map((match) => match[1]!);
  expect(secretHeaders).toEqual(["X-Forward-Auth-Secret"]);
  for (const header of secretHeaders) expect(caddyfile).toContain(`request>headers>${header} delete`);
  // The operator's password stops at the proxy.
  expect(caddyfile).toContain("header_up -Authorization");
});
