/**
 * ProveTask — PROVE: mechanical verification on its own conversation over the union view, one `allSettled` wait at a
 * time, and the `ProofDoc` verdict the promote gate reads.
 *
 * What: `espec.prove` version 1 with three checkpoint phases. `brief` creates PROVE's own task-owned conversation (there
 * is no agent, but the conversation is what an evidence check must attach to); `prepare` calls the job backend's
 * `prepareJob` between commits and writes the returned union view into that conversation's `SandboxDoc`; `checks`
 * derives the plan's suite (or the capture fallback, or a typed failure), creates `espec.check.command` children
 * conversation-owned in PROVE's conversation, sequences `failFast` one single-check `allSettled` wait at a time while an
 * `allSettled` group runs as one wait, and settles the attempt by appending every outcome and the verdict receipt to
 * `ProofDoc` in one commit.
 * Why: PROVE is the one phase with no agent, so its authority is the journaled outcome of child check tasks (D6) and the
 * union view is the evidence — a check must verify exactly what the landing will produce, which a single worktree cannot.
 * A failed check is a *completed* task carrying `passed: false` (example 32), never a faulted one, so failure-as-evidence
 * is what the supervisor parks with rather than instead of. `policy: "failFast"` is never used: the engine's failFast is
 * fault-scoped while espec's is evidence-scoped (design §12a), so the short-circuit is manual — spawn one failFast check,
 * wait for it, and on a failure record the rest of its contiguous group as `skipped` evidence without creating them. A
 * retry is the supervisor's (`RetryRequest { scope: "prove" }` re-spawns PROVE as a new phase attempt), so this file
 * appends to `ProofDoc` and never rewrites an earlier attempt.
 * Depends on: the context barrel (the plan sections), the checks barrel (`CommandCheckTask`, `CheckResult`), the state
 * barrel (`ProofDoc`, `ProofEvent`, `SandboxDoc`, the proof verdict vocabulary, the plan/workspace types), the job backend
 * port, and pi-durable's task/conversation DSL. Consumers: `workflow/index.ts`'s `createWorkflowTasks(backend)` (the
 * supervisor spawns this token) and the PROVE suite.
 */
import {
	configure,
	defineTask,
	type ConversationId,
	type PhaseHandler,
	type Task,
	type TaskId,
} from "@earendil-works/pi-durable";
import { createEspecContext } from "../context/index.ts";
import {
	ProofDoc,
	ProofEvent,
	SandboxDoc,
	type CheckOutcome,
	type JobBackend,
	type PlanContent,
	type PlanProveCheck,
	type PlanWorkspace,
	type ProofVerdict,
} from "../state/index.ts";
import { CommandCheckTask, type CheckResult } from "./checks/index.ts";
import type { PhaseAttemptInput } from "./phase-runs.ts";

/** How a plan-declared check joins its neighbours; omitted in the plan means `allSettled`. */
type ProveCheckMode = "failFast" | "allSettled";

/** The name the capture fallback is journaled under when the plan declares no suite (R-5.5). */
const CAPTURE_CHECK_NAME = "capture";

/** One normalised check PROVE runs: the plan's own values, with the admission default applied. */
type ProveCheckSpec = { name: string; command: string; mode: ProveCheckMode };

/** What PROVE is given: the plan, the supervisor's attempt number, and the plan's frozen evidence values. */
export type ProveInput = PhaseAttemptInput & {
	/** The plan's evidence suite, in plan order (R-5.5 falls back to `capture` when absent). */
	prove?: PlanProveCheck[];
	capture?: PlanContent["capture"];
	workspace?: PlanWorkspace;
};

/** Which checks a PROVE attempt was run for: the plan's suite or the single capture fallback. */
type ProveChecks = {
	specs: ProveCheckSpec[];
	/** Why there is nothing to prove (neither a suite nor a capture command), when `specs` is empty. */
	reason?: string;
};

/** The wait a checkpoint is parked on: the children created for one group, and where they start in the suite. */
type PendingChecks = { ids: TaskId[]; from: number };

