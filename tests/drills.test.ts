/**
 * The Phase-10 drills: the failure paths as product tests over real process death, storms, reopens, and interleavings.
 *
 * What: `tests/drills.test.ts` proves what the deterministic phase suites sample — a check and a promotion cut off by a
 * real `SIGKILL` between effect and outcome (R-10.1/R-10.2), twenty same-key deliveries (R-10.3), a reopen with one live
 * RED run and one parked spec gate (R-10.4), aborts around the landing effect including the crash where no handler runs
 * (R-10.8), and an amendment committed between the approval and the freezing commit (R-10.9). The promotion and abort
 * cases run over a real git repository; the reopen cases reopen the same SQLite file through `openEspec`.
 * Why: the design's crash story is only as good as the drill that kills a process inside it. A graceful close is not a
 * crash, so the kill is a child process that dies from `SIGKILL` inside the effect (`tests/helpers/crash-host.ts`), and
 * every assertion reads the durable record the parent recovered — the check outcome journaled once, the one merge on
 * `main`, the gate key a parked job still sleeps on, the divergence record (or its honest absence).
 * The R-10.9 window has no controller-level seam — the freeze is JobTask's handler and the controller resumes scheduling
 * immediately — so this suite installs a test-only `espec.job` definition that delegates every phase to the production
 * one and holds the spec gate's handler entry; the hold is the window, and the amendment lands while the handler waits.
 *
 * Depends on: `tests/helpers/crash.ts` and `crash-host.ts` (the real kill), `machine.ts` (the real composition root and
 * its committed-state readers), `git.ts` (the real repository), `graph.ts` (the durable waits), `plan.ts` (the seed),
 * `tool.ts`, `backend.ts`, `clock.ts`, `faux.ts`, `src/composition` (the backend, the digest, the controller and
 * registry modules a test may assemble by hand), and the state/workflow/context barrels.
 * Consumers: `pnpm test` (Phase 10).
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import {
	createRegistry,
	defineExtension,
	defineTask,
	type Harness,
} from "@earendil-works/pi-durable";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createHostBackend, createLiveSettings } from "../src/composition/index.ts";
import { createController } from "../src/composition/controller.ts";
import { planDigest } from "../src/composition/plan-digest.ts";
import { GreenRolePack, RedRolePack, createEspecContext } from "../src/context/index.ts";
import {
	GateDecision,
	JobDoc,
	PlanDoc,
	ReconciliationEvent,
	StartRequest,
	planSignalKey,
	type JobBackend,
	type JobDocValue,
	type PlanContent,
	type ReconciliationEventData,
} from "../src/state/index.ts";
import { createWorkflowTasks } from "../src/workflow/index.ts";
import { createClock } from "./helpers/clock.ts";
import { crashHost } from "./helpers/crash.ts";
import { FAUX_MODEL, fauxModel } from "./helpers/faux.ts";
import { createGitFixture, type GitFixture, type GitFixtureOptions } from "./helpers/git.ts";
import { testBackend } from "./helpers/backend.ts";
import { parkedIn, settled } from "./helpers/graph.ts";
import { openMemory } from "./helpers/harness.ts";
import {
	MACHINE_PLAN_ID,
	openMachine,
	rootEntries,
	tasksOfKind,
	until,
	type OpenMachine,
} from "./helpers/machine.ts";
import { PLAN, sandboxEnv } from "./helpers/plan.ts";
import { toolStep } from "./helpers/tool.ts";

const PLAN_ID = MACHINE_PLAN_ID;
const START = Date.UTC(2026, 11, 9, 9);
/** PROVE's evidence: the drill is never about this command, only about the landing that follows it. */
const PROVE_PASSES = [{ name: "noop", command: 'node -e "process.exit(0)"' }];

/** RED's expected evidence: the suite fails until GREEN makes it pass. */
const CAPTURE_FAILS = 'node -e "process.exit(1)"';

