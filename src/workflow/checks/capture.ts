/**
 * `espec.check.capture` — RED's evidence judgement: the plan's capture command must fail, and the check journals
 * that it did.
 *
 * What: a conversation-owned check task that runs `capture.command` through `runtime.env()` (the phase conversation's
 * sandbox) on the shared intent → effect → outcome skeleton, and passes only when the command exited non-zero.
 * Why: RED's product is failing tests — the evidence the human approves at the spec gate (D6) — so a passing suite is a
 * wrong capture and must send RED back to write a real one, while a command that never ran is not evidence either. The
 * command is the plan's, carried in the task input, never a model argument; the outcome is durable on the check task
 * before RED reads it and before the supervisor reaches the spec gate, so a crash cannot make the human approve
 * recomputed evidence. The child is created conversation-owned in RED's conversation, so its `runtime.env()` resolves
 * the same `/spec` worktree the phase writes, and the environment is resolved *inside* the effect: a builder rejection
 * or a missing environment is a non-passing check outcome (evidence), never an untyped fault before the intent commit.
 *
 * The exec trust boundary: `capture.command` is human-committed plan content, so the command runs with the worktree as
 * its cwd but is not path-restricted — that reach is inherent to running the declared command and is the plan author's
 * trust, not a T0 gap (T0 scopes tool *writes*).
 * Depends on: the checks skeleton, the state barrel's plan/check vocabulary, and pi-durable's task DSL. Consumers:
 * `workflow/red.ts` (spawns it), the RED slice suite, and the guard suite.
 */
import { defineTask } from "@earendil-works/pi-durable";
import type { CheckInput, CheckResult, CheckState } from "./skeleton.ts";
import { checkKey, commandCheck } from "./skeleton.ts";

/** What the capture check is given: the plan, the attempt, and the command the plan declared. */
export type CaptureInput = CheckInput & { command: string };

/** The capture check: run the plan's command and judge "the suite failed". */
export const CaptureTask = defineTask<CaptureInput, CheckState, CheckResult>({
	name: "espec.check.capture",
	version: 1,
	initial: () => ({ phase: "check" }),
	// Identity migration (Z7): a clean build has no older checkpoint, and the seam keeps the first real bump normal.
	migrate: (input, checkpoint) => ({
		input: input as CaptureInput,
		checkpoint: checkpoint as CheckState,
	}),
	phases: {
		check: async (task, runtime, context) => {
			await commandCheck({
				runtime,
				context,
				key: checkKey(task.input.planId, task.input.check, task.input.attempt),
				input: { command: task.input.command },
				probe: async () => {
					// Resolve the environment in the effect: a host env-builder rejection becomes a non-passing outcome.
					let env: Awaited<ReturnType<typeof runtime.env>>;
					try {
						env = await runtime.env(context);
					} catch (error) {
						const message = error instanceof Error ? error.message : String(error);
						return { exit: 0, output: [`capture: the environment could not be resolved: ${message}`] };
					}
					if (env === undefined) {
						return { exit: 0, output: ["capture: no execution environment for the phase conversation"] };
					}
					const chunks: string[] = [];
					const execution = await env.exec(task.input.command, { onOutput: (text) => chunks.push(text) }, context);
					if (!execution.ok) {
						// The command never ran, so it is not a failing suite: an exit of zero makes the verdict false.
						return { exit: 0, output: [`capture: ${task.input.command} could not run: ${execution.error.message}`] };
					}
					const output = chunks
						.join("")
						.split("\n")
						.filter((line) => line.length > 0);
					// 126/127 mean the shell could not execute the command; that is not a failing suite and must not be
					// approved as RED's evidence. Exit zero makes the capture verdict false, so RED retries or spends its budget.
					if (execution.value.exitCode === 126 || execution.value.exitCode === 127) {
						return {
							exit: 0,
							output: [`capture: ${task.input.command} could not be executed (exit ${execution.value.exitCode})`, ...output],
						};
					}
					return { exit: execution.value.exitCode, output };
				},
				// RED's success is the opposite of a command check's: the suite must fail to be evidence.
				verdict: (report) => report.exit !== 0,
			});
		},
	},
	abort: async (_task, runtime, context) =>
		runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});
