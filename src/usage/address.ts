/**
 * Which addresses a usage address may never be: the server itself and its own link.
 * A usage document is produced on a machine of the operator's, which in a home network
 * has a private address, so private ranges are allowed. Loopback, link-local (where a
 * cloud host's metadata service lives), unspecified and multicast addresses are not:
 * nothing that produces a usage document is ever there. No I/O.
 */
import { isIP } from "net";

function ipv4Octets(address: string): number[] | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  const octets = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : NaN));
  return octets.every((octet) => octet >= 0 && octet <= 255) ? octets : null;
}

function forbiddenV4(octets: readonly number[]): boolean {
  const [a, b] = octets as [number, number];
  // "This network", loopback, link-local, multicast and what lies beyond it.
  return a === 0 || a === 127 || (a === 169 && b === 254) || a >= 224;
}

/** The eight groups of an IPv6 address, or null when it is not one. */
function ipv6Groups(address: string): number[] | null {
  let text = address;
  const zone = text.indexOf("%");
  if (zone !== -1) text = text.slice(0, zone);
  // A dotted quad at the end stands for two groups.
  const lastColon = text.lastIndexOf(":");
  const tail = text.slice(lastColon + 1);
  if (tail.includes(".")) {
    const octets = ipv4Octets(tail);
    if (!octets) return null;
    text = `${text.slice(0, lastColon + 1)}${((octets[0]! << 8) | octets[1]!).toString(16)}:${((octets[2]! << 8) | octets[3]!).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const groups = (half: string) => (half === "" ? [] : half.split(":").map((group) => (/^[0-9a-f]{1,4}$/i.test(group) ? parseInt(group, 16) : NaN)));
  const head = groups(halves[0]!);
  const rest = halves.length === 2 ? groups(halves[1]!) : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const all = [...head, ...Array<number>(halves.length === 2 ? missing : 0).fill(0), ...rest];
  return all.every((group) => Number.isInteger(group)) ? all : null;
}

/** Whether an IP address, as text, is one a usage address may not be. Anything that is not an IP address is forbidden too. */
export function isForbiddenAddress(address: string): boolean {
  const text = address.startsWith("[") && address.endsWith("]") ? address.slice(1, -1) : address;
  const kind = isIP(text.includes("%") ? text.slice(0, text.indexOf("%")) : text);
  if (kind === 4) {
    const octets = ipv4Octets(text);
    return !octets || forbiddenV4(octets);
  }
  if (kind !== 6) return true;
  const groups = ipv6Groups(text);
  if (!groups) return true;
  const embedded = (from: number) => [groups[from]! >> 8, groups[from]! & 255, groups[from + 1]! >> 8, groups[from + 1]! & 255];
  const leadingZeros = groups.slice(0, 5).every((group) => group === 0);
  // Unspecified and loopback, an IPv4 address written as IPv6 (mapped or compatible), and the translation prefix 64:ff9b::/96.
  if (leadingZeros && (groups[5] === 0xffff || groups[5] === 0)) {
    if (groups[5] === 0 && groups[6] === 0 && groups[7]! <= 1) return true;
    return forbiddenV4(embedded(6));
  }
  if (groups[0] === 0x64 && groups[1] === 0xff9b && groups.slice(2, 6).every((group) => group === 0)) return forbiddenV4(embedded(6));
  // Link-local fe80::/10 and multicast ff00::/8.
  return (groups[0]! & 0xffc0) === 0xfe80 || (groups[0]! & 0xff00) === 0xff00;
}

/** Whether the host of a URL, as `URL.hostname` gives it, is refused before anything is resolved: this machine by name or by address. */
export function isForbiddenHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (host === "") return true;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  return isIP(bare) !== 0 && isForbiddenAddress(bare);
}

/** Whether the host is written as an address rather than a name. */
export function isAddressHost(hostname: string): boolean {
  const bare = hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
  return isIP(bare) !== 0;
}
