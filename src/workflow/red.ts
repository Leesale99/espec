/**
 * RedTask — RED: a fresh task-owned conversation, a deterministic prompt, the capture check, and a forked retry.
 *
 * What: `espec.red` version 1 with four checkpoint phases: `brief` creates the attempt conversation (or forks this
 * task's latest one), configures the plan sections and the RED role pack, and writes `SandboxDoc` only for a fresh
 * conversation; `prepare` calls the job backend's `prepareJob` between commits and records the `/spec` workspace
 * reference; `prompt` admits the deterministic question with a `requestId` and a `SubmissionSettled` notify key, then
 * sleeps; `answer` authenticates the settled wake against the attempt's own conversation and `requestId`, reads the
 * assistant entry it names, spawns the conversation-owned capture check in the same commit as its checkpoint, joins
 * `allSettled`, and either advances, forks one attempt outward, or settles a typed failure.
 * Why: RED's product is the failing suite the spec gate approves, so its evidence must be a child check task journaled
 * before any gate reads it (D6), and its conversation must be fresh — never the root transcript — so the agent sees
 * committed documents, not inherited chat (rule 6). A retry forks the previous attempt at its latest entry and keeps the
 * same workspace through `SandboxDoc.fork: "current"`; a settled answer with no assistant text is a failed attempt, not
 * silence to retry; and a spent two-attempt budget settles a result the supervisor parks with reason `budget`.
 * Depends on: the context barrel (sections, RED role pack), the checks barrel (`CaptureTask`), the state barrel
 * (`SandboxDoc`, `attemptSignalKey`, plan/workspace types), the job backend port, and pi-durable's task/conversation DSL.
 * Consumers: `workflow/index.ts`'s `createWorkflowTasks(backend)` (the supervisor spawns this token) and the RED suite.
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
	type TaskId,
} from "@earendil-works/pi-durable";
import { createEspecContext, RedRolePack } from "../context/index.ts";
import {
	SandboxDoc,
	attemptSignalKey,
	type JobBackend,
	type PlanContent,
	type PlanWorkspace,
} from "../state/index.ts";
import { CaptureTask, type CheckResult } from "./checks/index.ts";
import type { PhaseAttemptInput } from "./phase-runs.ts";

/** RED's attempt budget: two captures, then the job parks with reason `budget`. */
export const RED_ATTEMPT_BUDGET = 2;

/** What RED is given: the plan, the supervisor's attempt number, and the plan values frozen at admission. */
export type RedInput = PhaseAttemptInput & {
	capture?: PlanContent["capture"];
	workspace?: PlanWorkspace;
	/** The supervisor's previous conversation, when a re-entry forks instead of starting fresh (Phase 7 wiring). */
	forkOf?: ConversationId;
	/** A human instruction folded into the next prompt, when a re-entry carries one. */
	feedback?: string;
};

/** RED's durable checkpoint: one member per phase, carrying the attempt and the conversation it owns. */
export type RedCheckpoint =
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
			/** The capture child this attempt spawned; present means the checkpoint is the join, not the spawn. */
			child?: TaskId;
	  };

/** How RED ended, as the supervisor's join reads it. */
export type RedOutcome = "captured" | "budget" | "failed";

/** What a completed RED run hands the supervisor: the verdict, the attempt, and the conversation it used. */
export type RedResult = {
	phase: "red";
	attempt: number;
	outcome: RedOutcome;
	conversationId?: ConversationId;
	requestId?: string;
	/** Why a `failed` outcome is not a capture verdict (no plan, no command, an unanswered answer). */
	reason?: string;
};

/** The task token the supervisor spawns; its checkpoint union is RED's own, not the stub union. */
export type RedTaskToken = Task<RedInput, RedCheckpoint, RedResult, object>;

/** The role's durable instructions: deterministic from the planId and the attempt. */
function redInstructions(planId: string, attempt: number): string {
	return [
		`You are RED for espec plan ${planId}, attempt ${attempt}.`,
		"You write failing tests in /spec that capture the plan's intent. Do not implement the feature; GREEN does that.",
		"Use the tools you are given. When the suite is written, answer with a short summary of the failing evidence.",
	].join("\n");
}

/**
 * The question RED answers: deterministic structured text from the planId, the attempt, the start attempt, any feedback,
 * and the phase role — never a transcript. The committed plan itself reaches the model through the `espec-plan`
 * section, so the prompt and the sections together are reproducible for the same committed documents.
 */
