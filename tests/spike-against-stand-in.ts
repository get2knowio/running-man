/**
 * The spike script as a process of its own, with every request sent to a stand-in on a local socket
 * instead of GitHub (011, T014). Used by tests/integration/scale-set-spike-process.test.ts and to
 * produce specs/011-scale-sets/evidence/spike-sample.md. The script itself has no such switch: this
 * file is the only way to point it anywhere else.
 *
 *   SPIKE_STAND_IN=http://127.0.0.1:<port> bun tests/spike-against-stand-in.ts <the script's arguments>
 */
import { main } from "../scripts/scale-set-spike";

const standIn = process.env.SPIKE_STAND_IN ?? "";
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(standIn)) {
  console.error("SPIKE_STAND_IN must be the local address of a stand-in.");
  process.exit(2);
}

/** Whatever host a request names, it goes to the stand-in. Nothing leaves the machine. */
const toStandIn = (url: string, init?: RequestInit): Promise<Response> => {
  const asked = new URL(url);
  return fetch(`${standIn}${asked.pathname}${asked.search}`, init);
};

/** The stand-in names its own local address for the Actions service: only that one is taken in place of GitHub's hosts. */
const onlyStandIn = (address: string): string | null => (address.startsWith(`${standIn}/`) ? null : "it is not the stand-in's");

process.exit(await main(process.argv.slice(2), process.env, { fetch: toStandIn, serviceAddressRefusal: onlyStandIn, target: "a local stand-in" }));
