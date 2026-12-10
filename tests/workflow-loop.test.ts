/**
 * The Phase-2 loop on durable mechanics alone: gates sleeping on typed signals, spawn/join, the needs-human park, the
 * retry route that re-opens a gate, and the terminal `proved` outcome — with a real RED (a scripted faux model, a fake
 * job backend and the test `sandboxEnv`) and the controller still replaced by direct `harness.signal` deliveries.
 *
 * Why: the supervisor must be provable before the real admission verbs exist, so every case drives the same durable
 * transitions a host will. Every assertion here reads committed state — `parkedIn` observes the durable sleep,
 * `harness.snapshot(JobDoc, …)` reads the receipts, runs and attempts — so a green run says the gate addresses, the join
 * bookkeeping and the park keys are right, not that a timing happened to line up. The duplicate-delivery case is the
 * idempotence claim the whole gate design rests on: the engine answers the second delivery `duplicate` and one receipt
 * exists. The intervention case pins the other half of the wake router (a human resumes the parked checkpoint, one gate
 * entry outward) and the abort case pins that the supervisor's abort handler leaves a terminal outcome and a record of
 * it on the job.
 *
 * Depends on: `tests/helpers/harness.ts` (openMemory), `tests/helpers/graph.ts` (parkedIn/settled),
 * `tests/helpers/clock.ts`, `tests/helpers/plan.ts` (the test-local admission, `sandboxEnv` and the registry),
 * `tests/helpers/backend.ts` (the fake job backend), `tests/helpers/faux.ts` (the scripted RED model), and the
 * workflow/state barrels.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import assert from "node:assert/strict";
import { test } from "node:test";
import { JobDoc, HumanIntervention, PromoteRequest, RetryRequest, SpecApproval, StartRequest, attemptSignalKey, planSignalKey } from "../src/state/index.ts";
import { createClock } from "./helpers/clock.ts";
import { parkedIn, settled } from "./helpers/graph.ts";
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
	return { harness, close, clock, jobTaskId, backend };
}

/** The committed job document: the supervisor's receipts, runs and attempts, read as a watcher would. */
function jobDoc(harness: Awaited<ReturnType<typeof openMemory>>["harness"]) {
	return harness.snapshot(JobDoc, PLAN_ID, BACKGROUND_CONTEXT);
}

test("a hand-admitted plan starts on the plan key: RED is spawned and joined, and the spec gate sleeps on the same key", async () => {
	const { harness, close, clock, jobTaskId } = await admitted();
	try {
		// The admission alone parks the job: commitPlan created it and the first phase is the plan gate.
		const planGate = await parkedIn(harness, jobTaskId, "plan-gate");
		assert.deepEqual(
			planGate.state.signals,
			[{ signal: StartRequest.name, key: planSignalKey(PLAN_ID) }],
			"the plan gate sleeps on the plan key only",
		);

		const delivered = await harness.signal(
			jobTaskId,
			StartRequest,
			planSignalKey(PLAN_ID),
			{ by: "tester", at: clock.now() },
			BACKGROUND_CONTEXT,
		);
		assert.equal(delivered, "delivered");

		// The spec gate is the next sleep, and it asks for the approval on the same key string it was started on.
		const specGate = await parkedIn(harness, jobTaskId, "spec-gate");
		assert.deepEqual(
			specGate.state.signals,
			[{ signal: SpecApproval.name, key: planSignalKey(PLAN_ID) }],
			"the spec gate's first entry sleeps on the plan key",
		);

		const job = await jobDoc(harness);
		assert.ok(job !== undefined, "the job document is committed");
		assert.equal(job.phase, "spec-gate");
		assert.deepEqual(job.gates.start, { key: planSignalKey(PLAN_ID), entry: 1, at: START });
		assert.equal(job.attempts.red, 1, "one RED attempt was spent");
		assert.equal(job.runs.length, 1, "one phase run is registered");
		assert.equal(job.runs[0]?.phase, "red");
		assert.equal(job.runs[0]?.attempt, 1);
		// The run's `endedAt` is only written by the join, so its presence is the journaled outcome being joined.
		assert.notEqual(job.runs[0]?.endedAt, undefined, "RED was joined on its committed outcome");
		assert.equal(job.park, null, "advancing leaves no park receipt");
	} finally {
		await close();
	}
});