/** A plan whose capture fails — RED's evidence — and whose prove suite passes. */
function promotable(capture: string = CAPTURE_FAILS): PlanContent {
	return { ...PLAN, capture: { command: capture }, prove: PROVE_PASSES };
}

/** A temporary session directory the case removes itself (the machine's own dispose is not used where a child reuses it). */
function sessionDir(): string {
	return mkdtempSync(join(tmpdir(), "espec-drill-"));
}

/** A capture command that appends one line to `file` and exits nonzero: the effect's own run counter. */
function countingCommand(file: string): string {
	return `node -e 'const fs=require("node:fs");fs.appendFileSync(${JSON.stringify(file)},"run\\n");process.exit(1)'`;
}

/** How many times `file` recorded a run. */
function runs(file: string): number {
	if (!existsSync(file)) return 0;
	return readFileSync(file, "utf8")
		.split("\n")
		.filter((line) => line.length > 0).length;
}

/** A git fixture whose initial branch is `main`, matching the plan's workspace target. */
function mainFixture(options: GitFixtureOptions = {}): GitFixture {
	const fixture = createGitFixture(options);
	fixture.git(fixture.repository, ["branch", "-M", "main"]);
	return fixture;
}

/** Script steps that write files, then answer: one tool round per file, then the phase's answer. */
function writes(files: ReadonlyArray<readonly [string, string]>, answer: string) {
	return [...files.map(([path, content]) => toolStep("write", { path, content })), fauxAssistantMessage(answer)];
}

/** `main`'s current commit. */
function mainHead(fixture: GitFixture): string {
	return fixture.git(fixture.repository, ["rev-parse", "main"]);
}

/** How many merge commits `main` carries: one per performed landing, never two. */
function mergeCount(fixture: GitFixture): number {
	return Number(fixture.git(fixture.repository, ["rev-list", "--merges", "--count", "main"]));
}

/** The `ReconciliationEvent` entries the root conversation holds, oldest first. */
async function reconciliationEntries(harness: Harness): Promise<ReconciliationEventData[]> {
	return (await rootEntries(harness)).flatMap((entry) => (ReconciliationEvent.is(entry) ? [entry.data] : []));
}

/** A read-only counter around a backend, so a case can prove the resumed process verified instead of re-effecting. */
function counted(inner: JobBackend): {
	backend: JobBackend;
	land: number;
	verify: number;
} {
	const counts = { land: 0, verify: 0 };
	const backend: JobBackend = {
		name: inner.name,
		prepareJob: (input) => inner.prepareJob(input),
		envFor: (ref) => inner.envFor(ref),
		land: (input) => {
			counts.land += 1;
			return inner.land(input);
		},
		verify: (input) => {
			counts.verify += 1;
			return inner.verify(input);
		},
		close: (ref) => inner.close(ref),
	};
	return {
		backend,
		get land() {
			return counts.land;
		},
		get verify() {
			return counts.verify;
		},
	};
}

/**
 * A host backend whose landing completes and then blocks until `release()`: the abort-after-merge window.
 *
 * `afterLand` runs between the real merge and the block, so a case can act on the durable effect before letting the
 * invocation continue.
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

/** A host backend whose landing `prepareJob` blocks once armed: the abort-before-effect window. */
function gatedPrepare(host: JobBackend): {
	backend: JobBackend;
	prepared: Promise<void>;
	arm: () => void;
	release: () => void;
} {
	const prepared = Promise.withResolvers<void>();
	const gate = Promise.withResolvers<void>();
	let armed = false;
	const backend: JobBackend = {
		name: host.name,
		async prepareJob(input) {
			const workspace = await host.prepareJob(input);
			if (armed) {
				armed = false;
				prepared.resolve();
				await gate.promise;
			}
			return workspace;
		},
		envFor: (ref) => host.envFor(ref),
		verify: (input) => host.verify(input),
		land: (input) => host.land(input),
		close: (ref) => host.close(ref),
	};
	return { backend, prepared: prepared.promise, arm: () => (armed = true), release: () => gate.resolve() };
}