/** PROVE's durable checkpoint: its own conversation, the outcomes accumulated so far, and the group it is waiting on. */
export type ProveCheckpoint =
	| { phase: "brief"; attempt: number }
	| { phase: "prepare"; attempt: number; conversationId: ConversationId; fresh: boolean }
	| {
			phase: "checks";
			attempt: number;
			conversationId: ConversationId;
			/** Every outcome this attempt has journaled so far, in plan order (skipped entries included). */
			outcomes: CheckOutcome[];
			/** The next suite position to spawn: past every check already created or skipped. */
			cursor: number;
			/** Present means the checkpoint is the join for these children, not their spawn. */
			pending?: PendingChecks;
	  };

/** What a completed PROVE run hands the supervisor: the verdict, the attempt, the evidence count and its conversation. */
export type ProveResult = {
	phase: "prove";
	attempt: number;
	verdict: ProofVerdict;
	/** How many journaled outcomes this attempt holds; the supervisor's proof receipt records the same count. */
	checks: number;
	conversationId: ConversationId;
	/** Why the attempt could prove nothing (neither a suite nor a capture command), when it could not. */
	reason?: string;
};

/** The task token the supervisor spawns; its checkpoint union is PROVE's own, not the stub union. */
export type ProveTaskToken = Task<ProveInput, ProveCheckpoint, ProveResult, object>;

/** The role's durable instructions: there is no model in PROVE, so the text only names the conversation's purpose. */
function proveInstructions(planId: string, attempt: number): string {
	return [
		`This conversation owns the evidence checks for espec plan ${planId}, prove attempt ${attempt}.`,
		"No agent runs here; the checks are conversation-owned tasks whose environment is the union workspace.",
	].join("\n");
}

/**
 * The checks one attempt runs, in plan order: the plan's suite when it declares one, otherwise the capture command
 * re-run as the single check, otherwise nothing — with the reason a human should read (R-5.5: never invent a command).
 */
function proveChecks(input: ProveInput): ProveChecks {
	if (input.prove !== undefined && input.prove.length > 0) {
		return {
			specs: input.prove.map((check) => ({
				name: check.name,
				command: check.command,
				mode: check.mode ?? "allSettled",
			})),
		};
	}
	if (input.capture !== undefined) {
		return { specs: [{ name: CAPTURE_CHECK_NAME, command: input.capture.command, mode: "allSettled" }] };
	}
	return { specs: [], reason: "the plan declares neither a prove suite nor a capture command" };
}

/** The end (exclusive) of the run of consecutive checks sharing `start`'s mode: one `allSettled` group. */
function sameModeRun(specs: readonly ProveCheckSpec[], start: number): number {
	const mode = specs[start]?.mode;
	let end = start;
	while (end < specs.length && specs[end]?.mode === mode) end += 1;
	return end;
}

/** The `ProofDoc` outcome of one completed check task: a nonzero exit is evidence, never a fault (example 32). */
function passedOutcome(spec: ProveCheckSpec, attempt: number, result: CheckResult, at: number): CheckOutcome {
	return {
		check: spec.name,
		attempt,
		status: result.passed ? "passed" : "failed",
		command: spec.command,
		exitCode: result.exit,
		...(result.outputRef === undefined ? {} : { outputRef: result.outputRef }),
		at,
	};
}

/** The `ProofDoc` outcome of a check child that did not complete: a fault still fails the attempt, with no exit code. */
function faultedOutcome(spec: ProveCheckSpec, attempt: number, at: number): CheckOutcome {
	return { check: spec.name, attempt, status: "failed", command: spec.command, at };
}

/** The `ProofDoc` outcome of a failFast check never created because an earlier group member failed. */
function skippedOutcome(spec: ProveCheckSpec, attempt: number, at: number): CheckOutcome {
	return { check: spec.name, attempt, status: "skipped", command: spec.command, at };
}

/** The two types PROVE's helpers receive, derived from pi-durable's phase handler so the zone imports no chord path. */
type ProveHandler = PhaseHandler<ProveInput, ProveCheckpoint, ProveCheckpoint, ProveResult, object>;
type ProveRuntime = Parameters<ProveHandler>[1];
type ProveContext = Parameters<ProveHandler>[2];