test("a duplicate spec approval on the same key advances once and is an idempotent no-op the second time", async () => {
	const { harness, clock, jobTaskId, close } = await admitted();
	try {
		await parkedIn(harness, jobTaskId, "plan-gate");
		await harness.signal(
			jobTaskId,
			StartRequest,
			planSignalKey(PLAN_ID),
			{ by: "tester", at: clock.now() },
			BACKGROUND_CONTEXT,
		);
		await parkedIn(harness, jobTaskId, "spec-gate");

		const approval = { approved: true, planDigest: "digest-of-plan", note: "ship it" };
		const first = await harness.signal(
			jobTaskId,
			SpecApproval,
			planSignalKey(PLAN_ID),
			approval,
			BACKGROUND_CONTEXT,
		);
		const second = await harness.signal(
			jobTaskId,
			SpecApproval,
			planSignalKey(PLAN_ID),
			approval,
			BACKGROUND_CONTEXT,
		);
		assert.equal(first, "delivered", "the first delivery is the decision");
		assert.equal(second, "duplicate", "the key already holds a value, so a retry is refused");

		// The approval advanced the loop into GREEN, and exactly one gate receipt recorded it.
		await parkedIn(harness, jobTaskId, "promote-gate");
		const job = await jobDoc(harness);
		assert.equal(job.gates.spec?.entry, 1, "one entry was answered, not two");
		assert.equal(job.gates.spec?.key, planSignalKey(PLAN_ID));
		assert.equal(job.gates.spec?.approved, true);
		assert.equal(job.gates.spec?.note, "ship it");
		assert.equal(job.runs.filter((run) => run.phase === "green").length, 1, "GREEN ran exactly once");
	} finally {
		await close();
	}
});

test("a disapproving spec approval spawns no GREEN and parks on the round-0 human and retry keys", async () => {
	const { harness, clock, jobTaskId, close } = await admitted();
	try {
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
			{ approved: false, note: "not this design", planDigest: "digest-of-plan" },
			BACKGROUND_CONTEXT,
		);

		const park = await parkedIn(harness, jobTaskId, "needs-human");
		// Round 0 sleeps on the plan key string for both decisions — the intervention and the retry are distinct signal
		// tokens on the same address, so neither consumes the other's key — and every later round moves two keys outward.
		assert.deepEqual(park.state.signals, [
			{ signal: HumanIntervention.name, key: planSignalKey(PLAN_ID) },
			{ signal: RetryRequest.name, key: attemptSignalKey(PLAN_ID, 1) },
		]);

		const job = await jobDoc(harness);
		assert.equal(job.phase, "needs-human");
		assert.deepEqual(job.park, { round: 0, from: "spec-gate", reason: "disapproved" });
		assert.equal(job.gates.spec?.approved, false, "the disapproval is the gate's receipt");
		assert.equal(job.gates.spec?.entry, 1);
		assert.equal(job.runs.filter((run) => run.phase === "green").length, 0, "no GREEN was spawned");
		assert.equal(job.attempts.green, 0);
	} finally {
		await close();
	}
});

test("a retry on the round-0 retry key re-runs RED and re-opens the spec gate at entry 2", async () => {
	const { harness, clock, jobTaskId, close } = await admitted();
	try {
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
		await parkedIn(harness, jobTaskId, "needs-human");

		const retried = await harness.signal(
			jobTaskId,
			RetryRequest,
			attemptSignalKey(PLAN_ID, 1),
			{ scope: "red" },
			BACKGROUND_CONTEXT,
		);
		assert.equal(retried, "delivered", "round 0's retry key is attemptSignalKey(planId, 1), the plan key string");

		// RED re-ran, and the re-opened gate sleeps one entry outward from the receipt it recorded.
		const specGate = await parkedIn(harness, jobTaskId, "spec-gate");
		assert.deepEqual(specGate.state.signals, [
			{ signal: SpecApproval.name, key: attemptSignalKey(PLAN_ID, 2) },
		]);

		const job = await jobDoc(harness);
		assert.equal(job.attempts.red, 2, "the retry spent RED's second attempt");
		assert.equal(job.runs.filter((run) => run.phase === "red").length, 2);
		assert.equal(job.phase, "spec-gate", "the route handed the job back to the gate");
		assert.equal(job.gates.spec?.entry, 1, "the receipt still names the decision it recorded");

		// A second disapproval parks one round outward: round 1 sleeps on attemptSignalKey(planId, 2) — the same string
		// the re-opened gate used, as two distinct signal tokens — because a consumed retry key can never be slept on
		// again. The committed park receipt is the counter that guarantees the move.
		await harness.signal(
			jobTaskId,
			SpecApproval,
			attemptSignalKey(PLAN_ID, 2),
			{ approved: false, planDigest: "digest-of-plan" },
			BACKGROUND_CONTEXT,
		);
		const secondPark = await parkedIn(harness, jobTaskId, "needs-human");
		assert.deepEqual(secondPark.state.signals, [
			{ signal: HumanIntervention.name, key: attemptSignalKey(PLAN_ID, 2) },
			{ signal: RetryRequest.name, key: attemptSignalKey(PLAN_ID, 2) },
		]);
		assert.deepEqual((await jobDoc(harness))?.park, { round: 1, from: "spec-gate", reason: "disapproved" });
	} finally {
		await close();
	}
});