/** A completed check task's terminal result, read from its durable record. */
function checkResult(record: { state: { status: string; outcome?: { status: string; result?: unknown } } }): unknown {
	return record.state.status === "terminal" && record.state.outcome?.status === "completed"
		? record.state.outcome.result
		: undefined;
}

/** The committed job document as a plain value. */
function jobOf(harness: Harness, planId: string = PLAN_ID): Promise<Readonly<JobDocValue> | undefined> {
	return harness.snapshot(JobDoc, planId, BACKGROUND_CONTEXT);
}

test("R-10.1: a check killed between its effect and its outcome reruns the command and journals one outcome", async () => {
	const dir = sessionDir();
	const backend = testBackend();
	const counter = join(dir, "capture.log");
	let machine: OpenMachine["machine"] | undefined;
	try {
		// The parent admits the plan and parks it; the child is the only process that runs RED's capture.
		const first = await openMachine({ dir, backend });
		const { jobTaskId } = await first.machine.commitPlan(PLAN_ID, promotable(countingCommand(counter)));
		await parkedIn(first.machine.harness, jobTaskId, "plan-gate");
		await first.machine.close();

		await crashHost("check", [dir, PLAN_ID]);
		assert.equal(runs(counter), 1, "the killed process ran the real command once, from inside the effect");

		// The reopen finds the intent memo and no outcome: the check restarts, reruns the effect, and journals once.
		machine = (
			await openMachine({ dir, backend, steps: [fauxAssistantMessage("RED wrote the failing suite after the crash.")] })
		).machine;
		// The crash is charged at open, before anything schedules: the check was cut off mid-invocation.
		const cut = await tasksOfKind(machine.harness, "espec.check.capture");
		assert.equal(cut.items[0]?.restarts, 1, "the reopen counted the crash as one restart");
		machine.harness.resume();
		await parkedIn(machine.harness, jobTaskId, "spec-gate");

		assert.equal(runs(counter), 2, "the rerun reran the effect rather than settling from the intent");
		const checks = await tasksOfKind(machine.harness, "espec.check.capture");
		assert.equal(checks.items.length, 1, "one capture child: the rerun joined the child the first attempt created");
		const record = checks.items[0];
		assert.ok(record !== undefined);
		assert.deepEqual(checkResult(record), {
			phase: "check",
			key: `check:${PLAN_ID}:capture:1`,
			passed: true,
			exit: 1,
			lines: 0,
		});
		const job = await jobOf(machine.harness);
		assert.equal(job?.phase, "spec-gate", "RED joined the rerun's one outcome and reached the gate");
		assert.equal(job?.attempts.red, 1, "the crash did not spend a second RED attempt");
		assert.equal(job?.runs.filter((run) => run.phase === "red").length, 1, "one RED run was registered");
	} finally {
		await machine?.close().catch(() => undefined);
		rmSync(dir, { recursive: true, force: true });
		backend.dispose();
	}
});

