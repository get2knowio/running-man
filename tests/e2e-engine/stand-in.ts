/**
 * What the engine finds on PATH in the end-to-end suite instead of `docker`,
 * `sysctl` and the other host tools: it hands its command line, its standard
 * input and its environment to the test process, which answers as the fake Mac.
 */
const [tool, ...args] = process.argv.slice(2);
const stdin = process.stdin.isTTY ? "" : await Bun.stdin.text();
const response = await fetch(process.env.RM_STAND_IN_URL!, {
  method: "POST",
  body: JSON.stringify({ argv: [tool, ...args], stdin, env: process.env }),
});
const result = (await response.json()) as { exitCode: number; stdout: string; stderr: string };
process.stdout.write(result.stdout);
process.stderr.write(result.stderr);
process.exit(result.exitCode);
