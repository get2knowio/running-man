import { describe, expect, test } from "bun:test";
import { createKeychain, KEYCHAIN_SERVICE } from "./keychain";
import { FakeMac } from "./testing";

const TOKEN = `rmh_${"t".repeat(43)}`;

describe("keychain", () => {
  test("stores through standard input, so the token is never on a command line", async () => {
    const mac = new FakeMac();
    const keychain = createKeychain(mac);
    await keychain.write("host_1", TOKEN);
    expect(await keychain.read("host_1")).toBe(TOKEN);
    await keychain.remove("host_1");
    expect(await keychain.read("host_1")).toBeNull();
    for (const call of mac.calls) expect(call.argv.join(" ")).not.toContain(TOKEN);
    expect(mac.calls[0]).toEqual({
      argv: ["/usr/bin/security", "-i"],
      env: undefined,
      stdin: `add-generic-password -U -s ${KEYCHAIN_SERVICE} -a host_1 -w ${TOKEN}\n`,
    });
    expect(mac.calls[1]!.argv).toEqual(["/usr/bin/security", "find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", "host_1", "-w"]);
    expect(mac.calls[3]!.argv).toEqual(["/usr/bin/security", "delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", "host_1"]);
  });

  test("fails clearly, without quoting the secret, when macOS does not keep it", async () => {
    const mac = new FakeMac();
    mac.keychainFailure = `security: could not run add-generic-password -w ${TOKEN}: User interaction is not allowed.`;
    const error = await createKeychain(mac)
      .write("host_1", TOKEN)
      .then(() => null, (e: Error) => e);
    expect(error!.message).toContain("did not keep the credential");
    expect(error!.message).not.toContain(TOKEN);
  });

  test("refuses, before running anything, a token or account that would be read as part of the command", async () => {
    const mac = new FakeMac();
    for (const bad of ["a b\ndelete-keychain", "a\n", 'a"b', "a'b", "a b", "a\\b", "$(id)", "a;b", ""]) {
      await expect(createKeychain(mac).write("host_1", bad)).rejects.toThrow("unexpected shape");
      await expect(createKeychain(mac).write(bad, TOKEN)).rejects.toThrow("unexpected shape");
    }
    expect(mac.calls).toHaveLength(0);
  });
});
