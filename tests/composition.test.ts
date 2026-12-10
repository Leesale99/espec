/**
 * The composition root: the nine verbs, admission refusals, the command queue, the open/reopen order, the env callback,
 * the live settings, and the restart limit — all driven through `openEspec` over a real SQLite session.
 *
 * Why: Phase 7's claims are about the machine a host actually gets, so every case opens the composition root (lock,
 * storage, registry, Harness, root, reconciliation, controller) and drives the real verbs; nothing here calls
 * `harness.signal`, and the only direct Harness use is the host handle the machine returns (reads, graph observation,
 * `resume()` where a case deliberately enables scheduling). Each assertion reads committed state — the plan and job
 * documents, the root's `GateDecision`/`PlanEvent` entries, the task graph — so a green run says the commit shapes are
 * right, not that a timing lined up. The restart case is the operational reason the settings holder is live: a task cut
 * off twice faults at a limit changed mid-session, with no reopen for the change itself (a real cut-off is a killed
 * child process, because a graceful close is not a crash).
 *
 * Depends on: `tests/helpers/machine.ts` (the fixture and readers), `graph.ts` (the durable waits), `clock.ts`,
 * `faux.ts`, `backend.ts`, `plan.ts`, `src/composition` (the machine, the digest, the errors), and the state barrel.
 * Consumers: `pnpm test` (Phase 7).
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import type { TaskId } from "@earendil-works/pi-durable";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	PlanAlreadyCommittedError,
	PlanValidationError,
	SessionLockedError,
	UnknownPlanError,
	WrongGateError,
	createLiveSettings,
	openEspec,
	type Machine,
} from "../src/composition/index.ts";
import { sandboxEnv } from "../src/composition/environment.ts";
import { planDigest } from "../src/composition/plan-digest.ts";
import {
	GateDecision,
	PlanEvent,
	SandboxDoc,
	StartRequest,
	attemptSignalKey,
	planSignalKey,
	type JobBackend,
} from "../src/state/index.ts";
import { testBackend } from "./helpers/backend.ts";
import { FAUX_MODEL, fauxModel } from "./helpers/faux.ts";
import { parkedIn, settled } from "./helpers/graph.ts";
import {
	MACHINE_PLAN_ID,
	gateDecisions as decisions,
	jobDocOf as jobDoc,
	openMachine as open,
	planDocOf as planDoc,
	prompts,
	rootEntries as entries,
	tasksOfKind,
	until,
	type OpenMachine as Open,
} from "./helpers/machine.ts";
import { PLAN } from "./helpers/plan.ts";
import { CommandCheckTask } from "../src/workflow/index.ts";

const PLAN_ID = MACHINE_PLAN_ID;
const START = Date.UTC(2026, 11, 9, 9);

/** A backend whose `prepareJob` the case can hold open, one armed gate per call, to make an invocation draggable. */
function gatedPrepare(inner: JobBackend): {
	backend: JobBackend;
	arm(): { prepared: Promise<void>; release: () => void };
} {
	const gates: Array<{
		prepared: PromiseWithResolvers<void>;
		release: PromiseWithResolvers<void>;
	}> = [];
	const backend: JobBackend = {
		name: inner.name,
		async prepareJob(input) {
			const workspace = await inner.prepareJob(input);
			const gate = gates.shift();
			if (gate !== undefined) {
				gate.prepared.resolve();
				await gate.release.promise;
			}
			return workspace;
		},
		envFor: (ref) => inner.envFor(ref),
		land: (input) => inner.land(input),
		verify: (input) => inner.verify(input),
		close: (ref) => inner.close(ref),
	};
	return {
		backend,
		arm() {
			const prepared = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			gates.push({ prepared, release });
			return { prepared: prepared.promise, release: () => release.resolve() };
		},
	};
}

/** Close a machine while one invocation is blocked: the release lands after close began, so its commit is cut off. */
async function cutOff(machine: Machine, release: () => void): Promise<void> {
	const begun = Promise.withResolvers<void>();
	const unsubscribe = machine.harness.subscribeClose(() => begun.resolve());
	const closing = machine.close();
	try {
		await begun.promise;
	} finally {
		unsubscribe();
	}
	release();
	await closing;
}

