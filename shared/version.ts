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
