/**
 * JobDoc — the supervisor's committed account of one plan's lifecycle.
 *
 * What: the eight checkpoint phases, the gate receipts (which decision answered which entry under which key), the
 * park receipt, the frozen `approvedPlan`, the phase-run registry, the per-phase attempt counters, the proof and
 * promotion receipts, and the outcome.
 * Why: the JobTask is the only writer, so every gate that opened, the plan it approved, and every phase
 * conversation it spawned is durable evidence rather than reconstructed state. A receipt freezes what a human
 * decided (notably `approvedPlan`, verbatim plus its digest at spec approval), which makes a running job immune to
 * `amendPlan` (D4) and lets a human verify later that the approved text is the executed one (Z3). The `entry`
 * counter is what a re-opened gate and the verb that answers it both derive their key from, and the `runs`
 * registry is how UIs discover phase conversations without ancestry (D1). `runs`, `attempts`, and `proof` live
 * here rather than in a second family because they are the supervisor's own join bookkeeping.
 * Depends on: the PlanDoc content type, the ProofDoc verdict type, the retry scope, pi-durable's document DSL.
 * Consumers: the JobTask and its in-zone helpers (sole writers), the phase sections, the controller verbs, the
 * guard suite, and UI watchers.
 */
import { defineDocFamily, type ConversationId } from "@earendil-works/pi-durable";
import type { ReconciliationKind } from "./entries.ts";
import type { PlanContent } from "./plan.ts";
import type { ProofVerdict } from "./proof.ts";
import type { RetryScope } from "./signals.ts";

/**
 * The job state machine, in loop order: gates, spawn/join phases, and the human park.
 *
 * `terminal` is deliberately absent: ending is an `outcome` recorded while the job sits in its final phase, not a
 * checkpoint a watcher or a wake router would look for. `needs-human` is a phase because a parked job is parked
 * somewhere specific that an intervention resumes.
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
 * The plan frozen verbatim at spec approval, with the digest of the frozen text.
 *
 * Why: a running job reads this, never `PlanDoc` again, so a later `amendPlan` cannot change what is being built;
 * `planDigest` is what lets a human confirm the approval and the execution saw the same bytes (Z3).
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

/** Why a job parked: a failed phase, a spent budget, a disapproval, or unsatisfied promote evidence. The `expired`
 * reason left with the Z2 deadline (deferred, D26); expiry returns post-MVP as an explicit `expireJob` verb whose
 * typed signal is answered by the same park machinery. */
export type ParkReason = "failed" | "budget" | "disapproved" | "promote-unsatisfied";

/**
 * The park receipt: which round of `needs-human` the job is in and which phase to resume.
 *
 * Why: the round is the park's entry counter — a re-park moves one key outward — and `from` is the phase the wake
 * routes back to, so an intervention resumes a specific checkpoint instead of re-deriving one from prose.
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
 * The PROMOTE receipt the supervisor joined: what the one external effect actually did.
 *
 * Why: the effect is memo-keyed and crash-safe by first-write-wins (AGENTS.md rule 3), so a rerun must be able to
 * tell "the tip moved to `tip`" from "the target was already there" — `preEffectTip` is the target's commit when
 * the effect started, and `tip` the one it produced. That pair is what the abort handler and reconciliation use to
 * distinguish an applied effect from an unsent one.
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
 * The divergence an aborted promotion left behind, in the `ReconciliationEvent` verdict shape (Z4).
 *
 * Why: an abort after the merge but before the promotion receipt is a real external effect with no proof, so the job
 * records the read-only verdict it observed in the same commit that settles it aborted. The field is optional because
 * only a `landed` or `unknown` abort mints one; a `not-landed` abort leaves no divergence. `targetHead` may be the
 * empty string when the probes failed (`unknown`): the record then says "the target could not be read", which is
 * exactly the honest verdict, never a guess.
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
