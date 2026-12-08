/**
 * Entry tokens — the typed, data-only evidence the workflow leaves behind.
 *
 * What: the five entry kinds (gate decision, plan event, proof event, tool audit, reconciliation event), their data
 * types, and one compiled pi-schema validator per kind.
 * Why: every workflow verb is exactly one commit, and that commit carries a typed, data-only entry so a human can
 * audit "what was decided, under which signal key, with which payload, against which plan text" without reading
 * task internals or trusting a model's prose. Phase conversations get the same treatment for the one effect a model
 * performs there: `ToolAudit` records each audited tool call where it ran. `defineEntry` carries no runtime schema,
 * so each kind's schema is compiled here and exported — that is what makes "missing `planDigest`" or "missing
 * `kind`" a mechanical rejection at the writer and in the tests, instead of a review finding.
 * Depends on: the signal payload schemas and the proof verdict type, plus pi-durable's entry DSL and pi-schema.
 * Consumers: the controller verbs and PROVE (append on the root conversation), the audit wrap (append in the phase
 * conversation), `composition/reconcile.ts` (sole reconciliation writer), and UI projections (read).
 */
import { defineEntry, type JsonObject } from "@earendil-works/pi-durable";
import { bool, compile, map, nullable, num, obj, oneOf, opt, str, union, unknown } from "@earendil-works/pi-schema";
import type { ProofVerdict } from "./proof.ts";
import {
  HumanInterventionSchema,
  PromoteRequestSchema,
  RetryRequestSchema,
  SpecApprovalSchema,
  StartRequestSchema,
  type SignalPayload,
} from "./signals.ts";

/**
 * The nine controller verbs, verbatim. A gate decision names the verb that wrote it, so an audit trail reads
 * "`approve` delivered this payload under this key" instead of "some signal arrived".
 */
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
 * One verb invocation: the plan it acted on, the verb, the signal key it used, the payload it delivered verbatim,
 * and the digest of the plan text the decision was made against.
 *
 * Why `planDigest` is required even for the abort pair: the entry is the only record of what an abort decided, and a
 * receipt that cannot name the plan bytes it aborted is exactly as unverifiable as an approval that cannot (Z3).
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
 * One tool call a phase's audit wrap journaled, in the phase conversation it ran in.
 *
 * Why: GREEN's coding tools are the only place a model changes the worktree, so what it called (with which
 * arguments) and what came back is evidence a human can inspect without trusting the transcript. The arguments are
 * stored verbatim: for a write that includes the content, which is the point of the audit (collapsing them to a
 * path/sha/size triple is D12, deferred).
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
 * One reconciliation pass, appended on the root conversation when a job ends without a trustworthy promotion receipt.
 *
 * Why an entry and not a document: reconciliation is a repair observation, not job state — the job is already
 * terminal — and a document family for it would be a second durable truth to keep consistent with git (Z4).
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

/** The schemas behind the compiled validators: closed objects, so an unknown field is a rejection. */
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

const PlanEventSchema = obj({
  planId: str({ minLength: 1 }),
  event: oneOf(["committed", "amended"]),
  at: num(),
});

const ProofEventSchema = obj({
  planId: str({ minLength: 1 }),
  verdict: oneOf(["passed", "failed", "inconclusive"]),
  attempt: num(),
  at: num(),
});

const ToolAuditSchema = obj({
  phase: str({ minLength: 1 }),
  tool: str({ minLength: 1 }),
  callId: str({ minLength: 1 }),
  arguments: map(unknown()),
  outcome: obj({ isError: bool(), summary: str() }),
  at: num(),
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
 * The compiled validators, one per entry kind. They are the mechanical half of R-1.6: a writer (or a test) can
 * reject a value before it is appended, and the failing `path` names the missing field.
 */
export const GateDecisionValidator = compile(GateDecisionSchema);
export const PlanEventValidator = compile(PlanEventSchema);
export const ProofEventValidator = compile(ProofEventSchema);
export const ToolAuditValidator = compile(ToolAuditSchema);
export const ReconciliationEventValidator = compile(ReconciliationEventSchema);
