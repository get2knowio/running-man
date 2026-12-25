import { createHash, randomBytes, timingSafeEqual } from "crypto";

export const randomSecret = (bytes: number) => randomBytes(bytes).toString("base64url");

export const randomId = (prefix: string) => `${prefix}_${randomBytes(12).toString("base64url")}`;

/** For high-entropy random secrets only (tokens, codes), never passwords. */
export const hashSecret = (secret: string) => createHash("sha256").update(secret).digest("hex");

export function constantTimeEqual(a: string, b: string): boolean {
  return timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
}
