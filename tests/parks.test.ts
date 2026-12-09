/**
 * The signals-only park contract (Z2 deferred, D26) and the wake-signal routing rule (the B2 fix).
 *
 * Why: a park with no `until` is the shape the whole gate design now rests on — the engine can wake it only on a listed
 * key, so a consumed key always names a real answer and the entry counter derives soundly on both sides. The first test
 * pins that shape at every wait a job has (the plan gate, the spec gate, the needs-human park): `signals` present, no
 * `until`, and `harness.wake()` inactive with no `at`, which is what lets a host hibernate.
 *
 * The second test is the B2 regression. The park lists the human key first and the retry key second, and the engine
 * consumes the first listed key a wake finds. A router that read the retry key first would silently drop a human's
 * instruction whenever both arrived before one wake. So the router reads `task.state.wake.signal`: with both signals
 * delivered in one commit (one wake), the human key is consumed, the intervention routes to `park.from`, and the retry's
 * scope does not route — the spec gate re-opens and RED spends no second attempt.
 *
 * Depends on: `tests/helpers/harness.ts`, `tests/helpers/graph.ts`, `tests/helpers/clock.ts`, `tests/helpers/plan.ts`
 * (the test-local admission, `sandboxEnv` and the registry), `tests/helpers/backend.ts` (the fake job backend),
 * `tests/helpers/faux.ts` (the scripted RED model), and the workflow/state barrels. Consumer: `pnpm test` (Phase 2).
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	HumanIntervention,
	JobDoc,
	RetryRequest,
	SpecApproval,
	StartRequest,
	attemptSignalKey,
	planSignalKey,
} from "../src/state/index.ts";
import { createClock } from "./helpers/clock.ts";
import { parkedIn } from "./helpers/graph.ts";
import { openMemory } from "./helpers/harness.ts";
import { testBackend } from "./helpers/backend.ts";
import { FAUX_MODEL, fauxModel } from "./helpers/faux.ts";
import { PLAN, commitPlan, sandboxEnv, workflowRegistry } from "./helpers/plan.ts";

const PLAN_ID = "cache-2026";
const START = Date.UTC(2026, 11, 9, 9);

/** Open a Harness over the workflow registry, admit `PLAN`, and hand back the session plus the job's id. */
async function admitted() {
	const clock = createClock(START);
	const backend = testBackend();
	// RED and GREEN are real now: one assistant answer per phase; a few spare steps keep the mechanic suites focused on gates.
	const models = fauxModel(Array.from({ length: 8 }, (_, index) => fauxAssistantMessage(`RED spec ${index + 1}`))).models;
	const tasks = workflowRegistry({ planId: PLAN_ID, backend });
	const { harness, close } = await openMemory({
		registry: tasks,
		now: clock.now,
		models,
		env: sandboxEnv(backend),
	});
	const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: FAUX_MODEL } });
	const { jobTaskId } = await commitPlan({ root, planId: PLAN_ID, plan: PLAN, now: clock.now });
	return { harness, close, clock, root, jobTaskId, backend };
}

/** Start the job and disapprove at the spec gate: the round-0 `needs-human` park every routing test starts from. */
async function disapprovedAtSpecGate(session: Awaited<ReturnType<typeof admitted>>) {
	const { harness, clock, jobTaskId } = session;
	await parkedIn(harness, jobTaskId, "plan-gate");
	await harness.signal(
		jobTaskId,
		StartRequest,
		planSignalKey(PLAN_ID),
		{ by: "tester", at: clock.now() },
		BACKGROUND_CONTEXT,
	);
	await parkedIn(harness, jobTaskId, "spec-gate");
	await harness.signal(
		jobTaskId,
		SpecApproval,
		planSignalKey(PLAN_ID),
		{ approved: false, planDigest: "digest-of-plan" },
		BACKGROUND_CONTEXT,
	);
	return await parkedIn(harness, jobTaskId, "needs-human");
}

