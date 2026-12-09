/**
 * GreenTask — GREEN: the attempt that implements the frozen approved plan in `/src`, then hands its worktree to PROVE.
 *
 * What: `espec.green` version 1 with four checkpoint phases that mirror RED's body: `brief` creates the attempt
 * conversation (or forks this task's latest one), configures the plan sections and the GREEN role pack, and writes
 * `SandboxDoc` only for a fresh conversation; `prepare` calls the job backend's `prepareJob` between commits and, when
 * the conversation is fresh, records the `/src` workspace reference; `prompt` admits the deterministic question with a
 * `requestId` and a `SubmissionSettled` notify key, then sleeps; `answer` authenticates the settled wake against the
 * attempt's own conversation and `requestId`, reads the assistant entry it names, and settles `implemented`, forks one
 * attempt outward, or settles a spent `budget`.
 * Why: GREEN works from the plan the spec gate froze, never a later amendment — the `espec-plan` section resolves
 * through `activePlan()`, so the committed `JobDoc.approvedPlan` wins. It spawns no evidence check child: its progress
 * checks are `run_tests` capability calls inside its own conversation (rule 5), which is why its checkpoint has no
 * `child` member. An unanswered attempt is a retry, not a failure: the model can be cut off mid-turn (#12414), so
 * attempt N+1 forks attempt N at its latest entry and keeps the same workspace through `SandboxDoc.fork: "current"`
 * until the two-attempt budget parks the job with reason `budget`.
 * Depends on: the context barrel (sections, GREEN role pack), the state barrel (`SandboxDoc`, `attemptSignalKey`,
 * plan/workspace types), the job backend port, and pi-durable's task/conversation DSL.
 * Consumers: `workflow/index.ts`'s `createWorkflowTasks(backend)` (the supervisor spawns this token) and the GREEN suite.
 */
import {
	AssistantEntry,
	SubmissionSettled,
	configure,
	defineTask,
	type ConversationId,
	type EntryId,
	type PhaseHandler,
	type SettledSubmissionRecord,
	type Task,
} from "@earendil-works/pi-durable";
import { createEspecContext, GreenRolePack } from "../context/index.ts";
import { SandboxDoc, attemptSignalKey, type JobBackend, type PlanWorkspace } from "../state/index.ts";
import type { PhaseAttemptInput } from "./phase-runs.ts";

/** GREEN's attempt budget: two attempts, then the job parks with reason `budget`. */
export const GREEN_ATTEMPT_BUDGET = 2;

/** What GREEN is given: the plan, the supervisor's attempt number, and the plan values frozen at admission. */
export type GreenInput = PhaseAttemptInput & {
	workspace?: PlanWorkspace;
	/** The supervisor's previous conversation, when a re-entry forks instead of starting fresh (Phase 7 wiring). */
	forkOf?: ConversationId;
	/** A human instruction folded into the next prompt, when a re-entry carries one. */
	feedback?: string;
};

/** GREEN's durable checkpoint: one member per phase, carrying the attempt and the conversation it owns. */
export type GreenCheckpoint =
	| { phase: "brief"; attempt: number; startAttempt: number; forkOf?: ConversationId; feedback?: string }
	| {
			phase: "prepare";
			attempt: number;
			startAttempt: number;
			conversationId: ConversationId;
			fresh: boolean;
			feedback?: string;
	  }
	| {
			phase: "prompt";
			attempt: number;
			startAttempt: number;
			conversationId: ConversationId;
			feedback?: string;
	  }
	| {
			phase: "answer";
			attempt: number;
			startAttempt: number;
			conversationId: ConversationId;
			requestId: string;
			key: string;
			feedback?: string;
	  };

/** How GREEN ended, as the supervisor's join reads it. */
export type GreenOutcome = "implemented" | "budget" | "failed";

