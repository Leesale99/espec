/**
 * The check skeleton: `checkKey` is a pure function of (plan, check, attempt), and the sandwich commits the intent
 * before the effect runs and the outcome after it.
 *
 * Why: every evidence check PROVE and RED will run is built on this one shape, and the shape is the crash story — the
 * intent must be durable before an external effect starts, and the outcome must be journaled before any gate reads it.
 * The probe here reads the task's own committed intent memo through its runtime, so "the intent is journaled first" is
 * observed from inside the effect instead of inferred from timings, and the recording probe makes the ordering part of
 * the assertion. No command is executed: this phase injects the effect, and `checks/` owns the executors later.
 *
 * Depends on: `src/workflow/checks/index.ts` (the zone's checks barrel) and the harness/clock/graph helpers. The check
 * task is defined here, not in `src/`, because the phase has no real evidence check yet.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, defineExtension, defineTask } from "@earendil-works/pi-durable";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	checkKey,
	commandCheck,
	type CheckInput,
	type CheckResult,
	type CheckState,
} from "../src/workflow/checks/index.ts";
import { createClock } from "./helpers/clock.ts";
import { settled } from "./helpers/graph.ts";
import { openMemory } from "./helpers/harness.ts";

const PLAN_ID = "checks-2026";
const CHECK_NAME = "typecheck";
const START = Date.UTC(2026, 11, 9, 9);

test("a check's effect key is stable for one attempt and different for another", () => {
	const attemptOne = checkKey(PLAN_ID, CHECK_NAME, 1);
	assert.equal(checkKey(PLAN_ID, CHECK_NAME, 1), attemptOne, "same inputs derive the same key");
	assert.notEqual(checkKey(PLAN_ID, CHECK_NAME, 2), attemptOne, "another attempt derives another key");
	assert.notEqual(checkKey(PLAN_ID, "lint", 1), attemptOne, "another check derives another key");
	assert.notEqual(checkKey("other-plan", CHECK_NAME, 1), attemptOne, "another plan derives another key");
	assert.ok(attemptOne.length > 0);
});

test("the sandwich journals the intent before the effect runs and commits the outcome after it", async () => {
	const clock = createClock(START);
	const key = checkKey(PLAN_ID, CHECK_NAME, 1);
	/** What the effect observed and when, in call order: the ordering assertion, recorded by the probe itself. */
	const observed: string[] = [];

	const ProbedCheck = defineTask<CheckInput, CheckState, CheckResult>({
		name: "espec.check.skeleton-probe",
		version: 1,
		initial: () => ({ phase: "check" }),
		migrate: (input, checkpoint) => ({
			input: input as CheckInput,
			checkpoint: checkpoint as CheckState,
		}),
		phases: {
			check: async (task, runtime, context) => {
				const probe = async () => {
					// The intent memo, read through the same runtime the sandwich wrote it with: undefined here would mean
					// the effect ran before its intent was durable.
					const intent = await runtime.memo<{ key: string; at: number }>("check.intent", context);
					observed.push(intent === undefined ? "probe-without-intent" : `probe-after-intent:${intent.key}`);
					return { exit: 0, output: ["line one", "line two"] };
				};
				await commandCheck({
					runtime,
					context,
					key: checkKey(task.input.planId, task.input.check, task.input.attempt),
					input: { command: "pnpm typecheck" },
					probe,
				});
			},
		},
		abort: async (_task, runtime, context) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
	});

	const registry = createRegistry();
	registry.install(defineExtension({ name: "check-probe", tasks: [ProbedCheck] }));
	const { harness, close } = await openMemory({ registry, now: clock.now });
	try {
		const root = await harness.root(BACKGROUND_CONTEXT);
		const id = await root.commit(
			(tx) =>
				tx.createTask(
					ProbedCheck,
					{ planId: PLAN_ID, check: CHECK_NAME, attempt: 1 },
					{ ownership: { kind: "conversation" } },
				),
			BACKGROUND_CONTEXT,
		);

		const record = await settled(harness, id);
		assert.equal(record.state.status, "terminal");
		assert.equal(record.state.outcome.status, "completed");
		const result = record.state.outcome.result as CheckResult | undefined;
		assert.deepEqual(result, {
			phase: "check",
			key,
			passed: true,
			exit: 0,
			// The streamed-output counter: two lines, named by the output reference the outcome carries.
			lines: 2,
			outputRef: `${key}/output`,
		});

		// The effect ran once, and only after the intent was durable.
		assert.deepEqual(observed, [`probe-after-intent:${key}`]);
	} finally {
		await close();
	}
});
