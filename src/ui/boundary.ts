/**
 * The UI zone's boundary: plain snapshots a projection renders, and the read-only source that supplies them.
 *
 * Why: a client must never name the machine (AGENTS.md ownership rule 7). The dashboard therefore receives only
 * committed facts — a plan summary, a job phase, gate receipts, proof verdicts, and live task-graph facts as plain
 * data — plus the controller's verb *names* so it can tell a human which command to run. The source's
 * `snapshot()`/`subscribe()` are supplied by `src/composition/dashboard-source.ts`; no Harness, storage, watch
 * handle, or controller method crosses into this zone, and nothing here can write.
 *
 * Depends on: the state barrel's value types (`JobPhase`, `PhaseRun`, `PhaseAttempts`, `ProofVerdict`,
 * `JobOutcome`) only, as type imports. Consumers: `dashboard.ts`, `main.ts`, `index.ts`, and the composition
 * adapter that implements `DashboardSource`.
 */
import type {
  JobOutcome,
  JobPhase,
  PhaseAttempts,
  PhaseRun,
  ProofVerdict,
} from "../state/index.ts";

/**
 * The controller's verb set, by name. The UI only ever renders a name so a human can run the verb elsewhere;
 * holding the name is not holding the capability. Composition asserts this union matches `keyof Controller`.
 * `intervene` and `retry` are the two exits from a `needs-human` park.
 */
export type DashboardVerb =
  | "commitPlan"
  | "amendPlan"
  | "start"
  | "approve"
  | "promote"
  | "retry"
  | "intervene"
  | "abortJob"
  | "cancelPlan";

/** A live task-graph fact about one job's supervisor, flattened to plain values. `terminal` comes from the doc. */
export type JobTaskFact = {
  readonly id: number;
  readonly status: "pending" | "running" | "waiting" | "sleeping" | "completing" | "terminal" | "blocked";
  /** The task's checkpoint phase, when its status carries one. */
  readonly phase?: string;
  /** Why the task cannot run here (`missing_task`, `task_too_old`, `migration_failed`), when known. */
  readonly blocked?: string;
};

/** One gate receipt, as presence plus the fields a human needs; absent receipts read `null`. */
export type GateSummary = {
  readonly start: { readonly by?: string; readonly at: number } | null;
  readonly specApproval: { readonly approved: boolean; readonly note?: string; readonly at: number } | null;
  readonly promote: { readonly at: number } | null;
  readonly human: { readonly round: number; readonly at: number } | null;
};

/** The plan frozen at spec approval, reduced to what a dashboard line shows. */
export type ApprovedPlanSummary = {
  readonly summary: string;
  readonly steps: number;
  readonly at: number;
};

/** The PROVE verdict joined by the supervisor, by reference: a receipt, never a recomputation. */
export type ProofSummary = {
  readonly verdict: ProofVerdict;
  readonly attempt: number;
  readonly checks: number;
  readonly at: number;
};

/** The PROMOTE receipt: what the one external effect actually did. */
export type PromoteSummary = {
  readonly commit: string;
  readonly branch: string;
  readonly target: string;
  readonly alreadyDone: boolean;
};

/** One committed plan and its job, as one plain value. Every field is durable state, never a live object. */
export type JobSummary = {
  readonly planId: string;
  readonly summary: string;
  readonly steps: number;
  readonly committedAt: number;
  readonly amendedAt: number;
  readonly jobTaskId: number;
  readonly phase: JobPhase;
  readonly outcome: JobOutcome | null;
  readonly gates: GateSummary;
  /** Absent until spec approval froze the plan verbatim into the JobDoc. */
  readonly approvedPlan: ApprovedPlanSummary | null;
  readonly attempts: PhaseAttempts;
  readonly runs: readonly PhaseRun[];
  /** Absent until PROVE has settled once. */
  readonly proof: ProofSummary | null;
  readonly promotion: PromoteSummary | null;
  readonly task: JobTaskFact;
};

/** Everything one dashboard render needs. Ordered by planId, so the same committed state renders identically. */
export type DashboardSnapshot = {
  readonly plans: readonly JobSummary[];
};

/**
 * The projection's whole interface to the machine: names to display, a read of the current snapshot, and a
 * subscription that fires after durable changes. All three are read-only; there is deliberately no verb here.
 */
export type DashboardSource = {
  readonly verbs: readonly DashboardVerb[];
  snapshot(): Promise<DashboardSnapshot>;
  /** Call `listener` after task-graph or job/plan/proof document changes; returns an idempotent detach. */
  subscribe(listener: () => void): () => void;
};