/** What a completed GREEN run hands the supervisor: the verdict, the attempt, and the conversation it used. */
export type GreenResult = {
	phase: "green";
	attempt: number;
	outcome: GreenOutcome;
	conversationId?: ConversationId;
	requestId?: string;
	/** Why a `failed` outcome could not be judged (a foreign wake), for the job document's receipt. */
	reason?: string;
};

/** The task token the supervisor spawns; its checkpoint union is GREEN's own, not the stub union. */
export type GreenTaskToken = Task<GreenInput, GreenCheckpoint, GreenResult, object>;

/** The role's durable instructions: deterministic from the planId and the attempt. */
function greenInstructions(planId: string, attempt: number): string {
	return [
		`You are GREEN for espec plan ${planId}, attempt ${attempt}.`,
		"You implement the approved plan in /src. Do not rewrite the plan; make the committed intent real.",
		"Use the tools you are given. When the implementation is done, answer with a short summary.",
	].join("\n");
}

/**
 * The question GREEN answers: deterministic structured text from the planId, the attempt, the start attempt, any
 * feedback, and the phase role — never a transcript. The frozen approved plan itself reaches the model through the
 * `espec-plan` section, so an amendment committed after the spec gate cannot change this attempt's instructions.
 */
export function greenPrompt(input: {
	planId: string;
	attempt: number;
	startAttempt: number;
	feedback?: string;
}): string {
	const lines = [
		`espec GREEN request`,
		`plan: ${input.planId}`,
		`attempt: ${input.attempt}`,
		`run started at attempt: ${input.startAttempt}`,
		"",
		"Implement the committed plan in /src, then answer with a short summary.",
	];
	if (input.feedback !== undefined) lines.push("", `Human feedback: ${input.feedback}`);
	return lines.join("\n");
}

/** The two types GREEN's helpers receive, derived from pi-durable's phase handler so the zone imports no chord path. */
type GreenHandler = PhaseHandler<GreenInput, GreenCheckpoint, GreenCheckpoint, GreenResult, object>;
type GreenRuntime = Parameters<GreenHandler>[1];
type GreenContext = Parameters<GreenHandler>[2];

/** The answer phase's checkpoint: the attempt whose admitted `requestId` the settled wake must name. */
type AnswerCheckpoint = Extract<GreenCheckpoint, { phase: "answer" }>;

/** Commit a typed GREEN verdict as the task's terminal completed outcome. */
async function settle(runtime: GreenRuntime, context: GreenContext, result: GreenResult): Promise<void> {
	await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result } }), context);
}

/**
 * Retry one unanswered attempt in a fork that keeps the workspace, or settle `budget` when the budget is spent.
 *
 * The fork names the attempt it branches, so `brief` copies the `SandboxDoc` (`fork: "current"`) instead of writing a
 * second one: the same `/src` worktree carries from attempt N to attempt N+1. A spent budget is a supervisor park, not
 * a task failure — the attempt was answered by nothing, which is a human decision to retry or abandon.
 */
async function retryOrBudget(
	runtime: GreenRuntime,
	context: GreenContext,
	checkpoint: AnswerCheckpoint,
): Promise<void> {
	const spent = checkpoint.attempt - checkpoint.startAttempt + 1;
	if (spent >= GREEN_ATTEMPT_BUDGET) {
		await settle(runtime, context, {
			phase: "green",
			attempt: checkpoint.attempt,
			outcome: "budget",
			conversationId: checkpoint.conversationId,
			requestId: checkpoint.requestId,
		});
		return;
	}
	await runtime.commit(
		() => ({
			status: "running",
			checkpoint: {
				phase: "brief",
				attempt: checkpoint.attempt + 1,
				startAttempt: checkpoint.startAttempt,
				forkOf: checkpoint.conversationId,
				...(checkpoint.feedback === undefined ? {} : { feedback: checkpoint.feedback }),
			},
		}),
		context,
	);
}

/**
 * Build GREEN for one job backend (D23). The task definition is a factory, not a constant, because `prepareJob`/`envFor`
 * are host-injected; the supervisor receives the token through `createWorkflowTasks(backend)`.
 */
