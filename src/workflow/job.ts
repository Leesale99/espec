/**
 * JobTask — the supervisor: the RED/GREEN/PROVE loop as durable engine code, holding the gates, the spawn/join
 * decisions, the failed-run and disapproval parks, and the terminal outcome.
 *
 * What: `espec.job` version 1 with exactly the eight checkpoint phases of `JOB_PHASES` (a terminal state is an outcome,
 * not a checkpoint): `plan-gate` sleeps on `StartRequest`, `red`/`green`/`prove` spawn one phase child and join it
 * `allSettled`, `spec-gate` sleeps on `SpecApproval`, `promote-gate` sleeps on `PromoteRequest`, `promote` spawns the
 * landing child and settles the job, and `needs-human` routes the parked job on whatever woke it. Its abort handler
 * commits the terminal `aborted` outcome and records it on the job.
 * Why: the loop must not be a prompt a model can soften. Every transition here is one commit on the job document, every
 * gate is a typed signal under a key both sides derive from committed receipts, and every park is a receipt a human can
 * audit — so a reviewer reads the flowchart from this file and `needs-human.ts` alone. `JobDoc` is written by this file
 * and its in-zone helpers and nowhere else (rule 2); no gate sleep or park carries `signals` except through
 * `gateSleep`/`parkForHuman` (rule 9), and none carries `until` (Z2 deferred, D26).
 * Depends on: the state vocabulary (JobDoc, PlanDoc, the five signals, the plan and attempt key functions), `needs-human.ts`,
 * `phase-runs.ts`, and the four phase task definitions. Consumers: `commitPlan` (Phase 7) creates it; the phase sections
 * and UI watchers read `JobDoc`; the guard suite asserts who may write what.
 *
 * The spec gate freezes the approved plan in the same commit that records its receipt (Z3/R-7.6): it reads `PlanDoc` with
 * `tx.doc` inside that commit — the one sanctioned cross-family read — so the plan it freezes is the plan the commit saw,
 * never a stale out-of-commit read an `amendPlan` could have replaced. Every approving wake re-freezes, which is what
 * lets a re-opened gate pick up an amendment made during the park.
 *
 * The promote phase spawns its landing child conversation-owned in GREEN's committed conversation (R-4.4's `runs`
 * registry names it, so no inference is needed) and joins either a completed landing — minting `JobDoc.promotion` and
 * settling `proved` — or a refused one, which parks `promote-unsatisfied`. The abort handler reads the child's settled
 * `aborted` outcome and records `JobDoc.divergence` in the same terminal commit when the effect was `landed`/`unknown`
 * (R-6.9). The engine runs the child's abort handler first (its result is durable before this one starts).
 *
 * The definition is a factory because RED, GREEN, PROVE and PROMOTE are parameterized by the job backend (D23):
 * `createJobTask(redTask, greenTask, proveTask, promoteTask)` closes over the backend-bound phase tokens.
 */
import { defineTask, type ConversationId, type PhaseHandler, type Task, type TaskId } from "@earendil-works/pi-durable";
import {
	ABSENT_PLAN_SEED,
	JobDoc,
	PlanDoc,
	ProofDoc,
	PromoteRequest,
	SpecApproval,
	StartRequest,
	isUncommittedPlan,
	type ApprovedPlan,
	type GateReceipt,
	type JobDivergence,
	type JobDocValue,
	type JobOutcome,
	type PlanContent,
	type PlanProveCheck,
	type PlanWorkspace,
	type SpecApprovalReceipt,
} from "../state/index.ts";
import { gateAnswer, gateSleep, parkForHuman, readJob, routeParkedJob } from "./needs-human.ts";
import { joinPhase, joinPromote, spawnPhase, spawnPromote } from "./phase-runs.ts";
import type { RedResult, RedTaskToken } from "./red.ts";
import type { GreenResult, GreenTaskToken } from "./green.ts";
import type { ProveResult, ProveTaskToken } from "./prove.ts";
import type { PromoteAbortResult, PromoteResult, PromoteTaskToken } from "./promote.ts";