export function redPrompt(input: {
	planId: string;
	attempt: number;
	startAttempt: number;
	feedback?: string;
}): string {
	const lines = [
		`espec RED request`,
		`plan: ${input.planId}`,
		`attempt: ${input.attempt}`,
		`run started at attempt: ${input.startAttempt}`,
		"",
		"Write the failing tests that capture the committed plan in /spec, then answer with a short summary.",
	];
	if (input.feedback !== undefined) lines.push("", `Human feedback: ${input.feedback}`);
	return lines.join("\n");
}

/** The two types RED's helpers receive, derived from pi-durable's phase handler so the zone imports no chord path. */
type RedHandler = PhaseHandler<RedInput, RedCheckpoint, RedCheckpoint, RedResult, object>;
type RedRuntime = Parameters<RedHandler>[1];
type RedContext = Parameters<RedHandler>[2];

/** The answer phase's checkpoint: the attempt whose admitted `requestId` the settled wake must name. */
type AnswerCheckpoint = Extract<RedCheckpoint, { phase: "answer" }>;

/** A settled value this attempt may read as its answer: a done input submission with a concrete answer entry. */
type AdmittedAnswer = SettledSubmissionRecord & {
	readonly status: "done";
	readonly type: "input";
	readonly answer: EntryId;
};

/**
 * Whether a delivered `SubmissionSettled` is the answer this attempt admitted, and not a foreign value under its key.
 *
 * Gate keys share the answer-wait namespace: `planSignalKey(planId)` is `attemptSignalKey(planId, 1)`, and a re-opened
 * spec gate sleeps on `attemptSignalKey(planId, 2)`, the same address a second RED attempt waits on. A wake under that
 * key is therefore only an answer if it proves it is one: the phase conversation, the `requestId` this attempt
 * admitted, a done input submission, and a concrete answer entry. Everything else — an absent or expired value, a
 * write settlement, another conversation's submission, a different request — fails closed to a settled failure.
 */
function isAdmittedAnswer(
	settled: SettledSubmissionRecord | undefined,
	checkpoint: AnswerCheckpoint,
): settled is AdmittedAnswer {
	return (
		settled !== undefined &&
		settled.status === "done" &&
		settled.type === "input" &&
		settled.conversationId === checkpoint.conversationId &&
		settled.requestId === checkpoint.requestId &&
		settled.answer !== undefined
	);
}

/** Commit a typed RED verdict as the task's terminal completed outcome. */
async function settle(runtime: RedRuntime, context: RedContext, result: RedResult): Promise<void> {
	await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result } }), context);
}

/**
 * Build RED for one job backend (D23). The task definition is a factory, not a constant, because `prepareJob`/`envFor`
 * are host-injected; the supervisor receives the token through `createWorkflowTasks(backend)`.
 */
