/**
 * Signal tokens — every human decision the workflow accepts, plus the two pure key functions that are the only place
 * in `src/` a gate key is built.
 */
import { bool, num, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { defineSignal } from "@earendil-works/pi-durable";

/**
 * The plan-gate payload. These schemas are exported inside the zone only, so `entries.ts` validates a payload against
 * exactly the shape the signal delivers rather than a copy that could drift.
 */
export const StartRequestSchema = obj({
  by: str({ description: "Who asked for the job to start." }),
  at: num({ description: "When they asked, in wall-clock milliseconds." }),
});

/** Ask a parked plan-gate to begin the RED phase. */
export type StartRequestValue = Static<typeof StartRequestSchema>;

export const StartRequest = defineSignal({
  name: "espec.start-request",
  version: 1,
  schema: StartRequestSchema,
});

/**
 * The spec gate's decision on the RED evidence, carrying the digest of the plan the human approved: a receipt that
 * cannot name the bytes it froze lets an amendment slip between approval and freeze (Z3).
 */
export const SpecApprovalSchema = obj({
  approved: bool(),
  note: opt(str({ description: "Why the human approved or rejected the RED evidence." })),
  planDigest: str({ minLength: 1, description: "Digest of the plan text the decision is about." }),
});

/** The spec gate's decision on the RED evidence. */
export type SpecApprovalValue = Static<typeof SpecApprovalSchema>;

export const SpecApproval = defineSignal({
  name: "espec.spec-approval",
  version: 1,
  schema: SpecApprovalSchema,
});

/** The promote-gate payload: permission to run the one landing effect that finishes the job. */
export const PromoteRequestSchema = obj({
  by: str({ description: "Who authorised the promotion." }),
});

/** Permission to run the git effect that finishes the job. */
export type PromoteRequestValue = Static<typeof PromoteRequestSchema>;

export const PromoteRequest = defineSignal({
  name: "espec.promote-request",
  version: 1,
  schema: PromoteRequestSchema,
});

/** What a retry re-runs. Extending this set is a signal version bump. */
const RETRY_SCOPES = ["red", "green", "prove"] as const;

export const RetryRequestSchema = obj({
  scope: oneOf(RETRY_SCOPES),
});

export type RetryScope = Static<typeof RetryRequestSchema>["scope"];

/** Re-run one phase of the current job, journaled as a gate decision. */
export type RetryRequestValue = Static<typeof RetryRequestSchema>;

export const RetryRequest = defineSignal({
  name: "espec.retry-request",
  version: 1,
  schema: RetryRequestSchema,
});

/** The only way out of a `needs-human` park: a human instruction, verbatim. */
export const HumanInterventionSchema = obj({
  instruction: str({ description: "What the human wants the parked job to do next." }),
});

/** The only way out of a `needs-human` park. */
export type HumanInterventionValue = Static<typeof HumanInterventionSchema>;

export const HumanIntervention = defineSignal({
  name: "espec.human-intervention",
  version: 1,
  schema: HumanInterventionSchema,
});

/** Every gate payload: what a `GateDecision` entry references verbatim. */
export type SignalPayload =
  | StartRequestValue
  | SpecApprovalValue
  | PromoteRequestValue
  | RetryRequestValue
  | HumanInterventionValue;

/**
 * The key of one entry of a plan's gate: the planId and the gate's committed entry number, which both the sleeping
 * task and the delivering verb read from the receipt, so delivery is idempotent per entry.
 */
export function attemptSignalKey(planId: string, entry: number): string {
  return `${planId}#${entry}`;
}

/** The key of a plan's first gate entry: by construction `attemptSignalKey(planId, 1)`, so there is one key
 * vocabulary, not two. */
export function planSignalKey(planId: string): string {
  return attemptSignalKey(planId, 1);
}