/** What settling an attempt needs: the vocabulary plus the evidence this attempt produced. */
type SettleInput = {
	runtime: ProveRuntime;
	context: ProveContext;
	planId: string;
	attempt: number;
	conversationId: ConversationId;
	specs: readonly ProveCheckSpec[];
	outcomes: readonly CheckOutcome[];
	reason?: string;
};

/**
 * Settle the attempt in one commit: append its outcomes and the verdict receipt to `ProofDoc`, append the root
 * `ProofEvent`, and commit the completed result the supervisor joins.
 *
 * The whole attempt lands here rather than incrementally, so a crash before this commit reruns the same joins with the
 * same accumulated outcomes (the checkpoint carries them) and a retry's new attempt appends rather than overwrites.
 */
async function settleAttempt(input: SettleInput): Promise<void> {
	const at = input.runtime.now();
	const verdict: ProofVerdict =
		input.specs.length === 0
			? "inconclusive"
			: input.outcomes.some((outcome) => outcome.status === "failed")
				? "failed"
				: "passed";
	const result: ProveResult = {
		phase: "prove",
		attempt: input.attempt,
		verdict,
		checks: input.outcomes.length,
		conversationId: input.conversationId,
		...(input.reason === undefined ? {} : { reason: input.reason }),
	};
	await input.runtime.commit(async (tx) => {
		const proof = await tx.doc(ProofDoc, input.planId, { planId: input.planId });
		proof.checks.push(...input.outcomes);
		proof.verdict = { verdict, attempt: input.attempt, at };
		// The proof is announced on the carrier conversation (the root): a projection reads the event, never the task.
		await tx.appendEntry(ProofEvent, input.runtime.conversationId, {
			data: {
				planId: input.planId,
				verdict,
				attempt: input.attempt,
				at,
			},
		});
		return { status: "terminal", outcome: { status: "completed", result } };
	}, input.context);
}

/**
 * Build PROVE for one job backend (D23). The definition is a factory, not a constant, because `prepareJob`/`envFor` are
 * host-injected; the supervisor receives the token through `createWorkflowTasks(backend)`.
 */
