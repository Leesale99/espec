/**
 * The supervisor's spawn/join bookkeeping: one atomic create-and-wait commit per spawned child and one advancing commit
 * per joined child, so a rerun joins the child it already created instead of spawning a second.
 */
import { JobDoc, ProofDoc, type JobDocValue, type JobPhase, type ParkReason, type PhaseRun } from "../state/index.ts";
import type { ConversationId, Task, TaskId } from "@earendil-works/pi-durable";
import { checkpointAt, parkForHuman } from "./needs-human.ts";
import type { JobContext, JobResult, JobRuntime, JobTaskRecord } from "./job.ts";
import type { RedResult, RedTaskToken } from "./red.ts";
import type { GreenResult, GreenTaskToken } from "./green.ts";
import type { ProveResult, ProveTaskToken } from "./prove.ts";

/** The phases the supervisor registers as `PhaseRun`s; the state vocabulary owns the set, so the two cannot drift. */
export type SpawnedPhase = PhaseRun["phase"];

/** What a spawned phase task is given: the plan it works on and the attempt number it spends. */
export type PhaseAttemptInput = { planId: string; attempt: number };

/** How a completed phase run is read: the phase it advances to, whether it still parks, and what that commit records. */
export type PhaseJoin<CR> = {
	/** The checkpoint a completed run advances to. */
	next: JobPhase;
	/** A park reason a *completed* run still yields (PROVE's failed verdict), when the phase has one. */
	parkOn?: (result: CR) => ParkReason | undefined;
	/** Evidence the advancing commit carries beyond the run receipt — a proof verdict, for example. */
	record?: (job: JobDocValue, result: CR, at: number) => void;
};

/**
 * The create-and-wait commit both spawn helpers use: `spend` returns the attempt the child and its run share, and
 * `conversationId` selects conversation ownership instead of task ownership.
 */
async function startChild<CI, CS extends { phase: string }, CR>(input: {
	runtime: JobRuntime;
	context: JobContext;
	planId: string;
	phase: JobPhase;
	child: Task<CI, CS, CR, object>;
	childInput: (attempt: number, job: JobDocValue) => CI;
	spend: (job: JobDocValue) => number;
	conversationId?: ConversationId;
	record?: (job: JobDocValue, at: number, attempt: number) => void;
}): Promise<void> {
	await input.runtime.commit(async (tx) => {
		const job = await tx.doc(JobDoc, input.planId, { planId: input.planId });
		const attempt = input.spend(job);
		const child = await tx.createTask(
			input.child,
			input.childInput(attempt, job),
			input.conversationId === undefined
				? { ownership: { kind: "task", taskId: input.runtime.taskId } }
				: { ownership: { kind: "conversation" }, conversationId: input.conversationId },
		);
		job.phase = input.phase;
		input.record?.(job, input.runtime.now(), attempt);
		return {
			status: "waiting",
			checkpoint: checkpointAt(input.phase, child),
			on: [child],
			policy: "allSettled",
		};
	}, input.context);
}

/** Spawn one phase attempt and wait for it: the run is registered and the attempt spent in the creating commit. */
export async function spawnPhase<CI, CS extends { phase: string }, CR>(input: {
	runtime: JobRuntime;
	context: JobContext;
	planId: string;
	phase: SpawnedPhase;
	child: Task<CI, CS, CR, object>;
	/** Default: `{ planId, attempt }`, the attempt-spending phases' input. */
	childInput?: (attempt: number, job: JobDocValue) => CI;
}): Promise<void> {
	const { planId, phase } = input;
	await startChild({
		runtime: input.runtime,
		context: input.context,
		planId,
		phase,
		child: input.child,
		childInput: input.childInput ?? ((attempt) => ({ planId, attempt }) as CI),
		spend: (job) => {
			const attempt = job.attempts[phase] + 1;
			job.attempts[phase] = attempt;
			return attempt;
		},
		record: (job, at, attempt) => {
			job.runs.push({ phase, attempt, startedAt: at });
		},
	});
}

/** Spawn the landing child and wait for it: no `PhaseRun` and no attempt; conversation-owned in GREEN's conversation so
 * the job's abort cascade reaches it, never `background` (rule 11). */
