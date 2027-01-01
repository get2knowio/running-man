/**
 * Writes specs/011-scale-sets/evidence/spike-sample.md: the report of one whole run of the spike
 * script, as a process, against the stand-in on a local socket. It shows the report's form. It is
 * no observation of GitHub.
 *
 *   bun tests/spike-sample.ts
 */
import { copyFileSync } from "fs";
import { join } from "path";
import { QUICK, ROOT, standIn } from "./spike-process-support";

const world = standIn();
const { child } = await world.run([...world.base, ...QUICK]);
const code = await child.exited;
if (code === 0) copyFileSync(world.reportPath, join(ROOT, "specs/011-scale-sets/evidence/spike-sample.md"));
await world.stop();
console.log(code === 0 ? "specs/011-scale-sets/evidence/spike-sample.md written" : `the run ended with ${code}; nothing written`);
process.exit(code);