test("gates and parks sleep on signals only: no until and no deadline for the harness to wake", async () => {
	const session = await admitted();
	const { harness, close } = session;
	try {
		const planGate = await parkedIn(harness, session.jobTaskId, "plan-gate");
		assert.deepEqual(
			planGate.state.signals,
			[{ signal: StartRequest.name, key: planSignalKey(PLAN_ID) }],
			"the plan gate sleeps on its derived key",
		);
		assert.equal(planGate.state.until, undefined, "no deadline is ever committed");
		assert.deepEqual(harness.wake(), { active: false }, "a signals-only sleep leaves the host nothing to arm");

		const park = await disapprovedAtSpecGate(session);
		assert.deepEqual(park.state.signals, [
			{ signal: HumanIntervention.name, key: planSignalKey(PLAN_ID) },
			{ signal: RetryRequest.name, key: attemptSignalKey(PLAN_ID, 1) },
		]);
		assert.equal(park.state.until, undefined, "a park is signals-only too");
		assert.deepEqual(harness.wake(), { active: false }, "park age is a projection fact, not a scheduled wake");

		const job = await harness.snapshot(JobDoc, PLAN_ID, BACKGROUND_CONTEXT);
		assert.equal(job?.phase, "needs-human");
		assert.deepEqual(job?.park, { round: 0, from: "spec-gate", reason: "disapproved" });
	} finally {
		await close();
	}
});

test("both signals before one wake: the wake consumes the human key and the intervention routes (B2)", async () => {
	const session = await admitted();
	const { harness, jobTaskId, close } = session;
	try {
		await parkedIn(harness, jobTaskId, "plan-gate");
		await harness.signal(
			jobTaskId,
			StartRequest,
			planSignalKey(PLAN_ID),
			{ by: "tester", at: session.clock.now() },
			BACKGROUND_CONTEXT,
		);
		await parkedIn(harness, jobTaskId, "spec-gate");

		// Latch both park signals while the spec gate still sleeps: the engine stores a value on a key even before a
		// sleep lists it. The disapproval then parks the job with BOTH keys already held, so the single park wake finds
		// them together — the interleaving the old retry-first router got wrong.
		assert.equal(
			await harness.signal(jobTaskId, RetryRequest, attemptSignalKey(PLAN_ID, 1), { scope: "red" }, BACKGROUND_CONTEXT),
			"delivered",
		);
		assert.equal(
			await harness.signal(
				jobTaskId,
				HumanIntervention,
				planSignalKey(PLAN_ID),
				{ instruction: "rework the spec, then ask again" },
				BACKGROUND_CONTEXT,
			),
			"delivered",
		);
		await harness.signal(
			jobTaskId,
			SpecApproval,
			planSignalKey(PLAN_ID),
			{ approved: false, planDigest: "digest-of-plan" },
			BACKGROUND_CONTEXT,
		);

		// The intervention routes to the park's `from`: the spec gate re-opens one entry outward from its receipt. The
		// key filter is essential here — the same phase slept on entry 1 before the park, so a bare `parkedIn` could
		// return that stale sleep.
		const specGate = await parkedIn(harness, jobTaskId, "spec-gate", attemptSignalKey(PLAN_ID, 2));
		assert.deepEqual(specGate.state.signals, [
			{ signal: SpecApproval.name, key: attemptSignalKey(PLAN_ID, 2) },
		]);

		const job = await harness.snapshot(JobDoc, PLAN_ID, BACKGROUND_CONTEXT);
		assert.ok(job !== undefined);
		assert.equal(job.phase, "spec-gate", "the intervention resumed the gate the park named");
		assert.equal(job.attempts.red, 1, "the retry's scope did NOT route: RED spent no second attempt");
		assert.equal(job.runs.filter((run) => run.phase === "red").length, 1, "RED ran once");
		assert.deepEqual(job.park, { round: 0, from: "spec-gate", reason: "disapproved" });
	} finally {
		await close();
	}
});
