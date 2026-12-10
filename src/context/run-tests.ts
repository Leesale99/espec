/**
 * The `run_tests` tool — a replay-safe progress check that runs only the plan's declared capture command; the empty
 * parameter schema is load-bearing, and the command is human-committed plan content run as the author's trust.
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
