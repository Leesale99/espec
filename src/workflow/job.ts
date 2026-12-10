/**
 * JobTask — the supervisor: the RED/GREEN/PROVE loop as durable engine code, holding the gates, the spawn/join
 * decisions, the parks, and the terminal outcome; every gate is a typed signal and every park a receipt.
 */
import { defineTask, type PhaseHandler, type Task, type TaskId } from "@earendil-works/pi-durable";
import {
	ABSENT_PLAN_SEED,
	JobDoc,
	PlanDoc,
	PromoteRequest,
	SpecApproval,
	StartRequest,
	isUncommittedPlan,
	type ApprovedPlan,
	type GateReceipt,
	type JobDivergence,
	type JobOutcome,
	type PlanContent,
	type PlanProveCheck,
	type PlanWorkspace,
	type SpecApprovalReceipt,
} from "../state/index.ts";
import { gateAnswer, gateSleep, parkForHuman, readJob, routeParkedJob } from "./needs-human.ts";
import { joinPromote, runPhase, spawnPromote } from "./phase-runs.ts";
import type { RedTaskToken } from "./red.ts";
import type { GreenTaskToken } from "./green.ts";
import type { ProveTaskToken } from "./prove.ts";
import type { PromoteAbortResult, PromoteResult, PromoteTaskToken } from "./promote.ts";

/** The job's frozen input: what `commitPlan` writes at admission, so the phases never re-read a plan a human may amend. */
export type JobInput = {
	planId: string;
	/** The plan's test command; RED's capture evidence runs it (Phase 3). */
	capture?: PlanContent["capture"];
	/** The plan's evidence suite; PROVE runs it (Phase 5). */
	prove?: PlanProveCheck[];
	/** The backend selection and landing target, frozen at admission (D23). */
	workspace?: PlanWorkspace;
};

/**
 * The job's durable checkpoint: one member per phase; a `child` means this phase already spawned its run (the crash-safe
 * half of R-2.3), and `feedback` is a human instruction that lives for exactly one spawn.
 */
type JobCheckpointFields = { child?: TaskId; feedback?: string };

export type JobCheckpoint =
	| ({ phase: "plan-gate" } & JobCheckpointFields)
	| ({ phase: "red" } & JobCheckpointFields)
	| ({ phase: "spec-gate" } & JobCheckpointFields)
	| ({ phase: "green" } & JobCheckpointFields)
	| ({ phase: "prove" } & JobCheckpointFields)
	| ({ phase: "promote-gate" } & JobCheckpointFields)
	| ({ phase: "promote" } & JobCheckpointFields)
	| ({ phase: "needs-human" } & JobCheckpointFields);

/** How a job ended, as the supervisor's own result carries it. */
export type JobResult = { planId: string; outcome: JobOutcome; at: number };

/**
 * The three types a job phase handler receives, derived from pi-durable's `PhaseHandler` so the zone needs no chord
 * import (the workflow allowlist is pi-durable's root, pi-schema, and the state barrel).
 */
type JobHandler = PhaseHandler<JobInput, JobCheckpoint, JobCheckpoint, JobResult, object>;
export type JobTaskRecord = Parameters<JobHandler>[0];
export type JobRuntime = Parameters<JobHandler>[1];
export type JobContext = Parameters<JobHandler>[2];

/** Record a gate's consumed decision, whole-field, in the commit that also advances the phase. */
function startReceipt(key: string, entry: number, at: number): GateReceipt {
	return { key, entry, at };
}

/**
 * The plan gate: sleep on `StartRequest`, then hand the job to RED; a re-opened gate sleeps one entry outward (R-2.2),
 * so the recorded entry number and the key always agree.
 */
const planGate: JobHandler = async (task, runtime, context) => {
	const { planId } = task.input;
	const job = await readJob(runtime, context, planId);
	const receipt = job?.gates.start;
	if (task.state.wake === undefined) {
		await gateSleep({
			runtime,
			context,
			planId,
			token: StartRequest,
			receipt,
			checkpoint: { phase: "plan-gate" },
		});
		return;
	}
	const answer = await gateAnswer({ runtime, context, planId, token: StartRequest, receipt });
	await runtime.commit(async (tx) => {
		const doc = await tx.doc(JobDoc, planId, { planId });
		doc.gates.start = startReceipt(answer.key, answer.entry, runtime.now());
		doc.phase = "red";
		return { status: "running", checkpoint: { phase: "red" } };
	}, context);
};