test("commitPlan parks the job in plan-gate, start runs RED, and approve's decision and the freeze carry one digest", async () => {
	const session = await open({
		steps: [fauxAssistantMessage("RED wrote the failing suite."), fauxAssistantMessage("GREEN implemented it.")],
	});
	try {
		const { machine } = session;
		const { jobTaskId } = await machine.commitPlan(PLAN_ID, PLAN);
		assert.equal(
			(await jobDoc(machine.harness))?.phase,
			"plan-gate",
			"commitPlan returns only after the job committed its first park",
		);

		// Admission: the plan document names the job, the job sleeps on the plan key, and the defaults are canonical.
		const admitted = await planDoc(machine.harness);
		assert.ok(admitted !== undefined, "the plan document committed");
		assert.equal(admitted.jobTaskId, jobTaskId, "PlanDoc.jobTaskId names the job");
		assert.equal(admitted.createdAt, START, "the one injected clock stamps the document");
		assert.deepEqual(admitted.plan.workspace, { backend: "host", target: "main" });
		assert.deepEqual(admitted.plan.prove, [
			{ name: "typecheck", command: 'node -e "process.exit(0)"', mode: "allSettled" },
		]);
		// The parked job: the plan gate sleeps on the plan key and the job document says plan-gate.
		const planGate = await parkedIn(machine.harness, jobTaskId, "plan-gate");
		assert.deepEqual(planGate.state.signals, [{ signal: StartRequest.name, key: planSignalKey(PLAN_ID) }]);
		assert.equal((await jobDoc(machine.harness))?.phase, "plan-gate", "the job is committed in plan-gate");

		const [committed] = await decisions(machine.harness);
		assert.equal(committed?.verb, "commitPlan");
		assert.equal(committed?.key, planSignalKey(PLAN_ID));
		assert.equal(committed?.payload, null);
		assert.equal(committed?.planDigest, planDigest(admitted.plan), "the admission decision digests what it wrote");

		// start → RED → the spec gate.
		assert.equal(await machine.start(PLAN_ID), "delivered");
		await parkedIn(machine.harness, jobTaskId, "spec-gate");
		const atGate = await jobDoc(machine.harness);
		assert.equal(atGate?.gates.start?.key, planSignalKey(PLAN_ID));
		assert.equal(atGate?.gates.start?.entry, 1);
		assert.equal(atGate?.gates.start?.at, START, "the engine receipt shares the controller's clock");
		assert.equal(atGate?.runs.filter((run) => run.phase === "red").length, 1, "one RED run was joined");

		// approve → the freeze: with no amendment, the decision, the signal payload, the receipt, and the frozen content
		// name one digest.
		assert.equal(await machine.approve(PLAN_ID, { approved: true, note: "ship it" }), "delivered");
		await parkedIn(machine.harness, jobTaskId, "promote-gate");

		const job = await jobDoc(machine.harness);
		const frozen = job?.approvedPlan;
		assert.ok(frozen !== undefined, "the spec gate froze the approved plan");
		assert.equal(frozen.planDigest, planDigest(frozen.plan), "the frozen digest names the frozen content");
		assert.equal(job?.gates.spec?.approvedPlan?.planDigest, frozen.planDigest);

		const approval = (await decisions(machine.harness)).find((decision) => decision.verb === "approve");
		assert.ok(approval !== undefined, "the approval is journaled");
		const approved = (await planDoc(machine.harness))?.plan;
		assert.ok(approved !== undefined);
		assert.equal(approval.planDigest, planDigest(approved), "the decision digests the plan read in its commit");
		assert.equal(
			frozen.planDigest,
			approval.planDigest,
			"with no amendment, the frozen digest coincides with the approve decision's digest",
		);
		assert.equal(approval.key, planSignalKey(PLAN_ID), "a first gate entry answers on the plan key");
	} finally {
		await session.dispose();
	}
});

test("abortJob on an already-proved job returns the existing terminal outcome", async () => {
	const session = await open({
		steps: [fauxAssistantMessage("RED wrote the failing suite."), fauxAssistantMessage("GREEN implemented it.")],
	});
	try {
		const { machine } = session;
		const { jobTaskId } = await machine.commitPlan(PLAN_ID, PLAN);
		await machine.start(PLAN_ID);
		await parkedIn(machine.harness, jobTaskId, "spec-gate");
		await machine.approve(PLAN_ID, { approved: true });
		await parkedIn(machine.harness, jobTaskId, "promote-gate");
		await machine.promote(PLAN_ID);
		const terminal = await settled(machine.harness, jobTaskId);
		assert.equal(terminal.state.outcome?.status, "completed", "the full loop settles the job");
		assert.equal((await jobDoc(machine.harness))?.outcome, "proved");

		const outcome = await machine.abortJob(PLAN_ID);
		assert.equal(outcome.status, "completed", "aborting a proved job reports the existing outcome, not an abort");
		assert.equal(
			outcome.status === "completed" ? (outcome.result as { outcome?: string }).outcome : undefined,
			"proved",
			"the returned receipt carries the proved result",
		);
		assert.equal((await jobDoc(machine.harness))?.outcome, "proved", "abortJob does not rewrite a proved job");
	} finally {
		await session.dispose();
	}
});