/**
 * The job's frozen input: what `commitPlan` writes into the task at admission and the phases read forever after.
 *
 * The plan's capture command, prove suite and workspace travel here so the phases never re-read a plan a human may
 * amend mid-run.
 */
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
 * The job's durable checkpoint: one member per phase, plus the child a spawn/join phase is waiting on.
 *
 * The union (not one object with a `phase` field) is what lets a phase handler narrow to its own phase; `child` is
 * declared on every member so the join decision reads one property whichever phase holds it. A checkpoint carrying a
 * `child` means "this phase already spawned its run" — that is the crash-safe half of R-2.3. `feedback` is a human
 * intervention routed back into a phase: it lives on the checkpoint for exactly one spawn, because the routing commit
 * cannot pass an argument into the next handler invocation, and the spawn commit drops it again.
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
 * The plan gate: sleep on `StartRequest`, then hand the job to RED.
 *
 * A first entry sleeps on the plan key; a gate re-opened from a park sleeps one entry outward (R-2.2), and the entry
 * number it records is the one its key names, so the receipt and the address cannot disagree.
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
		// The receipt is written in the parking commit: the disagreement is the decision, and the re-opened gate needs
		// its entry number to sleep one key outward.
		await parkForHuman({
			runtime,
			context,
			planId,
			reason: "disapproved",
			from: "spec-gate",
			record: (doc, at) => {
				// The receipt records the decision; `park.from` records the phase a wake resumes, so the document's phase stays
				// `needs-human` while the job waits.
				doc.gates.spec = specReceipt(at);
			},
		});
		return;
	}
	const frozenAt = runtime.now();
	await runtime.commit(async (tx) => {
		// The one sanctioned cross-family read: the plan is read in the commit that freezes it, so an amendment that
		// landed before this commit is what the job approves, and one that lands after cannot change it.
		const plan = await tx.doc(PlanDoc, planId, ABSENT_PLAN_SEED);
		if (isUncommittedPlan(plan)) {
			throw new Error(`plan ${planId}: the spec gate approved a plan that was never committed`);
		}
		// The draft is a transaction-scoped proxy; the job document stores a plain JSON copy of the committed plan.
		const approvedPlan: ApprovedPlan = {
			plan: JSON.parse(JSON.stringify(plan.plan)) as PlanContent,
			planDigest: decision.planDigest,
			frozenAt,
		};
		const doc = await tx.doc(JobDoc, planId, { planId });
		doc.approvedPlan = approvedPlan;
		doc.gates.spec = specReceipt(frozenAt, approvedPlan);
		doc.phase = "green";
		return { status: "running", checkpoint: { phase: "green" } };
	}, context);
};

/**
 * The supervisor-level re-entry fields a phase's next run receives (DECISION_LEDGER): the conversation the previous run
 * of this phase registered, so the new run forks its own work, and the instruction a human handed the park, so the new
 * run's prompt folds it in. The first run of a phase has neither — a fresh conversation is created instead.
 */
function reentry(
	task: JobTaskRecord,
	job: JobDocValue,
	phase: "red" | "green",
): { forkOf?: ConversationId; feedback?: string } {
	const previous = job.runs.findLast((run) => run.phase === phase && run.conversationId !== undefined);
	const feedback = task.state.checkpoint.feedback;
	return {
		...(previous?.conversationId === undefined ? {} : { forkOf: previous.conversationId }),
		...(feedback === undefined ? {} : { feedback }),
	};
}

