/** Label, image reference and runner name rules (data-model.md). No I/O. */
import { isReservedLabel } from "./offerings";

export const DEFAULT_DEPLOYMENT_LABEL = "running-man-mac";
export const DEFAULT_RUNNER_IMAGE = "ghcr.io/actions/actions-runner:latest";

export const LABEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
// Starts with an alphanumeric so it can never be read as a command-line flag.
const IMAGE_REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._\/:@-]{0,254}$/;

/** The form every runner label must have, whoever's runner it names. */
export const isValidLabelForm = (label: unknown): label is string => typeof label === "string" && LABEL_PATTERN.test(label);

export function isValidDeploymentLabel(label: unknown): label is string {
  if (typeof label !== "string" || !LABEL_PATTERN.test(label)) return false;
  return !isReservedLabel(label);
}

/** Said wherever a label is refused for its form or for being reserved. */
export const LABEL_RULE =
  "The label must be 1-64 letters, digits, '.', '_' or '-', starting with a letter or digit, and not one Running Man assigns itself (self-hosted, linux, macOS, windows, ARM64, ARM, X64, docker-container, tart-vm).";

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