export function createGreenTask(backend: JobBackend): GreenTaskToken {
	return defineTask<GreenInput, GreenCheckpoint, GreenResult>({
		name: "espec.green",
		version: 1,
		initial: (input) => ({
			phase: "brief",
			attempt: input.attempt,
			startAttempt: input.attempt,
			...(input.forkOf === undefined ? {} : { forkOf: input.forkOf }),
			...(input.feedback === undefined ? {} : { feedback: input.feedback }),
		}),
		// Identity migration (Z7): a clean build has no older checkpoint, and the seam keeps the first real bump normal.
		migrate: (input, checkpoint) => ({
			input: input as GreenInput,
			checkpoint: checkpoint as GreenCheckpoint,
		}),
		phases: {
			brief: async (task, runtime, context) => {
				const checkpoint = task.state.checkpoint as Extract<GreenCheckpoint, { phase: "brief" }>;
				const { planId } = task.input;
				await runtime.commit(
					async (tx) => {
						let conversationId: ConversationId;
						let fresh: boolean;
						if (checkpoint.forkOf !== undefined) {
							// A retry branches this task's own work at its latest entry; `fork: "current"` keeps the SandboxDoc.
							const at = await tx.latestEntryId(checkpoint.forkOf);
							if (at === undefined) {
								throw new Error(`plan ${planId}: cannot fork attempt ${checkpoint.attempt} from an empty conversation`);
							}
							const forked = await tx.forkConversation(checkpoint.forkOf, at, {
								ownership: { kind: "task", taskId: runtime.taskId },
							});
							conversationId = forked.id;
							fresh = false;
						} else {
							// Rerun dedupe: a conversation this task already owns is adopted, never created twice.
							const existing = (await tx.scanConversations({ ownerTaskId: runtime.taskId }, 1)).items[0];
							if (existing !== undefined) {
								conversationId = existing.id;
								fresh = false;
							} else {
								const created = await tx.createConversation({
									ownership: { kind: "task", taskId: runtime.taskId },
								});
								conversationId = created.id;
								fresh = true;
							}
						}
						await configure(tx, conversationId, {
							extensions: [createEspecContext(planId), GreenRolePack],
							instructions: greenInstructions(planId, checkpoint.attempt),
						});
						return {
							status: "running",
							checkpoint: {
								phase: "prepare",
								attempt: checkpoint.attempt,
								startAttempt: checkpoint.startAttempt,
								conversationId,
								fresh,
								...(checkpoint.feedback === undefined ? {} : { feedback: checkpoint.feedback }),
							},
						};
					},
					context,
				);
			},
			prepare: async (task, runtime, context) => {
				const checkpoint = task.state.checkpoint as Extract<GreenCheckpoint, { phase: "prepare" }>;
				// Provisioning is an effect between commits: the backend is idempotent by the job branch.
				const workspace = await backend.prepareJob({ planId: task.input.planId, workspace: task.input.workspace });
				await runtime.commit(
					async (tx) => {
						if (checkpoint.fresh) {
							const sandbox = await tx.doc(SandboxDoc, checkpoint.conversationId);
							sandbox.ref = workspace.src;
							sandbox.createdAt = runtime.now();
						}
						return {
							status: "running",
							checkpoint: {
								phase: "prompt",
								attempt: checkpoint.attempt,
								startAttempt: checkpoint.startAttempt,
								conversationId: checkpoint.conversationId,
								...(checkpoint.feedback === undefined ? {} : { feedback: checkpoint.feedback }),
							},
						};
					},
					context,
				);
			},
			prompt: async (task, runtime, context) => {
				const checkpoint = task.state.checkpoint as Extract<GreenCheckpoint, { phase: "prompt" }>;
				const key = attemptSignalKey(task.input.planId, checkpoint.attempt);
				const requestId = `espec.green:${task.input.planId}:${checkpoint.attempt}`;
				const handle = await runtime.conversation(checkpoint.conversationId, context);
				if (handle === undefined) {
					throw new Error(`plan ${task.input.planId}: GREEN's conversation ${checkpoint.conversationId} is missing`);
				}
				await runtime.commit(
					async (tx) => {
						// Admission must precede the commit's first table write; documents and the task state may follow.
						await handle.admit(tx, {
							type: "input",
							content: greenPrompt({
								planId: task.input.planId,
								attempt: checkpoint.attempt,
								startAttempt: checkpoint.startAttempt,
								...(checkpoint.feedback === undefined ? {} : { feedback: checkpoint.feedback }),
							}),
							requestId,
							notify: { taskId: runtime.taskId, key },
						});
						return {
							status: "sleeping",
							checkpoint: {
								phase: "answer",
								attempt: checkpoint.attempt,
								startAttempt: checkpoint.startAttempt,
								conversationId: checkpoint.conversationId,
								requestId,
								key,
								...(checkpoint.feedback === undefined ? {} : { feedback: checkpoint.feedback }),
							},
							signals: [SubmissionSettled.key(key)],
						};
					},
					context,
				);
			},
			answer: async (task, runtime, context) => {
				const checkpoint = task.state.checkpoint as AnswerCheckpoint;
				const state = await runtime.readSignal(SubmissionSettled, checkpoint.key, context);
				if (state === undefined) {
					// A crash before the sleep was re-entered: hold the same address again, never admit a second prompt.
					await runtime.commit(
						() => ({
							status: "sleeping",
							checkpoint,
							signals: [SubmissionSettled.key(checkpoint.key)],
						}),
						context,
					);
					return;
				}
				const settled: SettledSubmissionRecord | undefined = state.kind === "value" ? state.value : undefined;
				if (settled === undefined) {
					// A signals-only sleep cannot expire; a non-value wake is corruption and must not be read as success.
					await settle(runtime, context, {
						phase: "green",
						attempt: checkpoint.attempt,
						outcome: "failed",
						conversationId: checkpoint.conversationId,
						requestId: checkpoint.requestId,
						reason: "the settled signal carries no submission value",
					});
					return;
				}
				if (settled.status !== "done" || settled.type !== "input") {
					// Not an answer at all: the model's run was cut off or answered another kind of submission.
					await retryOrBudget(runtime, context, checkpoint);
					return;
				}
				if (settled.conversationId !== checkpoint.conversationId || settled.requestId !== checkpoint.requestId) {
					// A foreign value under this attempt's key: unlike silence, it can never become this attempt's answer.
					await settle(runtime, context, {
						phase: "green",
						attempt: checkpoint.attempt,
						outcome: "failed",
						conversationId: checkpoint.conversationId,
						requestId: checkpoint.requestId,
						reason: "the attempt settled without this attempt's answer",
					});
					return;
				}
				// The answer lives in GREEN's owned conversation, not the task's carrier conversation, so read it through
				// that conversation's committed context rather than `runtime.entry()` (which is carrier-scoped).
				const view = await runtime.context(checkpoint.conversationId, context);
				const answer: EntryId = settled.answer;
				const entry = view.entries.find((candidate) => candidate.id === answer);
				if (!AssistantEntry.is(entry)) {
					// No assistant entry: the run left no text this phase can call its answer.
					await retryOrBudget(runtime, context, checkpoint);
					return;
				}
				const text = (entry.model ?? [])
					.flatMap((message) =>
						message.role === "assistant"
							? message.content.flatMap((part) => (part.type === "text" ? [part.text] : []))
							: [],
					)
					.join("")
					.trim();
				if (text.length === 0) {
					// An empty answer is #12414's truncation, not evidence: retry, then park on a spent budget.
					await retryOrBudget(runtime, context, checkpoint);
					return;
				}
				await settle(runtime, context, {
					phase: "green",
					attempt: checkpoint.attempt,
					outcome: "implemented",
					conversationId: checkpoint.conversationId,
					requestId: checkpoint.requestId,
				});
			},
		},
		abort: async (_task, runtime, context) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
	});
}
