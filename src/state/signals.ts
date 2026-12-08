/**
 * Signal tokens — every human decision the workflow accepts, as typed durable signals, and their derived keys.
 *
 * What: the five `espec.*` signals with pi-schema payloads, the `SignalPayload` union a `GateDecision` records, and
 * the two pure key functions every gate and every verb use.
 * Why: gates are not prompt strings a model may soften; they are `defineSignal` tokens delivered under a
 * deterministic key that both sides derive from committed receipts, so a verb and a sleeping task cannot disagree
 * about the address (D3/D5). One planId is one job lifecycle, so keys derive from the planId alone plus the gate's
 * entry counter: entry 1 is the plan key, and a re-opened gate sleeps on `attemptSignalKey(planId, entry)` with the
 * entry read from the receipt. These two functions are the only place in `src/` that builds a gate key.
 * Depends on: pi-durable's signal DSL and pi-schema. Consumers: the controller verbs (deliver), the JobTask and the
 * phase tasks (park and read), and `entries.ts` (the `GateDecision` payload type and its validator).
 */
import { bool, num, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { defineSignal } from "@earendil-works/pi-durable";

/**
 * The plan-gate payload: who asked for the job to start, and when they asked.
 *
 * The payload schemas are exported inside the zone (not through the barrel) so `entries.ts` can validate a
 * `GateDecision` payload against exactly the shape the signal delivers, instead of a second copy that could drift.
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
 * The spec gate's decision on the RED evidence, carrying the digest of the plan the human approved.
 *
 * Why the digest is required rather than optional: the approval freezes a plan, and a receipt that cannot name the
 * bytes it froze lets an amendment slip between the approval and the freeze (Z3). A disapproval carries the digest
 * of what it rejected.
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
 * The key of one entry of a plan's gate: the planId and the gate's committed entry number.
 *
 * Why the entry is in the key: a re-opened gate must be addressable separately from the entry it replaces, and the
 * number comes from the receipt both the sleeping task and the delivering verb read, so no coordination is needed.
 * Distinct planIds and distinct entries therefore differ, and delivery is idempotent per entry.
 */
export function attemptSignalKey(planId: string, entry: number): string {
  return `${planId}#${entry}`;
}

/**
 * The key of a plan's first gate entry: the plan signal key of D5.
 *
 * By construction it is `attemptSignalKey(planId, 1)` — §5's "plan key" is the entry-1 key that `StartRequest`
 * uses and that `SpecApproval` uses on a gate's first entry, so there is one key vocabulary, not two.
 */
export function planSignalKey(planId: string): string {
  return attemptSignalKey(planId, 1);
}
