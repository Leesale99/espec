/**
 * The `run_tests` tool: no command argument, the plan's declared capture command, and fail-closed without a plan.
 *
 * Why: `run_tests` is the one replay-safe progress check, and the whole point is that a model cannot choose the command.
 * The schema test is the mechanical half (an unknown `command` is rejected before the handler), and the three harness
 * cases prove the handler's fail-closed branches execute nothing: no plan context, no committed plan, no declared
 * command. The success case writes a marker through the plan's own command, so "it execs the plan's command" is observed
 * as a file, not as a sentence in a result.
 * Depends on: `tests/helpers/harness.ts`, `faux.ts`, `tool.ts`, `backend.ts`, `plan.ts`, the context barrel (`RunTests`,
 * `createEspecContext`, `RedRolePack`), and the state barrel. The env is a plain Node directory; the RED slice covers
 * the `SandboxDoc` resolution.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import {
	createRegistry,
	ToolResultEntry,
	type EntryRecord,
	type Extension,
	type Registry,
	type ToolResultMessage,
} from "@earendil-works/pi-durable";
import { compile } from "@earendil-works/pi-schema";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { RedRolePack, RunTests, createEspecContext } from "../src/context/index.ts";
import type { PlanContent } from "../src/state/index.ts";
import { testBackend, type TestBackend } from "./helpers/backend.ts";
import { createClock } from "./helpers/clock.ts";
import { parkedIn } from "./helpers/graph.ts";
import { jobDocOf, openMachine } from "./helpers/machine.ts";
import { FAUX_MODEL, fauxModel } from "./helpers/faux.ts";
import { openMemory } from "./helpers/harness.ts";
import { PLAN, commitPlan, sandboxEnv, workflowRegistry } from "./helpers/plan.ts";
import { toolStep } from "./helpers/tool.ts";

const START = Date.UTC(2026, 11, 9, 9);

/** The text of the first tool result in a conversation's transcript. */
function toolResultText(items: readonly EntryRecord[]): string {
	for (const entry of items) {
		if (!ToolResultEntry.is(entry)) continue;
		const message = entry.model?.[0] as ToolResultMessage | undefined;
		return (message?.content ?? []).map((part) => (part.type === "text" ? part.text : "")).join("");
	}
	return "";
}

test("run_tests' schema accepts no arguments and rejects a command argument", () => {
	const validator = compile(RunTests.parameters);
	assert.equal(validator.validate({}).ok, true, "the empty call is valid");
	assert.equal(validator.validate({ command: "rm -rf /" }).ok, false, "a model-chosen command is rejected by schema");
});

test("run_tests execs the plan's declared capture command", async () => {
	const directory = mkdtempSync(join(tmpdir(), "espec-run-tests-"));
	const planId = "run-tests-plan";
	const plan: PlanContent = {
		...PLAN,
		capture: { command: "node -e \"require('fs').writeFileSync('ran.txt', 'yes')\"" },
	};
	const clock = createClock(START);
	const backend = testBackend();
	const { harness, close } = await openMemory({
		registry: workflowRegistry({ planId, backend }),
		now: clock.now,
		models: fauxModel([toolStep("run_tests", {}), fauxAssistantMessage("The suite ran.")]).models,
		env: () => new NodeExecutionEnv({ cwd: directory }),
	});
	try {
		const root = await harness.root(BACKGROUND_CONTEXT, {
			agent: { model: FAUX_MODEL, extensions: [createEspecContext(planId), RedRolePack] },
		});
		await commitPlan({ root, planId, plan, now: clock.now });
		await (await root.submit({ type: "input", content: "Run the tests." }, BACKGROUND_CONTEXT)).wait(BACKGROUND_CONTEXT);
		assert.equal(existsSync(join(directory, "ran.txt")), true, "the plan's command ran in the call's environment");
		const entries = await root.entries({ order: "ascending" }, 50, undefined, BACKGROUND_CONTEXT);
		assert.match(toolResultText(entries.items), /exit 0/, "the result reports the command and its exit");
	} finally {
		await close();
		backend.dispose();
		rmSync(directory, { recursive: true, force: true });
	}
});

/** Open a session with a deliberately incomplete plan context and return the first tool result. */
async function failClosed(options: {
	registry: Registry;
	extensions: readonly Extension[];
	plan?: PlanContent;
	planId: string;
	directory: string;
}): Promise<string> {
	const clock = createClock(START);
	const backend = testBackend();
	const { harness, close } = await openMemory({
		registry: options.registry,
		now: clock.now,
		models: fauxModel([toolStep("run_tests", {}), fauxAssistantMessage("Done.")]).models,
		env: () => new NodeExecutionEnv({ cwd: options.directory }),
	});
	try {
		const root = await harness.root(BACKGROUND_CONTEXT, {
			agent: { model: FAUX_MODEL, extensions: options.extensions },
		});
		if (options.plan !== undefined) await commitPlan({ root, planId: options.planId, plan: options.plan, now: clock.now });
		await (await root.submit({ type: "input", content: "Run the tests." }, BACKGROUND_CONTEXT)).wait(BACKGROUND_CONTEXT);
		const entries = await root.entries({ order: "ascending" }, 50, undefined, BACKGROUND_CONTEXT);
		return toolResultText(entries.items);
	} finally {
		await close();
		backend.dispose();
	}
}