test("R-10.2: a promotion killed after the merge resumes by verification and never merges a second time", async () => {
	const fixture = mainFixture({ files: { "shared.txt": "base\n" } });
	const dir = sessionDir();
	const host = createHostBackend({ repository: fixture.repository, worktrees: fixture.worktrees, base: fixture.base });
	let machine: OpenMachine["machine"] | undefined;
	try {
		// Drive the loop to the promote gate in the parent, then let the child perform the one external effect and die.
		const first = await openMachine({
			dir,
			backend: host,
			steps: [
				...writes([["spec.marker", "red\n"]], "RED wrote the failing spec."),
				...writes([["src.marker", "green\n"]], "GREEN implemented the plan."),
			],
		});
		const { jobTaskId } = await first.machine.commitPlan(PLAN_ID, promotable());
		await first.machine.start(PLAN_ID);
		await parkedIn(first.machine.harness, jobTaskId, "spec-gate");
		await first.machine.approve(PLAN_ID, { approved: true });
		await parkedIn(first.machine.harness, jobTaskId, "promote-gate");
		await first.machine.close();
		assert.equal(mergeCount(fixture), 0, "nothing landed before the crash host ran");

		await crashHost("promote", [dir, PLAN_ID, fixture.repository, fixture.worktrees, fixture.base]);
		const merged = mainHead(fixture);
		assert.equal(mergeCount(fixture), 1, "the real merge landed before the SIGKILL");

		// The reopen's open pass is the backstop that observes the unreceipted landing; the resume then settles by reads.
		const counter = counted(host);
		machine = (await openMachine({ dir, backend: counter.backend })).machine;
		const atOpen = await reconciliationEntries(machine.harness);
		assert.equal(atOpen.length, 1, "the open pass recorded the observed divergence exactly once");
		assert.equal(atOpen[0]?.kind, "landed-unreceipted");
		assert.equal(atOpen[0]?.targetHead, merged);
		assert.equal((await jobOf(machine.harness))?.promotion, undefined, "the killed process never minted a receipt");

		machine.harness.resume();
		const done = await settled(machine.harness, jobTaskId);
		assert.equal(done.state.outcome.status, "completed");
		const job = await jobOf(machine.harness);
		assert.equal(job?.outcome, "proved");
		assert.equal(job?.promotion?.tip, merged, "the receipt reconstructs the head the resume observed");
		assert.equal(job?.promotion?.preEffectTip, fixture.base);
		assert.equal(mergeCount(fixture), 1, "the resume verified instead of merging a second time");
		assert.equal(mainHead(fixture), merged);
		assert.equal(counter.land, 0, "the reopened process never called the landing effect");
		assert.ok(counter.verify >= 1, "the settle came from read-only probes");
		assert.equal((await reconciliationEntries(machine.harness)).length, 1, "a repeat pass is an idempotent no-op");
	} finally {
		await machine?.close().catch(() => undefined);
		rmSync(dir, { recursive: true, force: true });
		fixture.cleanup();
	}
});

test("R-10.3: twenty same-key deliveries yield one delivered, nineteen duplicates, one receipt, one advance", async () => {
	const session = await openMachine({ steps: [fauxAssistantMessage("RED wrote the failing suite.")] });
	try {
		const { machine } = session;
		const { jobTaskId } = await machine.commitPlan(PLAN_ID, promotable());
		await parkedIn(machine.harness, jobTaskId, "plan-gate");

		// The storm is delivered where the duplicate rule lives: the engine's per-task `(signal, key)` memo. A controller
		// verb validates the gate before its commit, so after the first advance it would refuse with `WrongGateError`
		// instead of exercising the engine's duplicate answer.
		const results: string[] = [];
		for (let attempt = 0; attempt < 20; attempt += 1) {
			results.push(
				await machine.harness.signal(
					jobTaskId,
					StartRequest,
					planSignalKey(PLAN_ID),
					{ by: "storm", at: START + attempt },
					BACKGROUND_CONTEXT,
				),
			);
		}
		assert.deepEqual(results, ["delivered", ...Array.from({ length: 19 }, () => "duplicate")]);

		await parkedIn(machine.harness, jobTaskId, "spec-gate");
		const job = await jobOf(machine.harness);
		assert.equal(job?.gates.start?.entry, 1, "exactly one entry was answered");
		assert.equal(job?.gates.start?.key, planSignalKey(PLAN_ID));
		assert.equal(job?.attempts.red, 1, "the storm spent one RED attempt, not twenty");
		assert.equal(job?.runs.filter((run) => run.phase === "red").length, 1, "the job advanced once");
		assert.equal(job?.phase, "spec-gate");
	} finally {
		await session.dispose();
	}
});