/** The spec gate: sleep on `SpecApproval`; an approval advances to GREEN, a disapproval parks the job. */
const specGate: JobHandler = async (task, runtime, context) => {
	const { planId } = task.input;
	const job = await readJob(runtime, context, planId);
	const receipt = job?.gates.spec;
	if (task.state.wake === undefined) {
		await gateSleep({
			runtime,
			context,
			planId,
			token: SpecApproval,
			receipt,
			checkpoint: { phase: "spec-gate" },
		});
		return;
	}
	const answer = await gateAnswer({ runtime, context, planId, token: SpecApproval, receipt });
	const decision = answer.value;
	const specReceipt = (at: number, approvedPlan?: ApprovedPlan): SpecApprovalReceipt => ({
		key: answer.key,
		entry: answer.entry,
		at,
		approved: decision.approved,
		...(decision.note === undefined ? {} : { note: decision.note }),
		...(approvedPlan === undefined ? {} : { approvedPlan }),
	});
	if (!decision.approved) {
		// The receipt is written in the parking commit, so a re-opened gate has its entry number.
		await parkForHuman({
			runtime,
			context,
			planId,
			reason: "disapproved",
			from: "spec-gate",
			record: (doc, at) => {
				// The receipt records the decision; `park.from` records where a wake resumes, so the phase stays `needs-human`.
				doc.gates.spec = specReceipt(at);
			},
		});
		return;
	}
	const frozenAt = runtime.now();
	await runtime.commit(async (tx) => {
		// The one sanctioned cross-family read: the plan is read in the commit that freezes it, so an amendment cannot slip
		// between the two.
		const plan = await tx.doc(PlanDoc, planId, ABSENT_PLAN_SEED);
		if (isUncommittedPlan(plan)) {
			throw new Error(`plan ${planId}: the spec gate approved a plan that was never committed`);
		}
		// The draft is a transaction-scoped proxy; the job document stores a plain JSON copy, with the document's own
		// `planDigest`, written by the verb in the same commit, which always names these bytes.
		const approvedPlan: ApprovedPlan = {
			plan: JSON.parse(JSON.stringify(plan.plan)) as PlanContent,
			planDigest: plan.planDigest,
			frozenAt,
		};
		const doc = await tx.doc(JobDoc, planId, { planId });
		doc.approvedPlan = approvedPlan;
		doc.gates.spec = specReceipt(frozenAt, approvedPlan);
		doc.phase = "green";
		return { status: "running", checkpoint: { phase: "green" } };
	}, context);
};

/** The promote gate: sleep on `PromoteRequest`, then hand the job to the landing child. */
const promoteGate: JobHandler = async (task, runtime, context) => {
	const { planId } = task.input;
	const job = await readJob(runtime, context, planId);
	const receipt = job?.gates.promote;
	if (task.state.wake === undefined) {
		await gateSleep({
			runtime,
			context,
			planId,
			token: PromoteRequest,
			receipt,
			checkpoint: { phase: "promote-gate" },
		});
		return;
	}
	const answer = await gateAnswer({ runtime, context, planId, token: PromoteRequest, receipt });
	await runtime.commit(async (tx) => {
		const doc = await tx.doc(JobDoc, planId, { planId });
		doc.gates.promote = startReceipt(answer.key, answer.entry, runtime.now());
		doc.phase = "promote";
		return { status: "running", checkpoint: { phase: "promote" } };
	}, context);
};

/** PROMOTE: spawn the landing child in GREEN's conversation and join it; only a completed landing ends the job `proved`. */
function promotePhase(promoteTask: PromoteTaskToken): JobHandler {
	return async (task, runtime, context) => {
		const { planId } = task.input;
		const child = task.state.checkpoint.child;
		if (child === undefined) {
			const job = await readJob(runtime, context, planId);
			// GREEN's committed run is the conversation the landing child is owned by (R-4.4); its env would resolve there.
			const green = job?.runs.findLast(
				(candidate) => candidate.phase === "green" && candidate.conversationId !== undefined,
			);
			if (green?.conversationId === undefined) {
				throw new Error(`plan ${planId}: PROMOTE was reached without a committed GREEN conversation`);
			}
			const target = task.input.workspace?.target;
			await spawnPromote({
				runtime,
				context,
				planId,
				child: promoteTask,
				childInput: { planId, ...(target === undefined ? {} : { target }) },
				conversationId: green.conversationId,
			});
			return;
		}
		await joinPromote<PromoteResult>({
			runtime,
			context,
			planId,
			child,
			// A completed task that refused the landing is a human decision, not an infrastructure fault.
			parkOn: (result) => (result.status === "unsatisfied" ? "promote-unsatisfied" : undefined),
			record: (job, result, at) => {
				if (result.status !== "landed") return;
				job.promotion = {
					branch: result.branch,
					target: result.target,
					tip: result.tip,
					preEffectTip: result.preEffectTip,
					at,
				};
			},
		});
	};
}

