/**
 * The dashboard projection: deterministic text from one committed snapshot, with no writes, no clock, and no gate logic.
 *
 * What: `renderDashboard(snapshot, verbs)` renders the whole loop for every plan in the snapshot — the plan summary, the
 * bracket-marked phase path, gate receipts, the park reason, phase runs, attempts, the proof verdict, the supervisor's
 * task fact, the reconciliation divergence when present, and the verb a human would run next.
 * Why: a client displays gate state and tells a human which command to run; it never runs one (AGENTS.md rule 7, D5).
 * Rendering is a pure function of committed state, so the same snapshot always yields the same text byte for byte (R-8.2)
 * — a projection of durable facts, not a chat transcript a model may soften. "Pure" is literal: no clock read, no
 * randomness, no I/O; timestamps are formatted from the values the documents already carry.
 * Depends on: `boundary.ts` types only. Consumers: `main.ts`, `index.ts`, and the ui suite.
 */
import type {
	DashboardSnapshot,
	DashboardVerb,
	DivergenceSummary,
	GatesSummary,
	JobSnapshot,
	JobTaskFact,
	ParkSummary,
	PlanSummary,
	ProofSummary,
	RunSummary,
} from "./boundary.ts";

/** The loop's linear phases in order; `needs-human` is the side exit rendered beside them. */
const PHASE_PATH = ["plan-gate", "red", "spec-gate", "green", "prove", "promote-gate", "promote"] as const;

/**
 * The verbs that would move a parked job: one per gate, and both exits of a `needs-human` park. Empty while the job is
 * working or done.
 */
function waitingVerbs(phase: JobSnapshot["phase"]): readonly DashboardVerb[] {
	switch (phase) {
		case "plan-gate":
			return ["start"];
		case "spec-gate":
			return ["approve"];
		case "promote-gate":
			return ["promote"];
		case "needs-human":
			return ["intervene", "retry"];
		default:
			return [];
	}
}

/** One timestamp from committed wall-clock milliseconds; an unstamped value reads `unknown`, never "now". */
function stamp(milliseconds: number): string {
	return milliseconds > 0 ? new Date(milliseconds).toISOString() : "unknown";
}

/** The loop line with the current phase bracketed, e.g. `plan-gate → [red] → … | needs-human`. */
function phasePath(phase: JobSnapshot["phase"]): string {
	const mark = (candidate: string): string => (candidate === phase ? `[${candidate}]` : candidate);
	return `${PHASE_PATH.map(mark).join(" → ")} | ${mark("needs-human")}`;
}

/** The plan's own line: what it says, how many steps, and when it was admitted and last amended. */
function planLines(plan: PlanSummary): string[] {
	return [
		`plan ${plan.planId}`,
		`  summary: ${plan.summary}`,
		`  steps: ${plan.steps}`,
		`  committed: ${stamp(plan.committedAt)}${plan.amendedAt === plan.committedAt ? "" : ` (amended ${stamp(plan.amendedAt)})`}`,
	];
}

/** One gate receipt as `key#entry at time`, or `none` when nobody answered it. */
function receipt(receipt: GatesSummary["start"]): string {
	return receipt === null ? "none" : `${receipt.key}#${receipt.entry} at ${stamp(receipt.at)}`;
}

/** The three gate receipts in loop order, with the spec gate's decision and note. */
function gateLine(gates: GatesSummary): string {
	const spec =
		gates.spec === null
			? "none"
			: `${gates.spec.key}#${gates.spec.entry} ${gates.spec.approved ? "approved" : "rejected"}${
					gates.spec.note === undefined ? "" : ` (${gates.spec.note})`
				} at ${stamp(gates.spec.at)}`;
	return `  gates: start=${receipt(gates.start)} | spec=${spec} | promote=${receipt(gates.promote)}`;
}

/** The park receipt: which round of `needs-human`, the phase a wake resumes, and why the job stopped. */
function parkLine(park: ParkSummary | null): string {
	return park === null
		? "  park: none"
		: `  park: round ${park.round} from ${park.from} reason ${park.reason}`;
}