test("one injected clock: the controller's payload and the engine's receipts carry the same time", async () => {
	const session = await open({ steps: [fauxAssistantMessage("RED wrote the failing suite.")] });
	try {
		const { machine, clock } = session;
		const { jobTaskId } = await machine.commitPlan(PLAN_ID, PLAN);
		await parkedIn(machine.harness, jobTaskId, "plan-gate");
		clock.advance(1_000);
		await machine.start(PLAN_ID);
		await parkedIn(machine.harness, jobTaskId, "spec-gate");

		const started = (await decisions(machine.harness)).find((decision) => decision.verb === "start");
		assert.deepEqual(started?.payload, { by: "host", at: START + 1_000 });
		const job = await jobDoc(machine.harness);
		assert.equal(job?.gates.start?.at, START + 1_000, "the receipt and the payload share the clock");
		const events = (await entries(machine.harness)).filter((entry) => PlanEvent.is(entry));
		assert.deepEqual(
			events.map((entry) => PlanEvent.is(entry) && entry.data.at),
			[START],
			"the admission event is stamped on the same clock",
		);
	} finally {
		await session.dispose();
	}
});

test("a second open on a live session directory is refused with SessionLockedError", async () => {
	const first = await open();
	try {
		await assert.rejects(
			openEspec({
				dir: first.dir,
				models: fauxModel([]).models,
				context: BACKGROUND_CONTEXT,
				agent: { model: FAUX_MODEL },
				backend: first.backend,
				now: first.clock.now,
			}),
			(error: unknown) => {
				assert.ok(error instanceof SessionLockedError, `expected SessionLockedError, got ${String(error)}`);
				assert.equal(error.dir, first.dir, "the refusal names the locked directory");
				return true;
			},
		);
	} finally {
		await first.dispose();
	}
});

test("refused admissions write nothing: invalid seed, unsupported backend, duplicate planId", async () => {
	const session = await open();
	try {
		const { machine } = session;
		const before = (await entries(machine.harness)).length;

		await assert.rejects(machine.commitPlan("invalid-plan", { summary: "a plan without steps" }), (error: unknown) => {
			assert.ok(error instanceof PlanValidationError);
			assert.equal(error.planId, "invalid-plan");
			assert.equal(error.path, "/steps", "the refusal names the failing field");
			return true;
		});
		await assert.rejects(
			machine.commitPlan("sandbox-plan", { ...PLAN, workspace: { backend: "sbx", target: "main" } }),
			(error: unknown) => {
				assert.ok(error instanceof PlanValidationError);
				assert.equal(error.path, "/workspace/backend");
				return true;
			},
		);
		assert.equal((await entries(machine.harness)).length, before, "a refused admission appends nothing");
		assert.equal(await planDoc(machine.harness), undefined, "and writes no plan document");

		await machine.commitPlan(PLAN_ID, PLAN);
		const afterAdmission = (await entries(machine.harness)).length;
		await assert.rejects(machine.commitPlan(PLAN_ID, PLAN), (error: unknown) => {
			assert.ok(error instanceof PlanAlreadyCommittedError);
			return true;
		});
		assert.equal((await entries(machine.harness)).length, afterAdmission, "a duplicate writes nothing");
		assert.equal((await tasksOfKind(machine.harness, "espec.job")).items.length, 1, "one job per planId");
	} finally {
		await session.dispose();
	}
});

test("wrong gates and unknown plans are refused with zero writes, and an abort still leaves the plan readable", async () => {
	const session = await open();
	try {
		const { machine } = session;
		const { jobTaskId } = await machine.commitPlan(PLAN_ID, PLAN);
		await parkedIn(machine.harness, jobTaskId, "plan-gate");
		const before = (await entries(machine.harness)).length;

		const expectWrong = async (run: Promise<unknown>, expected: string, actual: string) => {
			await assert.rejects(run, (error: unknown) => {
				assert.ok(error instanceof WrongGateError, `expected WrongGateError, got ${String(error)}`);
				assert.equal(error.expected, expected);
				assert.equal(error.actual, actual);
				return true;
			});
		};
		await expectWrong(machine.approve(PLAN_ID, { approved: true }), "spec-gate", "plan-gate");
		await expectWrong(machine.promote(PLAN_ID), "promote-gate", "plan-gate");
		await expectWrong(machine.retry(PLAN_ID, "red"), "needs-human", "plan-gate");
		await expectWrong(machine.intervene(PLAN_ID, "start over"), "needs-human", "plan-gate");
		assert.equal((await entries(machine.harness)).length, before, "a wrong gate writes nothing");

		for (const attempt of [
			machine.start("never-admitted"),
			machine.approve("never-admitted", { approved: true }),
			machine.promote("never-admitted"),
			machine.retry("never-admitted", "red"),
			machine.intervene("never-admitted", "hello"),
			machine.amendPlan("never-admitted", PLAN),
			machine.abortJob("never-admitted"),
			machine.cancelPlan("never-admitted"),
		]) {
			await assert.rejects(attempt, (error: unknown) => {
				assert.ok(error instanceof UnknownPlanError, `expected UnknownPlanError, got ${String(error)}`);
				return true;
			});
		}
		assert.equal((await entries(machine.harness)).length, before, "an unknown plan writes nothing");

		// cancelPlan on the backlog job: it returns the terminal outcome, with the plan still readable.
		const cancellation = await machine.cancelPlan(PLAN_ID);
		assert.equal(cancellation.status, "aborted", "cancelPlan returns the settled job's terminal outcome");
		const receipt = await settled(machine.harness, jobTaskId);
		assert.equal(receipt.state.outcome?.status, "aborted");
		assert.equal((await jobDoc(machine.harness))?.outcome, "aborted", "the supervisor recorded the abort");
		const cancelled = (await decisions(machine.harness)).find((decision) => decision.verb === "cancelPlan");
		assert.equal(cancelled?.payload, null);
		const plan = await planDoc(machine.harness);
		assert.ok(plan !== undefined, "the plan document stays readable after cancellation");
		assert.equal(plan.plan.summary, PLAN.summary);
	} finally {
		await session.dispose();
	}
});