test("an intervention at a disapproved park re-opens the spec gate one entry outward, without re-running RED", async () => {
	const { harness, clock, jobTaskId, close } = await admitted();
	try {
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
		await parkedIn(harness, jobTaskId, "needs-human");

		// Round 0's human key is the plan key string, freshly delivered as the intervention token.
		const intervened = await harness.signal(
			jobTaskId,
			HumanIntervention,
			planSignalKey(PLAN_ID),
			{ instruction: "rework the spec, then ask again" },
			BACKGROUND_CONTEXT,
		);
		assert.equal(intervened, "delivered");

		const specGate = await parkedIn(harness, jobTaskId, "spec-gate");
		assert.deepEqual(specGate.state.signals, [
			{ signal: SpecApproval.name, key: attemptSignalKey(PLAN_ID, 2) },
		]);
		const job = await jobDoc(harness);
		assert.equal(job.phase, "spec-gate");
		assert.equal(job.attempts.red, 1, "an intervention resumes a checkpoint; it does not re-run a phase");
		assert.equal(job.gates.spec?.entry, 1, "the gate receipt still names the entry the disapproval answered");
	} finally {
		await close();
	}
});

test("aborting the job settles it aborted and records that outcome on the job", async () => {
	const { harness, jobTaskId, close } = await admitted();
	try {
		await parkedIn(harness, jobTaskId, "plan-gate");
		assert.equal(await harness.abortTask(jobTaskId, BACKGROUND_CONTEXT), "marked");

		const done = await settled(harness, jobTaskId);
		assert.equal(done.state.outcome.status, "aborted");
		assert.equal((await jobDoc(harness))?.outcome, "aborted", "the abort handler records it on the job document");
	} finally {
		await close();
	}
});

test("the happy path advances receipt by receipt and settles the job proved", async () => {
	const { harness, clock, jobTaskId, close } = await admitted();
	try {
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
			{ approved: true, planDigest: "digest-of-plan" },
			BACKGROUND_CONTEXT,
		);

		// PROVE is a stub, so after GREEN answers the supervisor runs it and reaches the promote gate on its own.
		const promoteGate = await parkedIn(harness, jobTaskId, "promote-gate");
		assert.deepEqual(promoteGate.state.signals, [
			{ signal: PromoteRequest.name, key: planSignalKey(PLAN_ID) },
		]);
		await harness.signal(jobTaskId, PromoteRequest, planSignalKey(PLAN_ID), { by: "tester" }, BACKGROUND_CONTEXT);

		const done = await settled(harness, jobTaskId);
		assert.equal(done.state.status, "terminal");
		assert.equal(done.state.outcome.status, "completed");
		assert.deepEqual(done.state.outcome, {
			status: "completed",
			result: { planId: PLAN_ID, outcome: "proved", at: clock.now() },
		});

		const job = await jobDoc(harness);
		assert.ok(job !== undefined);
		assert.equal(job.outcome, "proved");
		assert.deepEqual(job.attempts, { red: 1, green: 1, prove: 1 });
		assert.deepEqual(
			job.runs.map((run) => run.phase),
			["red", "green", "prove"],
			"one run per spawned phase, in loop order",
		);
		assert.ok(job.runs.every((run) => run.endedAt !== undefined), "every run was joined");
		assert.deepEqual(job.gates.spec?.approved, true);
		assert.deepEqual(job.gates.promote, { key: planSignalKey(PLAN_ID), entry: 1, at: clock.now() });
		assert.equal(job.proof?.verdict, "passed", "the joined proof receipt records the stub's verdict");
		assert.equal(job.proof?.doc, "espec.proof");
		// PROMOTE is real from Phase 6: the fake backend's no-op landing still mints the receipt the supervisor joined.
		assert.equal(job.promotion?.target, "main");
		assert.equal(job.promotion?.preEffectTip, "0".repeat(40));
		assert.equal(job.promotion?.tip, "1".repeat(40));
		assert.equal(job.promotion?.at, clock.now());
	} finally {
		await close();
	}
});