/** `needs-human`: route the park on the signal that woke it — an intervention or a retry. */
const needsHuman: JobHandler = async (task, runtime, context) => {
	await routeParkedJob({ runtime, context, task });
};

/**
 * The abort handler: one commit that records the outcome on the job and settles the task `aborted`; a `landed` or
 * `unknown` effect is journaled as `JobDoc.divergence` in that same commit (R-6.9).
 */
const abortJob: JobHandler = async (task, runtime, context) => {
	const { planId } = task.input;
	const divergence = await observeAbortedPromotion(task, runtime, context);
	await runtime.commit(async (tx) => {
		const doc = await tx.doc(JobDoc, planId, { planId });
		doc.outcome = "aborted";
		if (divergence !== undefined) doc.divergence = divergence;
		return { status: "terminal", outcome: { status: "aborted" } };
	}, context);
};

/**
 * The divergence an aborted promotion left, when the checkpoint's child is a terminal promote with `landed`/`unknown`;
 * every read is guarded, so an absent or unreadable child simply records nothing.
 */
async function observeAbortedPromotion(
	task: JobTaskRecord,
	runtime: JobRuntime,
	context: JobContext,
): Promise<JobDivergence | undefined> {
	const child = task.state.checkpoint.child;
	if (child === undefined) return undefined;
	let result: PromoteAbortResult | undefined;
	try {
		const record = await runtime.getTask(child, context);
		const state = record?.state;
		if (state?.status === "terminal" && state.outcome.status === "aborted") {
			result = state.outcome.result as PromoteAbortResult | undefined;
		}
	} catch {
		return undefined;
	}
	if (result === undefined) return undefined;
	if (result.effectStatus !== "landed" && result.effectStatus !== "unknown") return undefined;
	const verification = result.verification;
	if (verification === undefined) return undefined;
	return {
		kind: verification.kind,
		// `unknown` probes may carry no head; the record says so with an empty string rather than a guess.
		targetHead: verification.targetHead ?? "",
		...(verification.receiptTip === undefined ? {} : { receiptTip: verification.receiptTip }),
		...(verification.sourceTip === undefined ? {} : { sourceTip: verification.sourceTip }),
		at: runtime.now(),
	};
}

export type JobTaskToken = Task<JobInput, JobCheckpoint, JobResult, object>;

/** Build the supervisor for the backend-bound RED, GREEN, PROVE and PROMOTE tasks (D23). */
export function createJobTask(
	redTask: RedTaskToken,
	greenTask: GreenTaskToken,
	proveTask: ProveTaskToken,
	promoteTask: PromoteTaskToken,
): JobTaskToken {
	return defineTask<JobInput, JobCheckpoint, JobResult>({
		name: "espec.job",
		version: 1,
		initial: () => ({ phase: "plan-gate" }),
		// Identity migration (Z7): no store predates the release, and the seam keeps the first real bump a normal change.
		migrate: (input, checkpoint) => ({ input: input as JobInput, checkpoint: checkpoint as JobCheckpoint }),
		phases: {
			"plan-gate": planGate,
			red: async (task, runtime, context) => runPhase(task, runtime, context, "red", redTask),
			"spec-gate": specGate,
			green: async (task, runtime, context) => runPhase(task, runtime, context, "green", redTask, greenTask),
			prove: async (task, runtime, context) => runPhase(task, runtime, context, "prove", redTask, greenTask, proveTask),
			"promote-gate": promoteGate,
			promote: promotePhase(promoteTask),
			"needs-human": needsHuman,
		},
		abort: abortJob,
	});
}