/** One spawn/join phase: spawn on first entry, join once the checkpoint carries the child. */
async function runPhase(
	task: JobTaskRecord,
	runtime: JobRuntime,
	context: JobContext,
	phase: "red" | "green" | "prove",
	redTask?: RedTaskToken,
	greenTask?: GreenTaskToken,
	proveTask?: ProveTaskToken,
): Promise<void> {
	const { planId } = task.input;
	const child = task.state.checkpoint.child;
	if (child === undefined) {
		if (phase === "red") {
			if (redTask === undefined) throw new Error(`plan ${planId}: RED was spawned without its backend-bound task`);
			await spawnPhase({
				runtime,
				context,
				planId,
				phase,
				child: redTask,
				childInput: (attempt, job) => ({
					planId,
					attempt,
					...(task.input.capture === undefined ? {} : { capture: task.input.capture }),
					...(task.input.workspace === undefined ? {} : { workspace: task.input.workspace }),
					...reentry(task, job, "red"),
				}),
			});
		} else if (phase === "green") {
			if (greenTask === undefined) throw new Error(`plan ${planId}: GREEN was spawned without its backend-bound task`);
			await spawnPhase({
				runtime,
				context,
				planId,
				phase,
				child: greenTask,
				childInput: (attempt, job) => ({
					planId,
					attempt,
					...(task.input.workspace === undefined ? {} : { workspace: task.input.workspace }),
					...reentry(task, job, "green"),
				}),
			});
		} else {
			if (proveTask === undefined) throw new Error(`plan ${planId}: PROVE was spawned without its backend-bound task`);
			await spawnPhase({
				runtime,
				context,
				planId,
				phase,
				child: proveTask,
				// The plan's evidence values travel frozen from admission: PROVE never re-reads a plan a human can amend.
				childInput: (attempt) => ({
					planId,
					attempt,
					...(task.input.capture === undefined ? {} : { capture: task.input.capture }),
					...(task.input.prove === undefined ? {} : { prove: task.input.prove }),
					...(task.input.workspace === undefined ? {} : { workspace: task.input.workspace }),
				}),
			});
		}
		return;
	}
	switch (phase) {
		case "red":
			await joinPhase<RedResult>({
				runtime,
				context,
				planId,
				phase,
				child,
				join: {
					next: "spec-gate",
					// A spent budget is a distinct human decision; an unanswered/capture-less run is a failed run.
					parkOn: (result) =>
						result.outcome === "budget" ? "budget" : result.outcome === "failed" ? "failed" : undefined,
					record: (job, result) => {
						const run = job.runs.findLast((candidate) => candidate.phase === "red");
						if (run === undefined) return;
						if (result.conversationId !== undefined) run.conversationId = result.conversationId;
						if (result.requestId !== undefined) run.requestId = result.requestId;
					},
				},
			});
			return;
		case "green":
			await joinPhase<GreenResult>({
				runtime,
				context,
				planId,
				phase,
				child,
				join: {
					next: "prove",
					// A spent budget is a distinct human decision; a foreign wake is a failed run.
					parkOn: (result) =>
						result.outcome === "budget" ? "budget" : result.outcome === "failed" ? "failed" : undefined,
					record: (job, result) => {
						const run = job.runs.findLast((candidate) => candidate.phase === "green");
						if (run === undefined) return;
						if (result.conversationId !== undefined) run.conversationId = result.conversationId;
						if (result.requestId !== undefined) run.requestId = result.requestId;
					},
				},
			});
			return;
		case "prove":
			// A completed PROVE run with a failed verdict parks: the evidence is committed on the job first, so the human
			// sees the proof that justified the park rather than a sentence claiming one.
			await joinPhase<ProveResult>({
				runtime,
				context,
				planId,
				phase,
				child,
				join: {
					next: "promote-gate",
					parkOn: (result) => (result.verdict === "passed" ? undefined : "failed"),
					record: (doc, result, at) => {
						const run = doc.runs.findLast((candidate) => candidate.phase === "prove");
						if (run !== undefined) run.conversationId = result.conversationId;
						doc.proof = {
							verdict: result.verdict,
							attempt: result.attempt,
							checks: result.checks,
							doc: ProofDoc.definition.kind,
							at,
						};
					},
				},
			});
			return;
	}
}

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

/** PROMOTE: spawn the landing child in GREEN's conversation and join it; only a completed landing ends the job
 * `proved` and mints `JobDoc.promotion` (R-6.3). A refused landing parks `promote-unsatisfied`; any other fault parks
 * `failed`, the join helper's default. */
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
 * The abort handler: one commit that records the outcome on the job and settles the task `aborted`.
 *
 * An abort handler runs in a fresh invocation after the abort mark, once the job's owned work has drained, and it may
 * not sleep or wait — so this is the only shape it can take. The engine runs the promote child's own abort handler
 * first (its settled `aborted` result is durable), so a `landed` or `unknown` effect is journaled as
 * `JobDoc.divergence` in this same terminal commit (R-6.9); `not-landed` leaves none. A missing or still-live child
 * simply means the job never reached the landing, which is a plain aborted settle.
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
 * The divergence an aborted promotion left, when the checkpoint's child is a terminal promote with `landed`/`unknown`.
 *
 * Every read is guarded: the child may be absent, still live, or fail to read, and none of those is a divergence to
 * record — the abort still settles plainly.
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
