/**
 * The Phase-6 reconciliation slice: the read-only backstop over real git, appended once per divergence.
 *
 * Why: PROMOTE's abort handler journals the divergence it observes on the job, but a crash before the handler leaves
 * only git as evidence. Reconciliation is the Z4 pass that probes the target through the job backend's read-only
 * `verify`, classifies the same four verdicts, and appends at most one `ReconciliationEvent` on the root conversation per
 * `{ planId, targetHead }` — never a write to `JobDoc`/`ProofDoc`, never a fix. A green suite must observe the real
 * repository (the merge, the moved target, the deleted worktree, the removed `.git`), the committed entries, and the
 * unchanged job document, so no git behavior is mocked.
 *
 * Depends on: `tests/helpers/harness.ts` (memory), `graph.ts` (`parkedIn`/`settled`), `clock.ts`, `faux.ts`, `tool.ts`,
 * `git.ts` (the real repository fixture), `plan.ts` (the test-local admission and registry), and the composition/state
 * barrels. The fixture and gate helpers are copied from `tests/promote.test.ts` (one test file, one intent; tests may
 * reach internals deliberately) so this suite can drive the abort-after-merge window without executing that suite.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createHostBackend, reconcile } from "../src/composition/index.ts";
import {
	JobDoc,
	PromoteRequest,
	ReconciliationEvent,
	SpecApproval,
	StartRequest,
	jobBranch,
	planSignalKey,
	type JobBackend,
	type PlanContent,
	type ReconciliationEventData,
} from "../src/state/index.ts";
import { createClock } from "./helpers/clock.ts";
import { FAUX_MODEL, fauxModel } from "./helpers/faux.ts";
import { createGitFixture, type GitFixture, type GitFixtureOptions } from "./helpers/git.ts";
import { parkedIn, settled } from "./helpers/graph.ts";
import { openMemory } from "./helpers/harness.ts";
import { PLAN, commitPlan, sandboxEnv, workflowRegistry } from "./helpers/plan.ts";
import { toolStep } from "./helpers/tool.ts";

const PLAN_ID = "cache-2026";
const START = Date.UTC(2026, 11, 9, 9);
/** The signal payload's digest is trusted as given until Phase 7 mints the real sha-256 in composition. */
const DIGEST = "digest-test";
/** RED's expected evidence: the capture suite fails until GREEN makes it pass. */
const CAPTURE_FAILS = 'node -e "process.exit(1)"';
/** PROVE's evidence for the reconciliation suites: nothing here is under test except that PROMOTE was reached. */
const PROVE_PASSES = [{ name: "noop", command: 'node -e "process.exit(0)"' }];

/** A plan whose capture fails (RED's evidence) and whose prove suite passes. */
function promotable(prove: PlanContent["prove"] = PROVE_PASSES): PlanContent {
	return { ...PLAN, capture: { command: CAPTURE_FAILS }, prove };
}

/** A git fixture whose initial branch is explicitly `main`, matching the plan's workspace target. */
function mainFixture(options: GitFixtureOptions = {}): GitFixture {
	const fixture = createGitFixture(options);
	fixture.git(fixture.repository, ["branch", "-M", "main"]);
	return fixture;
}

/** Script steps that write several files, then answer: one tool round per file, then the phase's answer. */
function writes(files: ReadonlyArray<readonly [string, string]>, answer: string) {
	return [...files.map(([path, content]) => toolStep("write", { path, content })), fauxAssistantMessage(answer)];
}

/** A live session around one backend, its admitted job, and the fixture it drives. */
type Session = Awaited<ReturnType<typeof started>>;

/** The options a started session takes; `backend` defaults to the host backend the fixture already backs. */
type StartOptions = {
	fixture: GitFixture;
	plan: PlanContent;
	steps: Parameters<typeof fauxModel>[0];
	/** A wrapper around the host backend (for the abort window); the host one is used when absent. */
	backend?: JobBackend;
};

/** Open a Harness around `backend`, admit `plan`, and return the handles a case drives. */
async function started(options: StartOptions) {
	const host = createHostBackend({
		repository: options.fixture.repository,
		worktrees: options.fixture.worktrees,
		base: options.fixture.base,
	});
	const backend = options.backend ?? host;
	const clock = createClock(START);
	const { harness, close } = await openMemory({
		registry: workflowRegistry({ planId: PLAN_ID, backend }),
		now: clock.now,
		models: fauxModel(options.steps).models,
		env: sandboxEnv(backend),
	});
	const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: FAUX_MODEL } });
	const { jobTaskId } = await commitPlan({ root, planId: PLAN_ID, plan: options.plan, now: clock.now });
	return { harness, close, root, jobTaskId, clock, fixture: options.fixture, backend };
}

