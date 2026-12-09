/**
 * The Z2 deadline on human gates and parks: a gate that times out parks reason `expired`, the committed deadline is a
 * first-write-wins memo a rerun cannot slide, and a job admitted with no `gateTimeoutMs` sleeps signals-only.
 *
 * Why: an unanswered gate is a real operational state, not a bug, so it needs a deadline that is durable and stable —
 * a deadline recomputed on every wake would drift outward forever and turn "nobody answered in an hour" into "nobody
 * ever answers". The three cases pin the three claims: expiry routes into `needs-human` with its own reason (distinct
 * from failed/budget/disapproved), the memoized `until` is the same on a second pass at the same wait address, and with
 * no policy the harness reports no work and no deadline (`active: false`, no `at`), which is what lets a host hibernate.
 *
 * The "same park invoked twice" case is modelled as a second pass at the same wait address, because that is the only
 * rerun window a live task has: once a key is consumed or expired the engine refuses to sleep on it again, so a rerun of
 * a park is a crash between the memo write and the sleep commit (or a registry publication re-running the phase), which
 * reads the memo again under the same name. `waitUntil` is the code `gateSleep`/`parkForHuman` call, so the assertion is
 * about the production memo, not a copy of it.
 *
 * Depends on: `tests/helpers/harness.ts`, `tests/helpers/graph.ts`, `tests/helpers/clock.ts`, `tests/helpers/plan.ts`,
 * and `src/workflow/needs-human.ts` (the memo under test — a test reaching a zone internal deliberately).
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, defineExtension, defineTask } from "@earendil-works/pi-durable";
import assert from "node:assert/strict";
import { test } from "node:test";
import { JobDoc, planSignalKey } from "../src/state/index.ts";
import { deadlineName, waitUntil } from "../src/workflow/needs-human.ts";
import { createClock } from "./helpers/clock.ts";
import { parkedIn, settled } from "./helpers/graph.ts";
import { openMemory } from "./helpers/harness.ts";
import { PLAN, commitPlan, workflowRegistry } from "./helpers/plan.ts";

const PLAN_ID = "cache-2026";
const START = Date.UTC(2026, 11, 9, 9);
const TIMEOUT_MS = 60_000;

test("a gate whose deadline passes parks with reason expired on the next round's keys", async () => {
	const clock = createClock(START);
	const { harness, close } = await openMemory({ registry: workflowRegistry(), now: clock.now });
	try {
		const root = await harness.root(BACKGROUND_CONTEXT);
		const { jobTaskId } = await commitPlan({
			root,
			planId: PLAN_ID,
			plan: PLAN,
			now: clock.now,
			gateTimeoutMs: TIMEOUT_MS,
		});

		const gate = await parkedIn(harness, jobTaskId, "plan-gate");
		assert.equal(gate.state.until, START + TIMEOUT_MS, "the first gate sleep commits now + gateTimeoutMs");

		// The host's alarm: the clock reaches the committed deadline and the process resumes.
		clock.at(START + TIMEOUT_MS);
		harness.resume();

		const park = await parkedIn(harness, jobTaskId, "needs-human");
		assert.equal(
			park.state.until,
			START + 2 * TIMEOUT_MS,
			"the park commits its own deadline, not the gate's already-passed one",
		);
		const job = await harness.snapshot(JobDoc, PLAN_ID, BACKGROUND_CONTEXT);
		// The park receipt is the durable trace of the wake: reason `expired` is written only by the router branch that
		// saw the deadline come first, so the engine's wake reason and the receipt cannot disagree.
		assert.deepEqual(job?.park, { round: 0, from: "plan-gate", reason: "expired" });
		assert.equal(job?.phase, "needs-human");
	} finally {
		await close();
	}
});

test("the same park invoked twice commits the same until: the deadline memo is first-write-wins", async () => {
	const clock = createClock(START);
	const observed: (number | undefined)[] = [];
	// A throwaway task with one wait address: the first pass reads the memo and sleeps, the second reads it again at a
	// later clock. `espec.`-prefixed because the guard rules over `src/` hold the naming convention for task kinds.
	const Prober = defineTask<{ planId: string }, { phase: "first" } | { phase: "second" }, { first?: number }>({
		name: "espec.test.deadline-memo",
		version: 1,
		initial: () => ({ phase: "first" }),
		migrate: (input, checkpoint) => ({
			input: input as { planId: string },
			checkpoint: checkpoint as { phase: "first" } | { phase: "second" },
		}),
		phases: {
			first: async (_task, runtime, context) => {
				observed.push(await waitUntil(runtime, context, TIMEOUT_MS, deadlineName("park", "probe")));
				await runtime.commit(
					() => ({ status: "sleeping", until: runtime.now() + 1, checkpoint: { phase: "second" } }),
					context,
				);
			},
			second: async (_task, runtime, context) => {
				observed.push(await waitUntil(runtime, context, TIMEOUT_MS, deadlineName("park", "probe")));
				const first = observed[0];
				await runtime.commit(
					() => ({
						status: "terminal",
						outcome: { status: "completed", result: { ...(first === undefined ? {} : { first }) } },
					}),
					context,
				);
			},
		},
		abort: async (_task, runtime, context) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
	});

	const registry = createRegistry();
	registry.install(defineExtension({ name: "probe", tasks: [Prober] }));
	const { harness, close } = await openMemory({ registry, now: clock.now });
	try {
		const root = await harness.root(BACKGROUND_CONTEXT);
		const id = await root.commit(
			(tx) => tx.createTask(Prober, { planId: "probe" }, { ownership: { kind: "conversation" } }),
			BACKGROUND_CONTEXT,
		);
		const sleeping = await parkedIn(harness, id, "second");
		assert.equal(observed[0], START + TIMEOUT_MS, "the first pass memoizes now + gateTimeoutMs");

		// Wake at the sleep's own deadline, which is far before the memoized gate deadline: the second pass reads the
		// memo at a later `now` and must not recompute it.
		clock.at(sleeping.state.until ?? START + 1);
		harness.resume();
		await settled(harness, id);

		assert.equal(observed.length, 2, "the wait address was read twice");
		assert.equal(observed[1], observed[0], "the committed deadline did not slide");
	} finally {
		await close();
	}
});

test("with no gateTimeoutMs the park commits no until and the harness reports no deadline", async () => {
	const clock = createClock(START);
	const { harness, close } = await openMemory({ registry: workflowRegistry(), now: clock.now });
	try {
		const root = await harness.root(BACKGROUND_CONTEXT);
		const { jobTaskId } = await commitPlan({ root, planId: PLAN_ID, plan: PLAN, now: clock.now });

		const gate = await parkedIn(harness, jobTaskId, "plan-gate");
		assert.equal(gate.state.until, undefined, "no policy, no deadline");
		assert.deepEqual(
			harness.wake(),
			{ active: false },
			"a signals-only sleep needs no process and has no `at`",
		);
		assert.equal(
			(await harness.snapshot(JobDoc, PLAN_ID, BACKGROUND_CONTEXT))?.phase,
			"plan-gate",
			"the job is durably parked where it says it is",
		);
	} finally {
		await close();
	}
});

test("the deadline names of a gate and of a park at the plan key are distinct memos", () => {
	// A round-0 park's human key IS the plan key string, so a shared memo name would hand the park the gate's
	// already-passed deadline. The scope segment keeps each wait's deadline its own.
	assert.notEqual(deadlineName("gate", planSignalKey(PLAN_ID)), deadlineName("park", planSignalKey(PLAN_ID)));
});