test("concurrent commitPlan calls serialize: one admits, the duplicate loses with PlanAlreadyCommittedError", async () => {
	const session = await open();
	try {
		const { machine } = session;
		const results = await Promise.allSettled([
			machine.commitPlan(PLAN_ID, PLAN),
			machine.commitPlan(PLAN_ID, PLAN),
		]);
		const fulfilled = results.filter((result) => result.status === "fulfilled");
		const rejected = results.filter((result) => result.status === "rejected");
		assert.equal(fulfilled.length, 1, "exactly one admission wins");
		assert.equal(rejected.length, 1);
		assert.ok((rejected[0] as PromiseRejectedResult).reason instanceof PlanAlreadyCommittedError);
		const admitted = (await entries(machine.harness)).filter((entry) => PlanEvent.is(entry));
		assert.equal(admitted.length, 1, "one PlanEvent for one planId");
		assert.equal((await tasksOfKind(machine.harness, "espec.job")).items.length, 1, "one job task");
	} finally {
		await session.dispose();
	}
});

test("an abort issued mid-queue jumps the pending commands but waits for the in-flight one", async () => {
	const inner = testBackend();
	const gate = gatedPrepare(inner);
	const session = await open({ backend: gate.backend, steps: [fauxAssistantMessage("RED wrote the failing suite.")] });
	try {
		const { machine } = session;
		const { jobTaskId } = await machine.commitPlan(PLAN_ID, PLAN);
		await parkedIn(machine.harness, jobTaskId, "plan-gate");
		const held = gate.arm();
		await machine.start(PLAN_ID);
		await held.prepared;

		// The abort is in flight (its intent committed, its cascade waiting on the blocked RED invocation).
		const abort = machine.abortJob(PLAN_ID);
		await until("the abort intent", async () =>
			(await decisions(machine.harness)).some((decision) => decision.verb === "abortJob"),
		);
		const amend = machine.amendPlan(PLAN_ID, { ...PLAN, summary: "amended while the abort settles." });
		const cancel = machine.cancelPlan(PLAN_ID);
		held.release();
		await Promise.all([abort, amend, cancel]);

		const journal = (await entries(machine.harness)).map((entry) =>
			GateDecision.is(entry) ? `decision:${entry.data.verb}` : PlanEvent.is(entry) ? `plan:${entry.data.event}` : "other",
		);
		const at = (needle: string) => journal.indexOf(needle);
		assert.ok(at("decision:abortJob") >= 0, "the abort recorded its intent");
		assert.ok(
			at("decision:abortJob") < at("decision:cancelPlan") && at("decision:cancelPlan") < at("decision:amendPlan"),
			`the abort jumped the queue, then the queued commands ran: ${journal.join(", ")}`,
		);
		assert.ok(at("plan:amended") > at("decision:cancelPlan"), "the amendment committed after the abort pair");
		assert.equal(journal.at(-1), "decision:amendPlan", "the amendment is the last write");
		assert.equal((await jobDoc(machine.harness))?.outcome, "aborted");
		assert.ok(jobTaskId > 0);
	} finally {
		await session.dispose();
	}
});