export function createProveTask(backend: JobBackend): ProveTaskToken {
	return defineTask<ProveInput, ProveCheckpoint, ProveResult>({
		name: "espec.prove",
		version: 1,
		initial: (input) => ({ phase: "brief", attempt: input.attempt }),
		// Identity migration (Z7): a clean build has no older checkpoint, and the seam keeps the first real bump normal.
		migrate: (input, checkpoint) => ({
			input: input as ProveInput,
			checkpoint: checkpoint as ProveCheckpoint,
		}),
		phases: {
			brief: async (task, runtime, context) => {
				const checkpoint = task.state.checkpoint as Extract<ProveCheckpoint, { phase: "brief" }>;
				const { planId } = task.input;
				await runtime.commit(
					async (tx) => {
						// Rerun dedupe: a conversation this task already owns is adopted, never created twice.
						const existing = (await tx.scanConversations({ ownerTaskId: runtime.taskId }, 1)).items[0];
						let conversationId: ConversationId;
						let fresh: boolean;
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
						// PROVE has no role pack: the conversation exists to own the checks and resolve their workspace.
						await configure(tx, conversationId, {
							extensions: [createEspecContext(planId)],
							instructions: proveInstructions(planId, checkpoint.attempt),
						});
						return {
							status: "running",
							checkpoint: { phase: "prepare", attempt: checkpoint.attempt, conversationId, fresh },
						};
					},
					context,
				);
			},
			prepare: async (task, runtime, context) => {
				const checkpoint = task.state.checkpoint as Extract<ProveCheckpoint, { phase: "prepare" }>;
				// Provisioning is an effect between commits: the backend is idempotent by the job branch, and this call is
				// also what re-applies both worktrees' diffs to the union view after each phase settled.
				const workspace = await backend.prepareJob({ planId: task.input.planId, workspace: task.input.workspace });
				await runtime.commit(
					async (tx) => {
						if (checkpoint.fresh) {
							const sandbox = await tx.doc(SandboxDoc, checkpoint.conversationId);
							sandbox.ref = workspace.union;
							sandbox.createdAt = runtime.now();
						}
						return {
							status: "running",
							checkpoint: {
								phase: "checks",
								attempt: checkpoint.attempt,
								conversationId: checkpoint.conversationId,
								outcomes: [],
								cursor: 0,
							},
						};
					},
					context,
				);
			},
			checks: async (task, runtime, context) => {
				const checkpoint = task.state.checkpoint as Extract<ProveCheckpoint, { phase: "checks" }>;
				const { specs, reason } = proveChecks(task.input);
				const outcomes: CheckOutcome[] = [...checkpoint.outcomes];
				let cursor = checkpoint.cursor;

				if (checkpoint.pending !== undefined) {
					const { ids, from } = checkpoint.pending;
					// Every child is terminal once this invocation runs: `outcomes()` reads the committed records, so a rerun
					// after a crash repeats this join rather than missing it.
					const results = await runtime.outcomes(ids, context);
					const at = runtime.now();
					let failed = false;
					for (let offset = 0; offset < ids.length; offset += 1) {
						const spec = specs[from + offset];
						const outcome = results[offset];
						if (spec === undefined || outcome === undefined) {
							throw new Error(
								`plan ${task.input.planId}: prove join ${from}+${offset} does not match its suite and outcomes`,
							);
						}
						if (outcome.status === "completed") {
							const recorded = passedOutcome(spec, checkpoint.attempt, outcome.result as CheckResult, at);
							outcomes.push(recorded);
							if (recorded.status === "failed") failed = true;
						} else {
							outcomes.push(faultedOutcome(spec, checkpoint.attempt, at));
							failed = true;
						}
					}
					cursor = from + ids.length;
					// R-5.2: a failed failFast check skips the rest of its contiguous group as evidence, without creating
					// those tasks. `policy: "failFast"` is never used — this manual short-circuit is the evidence-scoped one.
					if (specs[from]?.mode === "failFast" && failed) {
						while (cursor < specs.length && specs[cursor]?.mode === "failFast") {
							const spec = specs[cursor];
							if (spec !== undefined) outcomes.push(skippedOutcome(spec, checkpoint.attempt, at));
							cursor += 1;
						}
					}
				}

				if (cursor >= specs.length) {
					await settleAttempt({
						runtime,
						context,
						planId: task.input.planId,
						attempt: checkpoint.attempt,
						conversationId: checkpoint.conversationId,
						specs,
						outcomes,
						...(reason === undefined ? {} : { reason }),
					});
					return;
				}

				const spec = specs[cursor];
				if (spec === undefined) {
					throw new Error(`plan ${task.input.planId}: prove cursor ${cursor} names no check`);
				}
				// A failFast check waits alone; an allSettled group is spawned and waited on as one.
				const end = spec.mode === "failFast" ? cursor + 1 : sameModeRun(specs, cursor);
				const group = specs.slice(cursor, end);
				const from = cursor;
				await runtime.commit(
					async (tx) => {
						const ids: TaskId[] = [];
						for (const each of group) {
							// Conversation-owned in PROVE's own conversation: `runtime.env()` in the check resolves the union
							// `SandboxDoc` written by `prepare`, and the job → PROVE → conversation → checks cascade holds.
							const created = await tx.createTask(
								CommandCheckTask,
								{
									planId: task.input.planId,
									check: each.name,
									attempt: checkpoint.attempt,
									command: each.command,
								},
								{ ownership: { kind: "conversation" }, conversationId: checkpoint.conversationId },
							);
							ids.push(created);
						}
						return {
							status: "waiting",
							checkpoint: { ...checkpoint, outcomes, cursor, pending: { ids, from } },
							on: ids,
							policy: "allSettled",
						};
					},
					context,
				);
			},
		},
		abort: async (_task, runtime, context) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
	});
}
