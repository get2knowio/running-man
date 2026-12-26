/** The early native-ARM64 check: measured on the Mac, judged here (research R10). Never a substitute for a launch's own. */
import { CHECK_RESEND_MS, classify } from "../../shared/recovery";
import type { ChecksRequest } from "../../shared/protocol";
import { parseIsolation } from "../../shared/isolation";
import { evaluate, parseFacts } from "../../shared/verification";
import { appendHostEvent } from "../db/host-events";
import { storeCheck, storeIsolation, requestCheck, type Host } from "../db/hosts";
import { getSettings } from "../db/settings";
import { AppError, type Core } from "./context";
import { applyVerdict, isImageUnread, noteCheckPassed, noteUnreadImage } from "./hold";

export function recordCheck(core: Core, host: Host, body: Record<string, unknown>): void {
  const { imageRef, trigger } = body as Partial<ChecksRequest>;
  if (typeof imageRef !== "string" || (trigger !== "requested" && trigger !== "image_changed")) {
    throw new AppError(400, "invalid_request", "Send `imageRef`, `verification` and `trigger`.");
  }
  const now = core.clock.now();
  // Measured for an image that is no longer the configured one: ask again.
  if (imageRef !== getSettings(core.db).runnerImage) return requestCheck(core.db, host.id, now);

  const facts = parseFacts(body.verification);
  if (facts.image.ref !== imageRef) facts.errors.push({ check: "image", message: "measured another image" });
  const verdict = evaluate(facts);
  const before = host.lastCheck?.imageRef === imageRef ? host.lastCheck.facts.image.id : null;
  // A failure that may pass by itself is asked about again.
  const reason = verdict.reasons[0];
  let again: number | null = null;
  if (reason && isImageUnread(reason)) again = noteUnreadImage(core, host.id, reason, facts.image.id);
  else if (reason && classify(reason.code) === "transient") again = now + CHECK_RESEND_MS;
  storeCheck(core.db, host.id, { imageRef, facts, trigger }, now, again);
  core.sent.delete(`check:${host.id}`);
  // Recorded and shown; it decides nothing. How many runners run together is the operator's choice.
  const isolation = parseIsolation(body.isolation);
  if (isolation) {
    storeIsolation(core.db, host.id, isolation, now);
    if (isolation.result !== host.isolation?.result) {
      core.log[isolation.result === "isolated" ? "info" : "warn"]("isolation_measured", { hostId: host.id, result: isolation.result });
    }
  }

  if (before && facts.image.id && before !== facts.image.id) {
    appendHostEvent(core.db, host.id, "image_changed", now, { from: before, to: facts.image.id });
  }
  appendHostEvent(core.db, host.id, verdict.pass ? "check_passed" : "check_failed", now, {
    imageRef,
    imageId: facts.image.id,
    ...(isolation ? { isolation: isolation.result } : {}),
    ...(verdict.pass ? {} : { code: verdict.reasons[0]!.code, observed: verdict.reasons[0]!.observed }),
  });
  core.log[verdict.pass ? "info" : "warn"]("preflight", { hostId: host.id, pass: verdict.pass, code: verdict.reasons[0]?.code });
  if (verdict.pass) noteCheckPassed(core, host.id);
  applyVerdict(core, host, verdict, facts.image.id);
  core.bus.publish();
  core.kick();
}
