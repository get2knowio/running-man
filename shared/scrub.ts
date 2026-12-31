/** Masking credentials in free text, shared by the server, the worker's log and the evidence scan. No I/O. */

/** Host tokens issued from 0.4.0 carry this prefix, so that one can be recognised wherever it turns up. */
export const HOST_TOKEN_PREFIX = "rmh_";

const SECRET_SOURCES = [
  // An installation token can be of several parts, each to be masked.
  String.raw`\bgh[oprsu]_[A-Za-z0-9_]+(?:[.-][A-Za-z0-9_-]+)*`,
  String.raw`\bgithub_pat_[A-Za-z0-9_]+`,
  String.raw`rmpair1\.[A-Za-z0-9_-]+`,
  String.raw`\brmh_[A-Za-z0-9_-]{20,}`,
  String.raw`\bBearer +[A-Za-z0-9._~+/=-]{20,}`,
  // The scheme a registration token travels under to the Actions service (011). The token itself is 29 plain
  // letters and digits and cannot be told from other text, so it is masked by the word in front of it.
  String.raw`\bRemoteAuth +[A-Za-z0-9._~+/=-]{8,}`,
  // A signed token of three parts standing alone (the admin and queue tokens of the Actions service): all of it.
  String.raw`\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}`,
  String.raw`-----BEGIN [A-Z ]*PRIVATE KEY-----`,
  // A JIT configuration, or anything else long and unbroken. Rules of dashes are not.
  String.raw`(?=[A-Za-z0-9+/_=-]{100})(?=[-_=+/]*[A-Za-z0-9])[A-Za-z0-9+/_=-]{100,}`,
];

const secretPattern = () => new RegExp(SECRET_SOURCES.join("|"), "g");

/** Masks anything that looks like a credential in free text. */
export function scrubText(text: string): string {
  return text.replace(secretPattern(), "[redacted]");
}

/** Whether a line holds something that looks like a credential. */
export const holdsSecret = (line: string): boolean => secretPattern().test(line);
