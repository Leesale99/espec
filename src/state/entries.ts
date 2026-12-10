/**
 * Entry tokens — the typed, data-only evidence the workflow leaves behind, so a human can audit what was decided
 * under which key, against which plan bytes, without reading task internals.
 */
import { defineEntry, type JsonObject } from "@earendil-works/pi-durable";
import { compile, nullable, num, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";
import type { ProofVerdict } from "./proof.ts";
import {
  HumanInterventionSchema,
  PromoteRequestSchema,
  RetryRequestSchema,
  SpecApprovalSchema,
  StartRequestSchema,
  type SignalPayload,
} from "./signals.ts";

/** The nine controller verbs, verbatim: a gate decision names the verb that wrote it. */
export const GATE_VERBS = [
  "commitPlan",
  "amendPlan",
  "start",
  "approve",
  "promote",
  "retry",
  "intervene",
  "abortJob",
  "cancelPlan",
] as const;

export type GateVerb = (typeof GATE_VERBS)[number];

/**
 * One verb invocation: the plan, the verb, the key, the payload delivered verbatim, and the digest of the plan text
 * decided about — required even for the abort pair, which is otherwise unverifiable (Z3).
 */
export type GateDecisionData = {
  planId: string;
  verb: GateVerb;
  /** Deterministic signal key; `planSignalKey(planId)` for entry 1, `attemptSignalKey(planId, entry)` after. */
  key: string;
  /** The delivered payload, or null for verbs that only record intent (`abortJob`, `cancelPlan`). */
  payload: SignalPayload | null;
  planDigest: string;
};

/** A plan was admitted or amended; the PlanDoc holds the content itself. */
export type PlanEventData = {
  planId: string;
  event: "committed" | "amended";
  at: number;
};

/** A proof verdict was reached, announced so the root conversation can render it. */
export type ProofEventData = {
  planId: string;
  verdict: ProofVerdict;
  attempt: number;
  at: number;
};

/**
 * One tool call a phase's audit wrap journaled, with its arguments verbatim: enough evidence to inspect what a model
 * did to the worktree without trusting the transcript (collapsing to a path/sha/size triple is D12, deferred).
 */
export type ToolAuditData = {
  /** The role pack whose wrap journaled the call, e.g. `green`. */
  phase: string;
  /** The tool that ran, by its registered name. */
  tool: string;
  /** The engine's call id, so an audit entry can be matched to its tool-result entry. */
  callId: string;
  /** The validated arguments the tool executed with. */
  arguments: JsonObject;
  /** Whether the result was an error, and a one-line excerpt of its output. */
  outcome: { isError: boolean; summary: string };
  at: number;
};

/** What reconciliation found between a receipt and the target branch (Z4). */
export const RECONCILIATION_KINDS = [
  "consistent",
  "landed-unreceipted",
  "target-diverged",
  "unknown",
] as const;

export type ReconciliationKind = (typeof RECONCILIATION_KINDS)[number];

/**
 * One reconciliation pass: an entry rather than a document because reconciliation is a repair observation, not job
 * state, and a family for it would be a second durable truth to keep consistent with git (Z4).
 */
export type ReconciliationEventData = {
  planId: string;
  kind: ReconciliationKind;
  /** The target branch's head the pass observed (git commit sha). */
  targetHead: string;
  /** The tip the promotion receipt named, when the job has one. */
  receiptTip?: string;
  /** The tip of the source branch the pass observed, when it still exists. */
  sourceTip?: string;
  at: number;
};

/** The two schemas behind the compiled validators: closed objects, so an unknown field is a rejection. */
const GateDecisionSchema = obj({
  planId: str({ minLength: 1 }),
  verb: oneOf(GATE_VERBS),
  key: str({ minLength: 1 }),
  // `anyOf` over the five payload shapes: an untagged union is checked branch by branch, which is what a payload
  // recorded verbatim needs — `defineSignal` has already validated it on delivery.
  payload: nullable(
    union([StartRequestSchema, SpecApprovalSchema, PromoteRequestSchema, RetryRequestSchema, HumanInterventionSchema]),
  ),
  planDigest: str({ minLength: 1 }),
});

const ReconciliationEventSchema = obj({
  planId: str({ minLength: 1 }),
  kind: oneOf(RECONCILIATION_KINDS),
  targetHead: str({ minLength: 1 }),
  receiptTip: opt(str()),
  sourceTip: opt(str()),
  at: num(),
});

export const GateDecision = defineEntry<GateDecisionData>("espec.gate-decision");
export const PlanEvent = defineEntry<PlanEventData>("espec.plan-event");
export const ProofEvent = defineEntry<ProofEventData>("espec.proof-event");
export const ToolAudit = defineEntry<ToolAuditData>("espec.tool-audit");
export const ReconciliationEvent = defineEntry<ReconciliationEventData>("espec.reconciliation-event");

/**
 * The compiled validators for the kinds checked in code: a writer (or a test) rejects a value before it is appended,
 * and the failing `path` names the missing field (R-1.6).
 */
export const GateDecisionValidator = compile(GateDecisionSchema);
export const ReconciliationEventValidator = compile(ReconciliationEventSchema);
