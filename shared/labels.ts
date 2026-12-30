/** Label, image reference and runner name rules (data-model.md). No I/O. */
import { hasEngineSuffix, isReservedLabel } from "./offerings";

export const DEFAULT_DEPLOYMENT_LABEL = "running-man-mac";
export const DEFAULT_RUNNER_IMAGE = "ghcr.io/actions/actions-runner:latest";

export const LABEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
// Starts with an alphanumeric so it can never be read as a command-line flag.
const IMAGE_REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._\/:@-]{0,254}$/;

/** The form every runner label must have, whoever's runner it names. */
export const isValidLabelForm = (label: unknown): label is string => typeof label === "string" && LABEL_PATTERN.test(label);

export function isValidDeploymentLabel(label: unknown): label is string {
  if (typeof label !== "string" || !LABEL_PATTERN.test(label)) return false;
  return !isReservedLabel(label) && !hasEngineSuffix(label);
}

/** The most extra labels one host may have. With the five every runner carries: 13, far inside GitHub's limit. */
export const MAX_EXTRA_LABELS = 8;
/** The most labels a runner of ours is ever registered with: the five of `labelsOf` and a host's extra labels. */
export const MAX_RUNNER_LABELS = 5 + MAX_EXTRA_LABELS;
/**
 * What GitHub accepts for one just-in-time runner: `labels` of `POST /repos/{owner}/{repo}/actions/runners/generate-jitconfig`
 * has `minItems: 1`, `maxItems: 100` ("Minimum items: 1. Maximum items: 100."). Read on 2026-12-27 in GitHub's published
 * OpenAPI description of the REST API (github/rest-api-description, api.github.com, version 1.1.4), from which the reference
 * page https://docs.github.com/en/rest/actions/self-hosted-runners#create-configuration-for-a-just-in-time-runner-for-a-repository
 * is generated. Read, not tried: that a runner registered with 13 labels takes a job naming the last one is left to
 * the live checks A-20 and A-21, which have not been run.
 */
export const GITHUB_JIT_LABEL_LIMIT = 100;

/** The names GitHub gives its own runners (`ubuntu-latest`, `macos-15`, `windows-11-arm`, …): a job naming one is GitHub's. */
const GITHUB_HOSTED_PATTERN = /^(ubuntu|macos|windows)-/i;
export const isGitHubHostedName = (label: string): boolean => GITHUB_HOSTED_PATTERN.test(label);

export type ExtraLabelProblem = "form" | "reserved" | "github_hosted";

/** Why one label cannot be an extra label of any host, whatever the other hosts are; null when it can. */
export function extraLabelProblem(label: unknown): ExtraLabelProblem | null {
  if (typeof label !== "string" || !LABEL_PATTERN.test(label)) return "form";
  if (isReservedLabel(label) || hasEngineSuffix(label)) return "reserved";
  if (isGitHubHostedName(label)) return "github_hosted";
  return null;
}

/** Said wherever an extra label is refused for its form, for being reserved, or for being a name of GitHub's own runners. */
export const EXTRA_LABEL_RULE =
  "An extra label must be 1-64 letters, digits, '.', '_' or '-', starting with a letter or digit; not one Running Man assigns itself (self-hosted, linux, macOS, windows, ARM64, ARM, X64, docker-container, tart-vm, linux-engine, sbx-sandbox, proxmox-vm, or anything ending in -engine); and not a name of GitHub's own runners (ubuntu-…, macos-…, windows-…).";

/** Said wherever a label is refused for its form or for being reserved. */
export const LABEL_RULE =
  "The label must be 1-64 letters, digits, '.', '_' or '-', starting with a letter or digit, and not one Running Man assigns itself (self-hosted, linux, macOS, windows, ARM64, ARM, X64, docker-container, tart-vm, linux-engine, sbx-sandbox, proxmox-vm, or anything ending in -engine).";

/** A host's name: 1-64 characters once trimmed, with no control character. */
export function isValidHostName(name: unknown): name is string {
  if (typeof name !== "string") return false;
  const trimmed = name.trim();
  // eslint-disable-next-line no-control-regex
  return trimmed.length >= 1 && trimmed.length <= 64 && !/[\u0000-\u001f\u007f]/.test(trimmed);
}

export function isValidImageRef(ref: unknown): ref is string {
  return typeof ref === "string" && IMAGE_REF_PATTERN.test(ref);
}

const NAME_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

function hostSlug(displayName: string): string {
  const slug = displayName
    .toLowerCase()
    .replace(/\.local$/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24)
    .replace(/-+$/, "");
  return slug || "host";
}

export function generateRunnerName(
  displayName: string,
  randomBytes: (size: number) => Uint8Array = (size) => crypto.getRandomValues(new Uint8Array(size))
): string {
  const suffix = Array.from(randomBytes(6), (byte) => NAME_ALPHABET[byte % NAME_ALPHABET.length]).join("");
  return `rm-${hostSlug(displayName)}-${suffix}`;
}

export const RUNNER_NAME_PATTERN = /^rm-[a-z0-9-]{1,60}$/;
export const RUNNER_ID_PATTERN = /^rnr_[A-Za-z0-9_-]{1,64}$/;
