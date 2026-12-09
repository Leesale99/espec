/**
 * `espec.check.command` — the evidence check PROVE runs: one plan-declared command in the union workspace, journaled
 * as a typed outcome.
 *
 * What: a conversation-owned check task that runs its `command` through `runtime.env()` (PROVE's conversation, whose
 * `SandboxDoc` is the backend's union view) on the shared intent → effect → outcome skeleton, passing exactly when the
 * command exits zero, and recording the exit code and the streamed output reference in its terminal result.
 * Why: PROVE is the only phase with no agent, so every verdict must rest on a child check task journaled before the
 * supervisor reads it (D6) — and a nonzero exit is evidence, not a fault: the task still settles `completed` with
 * `passed: false` (example 32), which is what lets a failed proof park *with* the evidence rather than instead of it.
 * The command is the plan's frozen text, never a model argument, so the check and the plan cannot disagree about what
 * "proved" means. The environment is resolved inside the effect, so a missing environment or a spawn failure becomes a
 * non-passing outcome instead of an untyped fault before the intent commit.
 *
 * The exec trust boundary: `prove[].command` is human-committed plan content, so it runs with the union checkout as its
 * cwd but is not path-restricted. That reach is inherent to running a declared command and is the plan author's trust,
 * not a T0 gap (T0 scopes tool *writes*, D13).
 * Depends on: the checks skeleton, the state barrel's plan/check vocabulary, and pi-durable's task DSL. Consumers:
 * `workflow/prove.ts` (spawns it), the PROVE suite, and the guard suite's rule-3 assertion.
 */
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