export function createRedTask(backend: JobBackend): RedTaskToken {
	return defineTask<RedInput, RedCheckpoint, RedResult>({
		name: "espec.red",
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
			input: input as RedInput,
			checkpoint: checkpoint as RedCheckpoint,
		}),
		phases: {
			brief: async (task, runtime, context) => {
				const checkpoint = task.state.checkpoint as Extract<RedCheckpoint, { phase: "brief" }>;
				const { planId } = task.input;
				if (task.input.capture === undefined) {
					await settle(runtime, context, {
						phase: "red",
						attempt: checkpoint.attempt,
						outcome: "failed",
						reason: "the plan declares no capture command",
					});
					return;
				}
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
							extensions: [createEspecContext(planId), RedRolePack],
							instructions: redInstructions(planId, checkpoint.attempt),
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
				const checkpoint = task.state.checkpoint as Extract<RedCheckpoint, { phase: "prepare" }>;
				// Provisioning is an effect between commits: the backend is idempotent by the job branch.
				const workspace = await backend.prepareJob({ planId: task.input.planId, workspace: task.input.workspace });
				await runtime.commit(
					async (tx) => {
						if (checkpoint.fresh) {
							const sandbox = await tx.doc(SandboxDoc, checkpoint.conversationId);
							sandbox.ref = workspace.spec;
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
				const checkpoint = task.state.checkpoint as Extract<RedCheckpoint, { phase: "prompt" }>;
				const key = attemptSignalKey(task.input.planId, checkpoint.attempt);
				const requestId = `espec.red:${task.input.planId}:${checkpoint.attempt}`;
				const handle = await runtime.conversation(checkpoint.conversationId, context);
				if (handle === undefined) {
					throw new Error(`plan ${task.input.planId}: RED's conversation ${checkpoint.conversationId} is missing`);
				}
				await runtime.commit(
					async (tx) => {
						// Admission must precede the commit's first table write; documents and the task state may follow.
						await handle.admit(tx, {
							type: "input",
							content: redPrompt({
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
				const checkpoint = task.state.checkpoint as Extract<RedCheckpoint, { phase: "answer" }>;
				const child = checkpoint.child;
				if (child === undefined) {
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
					const settled = state.kind === "value" ? state.value : undefined;
					if (!isAdmittedAnswer(settled, checkpoint)) {
						// Never a retry and never a pass: a wake that cannot prove it is this attempt's answer is a failed attempt.
						await settle(runtime, context, {
							phase: "red",
							attempt: checkpoint.attempt,
							outcome: "failed",
							conversationId: checkpoint.conversationId,
							requestId: checkpoint.requestId,
							reason: "the attempt settled without this attempt's answer",
						});
						return;
					}
					// The answer lives in RED's owned conversation, not the task's carrier conversation, so read it through
					// that conversation's committed context rather than `runtime.entry()` (which is carrier-scoped).
					const view = await runtime.context(checkpoint.conversationId, context);
					const answer = view.entries.find((entry) => entry.id === settled.answer);
					if (!AssistantEntry.is(answer)) {
						// The settled answer id names an entry of another kind: nothing the model said, so no capture is evidence.
						await settle(runtime, context, {
							phase: "red",
							attempt: checkpoint.attempt,
							outcome: "failed",
							conversationId: checkpoint.conversationId,
							requestId: checkpoint.requestId,
							reason: "the settled answer is not an assistant entry",
						});
						return;
					}
					const text = (answer.model ?? [])
						.flatMap((message) =>
							message.role === "assistant"
								? message.content.flatMap((part) => (part.type === "text" ? [part.text] : []))
								: [],
						)
						.join("")
						.trim();
					if (text.length === 0) {
						await settle(runtime, context, {
							phase: "red",
							attempt: checkpoint.attempt,
							outcome: "failed",
							conversationId: checkpoint.conversationId,
							requestId: checkpoint.requestId,
							reason: "the answer carries no assistant text",
						});
						return;
					}
					const command = task.input.capture?.command;
					if (command === undefined) {
						await settle(runtime, context, {
							phase: "red",
							attempt: checkpoint.attempt,
							outcome: "failed",
							conversationId: checkpoint.conversationId,
							requestId: checkpoint.requestId,
							reason: "the plan declares no capture command",
						});
						return;
					}
					await runtime.commit(
						async (tx) => {
							// The check is conversation-owned in RED's conversation, and its id lands in the same commit as the
							// checkpoint: a rerun joins the check it already created instead of creating a second one.
							const created = await tx.createTask(
								CaptureTask,
								{ planId: task.input.planId, check: "capture", attempt: checkpoint.attempt, command },
								{ ownership: { kind: "conversation" }, conversationId: checkpoint.conversationId },
							);
							return {
								status: "waiting",
								checkpoint: { ...checkpoint, child: created },
								on: [created],
								policy: "allSettled",
							};
						},
						context,
					);
					return;
				}

				const [outcome] = await runtime.outcomes([child], context);
				if (outcome === undefined || outcome.status !== "completed") {
					await settle(runtime, context, {
						phase: "red",
						attempt: checkpoint.attempt,
						outcome: "failed",
						conversationId: checkpoint.conversationId,
						requestId: checkpoint.requestId,
						reason: "the capture check did not complete",
					});
					return;
				}
				const capture = outcome.result as CheckResult;
				if (capture.passed) {
					await settle(runtime, context, {
						phase: "red",
						attempt: checkpoint.attempt,
						outcome: "captured",
						conversationId: checkpoint.conversationId,
						requestId: checkpoint.requestId,
					});
					return;
				}
				const spent = checkpoint.attempt - checkpoint.startAttempt + 1;
				if (spent >= RED_ATTEMPT_BUDGET) {
					await settle(runtime, context, {
						phase: "red",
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
			},
		},
		abort: async (_task, runtime, context) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
	});
}
