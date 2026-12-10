/** `espec.check.capture` — RED's evidence: the plan's capture command must fail, and a conversation-owned check journals
 * that it did. Its command is human-committed plan content, so it runs unrestricted in the worktree as the author's trust. */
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
					// 126/127 mean the shell could not execute it — not a failing suite, so exit zero makes the verdict false.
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
