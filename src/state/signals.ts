/**
 * Signal tokens — every human decision the workflow accepts, as typed durable signals.
 *
 * Why: gates are not prompt strings a model may soften; they are `defineSignal` tokens with a
 * pi-schema payload, delivered on a deterministic key and parked on by a task (decisions D3/D5).
 * One planId is one job lifecycle, so plan-scoped keys derive from the planId alone; the JobTask
 * is reached through `PlanDoc[planId].jobTaskId`.
 *
 * Depends on: pi-durable's signal DSL and pi-schema. Consumers: the controller verbs (deliver),
 * the JobTask and phase tasks (park and read), and the GateDecision entry data type.
 */
import { bool, num, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { defineSignal } from "@earendil-works/pi-durable";

const StartRequestSchema = obj({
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

const SpecApprovalSchema = obj({
  approved: bool(),
  note: opt(str({ description: "Why the human approved or rejected the RED evidence." })),
});

/** The spec gate's decision on the RED evidence. */
export type SpecApprovalValue = Static<typeof SpecApprovalSchema>;

export const SpecApproval = defineSignal({
  name: "espec.spec-approval",
  version: 1,
  schema: SpecApprovalSchema,
});

const PromoteRequestSchema = obj({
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

const RetryRequestSchema = obj({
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

const HumanInterventionSchema = obj({
  instruction: str({ description: "What the human wants the parked job to do next." }),
});

/** The only way out of a `needs-human` park. */
export type HumanInterventionValue = Static<typeof HumanInterventionSchema>;

export const HumanIntervention = defineSignal({
  name: "espec.human-intervention",
  version: 1,
  schema: HumanInterventionSchema,
});

/** Every gate payload: what a GateDecision entry references verbatim. */
export type SignalPayload =
  | StartRequestValue
  | SpecApprovalValue
  | PromoteRequestValue
  | RetryRequestValue
  | HumanInterventionValue;

/**
 * The deterministic key of a plan-scoped signal: the planId itself. Delivering "any planId, any
 * gate" is therefore one derivable address, and no key needs coordination between verbs and tasks.
 */
export function planSignalKey(planId: string): string {
  return planId;
}

/** The key of a signal addressed to one attempt of a plan's run, e.g. a human answering a failed prove. */
export function attemptSignalKey(planId: string, attempt: number): string {
  return `${planId}#${attempt}`;
}