test("R-10.4: a reopen resumes one live RED run and leaves the parked spec gate asleep on its key", async () => {
	const dir = sessionDir();
	const backend = testBackend();
	const settings = createLiveSettings({ restartLimit: 3 });
	const LIVE = "live-red-2026";
	let machine: OpenMachine["machine"] | undefined;
	try {
		// One plan is left with a live RED run cut off inside provisioning; the other is parked at its spec gate.
		const first = await openMachine({
			dir,
			backend,
			settings,
			steps: [fauxAssistantMessage("RED wrote the failing suite for the parked plan.")],
		});
		const live = await first.machine.commitPlan(LIVE, promotable());
		const parked = await first.machine.commitPlan(PLAN_ID, promotable());
		await first.machine.start(PLAN_ID);
		await parkedIn(first.machine.harness, parked.jobTaskId, "spec-gate");
		await first.machine.close();

		await crashHost("hold-red", [dir, LIVE]);

		machine = (
			await openMachine({
				dir,
				backend,
				settings,
				steps: [fauxAssistantMessage("RED finished the suite it was writing when the process died.")],
			})
		).machine;
		// The restart limit charges the crash: one restart, still below the limit, so the run resumes.
		const cut = (await tasksOfKind(machine.harness, "espec.red")).items.find(
			(record) => (record.input as { planId?: string }).planId === LIVE,
		);
		assert.ok(cut !== undefined, "the cut-off RED run survived the crash");
		assert.equal(cut.restarts, 1, "the reopen counted exactly one crash");
		assert.equal(machine.settings.current.restartLimit, 3, "the limit is above the charge, so the run resumes");

		machine.harness.resume();
		await parkedIn(machine.harness, live.jobTaskId, "spec-gate");
		const liveJob = await jobOf(machine.harness, LIVE);
		assert.equal(liveJob?.attempts.red, 1, "RED resumed from its committed checkpoint without a second attempt");
		assert.equal(liveJob?.runs.filter((run) => run.phase === "red").length, 1);

		// The parked job never ran: its gate still sleeps on the key its next decision will use, receipts intact.
		const reopened = await parkedIn(machine.harness, parked.jobTaskId, "spec-gate", planSignalKey(PLAN_ID));
		assert.deepEqual(
			reopened.state.signals,
			[{ signal: "espec.spec-approval", key: planSignalKey(PLAN_ID) }],
			"the parked gate sleeps on the plan key it slept on before the crash",
		);
		const parkedJob = await jobOf(machine.harness);
		assert.equal(parkedJob?.phase, "spec-gate");
		assert.equal(parkedJob?.gates.start?.entry, 1);
		assert.equal(parkedJob?.gates.start?.key, planSignalKey(PLAN_ID));
		assert.equal(parkedJob?.attempts.red, 1);
		assert.equal(parkedJob?.runs.filter((run) => run.phase === "red").length, 1);
		assert.ok(parkedJob?.runs[0]?.conversationId !== undefined, "the parked job's RED run recorded its conversation");
	} finally {
		await machine?.close().catch(() => undefined);
		rmSync(dir, { recursive: true, force: true });
		backend.dispose();
	}
});