test("abort-class verbs jump commands already queued, behind the in-flight abort only", async () => {
	const inner = testBackend();
	const gate = gatedPrepare(inner);
	const session = await open({ backend: gate.backend, steps: [fauxAssistantMessage("RED wrote the failing suite.")] });
	const OTHER_ID = "session-store-2026";
	try {
		const { machine } = session;
		const { jobTaskId } = await machine.commitPlan(PLAN_ID, PLAN);
		await parkedIn(machine.harness, jobTaskId, "plan-gate");
		await machine.commitPlan(OTHER_ID, PLAN);
		const held = gate.arm();
		await machine.start(PLAN_ID);
		await held.prepared;

		// The in-flight command is an abort waiting on the gated RED tree; only the abort pair awaits engine work, so it is
		// the one command a test can hold open. Everything issued next is queued behind it.
		const inFlight = machine.abortJob(PLAN_ID);
		await until("the in-flight abort intent", async () =>
			(await decisions(machine.harness)).some((decision) => decision.verb === "abortJob"),
		);
		const completed: string[] = [];
		const amendFirst = machine.amendPlan(PLAN_ID, { ...PLAN, summary: "queued behind the in-flight abort." });
		amendFirst.then(() => completed.push("amend-first"));
		const amendSecond = machine.amendPlan(OTHER_ID, { ...PLAN, summary: "queued after the first amendment." });
		amendSecond.then(() => completed.push("amend-second"));

		// Both abort-class verbs are issued while commands are already queued: each must overtake them and still wait for
		// the in-flight abort. cancelPlan is issued first, then abortJob takes the head ahead of it.
		const cancel = machine.cancelPlan(OTHER_ID);
		cancel.then(() => completed.push("cancel"));
		const abort = machine.abortJob(OTHER_ID);
		abort.then(() => completed.push("abort"));

		held.release();
		await inFlight;
		await Promise.all([cancel, abort, amendFirst, amendSecond]);

		const journal = (await entries(machine.harness)).map((entry) =>
			GateDecision.is(entry) ? `decision:${entry.data.verb}` : PlanEvent.is(entry) ? `plan:${entry.data.event}` : "other",
		);
		const at = (needle: string) => journal.indexOf(needle);
		assert.ok(at("decision:abortJob") >= 0, "the in-flight abort and the jumped abort are both journaled");
		assert.ok(at("decision:cancelPlan") >= 0, "the jumped cancelPlan recorded its intent");
		assert.ok(
			at("decision:cancelPlan") < at("plan:amended"),
			`the jumped cancelPlan ran before the queued amendments: ${journal.join(", ")}`,
		);
		assert.ok(
			journal.lastIndexOf("decision:abortJob") < at("plan:amended"),
			`the jumped abortJob ran before the queued amendments: ${journal.join(", ")}`,
		);
		assert.ok(
			completed.includes("cancel") &&
				completed.includes("abort") &&
				completed.indexOf("cancel") < completed.indexOf("amend-first") &&
				completed.indexOf("abort") < completed.indexOf("amend-first"),
			`the aborts completed before either amendment: ${completed.join(", ")}`,
		);
		assert.equal((await jobDoc(machine.harness))?.outcome, "aborted");
	} finally {
		await session.dispose();
	}
});

test("close and reopen: the gate sleeps on the same key, the plan's context is reinstalled, and approve delivers", async () => {
	const backend = testBackend();
	const first = await open({ backend, steps: [fauxAssistantMessage("RED wrote the failing suite.")] });
	const dir = first.dir;
	let second: Open | undefined;
	try {
		const { jobTaskId } = await first.machine.commitPlan(PLAN_ID, PLAN);
		await parkedIn(first.machine.harness, jobTaskId, "plan-gate");
		await first.machine.start(PLAN_ID);
		await parkedIn(first.machine.harness, jobTaskId, "spec-gate");
		await first.machine.close();

		second = await open({
			dir,
			backend,
			steps: [fauxAssistantMessage("GREEN implemented the plan after the reopen.")],
		});
		const reopened = await parkedIn(second.machine.harness, jobTaskId, "spec-gate", planSignalKey(PLAN_ID));
		assert.deepEqual(
			reopened.state.signals,
			[{ signal: "espec.spec-approval", key: planSignalKey(PLAN_ID) }],
			"the reopened gate sleeps on the key the decision will use",
		);
		assert.equal(await second.machine.approve(PLAN_ID, { approved: true }), "delivered");
		await parkedIn(second.machine.harness, jobTaskId, "promote-gate");
		const job = await jobDoc(second.machine.harness);
		assert.equal(job?.gates.spec?.entry, 1, "the first approval answered entry 1");
		assert.ok(
			job?.runs.some((run) => run.phase === "green" && run.conversationId !== undefined),
			"GREEN resolved its reinstalled context extension and ran",
		);
	} finally {
		await second?.machine.close().catch(() => undefined);
		await first.machine.close().catch(() => undefined);
		rmSync(dir, { recursive: true, force: true });
		backend.dispose();
	}
});