/** Start the admitted job so RED runs and the spec gate sleeps. */
async function start(session: Session): Promise<void> {
	await parkedIn(session.harness, session.jobTaskId, "plan-gate");
	await session.harness.signal(
		session.jobTaskId,
		StartRequest,
		planSignalKey(PLAN_ID),
		{ by: "tester", at: session.clock.now() },
		BACKGROUND_CONTEXT,
	);
}

/** Approve at the spec gate so GREEN runs, PROVE passes, and the promote gate sleeps. */
async function approve(session: Session): Promise<void> {
	await parkedIn(session.harness, session.jobTaskId, "spec-gate");
	await session.harness.signal(
		session.jobTaskId,
		SpecApproval,
		planSignalKey(PLAN_ID),
		{ approved: true, planDigest: DIGEST },
		BACKGROUND_CONTEXT,
	);
}

/** Deliver `PromoteRequest` at the promote gate and wait for the landing child to be spawned (the job is waiting). */
async function promote(session: Session): Promise<void> {
	await parkedIn(session.harness, session.jobTaskId, "promote-gate");
	await session.harness.signal(
		session.jobTaskId,
		PromoteRequest,
		planSignalKey(PLAN_ID),
		{ by: "tester" },
		BACKGROUND_CONTEXT,
	);
}

/** The committed job document, as a watcher reads it. */
function jobDoc(session: Session) {
	return session.harness.snapshot(JobDoc, PLAN_ID, BACKGROUND_CONTEXT);
}

/** `main`'s current commit. */
function mainHead(fixture: GitFixture): string {
	return fixture.git(fixture.repository, ["rev-parse", "main"]);
}

