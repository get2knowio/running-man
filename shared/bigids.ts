/**
 * Integers that do not fit a JavaScript number, kept as digit strings (011, FR-006). No I/O.
 *
 * GitHub's scale set messages carry `runnerRequestId` and `workflowRunId` as 64-bit integers
 * (`actions/scaleset` `types.go:49`, `:55`), and the request ids are sent back as JSON numbers when
 * jobs are taken (`session_client.go:282`). `JSON.parse` rounds an integer above 2^53, which would
 * take another job than the one announced. So these fields never become numbers here.
 */

export class BigIdError extends Error {}

/** The largest value a signed 64-bit integer holds. */
export const INT64_MAX = "9223372036854775807";
const DIGITS = /^(0|[1-9][0-9]*)$/;

/** Whether the text is a non-negative integer a signed 64-bit field can hold, written without sign or leading zero. */
export function isBigId(value: unknown): value is string {
  if (typeof value !== "string" || !DIGITS.test(value)) return false;
  return value.length < INT64_MAX.length || (value.length === INT64_MAX.length && value <= INT64_MAX);
}

/** Whether a digit string is above what a JavaScript number holds exactly. */
export function exceedsSafeInteger(id: string): boolean {
  const max = String(Number.MAX_SAFE_INTEGER);
  return id.length > max.length || (id.length === max.length && id > max);
}

const WHITESPACE = new Set([" ", "\t", "\n", "\r"]);

/**
 * Parses JSON, with the named members read as digit strings wherever they appear as an integer or
 * as an array of integers. Everything else is read as `JSON.parse` reads it.
 *
 * - A leading byte order mark is skipped (`client.go:1128`).
 * - A named member that is already a string, or `null`, is left as it is.
 * - A named member that is negative, fractional, written with an exponent or too large for 64 bits
 *   is refused: an id that cannot be sent back exactly must not be guessed at.
 * - Text inside a JSON string is never touched, so a body that is itself a string holding JSON
 *   (a message's `body`) is read by a second call.
 */
export function parseBigIds(text: string, fields: readonly string[]): unknown {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const wanted = new Set(fields);
  let out = "";
  let i = 0;

  const skipSpace = () => {
    const start = i;
    while (i < source.length && WHITESPACE.has(source[i]!)) i++;
    return source.slice(start, i);
  };
  /** The string token starting at `i`, quotes included. */
  const readString = (): string => {
    const start = i++;
    while (i < source.length && source[i] !== '"') i += source[i] === "\\" ? 2 : 1;
    if (i >= source.length) throw new BigIdError("The answer is not JSON: a string does not end.");
    return source.slice(start, ++i);
  };
  const readNumber = (): string => {
    const start = i;
    while (i < source.length && /[-+0-9.eE]/.test(source[i]!)) i++;
    return source.slice(start, i);
  };
  const quoted = (token: string, field: string): string => {
    if (!isBigId(token)) throw new BigIdError(`"${field}" is not a whole number that can be kept exactly.`);
    return `"${token}"`;
  };
  /** Copies one array whose numbers are ids; anything else inside it is refused. */
  const idList = (field: string) => {
    out += source[i++];
    for (;;) {
      out += skipSpace();
      const c = source[i];
      if (c === undefined) throw new BigIdError("The answer is not JSON: an array does not end.");
      if (c === "]") {
        out += source[i++];
        return;
      }
      if (c === ",") out += source[i++];
      else if (c === '"') out += readString();
      else if (c === "-" || (c >= "0" && c <= "9")) out += quoted(readNumber(), field);
      else throw new BigIdError(`"${field}" holds something that is not a number.`);
    }
  };

  while (i < source.length) {
    const c = source[i]!;
    if (c !== '"') {
      out += c;
      i++;
      continue;
    }
    const token = readString();
    out += token;
    const gap = skipSpace();
    out += gap;
    if (source[i] !== ":") continue;
    let name: unknown;
    try {
      name = JSON.parse(token);
    } catch {
      throw new BigIdError("The answer is not JSON: a member's name cannot be read.");
    }
    if (typeof name !== "string" || !wanted.has(name)) continue;
    out += source[i++];
    out += skipSpace();
    const v = source[i];
    if (v === "[") idList(name);
    else if (v === "-" || (v !== undefined && v >= "0" && v <= "9")) out += quoted(readNumber(), name);
    // A string, null, or anything else: left for JSON.parse, and for the decoder to judge.
  }
  try {
    return JSON.parse(out);
  } catch {
    throw new BigIdError("The answer is not JSON.");
  }
}

/** Reads a JSON array of integers as digit strings: the body of a request that takes jobs. */
export function parseIdArray(text: string): string[] {
  const value = (parseBigIds(`{"ids":${text.charCodeAt(0) === 0xfeff ? text.slice(1) : text}}`, ["ids"]) as { ids: unknown }).ids;
  if (!Array.isArray(value) || !value.every(isBigId)) throw new BigIdError("Not an array of whole numbers.");
  return value;
}

/** Writes a JSON array of numbers from digit strings, digit for digit. */
export function idArray(ids: readonly string[]): string {
  for (const id of ids) if (!isBigId(id)) throw new BigIdError("An id is not a whole number that can be sent exactly.");
  return `[${ids.join(",")}]`;
}