test("the env callback fails closed without a SandboxDoc and builds the backend's env from its ref", async () => {
	const backend = testBackend();
	const session = await open({ backend });
	try {
		const { machine } = session;
		const env = sandboxEnv(backend);
		const root = await machine.harness.root(BACKGROUND_CONTEXT);

		// No SandboxDoc on the root conversation: no workspace, so tools and checks fail closed.
		const absent = await env({ conversationId: root.id, read: machine.harness }, BACKGROUND_CONTEXT);
		assert.equal(absent, undefined, "no sandbox document ⇒ no environment");

		// A committed SandboxDoc resolves through the backend's envFor, with exactly the ref it carries.
		const workspace = await backend.prepareJob({ planId: PLAN_ID, workspace: PLAN.workspace });
		const seen: unknown[] = [];
		const resolving: JobBackend = {
			...backend,
			envFor: (ref) => {
				seen.push(ref);
				return backend.envFor(ref);
			},
		};
		const conversation = await machine.harness.createConversation(
			{ ownership: { kind: "ownerless" } },
			BACKGROUND_CONTEXT,
		);
		await conversation.commit(async (tx) => {
			const doc = await tx.doc(SandboxDoc, conversation.id);
			doc.ref = workspace.src;
			doc.createdAt = START;
		}, BACKGROUND_CONTEXT);
		const built = await sandboxEnv(resolving)({ conversationId: conversation.id, read: machine.harness }, BACKGROUND_CONTEXT);
		assert.notEqual(built, undefined, "a committed ref resolves an environment");
		assert.deepEqual(seen, [workspace.src], "the env is built from the committed ref");

		// A check in a conversation with no SandboxDoc gets no environment, so it fails closed as journaled evidence.
		const bare = await machine.harness.createConversation({ ownership: { kind: "ownerless" } }, BACKGROUND_CONTEXT);
		const checkId = await root.commit(
			(tx) =>
				tx.createTask(
					CommandCheckTask,
					{ planId: PLAN_ID, check: "env", attempt: 1, command: 'node -e "process.exit(0)"' },
					{ ownership: { kind: "conversation" }, conversationId: bare.id },
				),
			BACKGROUND_CONTEXT,
		);
		machine.harness.resume();
		const outcome = await settled(machine.harness, checkId);
		const result = outcome.state.outcome?.status === "completed" ? outcome.state.outcome.result : undefined;
		assert.equal(result?.passed, false, "a check without an environment never passes");
		assert.equal(result?.exit, 1, "the missing environment is a non-passing outcome, not a skip");
	} finally {
		await session.dispose();
	}
});

test("an intervention at a GREEN park re-runs with feedback in a fork of the failed conversation, one round out", async () => {
	const session = await open({
		steps: [
			fauxAssistantMessage("RED wrote the failing suite."),
			fauxAssistantMessage(""),
			fauxAssistantMessage(""),
			fauxAssistantMessage(""),
			fauxAssistantMessage(""),
			fauxAssistantMessage(""),
			fauxAssistantMessage(""),
		],
	});
	try {
		const { machine } = session;
		const { jobTaskId } = await machine.commitPlan(PLAN_ID, PLAN);
		await parkedIn(machine.harness, jobTaskId, "plan-gate");
		await machine.start(PLAN_ID);
		await parkedIn(machine.harness, jobTaskId, "spec-gate");
		await machine.approve(PLAN_ID, { approved: true });

		const firstPark = await parkedIn(machine.harness, jobTaskId, "needs-human");
		assert.ok(firstPark.state.signals !== undefined);
		const parked = await jobDoc(machine.harness);
		assert.deepEqual(parked?.park, { round: 0, from: "green", reason: "budget" });
		const before = parked?.runs.filter((run) => run.phase === "green");
		assert.equal(before?.length, 1);
		const failedConversation = before[0]?.conversationId;
		assert.ok(failedConversation !== undefined, "GREEN's failed conversation is registered");

		assert.equal(await machine.intervene(PLAN_ID, "use the cache module from the steps"), "delivered");
		const secondPark = await parkedIn(machine.harness, jobTaskId, "needs-human");
		assert.deepEqual(
			secondPark.state.signals?.map((signal) => signal.key),
			[attemptSignalKey(PLAN_ID, 2), attemptSignalKey(PLAN_ID, 2)],
			"round 1 sleeps two keys outward from round 0's plan key",
		);
		const after = await jobDoc(machine.harness);
		assert.deepEqual(after?.park, { round: 1, from: "green", reason: "budget" }, "the next park advances one round");

		const runs = after?.runs.filter((run) => run.phase === "green");
		assert.equal(runs?.length, 2, "the intervention spent a second GREEN run");
		const rerun = runs?.[1]?.conversationId;
		assert.ok(rerun !== undefined, "the re-entry registered its conversation");
		// The re-entry's first conversation is a direct fork of the failed run's registered conversation; the phase's own
		// second attempt then forks again, so the re-entry's final conversation is one generation further out.
		const root = await machine.harness.root(BACKGROUND_CONTEXT);
		const ancestry: number[] = [];
		let cursor: number | undefined = runs?.[1]?.conversationId;
		while (cursor !== undefined) {
			const record = await root.commit((tx) => tx.conversation(cursor as never), BACKGROUND_CONTEXT);
			const parent: number | undefined = record?.parent?.conversationId;
			if (parent !== undefined) ancestry.push(parent);
			cursor = parent;
		}
		assert.ok(ancestry.includes(failedConversation), `the re-entry forks the failed conversation: ${ancestry.join(" ← ")}`);
		const texts = await prompts(machine.harness, rerun);
		const latest = texts.filter((text) => text.includes("espec GREEN request")).at(-1);
		assert.ok(latest !== undefined, "the re-entry admitted a GREEN prompt");
		assert.match(latest, /Human feedback: use the cache module from the steps/);

		// The instruction rides the checkpoint for exactly one spawn: the re-entry's child input carries it, the spawn
		// commit drops it from the parent checkpoint, and the next phase spawn starts without it.
		const spawned = (await tasksOfKind(machine.harness, "espec.green")).items.sort((left, right) => left.id - right.id);
		assert.equal(spawned.length, 2, "the intervention spawned one re-entry task");
		assert.equal(
			(spawned[1]?.input as { feedback?: string }).feedback,
			"use the cache module from the steps",
			"the re-entry spawn carries the human instruction",
		);

		assert.equal(await machine.retry(PLAN_ID, "green"), "delivered");
		await until("the third GREEN spawn", async () => {
			const greens = await tasksOfKind(machine.harness, "espec.green");
			return greens.items.length === 3;
		});
		const third = (await tasksOfKind(machine.harness, "espec.green")).items.sort((left, right) => left.id - right.id)[2];
		assert.equal(
			(third?.input as { feedback?: string } | undefined)?.feedback,
			undefined,
			"the next spawn carries no feedback: it was consumed by exactly one spawn",
		);
		const parent = await machine.harness.getTask(jobTaskId, BACKGROUND_CONTEXT);
		const checkpoint =
			parent?.state.status === "terminal" || parent?.state.status === "completing"
				? undefined
				: (parent?.state.checkpoint as { feedback?: string } | undefined);
		assert.equal(checkpoint?.feedback, undefined, "the spawn commit cleared the feedback from the job checkpoint");
	} finally {
		await session.dispose();
	}
});