test("R-10.8: an abort after the merge settles the handler landed and journals the divergence", async () => {
	const fixture = mainFixture();
	const host = createHostBackend({ repository: fixture.repository, worktrees: fixture.worktrees, base: fixture.base });
	const gated = gatedLand(host);
	const session = await openMachine({
		backend: gated.backend,
		steps: [
			...writes([["spec.marker", "red\n"]], "RED wrote the failing spec."),
			...writes([["src.marker", "green\n"]], "GREEN implemented the plan."),
		],
	});
	try {
		const { machine } = session;
		const { jobTaskId } = await machine.commitPlan(PLAN_ID, promotable());
		await machine.start(PLAN_ID);
		await parkedIn(machine.harness, jobTaskId, "spec-gate");
		await machine.approve(PLAN_ID, { approved: true });
		await parkedIn(machine.harness, jobTaskId, "promote-gate");
		assert.equal(await machine.promote(PLAN_ID), "delivered");

		// The real merge landed and the invocation is held: the abort is delivered while the effect is complete.
		await gated.landed;
		const merged = mainHead(fixture);
		const waiting = await machine.harness.getTask(jobTaskId, BACKGROUND_CONTEXT);
		const child = waiting?.state.status === "waiting" ? waiting.state.on[0] : undefined;
		assert.ok(child !== undefined, "the job waits on its landing child");
		const aborting = machine.abortJob(PLAN_ID);
		await until("the promote child's durable abort mark", async () => {
			const record = await machine.harness.getTask(child, BACKGROUND_CONTEXT);
			return record?.abortRequested === true;
		});
		gated.release();
		const outcome = await aborting;
		assert.equal(outcome.status, "aborted");

		// The child's own handler verified the effect with reads and recorded `landed`; the job copied that verdict.
		const record = await machine.harness.getTask(child, BACKGROUND_CONTEXT);
		const terminal = record?.state.status === "terminal" ? record.state.outcome : undefined;
		const result = terminal?.status === "aborted" ? (terminal.result as { effectStatus?: string; verification?: { kind?: string } }) : undefined;
		assert.equal(result?.effectStatus, "landed");
		assert.equal(result?.verification?.kind, "landed-unreceipted");
		const job = await jobOf(machine.harness);
		assert.equal(job?.outcome, "aborted");
		assert.equal(job?.promotion, undefined, "an aborted promote mints no receipt");
		assert.equal(job?.divergence?.kind, "landed-unreceipted", "the job carries the divergence record");
		assert.equal(job?.divergence?.targetHead, merged);
		assert.equal(job?.divergence?.at, START);
		assert.equal(mergeCount(fixture), 1, "the landing happened once");
		assert.equal(mainHead(fixture), merged);
		assert.equal((await reconciliationEntries(machine.harness)).length, 1, "the abort's reconciliation pass records it once");
	} finally {
		await session.dispose();
		fixture.cleanup();
	}
});

test("R-10.8: an abort before the effect settles not-landed and records no divergence", async () => {
	const fixture = mainFixture();
	const host = createHostBackend({ repository: fixture.repository, worktrees: fixture.worktrees, base: fixture.base });
	const gated = gatedPrepare(host);
	const session = await openMachine({
		backend: gated.backend,
		steps: [
			...writes([["spec.marker", "red\n"]], "RED wrote the failing spec."),
			...writes([["src.marker", "green\n"]], "GREEN implemented the plan."),
		],
	});
	try {
		const { machine } = session;
		const { jobTaskId } = await machine.commitPlan(PLAN_ID, promotable());
		await machine.start(PLAN_ID);
		await parkedIn(machine.harness, jobTaskId, "spec-gate");
		await machine.approve(PLAN_ID, { approved: true });
		await parkedIn(machine.harness, jobTaskId, "promote-gate");

		// Only the landing's provisioning is held: the abort arrives before any effect memo exists.
		gated.arm();
		assert.equal(await machine.promote(PLAN_ID), "delivered");
		await gated.prepared;
		const waiting = await machine.harness.getTask(jobTaskId, BACKGROUND_CONTEXT);
		const child = waiting?.state.status === "waiting" ? waiting.state.on[0] : undefined;
		assert.ok(child !== undefined);
		const aborting = machine.abortJob(PLAN_ID);
		await until("the promote child's durable abort mark", async () => {
			const record = await machine.harness.getTask(child, BACKGROUND_CONTEXT);
			return record?.abortRequested === true;
		});
		gated.release();
		await aborting;

		const record = await machine.harness.getTask(child, BACKGROUND_CONTEXT);
		const terminal = record?.state.status === "terminal" ? record.state.outcome : undefined;
		const result = terminal?.status === "aborted" ? (terminal.result as { effectStatus?: string }) : undefined;
		assert.equal(result?.effectStatus, "not-landed");
		const job = await jobOf(machine.harness);
		assert.equal(job?.outcome, "aborted");
		assert.equal(job?.promotion, undefined);
		assert.equal(job?.divergence, undefined, "nothing landed, so there is nothing to diverge");
		assert.equal(mainHead(fixture), fixture.base, "the target never moved");
		assert.equal(mergeCount(fixture), 0);
		assert.deepEqual(await reconciliationEntries(machine.harness), [], "a not-landed abort is no divergence");
	} finally {
		await session.dispose();
		fixture.cleanup();
	}
});