test("run_tests fails closed with no plan context", async () => {
	const directory = mkdtempSync(join(tmpdir(), "espec-run-tests-"));
	const registry = createRegistry();
	registry.install(RedRolePack);
	try {
		const text = await failClosed({
			registry,
			extensions: [RedRolePack],
			planId: "no-context",
			directory,
		});
		assert.match(text, /no plan context/);
		assert.equal(existsSync(join(directory, "ran.txt")), false, "nothing executed");
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("run_tests fails closed when the plan was never committed", async () => {
	const directory = mkdtempSync(join(tmpdir(), "espec-run-tests-"));
	const planId = "missing-plan";
	const registry = createRegistry();
	registry.install(createEspecContext(planId));
	registry.install(RedRolePack);
	try {
		const text = await failClosed({
			registry,
			extensions: [createEspecContext(planId), RedRolePack],
			planId,
			directory,
		});
		assert.match(text, /no committed plan/);
		assert.equal(existsSync(join(directory, "ran.txt")), false, "nothing executed");
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("run_tests fails closed when the plan declares no capture command", async () => {
	const directory = mkdtempSync(join(tmpdir(), "espec-run-tests-"));
	const planId = "no-capture";
	const plan: PlanContent = { summary: PLAN.summary, steps: PLAN.steps };
	const backend = testBackend();
	try {
		const text = await failClosed({
			registry: workflowRegistry({ planId, backend }),
			extensions: [createEspecContext(planId), RedRolePack],
			plan,
			planId,
			directory,
		});
		assert.match(text, /no capture command/);
		assert.equal(existsSync(join(directory, "ran.txt")), false, "nothing executed");
	} finally {
		backend.dispose();
		rmSync(directory, { recursive: true, force: true });
	}
});

test("run_tests after an amendment runs the frozen approved plan's capture command", async () => {
	// Three capture commands, each leaving a distinct marker in GREEN's `/src` worktree: the one admitted, the one the
	// spec gate freezes, and one committed after the freeze. Only the frozen one may run in GREEN.
	const before: PlanContent = {
		...PLAN,
		summary: "the admitted plan",
		capture: { command: `node -e "require('fs').writeFileSync('before.txt','1');process.exit(1)"` },
	};
	const frozen: PlanContent = {
		...PLAN,
		summary: "the amended plan the gate freezes",
		capture: { command: `node -e "require('fs').writeFileSync('frozen.txt','1');process.exit(1)"` },
	};
	const late: PlanContent = {
		...PLAN,
		summary: "a late amendment the job never sees",
		capture: { command: `node -e "require('fs').writeFileSync('late.txt','1');process.exit(1)"` },
	};
	const planId = "frozen-capture";
	const session = await openMachine({
		steps: [
			fauxAssistantMessage("RED wrote the failing suite."),
			toolStep("run_tests", {}),
			fauxAssistantMessage("GREEN ran the plan's command."),
			toolStep("run_tests", {}),
			fauxAssistantMessage("GREEN ran it again after the late amendment."),
		],
	});
	try {
		const { machine, backend } = session;
		const workspace = join((backend as TestBackend).rootFor(planId), "src");
		const { jobTaskId } = await machine.commitPlan(planId, before);
		await parkedIn(machine.harness, jobTaskId, "plan-gate");
		await machine.start(planId);
		await parkedIn(machine.harness, jobTaskId, "spec-gate");
		// The amendment lands before the freeze, so the frozen content and its command are this one.
		await machine.amendPlan(planId, frozen);
		await machine.approve(planId, { approved: true });
		await parkedIn(machine.harness, jobTaskId, "promote-gate");
		assert.equal(existsSync(join(workspace, "frozen.txt")), true, "GREEN's run_tests ran the frozen capture command");
		assert.equal(existsSync(join(workspace, "before.txt")), false, "the pre-amendment command never ran in GREEN");

		// A late amendment changes PlanDoc only; a second run in the same GREEN conversation still runs the frozen one.
		await machine.amendPlan(planId, late);
		rmSync(join(workspace, "frozen.txt"), { force: true });
		const job = await jobDocOf(machine.harness, planId);
		const green = job?.runs.findLast((run) => run.phase === "green" && run.conversationId !== undefined);
		assert.ok(green?.conversationId !== undefined, "GREEN's conversation is registered");
		const conversation = await machine.harness.conversation(green.conversationId, BACKGROUND_CONTEXT);
		assert.ok(conversation !== undefined);
		await (await conversation.submit({ type: "input", content: "Run the tests again." }, BACKGROUND_CONTEXT)).wait(
			BACKGROUND_CONTEXT,
		);
		assert.equal(existsSync(join(workspace, "frozen.txt")), true, "the frozen command ran again");
		assert.equal(existsSync(join(workspace, "late.txt")), false, "the late amendment never reached the job");
	} finally {
		await session.dispose();
	}
});