test("an intervention at a spec-gate park re-opens the same gate one entry outward", async () => {
	const session = await open({ steps: [fauxAssistantMessage("RED wrote the failing suite.")] });
	try {
		const { machine } = session;
		const { jobTaskId } = await machine.commitPlan(PLAN_ID, PLAN);
		await parkedIn(machine.harness, jobTaskId, "plan-gate");
		await machine.start(PLAN_ID);
		await parkedIn(machine.harness, jobTaskId, "spec-gate");
		assert.equal(await machine.approve(PLAN_ID, { approved: false, note: "rework the spec" }), "delivered");
		await parkedIn(machine.harness, jobTaskId, "needs-human");

		assert.equal(await machine.intervene(PLAN_ID, "rework the spec, then ask again"), "delivered");
		const reopened = await parkedIn(machine.harness, jobTaskId, "spec-gate", attemptSignalKey(PLAN_ID, 2));
		assert.deepEqual(
			reopened.state.signals,
			[{ signal: "espec.spec-approval", key: attemptSignalKey(PLAN_ID, 2) }],
			"the intervened park handed the job back to the same gate, one entry outward",
		);
		const job = await jobDoc(machine.harness);
		assert.equal(job?.attempts.red, 1, "an intervention does not re-run RED");
		assert.deepEqual(job?.park, { round: 0, from: "spec-gate", reason: "disapproved" }, "the park receipt stays as evidence");
		const intervention = (await decisions(machine.harness)).find((decision) => decision.verb === "intervene");
		assert.deepEqual(intervention?.payload, { instruction: "rework the spec, then ask again" });
		assert.equal(intervention?.key, planSignalKey(PLAN_ID), "round 0's human key is the plan key");
	} finally {
		await session.dispose();
	}
});

test("a retry into RED re-enters the spec gate at entry 2, and the second approve answers that entry", async () => {
	const session = await open({
		steps: [
			fauxAssistantMessage("RED wrote the failing suite."),
			fauxAssistantMessage("RED rewrote the failing suite."),
			fauxAssistantMessage("GREEN implemented the plan."),
		],
	});
	try {
		const { machine } = session;
		const { jobTaskId } = await machine.commitPlan(PLAN_ID, PLAN);
		await parkedIn(machine.harness, jobTaskId, "plan-gate");
		await machine.start(PLAN_ID);
		await parkedIn(machine.harness, jobTaskId, "spec-gate");
		assert.equal(await machine.approve(PLAN_ID, { approved: false, note: "not this design" }), "delivered");
		await parkedIn(machine.harness, jobTaskId, "needs-human");

		assert.equal(await machine.retry(PLAN_ID, "red"), "delivered");
		const reopened = await parkedIn(machine.harness, jobTaskId, "spec-gate", attemptSignalKey(PLAN_ID, 2));
		assert.deepEqual(
			reopened.state.signals,
			[{ signal: "espec.spec-approval", key: attemptSignalKey(PLAN_ID, 2) }],
			"the re-opened gate sleeps one entry outward",
		);
		assert.equal((await jobDoc(machine.harness))?.attempts.red, 2, "the retry spent RED's second run");

		assert.equal(await machine.approve(PLAN_ID, { approved: true }), "delivered");
		await parkedIn(machine.harness, jobTaskId, "promote-gate");
		const job = await jobDoc(machine.harness);
		assert.equal(job?.gates.spec?.entry, 2, "the second approval answered entry 2");
		assert.equal(job?.gates.spec?.key, attemptSignalKey(PLAN_ID, 2));
		assert.equal(job?.gates.spec?.approved, true);
		const approvals = (await decisions(machine.harness)).filter((decision) => decision.verb === "approve");
		assert.deepEqual(
			approvals.map((decision) => decision.key),
			[planSignalKey(PLAN_ID), attemptSignalKey(PLAN_ID, 2)],
			"each approval is journaled on the entry it answered",
		);
	} finally {
		await session.dispose();
	}
});

