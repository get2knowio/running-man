/**
 * Everything an operator reads from the worker's commands on a Mac, in eight configurations of
 * that Mac, and every command the worker ran to say it. Used to hold the macOS worker to what
 * release 0.5.1 printed and ran, and that release to what 0.5.0 did (worker/darwin-compat.test.ts).
 *
 * `root` is the source tree to drive: this one, or a checkout of another release when the
 * recorded transcript is made (see worker/testdata/README.md).
 *
 * The pairing code reaches `pair` the way the release takes it: read by the worker (0.8.0 on, where
 * a code on the command line is refused), or as the argument a release before 0.8.0 expected
 * (`codeAsArgument`). The transcript names the command `pair <pairing>` either way, as recorded.
 */
export async function darwinTranscript(root: string, codeAsArgument = false): Promise<string[]> {
  const { createHarness, selectRepo } = await import(`${root}/tests/support`);
  const { cli, pairingToken } = await import(`${root}/worker/harness`);
  const { main } = await import(`${root}/worker/main`);
  const { FakeMac } = await import(`${root}/worker/testing`);

  // The image `check` measures when none is named: this tree's default, or GitHub's own in a release before it had one.
  const IMAGE: string = await import(`${root}/shared/runner-image`).then(
    (module) => module.DEFAULT_RUNNER_IMAGE,
    () => "ghcr.io/actions/actions-runner:latest"
  );
  const variants: Array<[string, (mac: any) => void]> = [
    ["native", () => {}],
    ["intel", (mac) => (mac.host = { hwOptionalArm64: null, unameM: "x86_64", procTranslated: null, chip: "Intel(R) Core(TM) i7" })],
    ["rosetta", (mac) => (mac.host.procTranslated = "1")],
    ["engine-x86", (mac) => (mac.engine.Architecture = "x86_64")],
    ["engine-remote", (mac) => (mac.endpoint = "tcp://10.0.0.5:2375")],
    ["engine-down", (mac) => mac.failures.set("docker info", "Cannot connect to the Docker daemon")],
    ["image-amd64", (mac) => (mac.images[IMAGE] = { local: null, remote: ["amd64"] })],
    ["binary-x86", (mac) => (mac.binary = { uname: "x86_64", elf: " 3e 00" })],
  ];
  /** What differs from run to run and says nothing: identifiers, times, temporary paths, the release number. */
  const scrub = (text: string) =>
    text
      .replace(/rmh_[A-Za-z0-9_-]+/g, "rmh_<token>")
      .replace(/host_[A-Za-z0-9_-]{16}/g, "host_<id>")
      .replace(/\/tmp\/[^\s"']+/g, "<tmp>")
      .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>")
      .replace(/\b1[67]\d{11}\b/g, "<ms>")
      .replace(/rm-probe-[0-9a-f]{8}/g, "rm-probe-<tag>")
      .replace(/probe_[0-9a-f]{12}/g, "probe_<tag>")
      .replace(/\b0\.[456]\.\d\b/g, "<version>");

  const lines: string[] = [];
  for (const [name, change] of variants) {
    const h = createHarness({ pollHoldMs: 30 });
    await selectRepo(h);
    const mac = new FakeMac();
    change(mac);
    const c = cli(h, mac);
    const run = async (argv: string[], pairing?: string) => {
      c.out.length = 0;
      c.err.length = 0;
      const code =
        pairing === undefined ? await main(argv, c.io) : codeAsArgument ? await main([...argv, pairing], c.io) : await main(argv, { ...c.io, readCode: async () => pairing });
      lines.push(`## ${name}: ${[...argv, ...(pairing === undefined ? [] : ["<pairing>"])].join(" ")} -> ${code}`);
      for (const line of c.out) lines.push(`out| ${scrub(line)}`);
      for (const line of c.err) lines.push(`err| ${scrub(line)}`);
    };
    await run(["status"]);
    await run(["check"]);
    await run(["check", "--image", "amd64/ubuntu:24.04"]);
    await run(["limit"]);
    await run(["limit", "2"]);
    await run(["pair"], await pairingToken(h));
    await run(["pair"], "rmpair1.again");
    await run(["status"]);
    await run(["limit", "9"]);
    await run(["service", "status"]);
    await run(["cleanup", "--yes"]);
    await run(["bogus"]);
    await run(["unpair"]);
    await run(["status"]);
    // Everything above is what the script ran when 0.5.0 was recorded.
    const original = mac.calls.length;
    // What 0.5.1 added: the limits and the hardening of each runner, set on the Mac. A release
    // before it answers each of these with its usage text.
    await run(["resources"]);
    await run(["hardening"]);
    await run(["resources", "--cpus", "2", "--memory", "4g"]);
    await run(["limit", "8"]);
    await run(["hardening", "off"]);
    await run(["check"]);
    await run(["status"]);
    await run(["resources", "--cpus", "64"]);
    await run(["resources", "--clear"]);
    await run(["hardening", "on"]);
    lines.push(`## ${name}: commands`);
    for (const call of mac.calls.slice(0, original)) lines.push(`cmd| ${scrub(call.argv.join(" "))}`);
    lines.push(`## ${name}: commands of the rest`);
    for (const call of mac.calls.slice(original)) lines.push(`cmd| ${scrub(call.argv.join(" "))}`);
  }
  return lines;
}

if (import.meta.main) {
  const [root, form] = process.argv.slice(2);
  for (const line of await darwinTranscript(root ?? `${import.meta.dir}/..`, form === "--code-as-argument")) console.log(line);
  process.exit(0);
}
