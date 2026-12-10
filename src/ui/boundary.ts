/**
 * The projection zone's boundary: the plain values a dashboard renders, and the read-only source that supplies them.
 *
 * What: `DashboardVerb` (the nine controller verb names), the facts one job frame carries — the plan summary, phase and
 * outcome, gate receipts, the park receipt, phase runs, attempts, the proof verdict, the supervisor's live task fact, and
 * the optional reconciliation `divergence` — plus `DashboardSnapshot` and the `DashboardSource` the composition zone
 * implements.
 * Why: a client must never name the machine (AGENTS.md rule 7). Only values and names cross into this zone: the source's
 * `snapshot()` reads committed state into these shapes and `subscribe()` ticks after a durable change, while no Harness,
 * storage handle, watch handle, or controller method is reachable from here, and nothing here can write. R-8.1 makes
 * that a mechanical fact: this file imports no `pi-durable`, no storage, and no `workflow/` — the vocabulary types it
 * names are type-only, so the boundary is readable (and testable) without opening a session.
 * Depends on: the state barrel's value types only, as type imports. Consumers: `dashboard.ts`, `main.ts`, `index.ts`, and
 * `composition/dashboard-source.ts`, which must produce exactly these values.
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
 * The nine controller verbs, by name.
 *
 * Why: the UI tells a human which command would move the job, so it renders a name and never holds the method. A name is
 * not a capability; the composition zone's source asserts this union matches `keyof Controller` at compile time, so
 * adding a verb to the controller without naming it here fails `pnpm typecheck`.
 */
export type DashboardVerb = GateVerb;

/**
 * One fact about a job's supervisor task, flattened from the live task graph.
 *
 * `terminal` is not a graph status — a terminal task leaves the graph — so the source derives it from the job document's
 * committed outcome, which is the durable truth either way.
 */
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

/**
 * One phase conversation run, exactly the `JobDoc.runs` registry's identifying fields.
 *
 * Why these five: the registry is the canonical conversation-discovery mechanism (D1/R-8.6), so a projection shows the
 * committed conversation and `requestId` rather than inferring one from a commit's details.
 */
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

/**
 * The reconciliation verdict recorded for one plan, in `ReconciliationEvent`'s shape (Z4).
 *
 * Absent when no pass or abort recorded a divergence: a consistent target leaves nothing to show, so `null` is the
 * honest "nothing to report" rather than a `consistent` value the machine never wrote.
 */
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
 * The projection's whole interface to the machine: names to display, one read of committed state, one tick.
 *
 * There is deliberately no verb here and no way to attach a watch: `subscribe` returns an idempotent detach that releases
 * every observation the source holds, so a projection that stops following leaves nothing attached (R-8.4/R-8.5).
 */
export type DashboardSource = {
	readonly verbs: readonly DashboardVerb[];
	snapshot(): Promise<DashboardSnapshot>;
	/** Call `listener` after a durable change; returns an idempotent detach that also detaches its observations. */
	subscribe(listener: () => void): () => void;
};