/**
 * Run the crash fixture over `dir` and SIGKILL it once RED is inside `prepareJob`: a real cut-off, not a close.
 *
 * The fixture announces readiness on stdout and hangs; the kill lands while the durable record is `running`, which is
 * exactly the state the next open counts as one restart.
 */
async function crash(dir: string): Promise<void> {
	const fixture = fileURLToPath(new URL("./fixtures/restart-child.ts", import.meta.url));
	const child = spawn(process.execPath, [fixture, dir, PLAN_ID], { stdio: ["ignore", "pipe", "inherit"] });
	try {
		await new Promise<void>((resolve, reject) => {
			let output = "";
			let settled = false;
			let timer: ReturnType<typeof setTimeout> | undefined;
			const finish = (error?: Error): void => {
				if (settled) return;
				settled = true;
				if (timer !== undefined) clearTimeout(timer);
				if (error === undefined) resolve();
				else reject(error);
			};
			timer = setTimeout(() => {
				finish(
					new Error(
						`the crash fixture did not become ready within 10s; output so far: ${JSON.stringify(output)}`,
					),
				);
			}, 10_000);
			child.stdout.setEncoding("utf8");
			child.stdout.on("data", (chunk: string) => {
				output += chunk;
				if (output.includes("ready")) finish();
			});
			child.once("exit", (code, signal) => {
				finish(
					new Error(
						`the crash fixture exited before it was ready (code ${String(code)}, signal ${String(signal)}); output: ${JSON.stringify(output)}`,
					),
				);
			});
		});
	} finally {
		child.kill("SIGKILL");
		await new Promise<void>((resolve) => {
			if (child.exitCode !== null || child.signalCode !== null) resolve();
			else child.once("exit", () => resolve());
		});
	}
}

test("restartLimit tuned mid-session ends a twice-cut-off task at the new limit, with no reopen for the change", async () => {
	const settings = createLiveSettings({ restartLimit: 5 });
	const dir = mkdtempSync(join(tmpdir(), "espec-composition-"));
	const backend = testBackend();
	let machine: Machine | undefined;
	let redTaskId: TaskId | undefined;
	try {
		// The plan is admitted and parked; the crash fixture then starts RED and is killed inside provisioning.
		machine = (await open({ dir, backend })).machine;
		const { jobTaskId } = await machine.commitPlan(PLAN_ID, PLAN);
		await parkedIn(machine.harness, jobTaskId, "plan-gate");
		await machine.close();
		await crash(dir);

		// The next open counts the cut-off task as pending again with `restarts: 1`; nothing runs yet.
		machine = (await open({ dir, backend, settings })).machine;
		const resumed = await tasksOfKind(machine.harness, "espec.red");
		redTaskId = resumed.items[0]?.id;
		assert.ok(redTaskId !== undefined, "the cut-off RED task survives the crash");
		assert.equal((resumed.items[0] as { restarts?: number }).restarts, 1, "the crash counted one restart");
		await machine.close();
		await crash(dir);

		// The third open counts the second cut-off; lowering the limit mid-session ends the task at the new limit.
		machine = (await open({ dir, backend, settings })).machine;
		machine.settings.update({ restartLimit: 2 });
		assert.equal(machine.settings.current.restartLimit, 2, "the live holder carries the new limit");
		machine.harness.resume();

		const faulted = await settled(machine.harness, redTaskId as TaskId);
		const outcome = faulted.state.outcome;
		assert.equal(outcome?.status, "faulted", "a task cut off at the limit ends instead of running again");
		assert.deepEqual(outcome?.status === "faulted" ? outcome.error.detail : undefined, { reason: "restart_limit" });

		const parked = await parkedIn(machine.harness, jobTaskId, "needs-human");
		assert.ok(parked.state.signals !== undefined);
		assert.equal((await jobDoc(machine.harness))?.park?.reason, "failed", "the supervisor parks the faulted run");
	} finally {
		await machine?.close().catch(() => undefined);
		rmSync(dir, { recursive: true, force: true });
		backend.dispose();
	}
});
