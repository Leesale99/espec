/**
 * The `run_tests` tool — a replay-safe progress check that runs only the plan's declared capture command.
 *
 * What: a tool with an empty parameter schema. It resolves the asking conversation's plan from its context extension,
 * reads the active plan (the frozen `approvedPlan` wins over `PlanDoc`), and runs `capture.command` through the call's
 * environment. With no plan context, no committed plan, no declared command, or no environment it returns a typed error
 * result without executing anything.
 * Why: a model-chosen command would be unforced suggestion wearing a tool's clothes (design §7). The plan declares the
 * command once, admission freezes it, and this tool is the only progress check GREEN and RED may run; `replay: "safe"`
 * is honest because the command is the plan's and a rerun merely re-executes it. The empty schema is load-bearing: a
 * `command` argument is rejected by validation before the handler runs, so no phrasing can smuggle one in.
 *
 * The exec trust boundary: the command is human-committed plan content, so it runs with the conversation's workspace as
 * cwd but is not path-restricted — that reach is inherent to running the declared command and is the plan author's
 * trust, not a T0 gap (T0 scopes tool *writes*).
 * Depends on: the state barrel (through `sections.ts`), pi-durable's tool DSL and pi-schema. Consumers: the RED role
 * pack and every phase that offers a progress check; `tests/run-tests.test.ts` and the guard suite.
 */
import { defineTool, type ToolExecutionResult } from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";
import { activePlan, planIdOfAgent } from "./sections.ts";

/** A typed fail-closed result: no command ran, and the model is told why. */
function failed(message: string): ToolExecutionResult {
	return { output: [{ type: "text", text: message }], isError: true };
}

export const RunTests = defineTool({
	name: "run_tests",
	description:
		"Run the test command the committed plan declares. Takes no arguments; there is no way to choose a different command.",
	parameters: obj({}),
	replay: "safe",
	async execute(_args, api, context) {
		const planId = planIdOfAgent(await api.agent(context));
		if (planId === undefined) return failed("run_tests: no plan context for this conversation");
		const plan = await activePlan(api, planId, context);
		if (plan === undefined) return failed(`run_tests: no committed plan ${planId}`);
		const command = plan.capture?.command;
		if (command === undefined) return failed(`run_tests: plan ${planId} declares no capture command`);
		const env = api.env;
		if (env === undefined) return failed(`run_tests: no execution environment for ${planId}`);

		const chunks: string[] = [];
		const execution = await env.exec(command, { onOutput: (text) => chunks.push(text) }, context);
		if (!execution.ok) return failed(`run_tests: ${command} could not run: ${execution.error.message}`);
		const text = chunks.join("").trim();
		const body = text.length === 0 ? "" : `\n${text.length > 4000 ? text.slice(-4000) : text}`;
		return {
			output: [{ type: "text", text: `${command}\nexit ${execution.value.exitCode}${body}` }],
			isError: execution.value.exitCode !== 0,
		};
	},
});
