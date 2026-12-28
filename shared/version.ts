import pkg from "../package.json";

export const VERSION: string = pkg.version;

/** The oldest worker that reconciles. An older one is never given anything to start. */
export const MIN_RECONCILING_WORKER = "0.4.0";

export function supportsReconcile(version: string | null | undefined): boolean {
  const parse = (text: string) => /^(\d+)\.(\d+)\.(\d+)/.exec(text)?.slice(1).map(Number);
  const given = version ? parse(version) : undefined;
  if (!given) return false;
  const needed = parse(MIN_RECONCILING_WORKER)!;
  for (let i = 0; i < 3; i++) {
    if (given[i] !== needed[i]) return given[i]! > needed[i]!;
  }
  return true;
}

/** The first worker that keeps itself in the managed layout and can replace itself (009 increment A). */
export const MIN_SELF_UPDATING_WORKER = "0.8.0";

const parts = (text: string): number[] | null => /^(\d+)\.(\d+)\.(\d+)$/.exec(text)?.slice(1).map(Number) ?? null;

/** -1, 0 or 1 as `a` is before, the same as, or after `b`; null when either is not MAJOR.MINOR.PATCH. */
export function compareVersions(a: string, b: string): -1 | 0 | 1 | null {
  const [left, right] = [parts(a), parts(b)];
  if (!left || !right) return null;
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return left[i]! < right[i]! ? -1 : 1;
  }
  return 0;
}