/** A bounded wait for a durable fact a suite must observe before releasing an effect (a 5s diagnostic ceiling). */
async function until(what: string, probe: () => Promise<boolean>): Promise<void> {
	const deadline = Date.now() + 5_000;
	for (;;) {
		if (await probe()) return;
		if (Date.now() >= deadline) throw new Error(`timed out waiting for ${what}`);
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}

/**
 * A host backend whose landing blocks after the real merge, the deterministic abort-after-merge lever copied from
 * `tests/promote.test.ts`'s `gatedBackend` (`block: "land"`): `landed` resolves once the merge exists, `release()`
 * lets the invocation continue so the abort handler can observe what actually landed. `afterLand` runs between the real
 * merge and the block, which is where the unreadable-target case removes the repository.
 */
function gatedLand(
	host: JobBackend,
	options: { afterLand?: () => void } = {},
): { backend: JobBackend; landed: Promise<void>; release: () => void } {
	const landed = Promise.withResolvers<void>();
	const gate = Promise.withResolvers<void>();
	const backend: JobBackend = {
		name: host.name,
		prepareJob: (input) => host.prepareJob(input),
		envFor: (ref) => host.envFor(ref),
		verify: (input) => host.verify(input),
		async land(input) {
			const result = await host.land(input);
			options.afterLand?.();
			landed.resolve();
			await gate.promise;
			return result;
		},
		close: (ref) => host.close(ref),
	};
	return { backend, landed: landed.promise, release: () => gate.resolve() };
}

/** The `ReconciliationEvent` entries on the root conversation, oldest first. */
async function reconciliationEntries(session: Session): Promise<ReconciliationEventData[]> {
	const page = await session.root.entries({ order: "ascending" }, 500, undefined, BACKGROUND_CONTEXT);
	return page.items.flatMap((entry) => (ReconciliationEvent.is(entry) ? [entry.data] : []));
}

/** Run one reconciliation pass, collecting what it appended and what it reported. */
async function pass(session: Session): Promise<{
	appended: readonly ReconciliationEventData[];
	reported: ReconciliationEventData[];
}> {
	const reported: ReconciliationEventData[] = [];
	const appended = await reconcile(session.harness, session.backend, {
		context: BACKGROUND_CONTEXT,
		now: session.clock.now,
		onReport: (event) => reported.push(event),
	});
	return { appended, reported };
}

/** The script both phases need before PROMOTE can run. */
const PHASE_STEPS = [
	...writes([["spec.marker", "red\n"]], "RED wrote the failing spec."),
	...writes([["src.marker", "green\n"]], "GREEN implemented the plan."),
];

test("a divergence the abort already journaled is recorded once and a second pass adds no entry", async () => {
	const fixture = mainFixture();
	const host = createHostBackend({
		repository: fixture.repository,
		worktrees: fixture.worktrees,
		base: fixture.base,
	});
	const gated = gatedLand(host);
	const session = await started({ fixture, plan: promotable(), backend: gated.backend, steps: PHASE_STEPS });
	try {
		await start(session);
		await approve(session);
		await promote(session);
		await gated.landed;
		const merged = mainHead(fixture);

		// The job is waiting on the promote child; its checkpoint names it.
		const waiting = await session.harness.getTask(session.jobTaskId, BACKGROUND_CONTEXT);
		const child = waiting?.state.status === "waiting" ? waiting.state.on[0] : undefined;
		assert.ok(child !== undefined);
		const aborting = session.harness.abortTask(session.jobTaskId, BACKGROUND_CONTEXT);
		// The cascade marks the conversation-owned landing; only then is the blocked effect released.
		await until("the promote child's durable abort mark", async () => {
			const record = await session.harness.getTask(child, BACKGROUND_CONTEXT);
			return record?.abortRequested === true;
		});
		gated.release();
		await aborting;
		await settled(session.harness, session.jobTaskId);

		// The abort handler already journaled this divergence on the job: the pass is the root-side record of it.
		const job = await jobDoc(session);
		assert.equal(job?.divergence?.kind, "landed-unreceipted");
		assert.equal(job?.divergence?.targetHead, merged);
		assert.equal(job?.promotion, undefined, "an aborted promote never mints a receipt");

		const first = await pass(session);
		assert.equal(first.appended.length, 1, "one entry for the one divergence");
		assert.equal(first.reported.length, 1, "onReport receives the verdict");
		assert.deepEqual(first.appended[0], {
			planId: PLAN_ID,
			kind: "landed-unreceipted",
			targetHead: merged,
			sourceTip: fixture.git(fixture.repository, ["rev-parse", jobBranch(PLAN_ID)]),
			at: START,
		});
		assert.equal((await reconciliationEntries(session)).length, 1);

		const second = await pass(session);
		assert.deepEqual(second.appended, [], "a second pass is an idempotent no-op");
		assert.deepEqual(second.reported, [], "the already-recorded divergence is not reported again");
		assert.equal((await reconciliationEntries(session)).length, 1);
	} finally {
		await session.close();
		fixture.cleanup();
	}
});

test("a target moved by someone else records target-diverged and leaves main and the job unchanged", async () => {
	const fixture = mainFixture();
	const session = await started({ fixture, plan: promotable(), steps: PHASE_STEPS });
	try {
		await start(session);
		await approve(session);
		await promote(session);
		await settled(session.harness, session.jobTaskId);
		const before = await jobDoc(session);
		assert.ok(before?.promotion !== undefined);
		const receiptTip = before.promotion.tip;

		// Somebody rewrites main so it no longer descends from the landing: the receipt tip is not an ancestor.
		fixture.git(fixture.repository, ["reset", "--hard", fixture.base]);
		fixture.git(fixture.repository, ["commit", "--allow-empty", "-m", "somebody else's main"]);
		const moved = mainHead(fixture);
		assert.notEqual(moved, receiptTip);
		// The job's worktree is gone as well, so no phase workspace resolves: the probe still reads the real target.
		rmSync(join(fixture.worktrees, PLAN_ID), { recursive: true, force: true });

		const first = await pass(session);
		assert.equal(first.appended.length, 1);
		assert.equal(first.reported.length, 1);
		assert.equal(first.appended[0]?.kind, "target-diverged");
		assert.equal(first.appended[0]?.targetHead, moved, "a readable target is recorded as observed");
		assert.equal(first.appended[0]?.receiptTip, receiptTip);
		assert.equal(mainHead(fixture), moved, "reconciliation never repairs the target");
		assert.deepEqual(await jobDoc(session), before, "reconciliation never mutates the job");

		const second = await pass(session);
		assert.deepEqual(second.appended, []);
		assert.equal((await reconciliationEntries(session)).length, 1);
	} finally {
		await session.close();
		fixture.cleanup();
	}
});

test("an unreadable target records unknown and changes nothing", async () => {
	const fixture = mainFixture();
	const session = await started({ fixture, plan: promotable(), steps: PHASE_STEPS });
	try {
		await start(session);
		await approve(session);
		await promote(session);
		await settled(session.harness, session.jobTaskId);
		const before = await jobDoc(session);
		assert.ok(before?.promotion !== undefined);

		// The job's worktree is gone and git is gone: no phase environment resolves and the probes fail, which is the
		// `unknown` verdict, never a guess.
		rmSync(join(fixture.worktrees, PLAN_ID), { recursive: true, force: true });
		rmSync(join(fixture.repository, ".git"), { recursive: true, force: true });

		const first = await pass(session);
		assert.equal(first.appended.length, 1);
		assert.equal(first.reported.length, 1);
		assert.equal(first.appended[0]?.kind, "unknown");
		assert.equal(
			first.appended[0]?.targetHead,
			"(unreadable)",
			"the entry stays schema-valid: an unreadable head normalizes to the shared sentinel",
		);
		assert.deepEqual(await jobDoc(session), before, "reconciliation never mutates the job");
		assert.equal((await reconciliationEntries(session)).length, 1);

		const second = await pass(session);
		assert.deepEqual(second.appended, []);
		assert.equal((await reconciliationEntries(session)).length, 1);
	} finally {
		await session.close();
		fixture.cleanup();
	}
});

test("an unknown abort's empty target head is recorded once and deduped", async () => {
	const fixture = mainFixture();
	const host = createHostBackend({
		repository: fixture.repository,
		worktrees: fixture.worktrees,
		base: fixture.base,
	});
	// The landing happens, then the repository becomes unreadable before the abort handler can probe it.
	const gated = gatedLand(host, {
		afterLand: () => rmSync(join(fixture.repository, ".git"), { recursive: true, force: true }),
	});
	const session = await started({ fixture, plan: promotable(), backend: gated.backend, steps: PHASE_STEPS });
	try {
		await start(session);
		await approve(session);
		await promote(session);
		await gated.landed;

		const waiting = await session.harness.getTask(session.jobTaskId, BACKGROUND_CONTEXT);
		const child = waiting?.state.status === "waiting" ? waiting.state.on[0] : undefined;
		assert.ok(child !== undefined);
		const aborting = session.harness.abortTask(session.jobTaskId, BACKGROUND_CONTEXT);
		await until("the promote child's durable abort mark", async () => {
			const record = await session.harness.getTask(child, BACKGROUND_CONTEXT);
			return record?.abortRequested === true;
		});
		gated.release();
		await aborting;
		await settled(session.harness, session.jobTaskId);

		// The abort's probes failed, so its divergence honestly records "the target could not be read".
		const job = await jobDoc(session);
		assert.equal(job?.divergence?.kind, "unknown");
		assert.equal(job?.divergence?.targetHead, "", "the job records the unread target as empty, never a guess");

		const first = await pass(session);
		assert.equal(first.appended.length, 1);
		assert.equal(first.appended[0]?.kind, "unknown");
		assert.equal(
			first.appended[0]?.targetHead,
			"(unreadable)",
			"the job's honest empty head and the failed probe both normalize to the appended entry's sentinel",
		);
		assert.equal((await reconciliationEntries(session)).length, 1);

		const second = await pass(session);
		assert.deepEqual(second.appended, [], "the empty head normalizes to one stable dedupe key");
		assert.equal((await reconciliationEntries(session)).length, 1);
	} finally {
		await session.close();
		fixture.cleanup();
	}
});

test("a consistent promotion records nothing new", async () => {
	const fixture = mainFixture();
	const session = await started({ fixture, plan: promotable(), steps: PHASE_STEPS });
	try {
		await start(session);
		await approve(session);
		await promote(session);
		await settled(session.harness, session.jobTaskId);
		const before = await jobDoc(session);
		assert.ok(before?.promotion !== undefined);
		assert.equal(mainHead(fixture), before.promotion.tip);

		const result = await pass(session);
		assert.deepEqual(result.appended, [], "consistent is not a divergence, so no entry is appended");
		assert.deepEqual(result.reported, []);
		assert.equal((await reconciliationEntries(session)).length, 0);
		assert.deepEqual(await jobDoc(session), before);
	} finally {
		await session.close();
		fixture.cleanup();
	}
});
