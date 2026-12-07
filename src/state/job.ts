/**
 * JobDoc — the supervisor's committed account of one plan's lifecycle.
 *
 * Why: the JobTask is the only writer, so every gate that opened, every plan it approved, and
 * every phase conversation it spawned is durable evidence, not reconstructed state. Gate receipts
 * freeze what a human decided (notably `approvedPlan`, verbatim at spec approval), which makes a
 * running job immune to `amendPlan` (decision D4), and count the gate's entry so a re-opened gate and
 * the verb that answers it derive one key. A park's two exits are separate receipts — a human
 * instruction and a retry scope — and each records the round and the phase it routes to. The `runs`
 * registry is how UIs discover phase conversations without ancestry (decision D1). The `proof`,
 * `promotion`, `entry`, `from`, and `retry` fields are additive optional fields, so a value stored
 * before they existed still reads (as absent): no migration, no version bump.
 *
 * Depends on: the PlanDoc content type, pi-durable's document DSL. Consumers: the JobTask (sole
 * writer), phase sections, the controller verbs, and UI watchers.
 */
import { defineDocFamily, type ConversationId } from "@earendil-works/pi-durable";
import type { PlanContent } from "./plan.ts";
import type { ProofVerdict } from "./proof.ts";
import type { RetryScope } from "./signals.ts";

/** The job state machine, in loop order: gates, spawn/join phases, and the two exits. */
export const JOB_PHASES = [
  "plan-gate",
  "red",
  "spec-gate",
  "green",
  "prove",
  "promote-gate",
  "promote",
  "terminal",
  "needs-human",
] as const;

export type JobPhase = (typeof JOB_PHASES)[number];

/** How a job ended at `terminal`. `needs-human` is a phase, not an outcome. */
export type JobOutcome = "proved" | "aborted";

/** One gate that a human decision opened, recorded by the phase that consumed the signal. */
export type GateReceipt = {
  /** Deterministic key the gate signal was delivered under. */
  key: string;
  /**
   * Which entry of that gate this decision answered. Absent means the first entry: receipts stored before gates
   * became re-enterable (a spec gate a human re-opened) carry no count, so absent stays valid and means 1.
   */
  entry?: number;
  /** Who decided, when the signal carries an actor. */
  by?: string;
  at: number;
};

export type SpecApprovalReceipt = GateReceipt & {
  approved: boolean;
  note?: string;
};

/** The instruction that resumed a `needs-human` park. */
export type HumanInterventionReceipt = {
  key: string;
  instruction: string;
  at: number;
  /**
   * The `needs-human` round the wake re-parked at. The controller derives a retry's attempt-scoped key
   * from it, so a retry always addresses the park that currently exists. Older receipts lack it; absent
   * means the first park.
   */
  round?: number;
  /**
   * The phase (or gate) the park came from. The park checkpoint recorded it; the wake routes to it and copies it
   * here. Absent on parks stored before routing existed, which fall back to re-opening the spec gate.
   */
  from?: string;
};

/** A retry's decision on a park: which phase to re-run, on which round, under which key. */
export type RetryReceipt = {
  /** Deterministic key the retry request was delivered under. */
  key: string;
  /** The phase the retry re-runs. */
  scope: RetryScope;
  at: number;
  /** The `needs-human` round the wake re-parked at; absent means the first park. */
  round?: number;
};

export type GateReceipts = {
  start?: GateReceipt;
  specApproval?: SpecApprovalReceipt;
  promote?: GateReceipt;
  human?: HumanInterventionReceipt;
  retry?: RetryReceipt;
};

/** The plan frozen verbatim at spec approval; the running job reads this, never PlanDoc again. */
export type ApprovedPlan = {
  plan: PlanContent;
  /** The spec-gate signal key it was approved under. */
  key: string;
  at: number;
};

/**
 * The PROVE receipt the supervisor joined, as a reference: the verdict and its evidence location, never a
 * recomputation (decision D6). The `ProofDoc` member named by `doc` holds the per-check outcomes themselves.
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

/** The PROMOTE receipt the supervisor joined: what the one external effect actually did. */
export type PromoteReceipt = {
  /** The commit the target branch now points at. */
  commit: string;
  /** The worktree branch that was promoted. */
  branch: string;
  /** The branch the worktree was promoted into, normally `main`. */
  target: string;
  /** True when a rerun found the effect already applied and verified it instead of merging again. */
  alreadyDone: boolean;
};

/** One phase conversation run: the conversation/requestId registry of decision D1. */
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
  approvedPlan: ApprovedPlan | null;
  /** The last PROVE receipt the supervisor joined; absent until PROVE has run once. */
  proof?: ProofReceipt;
  /** The PROMOTE receipt the supervisor joined; absent until the effect has completed. */
  promotion?: PromoteReceipt;
  runs: PhaseRun[];
  attempts: PhaseAttempts;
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
    runs: [],
    attempts: { red: 0, green: 0, prove: 0 },
    outcome: null,
  }),
  // Job documents are small and written once per phase; a base every 64 deltas bounds replay.
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 64,
});