test("R-10.8: a SIGKILL between the merge and the handler leaves reconciliation as the only record", async () => {
	const fixture = mainFixture();
	const dir = sessionDir();
	const host = createHostBackend({ repository: fixture.repository, worktrees: fixture.worktrees, base: fixture.base });
	let machine: OpenMachine["machine"] | undefined;
	try {
		const first = await openMachine({
			dir,
			backend: host,
			steps: [
				...writes([["spec.marker", "red\n"]], "RED wrote the failing spec."),
				...writes([["src.marker", "green\n"]], "GREEN implemented the plan."),
			],
		});
		const { jobTaskId } = await first.machine.commitPlan(PLAN_ID, promotable());
		await first.machine.start(PLAN_ID);
		await parkedIn(first.machine.harness, jobTaskId, "spec-gate");
		await first.machine.approve(PLAN_ID, { approved: true });
		await parkedIn(first.machine.harness, jobTaskId, "promote-gate");
		await first.machine.close();

		// The child merges, requests the abort, waits for the durable mark, and dies: no handler ever runs.
		await crashHost("promote-abort", [dir, PLAN_ID, fixture.repository, fixture.worktrees, fixture.base]);
		const merged = mainHead(fixture);
		assert.equal(mergeCount(fixture), 1, "the real merge landed before the kill");

		// The reopen runs no scheduling: the open pass's read-only probe is the only observer of the window.
		machine = (await openMachine({ dir, backend: host })).machine;
		const events = await reconciliationEntries(machine.harness);
		assert.equal(events.length, 1, "reconciliation reports the landed-unreceipted effect exactly once");
		assert.equal(events[0]?.kind, "landed-unreceipted");
		assert.equal(events[0]?.targetHead, merged);

		const job = await jobOf(machine.harness);
		assert.equal(job?.outcome, null, "the job never settled: no handler ran to record one");
		assert.equal(job?.promotion, undefined, "no completed landing minted a receipt");
		assert.equal(job?.divergence, undefined, "no handler ran, so the job carries no divergence record");
		const promote = (await tasksOfKind(machine.harness, "espec.promote")).items.at(-1);
		assert.ok(promote !== undefined);
		assert.equal(promote.abortRequested, true, "the abort mark survived the crash");
		assert.notEqual(promote.state.status, "terminal", "the abort handler never got to settle the child");
		assert.equal(mainHead(fixture), merged);
	} finally {
		await machine?.close().catch(() => undefined);
		rmSync(dir, { recursive: true, force: true });
		fixture.cleanup();
	}
});

/** The amendment the R-10.9 drill lands between the approval and the freeze: different content, same executable values. */
const AMENDED: PlanContent = {
	...PLAN,
	summary: "AMENDED: rewrite the session store instead of adding a cache.",
	steps: [{ action: "Rewrite the session store to persist through the new cache.", files: ["src/session/store.ts"] }],
};

