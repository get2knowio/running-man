/**
 * The launch secrets this process holds, and the one place where text that leaves a launch method — towards
 * the log, the journal or the server — is cleared of them. A method is handed the one-job configuration as a
 * value; whatever it then says, throws or returns passes through `scrub` before anyone else reads it, so a
 * method that puts the value in an error cannot leak it, and a new method cannot forget to redact.
 */
export const REDACTED = "[redacted]";
/** A run of this many characters of a secret is enough to be removed: an error text may carry only part of one. */
const WINDOW = 16;

export interface Secrets {
  /**
   * Held from the claim until its launch has ended and said everything it will say. `open` are values that
   * are no secret though the secret may contain them: the runner's name and id.
   */
  hold(secret: string, open?: readonly string[]): () => void;
  scrub(text: string): string;
  /** Every string in a value, however deep. The value itself is not changed. */
  scrubbed<T>(value: T): T;
}

/** The text a base64 value stands for, when it is one: the one-job configuration is, and a method may decode it. */
function decoded(secret: string): string | null {
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(secret)) return null;
  const text = Buffer.from(secret, "base64").toString("utf8");
  return text.length >= WINDOW && !text.includes("\uFFFD") ? text : null;
}

/** Where `text` shares a run of `WINDOW` or more characters with `secret`: [from, to) pairs. A shorter secret only whole. */
function found(text: string, secret: string, open: readonly string[]): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  if (secret.length === 0) return ranges;
  for (let at = text.indexOf(secret); at >= 0; at = text.indexOf(secret, at + secret.length)) ranges.push([at, at + secret.length]);
  if (secret.length < WINDOW) return ranges;
  const windows = new Set<string>();
  // A run that lies wholly inside something that is no secret — the runner's name, which the decoded
  // configuration carries and every log line begins with — is not a part of the secret to look for.
  for (let i = 0; i + WINDOW <= secret.length; i++) {
    const window = secret.slice(i, i + WINDOW);
    if (!open.some((known) => known.includes(window))) windows.add(window);
  }
  for (let i = 0; i + WINDOW <= text.length; i++) if (windows.has(text.slice(i, i + WINDOW))) ranges.push([i, i + WINDOW]);
  return ranges;
}

/**
 * The text with every range replaced, runs that touch as one. All secrets are looked for in the text as it
 * was: two secrets that begin alike must not hide each other's ends.
 */
function without(text: string, ranges: Array<[number, number]>): string {
  if (ranges.length === 0) return text;
  ranges.sort((a, b) => a[0] - b[0]);
  let out = "";
  let kept = 0;
  let [from, to] = ranges[0]!;
  for (const [start, end] of ranges.slice(1)) {
    if (start <= to) to = Math.max(to, end);
    else {
      out += text.slice(kept, from) + REDACTED;
      kept = to;
      [from, to] = [start, end];
    }
  }
  return out + text.slice(kept, from) + REDACTED + text.slice(to);
}

export function createSecrets(): Secrets {
  /** Each secret with the forms of it that are looked for. */
  const held = new Map<string, { forms: string[]; open: readonly string[] }>();
  const scrub = (text: string): string => {
    const ranges: Array<[number, number]> = [];
    for (const { forms, open } of held.values()) for (const form of forms) ranges.push(...found(text, form, open));
    return without(text, ranges);
  };
  const scrubbed = <T>(value: T): T => {
    if (held.size === 0) return value;
    if (typeof value === "string") return scrub(value) as T;
    if (Array.isArray(value)) return value.map((item) => scrubbed(item)) as T;
    if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype)
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, scrubbed(item)])) as T;
    return value;
  };
  return {
    hold(secret, open = []) {
      const other = decoded(secret);
      held.set(secret, { forms: other ? [secret, other] : [secret], open });
      return () => void held.delete(secret);
    },
    scrub,
    scrubbed,
  };
}
