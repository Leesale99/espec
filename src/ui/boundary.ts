/**
 * The projection zone's boundary: the plain values a dashboard renders and the read-only source that supplies them.
 */
import type {
	GateVerb,
	JobOutcome,
	JobPhase,
	ParkReason,
	PhaseAttempts,
	ProofVerdict,
	ReconciliationKind,
} from "../state/index.ts";

/**
 * The nine controller verbs, by name: the UI renders a name and never holds the method, and the composition zone asserts
 * this union matches `keyof Controller` at compile time.
 */
export type DashboardVerb = GateVerb;

/** One fact about a job's supervisor task; `terminal` is not a graph status, so the source derives it from the document. */
export type JobTaskFact = {
	readonly id: number;
	readonly status: "pending" | "running" | "waiting" | "sleeping" | "completing" | "terminal" | "blocked";
	/** The checkpoint phase, when the status carries one. */
	readonly phase?: string;
	/** Why the task cannot run here (`missing_task`, `task_too_old`, `migration_failed`), when it cannot. */
	readonly blocked?: string;
};

/** The committed plan, reduced to the line a human reads. */
export type PlanSummary = {
	readonly planId: string;
	readonly summary: string;
	readonly steps: number;
	/** When admission committed the plan. */
	readonly committedAt: number;
	/** When the last `amendPlan` rewrote it. */
	readonly amendedAt: number;
};

/** One gate a human decision opened, as the receipt recorded it. */
export type GateReceiptSummary = {
	readonly key: string;
	readonly entry: number;
	readonly at: number;
};

/** The spec gate's receipt: the gate receipt plus what the human decided and why. */
export type SpecGateSummary = GateReceiptSummary & {
	readonly approved: boolean;
	readonly note?: string;
};

/** The gate receipts a job carries; a gate nobody answered reads `null`, never a guessed default. */
export type GatesSummary = {
	readonly start: GateReceiptSummary | null;
	readonly spec: SpecGateSummary | null;
	readonly promote: GateReceiptSummary | null;
};

/** The park a job sits in: its round, the phase a wake resumes, and why it stopped. */
export type ParkSummary = {
	readonly round: number;
	readonly from: string;
	readonly reason: ParkReason;
};

/** One phase conversation run, exactly the `JobDoc.runs` registry's fields — shown, never inferred from a commit. */
export type RunSummary = {
	readonly phase: "red" | "green" | "prove";
	readonly attempt: number;
	readonly conversationId?: number;
	readonly requestId?: string;
	readonly startedAt: number;
};

/** The proof verdict the supervisor joined (or the ProofDoc's, before the join): a receipt, never a recomputation. */
export type ProofSummary = {
	readonly verdict: ProofVerdict;
	readonly attempt: number;
	/** How many journaled check outcomes belong to that attempt. */
	readonly checks: number;
	readonly at: number;
};

/** One plan's reconciliation verdict (Z4); `null` means nothing recorded, never a `consistent` value. */
export type DivergenceSummary = {
	readonly kind: ReconciliationKind;
	readonly targetHead: string;
	readonly receiptTip?: string;
	readonly sourceTip?: string;
	readonly at: number;
};

/** One plan and the job that works it, as one plain value: committed documents plus live task facts, nothing live. */
export type JobSnapshot = {
	readonly plan: PlanSummary;
	readonly phase: JobPhase;
	readonly outcome: JobOutcome | null;
	readonly gates: GatesSummary;
	readonly park: ParkSummary | null;
	readonly runs: readonly RunSummary[];
	readonly attempts: PhaseAttempts;
	readonly proof: ProofSummary | null;
	readonly divergence: DivergenceSummary | null;
	readonly task: JobTaskFact;
};

/** Everything one render needs, ordered by planId so the same committed state renders identically. */
export type DashboardSnapshot = {
	readonly plans: readonly JobSnapshot[];
};

/**
 * The projection's whole interface to the machine: names, one read of committed state, one tick; `subscribe` returns an
 * idempotent detach that releases every observation (R-8.4/R-8.5).
 */
export type DashboardSource = {
	readonly verbs: readonly DashboardVerb[];
	snapshot(): Promise<DashboardSnapshot>;
	/** Call `listener` after a durable change; returns an idempotent detach that also detaches its observations. */
	subscribe(listener: () => void): () => void;
};