test("R-10.9: an amendment between the approval and the freeze is what the freeze stores, and its digest names those bytes", async () => {
	const backend = testBackend();
	const clock = createClock(START);
	const entered = Promise.withResolvers<void>();
	const hold = Promise.withResolvers<void>();

	// The test-only seam: the production job definition with one handler wrapped. The wrapper holds at the spec gate's
	// entry, which is the whole R-10.9 window — the approve commit returned and the freezing commit has not read the plan.
	const real = createWorkflowTasks(backend);
	const production = real.JobTask.definition;
	const held = defineTask({
		...production,
		phases: {
			...production.phases,
			"spec-gate": async (task, runtime, context) => {
				// Only the wake invocation is held: the first entry is the gate's own park, and holding it would make the
				// approval arrive before the gate ever slept.
				if (task.state.wake !== undefined) {
					entered.resolve();
					await hold.promise;
				}
				await production.phases["spec-gate"](task, runtime, context);
			},
		},
	});
	const tasks = { ...real, JobTask: held };
	const registry = createRegistry();
	registry.install(
		defineExtension({
			name: "espec-drill",
			tasks: [
				tasks.JobTask,
				tasks.RedTask,
				tasks.GreenTask,
				tasks.ProveTask,
				tasks.PromoteTask,
				tasks.CaptureTask,
				tasks.CommandCheckTask,
			],
		}),
	);
	registry.install(createEspecContext(PLAN_ID));
	registry.install(RedRolePack);
	registry.install(GreenRolePack);
	const admitted = new Set<string>();
	const stem = {
		registry,
		tasks,
		admit(planId: string): void {
			if (admitted.has(planId)) return;
			admitted.add(planId);
			registry.install(createEspecContext(planId));
		},
		async reinstall(): Promise<readonly string[]> {
			return [];
		},
	};
	const { harness, close } = await openMemory({
		registry,
		now: clock.now,
		models: fauxModel([
			fauxAssistantMessage("RED wrote the failing suite."),
			fauxAssistantMessage("GREEN implemented the amended plan."),
			fauxAssistantMessage("GREEN finished."),
		]).models,
		env: sandboxEnv(backend),
	});
	try {
		const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: FAUX_MODEL } });
		const controller = createController({ harness, root, backend, registry: stem, context: BACKGROUND_CONTEXT, now: clock.now });
		const { jobTaskId } = await controller.commitPlan(PLAN_ID, PLAN);
		assert.equal(await controller.start(PLAN_ID), "delivered");
		await parkedIn(harness, jobTaskId, "spec-gate");

		assert.equal(await controller.approve(PLAN_ID, { approved: true, note: "approve the committed plan" }), "delivered");
		await entered.promise;
		const before = await harness.snapshot(PlanDoc, PLAN_ID, BACKGROUND_CONTEXT);
		assert.ok(before !== undefined);
		assert.equal((await jobOf(harness))?.approvedPlan, null, "the freeze has not committed yet");

		// The amendment commits after the approve commit and before the freezing commit: the window R-7.6 names.
		await controller.amendPlan(PLAN_ID, AMENDED);
		const amended = await harness.snapshot(PlanDoc, PLAN_ID, BACKGROUND_CONTEXT);
		assert.ok(amended !== undefined);
		assert.equal(amended.plan.summary, AMENDED.summary);

		hold.resolve();
		await until("the spec gate's freeze commit", async () => (await jobOf(harness))?.approvedPlan != null);

		const job = await jobOf(harness);
		const frozen = job?.approvedPlan;
		assert.ok(frozen !== undefined);
		assert.equal(frozen.plan.summary, AMENDED.summary, "the freeze stored the amended bytes, not the admission-time plan");
		assert.deepEqual(frozen.plan.steps, AMENDED.steps);
		assert.equal(frozen.planDigest, planDigest(frozen.plan), "the frozen digest names the frozen bytes");
		assert.equal(frozen.planDigest, planDigest(amended.plan), "and the document's digest names the same bytes");
		assert.equal(job?.gates.spec?.approvedPlan?.planDigest, frozen.planDigest);

		const decisions = (await rootEntries(harness)).flatMap((entry) => (GateDecision.is(entry) ? [entry.data] : []));
		const approval = decisions.find((decision) => decision.verb === "approve");
		const amendment = decisions.find((decision) => decision.verb === "amendPlan");
		assert.equal(amendment?.planDigest, frozen.planDigest, "the amendment decision and the freeze name one content");
		assert.equal(approval?.planDigest, planDigest(before.plan), "the approval keeps naming the bytes the human approved");
		assert.notEqual(approval?.planDigest, frozen.planDigest, "the mid-window amendment moved the bytes the freeze stored");
	} finally {
		await close();
		backend.dispose();
	}
});