export async function spawnPromote<CI, CS extends { phase: string }, CR>(input: {
	runtime: JobRuntime;
	context: JobContext;
	planId: string;
	child: Task<CI, CS, CR, object>;
	childInput: CI;
	/** GREEN's committed conversation, from `JobDoc.runs`; the landing child is conversation-owned there. */
	conversationId: ConversationId;
}): Promise<void> {
	await startChild({
		runtime: input.runtime,
		context: input.context,
		planId: input.planId,
		phase: "promote",
		child: input.child,
		childInput: () => input.childInput,
		spend: () => 0,
		conversationId: input.conversationId,
	});
}

/** Join one phase run: `allSettled` on the checkpoint's child, then one commit that records the end and advances (or
 * parks `failed`); the result is cast to `CR` because the checkpoint stores the child as a plain `TaskId`. */
export async function joinPhase<CR>(input: {
	runtime: JobRuntime;
	context: JobContext;
	planId: string;
	phase: SpawnedPhase;
	child: TaskId;
	join: PhaseJoin<CR>;
}): Promise<void> {
	const [outcome] = await input.runtime.outcomes([input.child], input.context);
	if (outcome === undefined || outcome.status !== "completed") {
		await parkForHuman({
			runtime: input.runtime,
			context: input.context,
			planId: input.planId,
			from: input.phase,
			reason: "failed",
			record: (job, at) => endRun(job, input.phase, at),
		});
		return;
	}
	const result = outcome.result as CR;
	const reason = input.join.parkOn?.(result);
	if (reason !== undefined) {
		await parkForHuman({
			runtime: input.runtime,
			context: input.context,
			planId: input.planId,
			from: input.phase,
			reason,
			record: (job, at) => {
				endRun(job, input.phase, at);
				input.join.record?.(job, result, at);
			},
		});
		return;
	}
	const at = input.runtime.now();
	await input.runtime.commit(async (tx) => {
		const job = await tx.doc(JobDoc, input.planId, { planId: input.planId });
		endRun(job, input.phase, at);
		input.join.record?.(job, result, at);
		job.phase = input.join.next;
		return { status: "running", checkpoint: checkpointAt(input.join.next) };
	}, input.context);
}

/** Join the landing child: a completed run ends the job `proved`, a refused landing parks it, anything else parks
 * `failed` — the distinction the backend's typed `JobLandingRefused` makes possible. */
export async function joinPromote<CR>(input: {
	runtime: JobRuntime;
	context: JobContext;
	planId: string;
	child: TaskId;
	/** A park reason a *completed* run still yields (a refused landing), when the phase has one. */
	parkOn?: (result: CR) => ParkReason | undefined;
	record?: (job: JobDocValue, result: CR, at: number) => void;
}): Promise<void> {
	const [outcome] = await input.runtime.outcomes([input.child], input.context);
	if (outcome === undefined || outcome.status !== "completed") {
		await parkForHuman({
			runtime: input.runtime,
			context: input.context,
			planId: input.planId,
			from: "promote",
			reason: "failed",
		});
		return;
	}
	const result = outcome.result as CR;
	const reason = input.parkOn?.(result);
	if (reason !== undefined) {
		await parkForHuman({
			runtime: input.runtime,
			context: input.context,
			planId: input.planId,
			from: "promote",
			reason,
		});
		return;
	}
	const at = input.runtime.now();
	const jobResult: JobResult = { planId: input.planId, outcome: "proved", at };
	await input.runtime.commit(async (tx) => {
		const job = await tx.doc(JobDoc, input.planId, { planId: input.planId });
		input.record?.(job, result, at);
		job.outcome = "proved";
		return { status: "terminal", outcome: { status: "completed", result: jobResult } };
	}, input.context);
}

/**
 * The re-entry fields a phase's next run receives: the previous conversation to fork (so it branches its own work) and
 * the instruction a human handed the park; the first run has neither.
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
export async function runPhase(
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
			// A failed verdict parks, but the evidence is committed on the job first so the human sees it.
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

/** Close the run a phase just finished: its `endedAt` on the last run of that phase at the spent attempt. */
function endRun(job: JobDocValue, phase: SpawnedPhase, at: number): void {
	const attempt = job.attempts[phase];
	const run = job.runs.findLast((candidate) => candidate.phase === phase && candidate.attempt === attempt);
	if (run !== undefined && run.endedAt === undefined) run.endedAt = at;
}
