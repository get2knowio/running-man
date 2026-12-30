/**
 * Whom a waiting job waits for (`askOf`): the one classification behind the Availability card, the
 * repositories table and Activity. Table-tested over label sets; nothing here is a table of providers.
 */
import { describe, expect, test } from "bun:test";
import { askOf, asksForOwn, classifyLabels, type KnownDestination } from "./cloud";
import { isGitHubHostedName } from "./labels";
import { isReservedLabel } from "./offerings";

const ARM = ["self-hosted", "linux", "ARM64", "docker-container", "mini-1", "fleet"];
const X64 = ["self-hosted", "linux", "X64", "docker-container", "mini-2", "fleet"];
const OWN = [ARM, X64];
const HOSTED: KnownDestination = { id: "dst_hosted", name: "GitHub ARM", kind: "github_hosted", labels: ["ubuntu-24.04-arm"] };
const FORGE: KnownDestination = { id: "dst_forge", name: "Forge", kind: "provider", labels: ["forge-4vcpu-ubuntu-2404-arm"] };
const DEPOT: KnownDestination = { id: "dst_depot", name: "Depot", kind: "provider", labels: ["depot-large", "Linux"] };
const DESTINATIONS = [HOSTED, FORGE, DEPOT];
const knowledge = { isReserved: isReservedLabel, isGitHubHostedName };
const ask = (labels: string[], own = OWN, destinations = DESTINATIONS) => askOf(labels, own, destinations, knowledge);

describe("whom a waiting job waits for", () => {
  test.each([
    // (a) own runners, and a host offers it.
    [["self-hosted"], "own", null],
    [["self-hosted", "linux", "ARM64", "mini-1"], "own", null],
    [["MINI-2", "x64", "Self-Hosted"], "own", null],
    [["self-hosted", "fleet"], "own", null],
    [["linux", "ARM64"], "own", null],
    [["mini-1"], "own", null],
    // (b) own runners, and no host offers it.
    [["self-hosted", "linux", "ARM64", "some-host"], "no_host", null],
    [["self-hosted", "macOS", "ARM64"], "no_host", null],
    [["self-hosted", "windows"], "no_host", null],
    [["self-hosted", "mini-1", "X64"], "no_host", null],
    [["macOS", "ARM64"], "no_host", null],
    [["mini-1", "gpu"], "no_host", null],
    [["self-hosted", "ubuntu-latest"], "no_host", null],
    [["self-hosted", "forge-2vcpu-ubuntu-2404-arm"], "no_host", null],
    // (c) a declared destination: exactly its labels, or another label of the same provider.
    [["ubuntu-24.04-arm"], "cloud", "GitHub ARM"],
    [["forge-4vcpu-ubuntu-2404-arm"], "cloud", "Forge"],
    [["forge-2vcpu-ubuntu-2404-arm"], "cloud", "Forge"],
    [["FORGE-16vcpu-ubuntu-2204"], "cloud", "Forge"],
    [["linux", "depot-large"], "cloud", "Depot"],
    [["depot-small"], "cloud", "Depot"],
    // (c) GitHub's own runners, by the names GitHub gives them: the GitHub-hosted destination when one is declared.
    [["ubuntu-latest"], "cloud", "GitHub ARM"],
    [["macos-15"], "cloud", "GitHub ARM"],
    [["windows-11-arm"], "cloud", "GitHub ARM"],
    // (d) neither.
    [["forge"], "unknown", null],
    [["mini-11"], "unknown", null],
    [["my-org-8core"], "unknown", null],
    [["gpu"], "unknown", null],
    [[], "unknown", null],
  ] as const)("%j → %s (%s)", (labels, kind, cloudName) => {
    const found = ask([...labels]);
    expect([found.kind, found.cloudName]).toEqual([kind, cloudName]);
    expect(asksForOwn(found)).toBe(kind === "own" || kind === "no_host");
  });

  test("with no destination declared, only GitHub's own names are cloud runners, and they are GitHub's", () => {
    expect(ask(["ubuntu-latest"], OWN, [])).toEqual({ kind: "cloud", destinationId: null, cloudName: "GitHub" });
    expect(ask(["macos-15-xlarge"], OWN, [])).toEqual({ kind: "cloud", destinationId: null, cloudName: "GitHub" });
    // No provider is built in: its label is one Running Man does not know until a destination is declared.
    expect(ask(["forge-2vcpu-ubuntu-2404-arm"], OWN, []).kind).toBe("unknown");
    expect(ask(["forge-2vcpu-ubuntu-2404-arm"], OWN, [FORGE])).toEqual({ kind: "cloud", destinationId: "dst_forge", cloudName: "Forge" });
  });

  test("a larger runner of GitHub's has a name the organization chose: it is known once declared as the GitHub-hosted destination", () => {
    const larger: KnownDestination = { ...HOSTED, labels: ["my-org-8core"] };
    expect(ask(["my-org-8core"], OWN, [larger])).toEqual({ kind: "cloud", destinationId: "dst_hosted", cloudName: "GitHub ARM" });
  });

  test("no host paired: a job that names self-hosted still waits for own runners, and none offers it", () => {
    expect(ask(["self-hosted", "linux", "ARM64"], []).kind).toBe("no_host");
    expect(ask(["ubuntu-latest"], []).kind).toBe("cloud");
    expect(ask(["mini-1"], []).kind).toBe("unknown");
  });

  test("a destination that holds exactly the labels keeps its meaning, as when the job was first classified", () => {
    const both: KnownDestination = { id: "dst_both", name: "Both", kind: "provider", labels: ["self-hosted", "burst"] };
    expect(ask(["burst", "self-hosted"], OWN, [both])).toEqual({ kind: "cloud", destinationId: "dst_both", cloudName: "Both" });
    expect(classifyLabels(["burst", "self-hosted"], OWN, [{ ...both, declaredArch: "unstated" }])).toBe("dst:dst_both");
  });

  test("what is stored for spend is not widened: only a destination's exact labels are its minutes", () => {
    expect(classifyLabels(["forge-2vcpu-ubuntu-2404-arm"], OWN, DESTINATIONS.map((entry) => ({ ...entry, declaredArch: "unstated" as const })))).toBe("other");
  });

  test("a word shorter than three letters, or a label with no word before a dash, names no provider", () => {
    const short: KnownDestination = { id: "dst_s", name: "Short", kind: "provider", labels: ["xl-arm", "big"] };
    expect(ask(["xl-x64"], OWN, [short]).kind).toBe("unknown");
    expect(ask(["bigger"], OWN, [short]).kind).toBe("unknown");
  });
});
