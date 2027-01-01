/**
 * The early native check of one offering: measured on the host, judged here for that offering's
 * architecture (004 research R10; 008 FR-019). Never a substitute for a launch's own.
 */
import { CHECK_RESEND_MS, classify, ENGINE_CHECK_EVERY_MS, HELD_CHECK_RESEND_MS } from "../../shared/recovery";
import type { ChecksRequest } from "../../shared/protocol";
import { parseIsolation } from "../../shared/isolation";
import { parseFacts } from "../../shared/verification";
import { appendHostEvent, listHostEvents } from "../db/host-events";
import { getHost, storeCheck, storeIsolation, requestCheck, type Host } from "../db/hosts";
import { getSettings } from "../db/settings";
import { AppError, type Core } from "./context";
import { applyVerdict, isImageUnread, noteCheckPassed, noteUnreadImage } from "./hold";
import { hasOwnGates, isKnown } from "../../shared/offerings";
import { checksItself, judge, offeringState, offeringStates, primaryOffering } from "./offerings";
import { checkArrived, checkOf, checkOffering, methodUnable, noteHostOs, othersUnchecked } from "./reconcile";

export function recordCheck(core: Core, host: Host, body: Record<string, unknown>): void {
  const { imageRef, trigger } = body as Partial<ChecksRequest>;
  if (typeof imageRef !== "string" || (trigger !== "requested" && trigger !== "image_changed")) {
    throw new AppError(400, "invalid_request", "Send `imageRef`, `verification` and `trigger`.");
  }
  const now = core.clock.now();
  // A worker older than 0.6.0 names no offering: it measured the only one it has.
  const named = (body as Partial<ChecksRequest>).offering;
  const offering = typeof named === "string" ? named.toLowerCase() : primaryOffering(core.db, host.id);
  const state = offeringState(core.db, host.id, offering);
  // What this release cannot judge is not judged.
  if (!isKnown(offering)) throw new AppError(409, "offering_not_supported", "This host is not asked to check that offering.");
  // A check of something the host does not offer is kept and shown — it is how an operator sees why
  // the host offers nothing (an engine or a machine of another architecture) — and decides nothing:
  // there is no desired state for it, and nothing is started for what is not offered.
  const offered = state !== null;
  // Measured for an image that is no longer the configured one: ask again.
  if (imageRef !== getSettings(core.db).runnerImage) return requestCheck(core.db, host.id, now);

  const facts = parseFacts(body.verification);
  if (facts.image.ref !== imageRef) facts.errors.push({ check: "image", message: "measured another image" });
  noteHostOs(core, host, facts.host);
  const verdict = judge(offering, facts);
  // Against the last check of the same offering: another offering's image is another image.
  const earlier = checkOf(core, host, offering);
  const before = earlier?.imageRef === imageRef ? earlier.facts.image.id : null;
  // A failure that may pass by itself is asked about again.
  const reason = verdict.reasons[0];
  let again: number | null = null;
  // A host that tests every sandbox before it is given a runner (a worker after 0.14.1) is not asked again by
  // the clock, held or passing: it makes its full check when something changes, and sends it unasked.
  const unasked = checksItself(state, facts.measured);
  if (reason && isImageUnread(reason) && offered) again = noteUnreadImage(core, host.id, offering, reason, facts.image.id);
  // A held kind is measured again by itself, seldom: its check may make and remove test machines.
  else if (reason && reason.code === "offering_held") again = unasked ? null : now + HELD_CHECK_RESEND_MS;
  else if (reason && classify(reason.code) === "transient") again = now + CHECK_RESEND_MS;
  // A kind whose separation is measured by stand-ins on a timer (an older worker's, and a macOS guest's) is
  // measured again by itself while it passes too: a job is started only on a test a few minutes old (such a
  // host holds the kind once its last test is too old).
  else if (!reason && offered && hasOwnGates(offering) && !unasked) again = now + ENGINE_CHECK_EVERY_MS;
  // The check of another kind that is measured again by itself stays due when this one asks for nothing, or for later.
  for (const state of offeringStates(core.db, host.id)) {
    const other = state.key !== offering && hasOwnGates(state.key) && !checksItself(state) ? checkOf(core, host, state.key) : null;
    if (other) again = Math.min(again ?? Infinity, other.at + ENGINE_CHECK_EVERY_MS);
  }
  // The latest check of each other offering is kept beside this one; of what the host has never offered, nothing is.
  const also = { ...(host.lastCheck?.also ?? {}) };
  const last = host.lastCheck ? checkOffering(core, host) : null;
  if (last !== null && last !== offering) also[last] = { imageRef: host.lastCheck!.imageRef, facts: host.lastCheck!.facts, trigger: host.lastCheck!.trigger, at: host.lastCheckAt! };
  delete also[offering];
  for (const key of Object.keys(also)) if (!offeringState(core.db, host.id, key)) delete also[key];
  storeCheck(core.db, host.id, { imageRef, facts, trigger, ...(typeof named === "string" ? { offering } : {}), ...(Object.keys(also).length ? { also } : {}) }, now, again);
  core.sent.delete(`check:${host.id}`);
  checkArrived(core, host.id, offering);
  // The host's other offerings are checked in turn, each before anything is started for it.
  if (othersUnchecked(core, getHost(core.db, host.id)!, offering)) requestCheck(core.db, host.id, now);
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
  // A kind whose launch method cannot answer fails every check the same way until it answers: that is one
  // event when it begins, not one at every check that is asked for meanwhile.
  const code = verdict.pass ? null : verdict.reasons[0]!.code;
  const sameAsLast = () => {
    const last = listHostEvents(core.db, host.id, { limit: 50 })
      .reverse()
      .find((event) => (event.type === "check_passed" || event.type === "check_failed") && (event.detail.offering ?? null) === (typeof named === "string" ? offering : null));
    return last?.type === "check_failed" && last.detail.code === code && last.detail.imageId === facts.image.id;
  };
  const repeated = !verdict.pass && methodUnable(getHost(core.db, host.id)!, offering) && sameAsLast();
  if (!repeated) appendHostEvent(core.db, host.id, verdict.pass ? "check_passed" : "check_failed", now, {
    imageRef,
    imageId: facts.image.id,
    ...(typeof named === "string" ? { offering } : {}),
    ...(isolation ? { isolation: isolation.result } : {}),
    ...(verdict.pass ? {} : { code: verdict.reasons[0]!.code, observed: verdict.reasons[0]!.observed }),
  });
  core.log[verdict.pass ? "info" : "warn"]("preflight", { hostId: host.id, pass: verdict.pass, code: verdict.reasons[0]?.code });
  if (offered) {
    if (verdict.pass) noteCheckPassed(core, host.id, offering);
    applyVerdict(core, host, offering, verdict, facts.image.id);
  }
  core.bus.publish();
  core.kick();
}
