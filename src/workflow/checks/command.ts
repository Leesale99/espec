/** `espec.check.command` — the evidence check PROVE runs: one plan-declared command in the union workspace, journaled as
 * a typed outcome that passes exactly on exit zero, a nonzero exit being evidence rather than a fault. Its command is
 * human-committed plan content, so it runs unrestricted as the author's trust. */
import { defineTask } from "@earendil-works/pi-durable";
import type { CheckInput, CheckResult, CheckState } from "./skeleton.ts";
import { checkKey, commandCheck } from "./skeleton.ts";

/** What one command check is given: the plan, the check's plan name, the attempt, and the command. */
export type CommandCheckTaskInput = CheckInput & { command: string };

/** One command check: run the plan's command in the phase workspace and judge its exit. */
export const CommandCheckTask = defineTask<CommandCheckTaskInput, CheckState, CheckResult>({
	name: "espec.check.command",
	version: 1,
	initial: () => ({ phase: "check" }),
	// Identity migration (Z7): a clean build has no older checkpoint, and the seam keeps the first real bump normal.
	migrate: (input, checkpoint) => ({
		input: input as CommandCheckTaskInput,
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
						return { exit: 1, output: [`check: the environment could not be resolved: ${message}`] };
					}
					if (env === undefined) {
						return { exit: 1, output: ["check: no execution environment for the phase conversation"] };
					}
					const chunks: string[] = [];
					const execution = await env.exec(task.input.command, { onOutput: (text) => chunks.push(text) }, context);
					if (!execution.ok) {
						// The command never ran, so it cannot be evidence that the work passed: a nonzero exit fails the check.
						return { exit: 1, output: [`check: ${task.input.command} could not run: ${execution.error.message}`] };
					}
					const output = chunks
						.join("")
						.split("\n")
						.filter((line) => line.length > 0);
					return { exit: execution.value.exitCode, output };
				},
			});
		},
	},
	abort: async (_task, runtime, context) =>
		runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});