/** The supervisor task: its id and live fact, or the derived `terminal` state of a job that already ended. */
function taskLine(task: JobTaskFact): string {
	if (task.status === "blocked") return `  job task: ${task.id} (blocked: ${task.blocked ?? "unknown"})`;
	const phase = task.phase === undefined ? "" : ` at ${task.phase}`;
	return `  job task: ${task.id} (${task.status}${phase})`;
}

/** One phase run: the committed conversation and request id, never an inferred one. */
function runLine(run: RunSummary): string {
	const conversation = run.conversationId === undefined ? "?" : String(run.conversationId);
	const request = run.requestId === undefined ? "?" : run.requestId;
	return `${run.phase}#${run.attempt} conversation=${conversation} requestId=${request} started=${stamp(run.startedAt)}`;
}

/** The run registry as one line, or `none` before any phase spawned a conversation. */
function runsLine(runs: readonly RunSummary[]): string {
	return runs.length === 0 ? "  runs: none" : `  runs: ${runs.map(runLine).join("; ")}`;
}

/** The joined proof verdict; `none` until PROVE has settled once. */
function proofLine(proof: ProofSummary | null): string {
	if (proof === null) return "  proof: none";
	const checks = `${proof.checks} check${proof.checks === 1 ? "" : "s"}`;
	return `  proof: ${proof.verdict} (attempt ${proof.attempt}, ${checks}) at ${stamp(proof.at)}`;
}

/** The reconciliation verdict, when one was recorded: the kind, the observed head, and the tips it compared. */
function divergenceLine(divergence: DivergenceSummary | null): string {
	if (divergence === null) return "  divergence: none";
	const tips = [
		divergence.receiptTip === undefined ? "" : ` receipt=${divergence.receiptTip}`,
		divergence.sourceTip === undefined ? "" : ` source=${divergence.sourceTip}`,
	].join("");
	return `  divergence: ${divergence.kind} target=${divergence.targetHead}${tips} at ${stamp(divergence.at)}`;
}

/** One plan's block: plan facts, phase and task, receipts, evidence, and the verb it waits on. */
function planBlock(job: JobSnapshot, verbs: readonly DashboardVerb[]): string[] {
	const outcome = job.outcome === null ? "" : ` (${job.outcome})`;
	const lines = [
		...planLines(job.plan),
		taskLine(job.task),
		`  phase: ${job.phase}${outcome}`,
		`  path: ${phasePath(job.phase)}`,
		gateLine(job.gates),
		parkLine(job.park),
		`  attempts: red=${job.attempts.red} green=${job.attempts.green} prove=${job.attempts.prove}`,
		runsLine(job.runs),
		proofLine(job.proof),
		divergenceLine(job.divergence),
	];
	const waiting = waitingVerbs(job.phase).map((verb) =>
		verbs.includes(verb) ? verb : `${verb} (not exposed)`,
	);
	if (waiting.length > 0) lines.push(`  waiting on verb: ${waiting.join(" | ")}`);
	return lines;
}

/**
 * Render one dashboard. The same snapshot and verb list produce identical text, byte for byte: plans are ordered by
 * planId and every value comes from committed documents or a live task fact the source read for this frame.
 */
export function renderDashboard(snapshot: DashboardSnapshot, verbs: readonly DashboardVerb[]): string {
	const plans = [...snapshot.plans].sort((left, right) =>
		left.plan.planId < right.plan.planId ? -1 : left.plan.planId > right.plan.planId ? 1 : 0,
	);
	const backlog = plans.filter((plan) => plan.phase === "plan-gate").length;
	const lines = [
		"espec dashboard",
		`verbs: ${verbs.join(" ")}`,
		`plans: ${plans.length} (backlog: ${backlog})`,
	];
	if (plans.length === 0) {
		lines.push("", "no committed plans");
		return `${lines.join("\n")}\n`;
	}
	for (const plan of plans) {
		lines.push("", ...planBlock(plan, verbs));
	}
	return `${lines.join("\n")}\n`;
}
