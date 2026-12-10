/**
 * JobDoc — the supervisor's committed account of one plan's lifecycle: phases, gate receipts, the frozen
 * `approvedPlan`, runs, attempts, proof and promotion receipts, and the outcome.
 */
import { defineDocFamily, type ConversationId } from "@earendil-works/pi-durable";
import type { ReconciliationKind } from "./entries.ts";
import type { PlanContent } from "./plan.ts";
import type { ProofVerdict } from "./proof.ts";

/**
 * The job state machine, in loop order. `terminal` is deliberately absent: ending is an `outcome` recorded while
 * the job sits in its final phase, and `needs-human` is a phase because a park resumes a specific checkpoint.
 */
export const JOB_PHASES = [
  "plan-gate",
  "red",
  "spec-gate",
  "green",
  "prove",
  "promote-gate",
  "promote",
  "needs-human",
] as const;

export type JobPhase = (typeof JOB_PHASES)[number];

/** How a job ended. `needs-human` is a phase, not an outcome. */
export type JobOutcome = "proved" | "aborted";

/** One gate a human decision opened, recorded by the phase that consumed the signal. */
export type GateReceipt = {
  /** Deterministic key the gate signal was delivered under. */
  key: string;
  /** Which entry of that gate this decision answered: entry 1 is the plan key, entry n+1 the re-opened gate. */
  entry: number;
  /** When the gate consumed the signal (engine clock). */
  at: number;
};

/**
 * The plan frozen verbatim at spec approval, with the digest of the frozen text: a running job reads this, never
 * `PlanDoc` again, so a later `amendPlan` cannot change what is being built (D4/Z3).
 */
export type ApprovedPlan = {
  plan: PlanContent;
  /** Digest of `plan` as frozen, as the `PlanDoc` commit that wrote these bytes recorded it. */
  planDigest: string;
  /** When the freeze committed (engine clock). */
  frozenAt: number;
};

/** The spec gate's receipt: the gate receipt plus the decision and, when approved, the frozen plan. */
export type SpecApprovalReceipt = GateReceipt & {
  approved: boolean;
  note?: string;
  /** Present exactly when a freeze exists, i.e. when `approved` is true. */
  approvedPlan?: ApprovedPlan;
};

/** Why a job parked: a failed phase, a spent budget, a disapproval, or unsatisfied promote evidence. */
export type ParkReason = "failed" | "budget" | "disapproved" | "promote-unsatisfied";

/**
 * The park receipt: the park's entry counter (`round`, which moves one key outward per re-park) and the phase the
 * wake routes back to.
 */
export type ParkReceipt = {
  round: number;
  from: string;
  reason: ParkReason;
};

/** The gates that consume a human signal, by the phase that reads them. */
export type GateReceipts = {
  start?: GateReceipt;
  spec?: SpecApprovalReceipt;
  promote?: GateReceipt;
};

/**
 * The PROVE receipt the supervisor joined, as a reference: the verdict and its evidence location, never a
 * recomputation (D6). The `ProofDoc` member named by `doc` holds the per-check outcomes themselves.
 */
export type ProofReceipt = {
  verdict: ProofVerdict;
  /** The prove attempt whose evidence this is. */
  attempt: number;
  /** How many journaled check outcomes the proof holds for that attempt. */
  checks: number;
  /** The document family kind the evidence lives in. */
  doc: string;
  at: number;
};

/**
 * The PROMOTE receipt the supervisor joined: what the one external effect actually did. The effect is memo-keyed and
 * crash-safe by first-write-wins, so `preEffectTip`/`tip` are what let a rerun tell an applied effect from an unsent
 * one.
 */
export type PromoteReceipt = {
  /** The worktree branch that was promoted (the job branch, drained of its work). */
  branch: string;
  /** The branch the job landed into, normally the plan's `workspace.target`. */
  target: string;
  /** The commit the target branch points at after the effect. */
  tip: string;
  /** The commit the target branch pointed at before the effect. */
  preEffectTip: string;
  /** When the receipt committed (engine clock). */
  at: number;
};

/**
 * The divergence an aborted promotion left behind, in the `ReconciliationEvent` verdict shape (Z4): the read-only
 * verdict the abort observed, recorded in the commit that settles it aborted. `targetHead` may be `""` when the
 * probes failed, which is the honest `unknown` verdict, never a guess.
 */
export type JobDivergence = {
  /** The reconciliation verdict the abort's read-only probes produced. */
  kind: ReconciliationKind;
  /** The target branch's head the abort observed, or `""` when the probes could not read it. */
  targetHead: string;
  /** The tip a completed promotion receipt named, when one exists (an aborted promote has none). */
  receiptTip?: string;
  /** The tip of the source branch the abort observed, when it could read it. */
  sourceTip?: string;
  /** When the aborted settle committed (engine clock). */
  at: number;
};

/** One phase conversation run: the conversation/requestId registry of D1. */
export type PhaseRun = {
  phase: "red" | "green" | "prove";
  attempt: number;
  conversationId?: ConversationId;
  /** Deterministic requestId of the submission made in this run. */
  requestId?: string;
  startedAt: number;
  endedAt?: number;
};

/** Attempts spent per phase, the counters retry budgets are spent from. */
export type PhaseAttempts = {
  red: number;
  green: number;
  prove: number;
};

export type JobDocValue = {
  phase: JobPhase;
  gates: GateReceipts;
  /** The frozen plan; written beside the spec receipt in the freeze commit (R-7.6), so absent means no freeze. */
  approvedPlan: ApprovedPlan | null;
  /** The current park, whole-field: null when the job is not parked. */
  park: ParkReceipt | null;
  runs: PhaseRun[];
  attempts: PhaseAttempts;
  /** The last PROVE receipt the supervisor joined; absent until PROVE has run once. */
  proof?: ProofReceipt;
  /** The PROMOTE receipt the supervisor joined; absent until the effect has committed its outcome. */
  promotion?: PromoteReceipt;
  /** The divergence an aborted promotion left; written only when a `landed`/`unknown` abort settled the job. */
  divergence?: JobDivergence;
  outcome: JobOutcome | null;
};

export const JobDoc = defineDocFamily<JobDocValue, { planId: string }>({
  kind: "espec.job",
  version: 1,
  scope: "session",
  family: true,
  // The seed exists because pi-durable requires one; the planId is the key, so it carries nothing.
  initial: () => ({
    phase: "plan-gate",
    gates: {},
    approvedPlan: null,
    park: null,
    runs: [],
    attempts: { red: 0, green: 0, prove: 0 },
    outcome: null,
  }),
  // Job documents are small and written once per phase; a base every 64 deltas bounds replay.
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 64,
});
