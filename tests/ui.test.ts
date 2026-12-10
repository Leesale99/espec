/**
 * The projection zone: the dashboard source's frames, the pure renderer, the boundary, and the verb-blind follow loop.
 *
 * Why: Phase 8's claims are about what a human sees, so each case drives the real machine (the composition root, a real
 * SQLite session, the real verbs) or the real renderer, and reads the plain values a projection receives. The suite is
 * the acceptance for the requirements: R-8.1 (`boundary.ts` names no engine specifier), R-8.2 (the renderer is pure
 * and deterministic), R-8.4 (`followDashboard` repaints on a committed amendment and detaches cleanly), R-8.5 (the UI
 * never calls a verb, proven with a controller that records **and refuses** every call, so a projection that quietly
 * gained a capability fails instead of passing through dead code), and R-8.6 (phase conversations come from
 * `JobDoc.runs`; a stored commit is only a frame tick).
 *
 * Depends on: `tests/helpers/machine.ts` (the composition fixture and its committed-state readers), `graph.ts` (the
 * durable park wait), `faux.ts`, `plan.ts`, the composition barrel (the source factory), the state barrel (`JOB_PHASES`,
 * `GATE_VERBS`, `ReconciliationEvent`), and the ui barrel (the renderer, the follow loop, and the boundary types).
 * Consumers: `pnpm test` (Phase 8).
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { ROOT_CONVERSATION_ID } from "@earendil-works/pi-durable";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createDashboardSource } from "../src/composition/index.ts";
import type { Controller, Machine } from "../src/composition/index.ts";
import {
	GATE_VERBS,
	JOB_PHASES,
	JobDoc,
	PlanEvent,
	ReconciliationEvent,
	type JobPhase,
	type PlanContent,
} from "../src/state/index.ts";
import {
	currentDashboard,
	followDashboard,
	renderDashboard,
	type DashboardSnapshot,
	type DashboardSource,
	type DashboardVerb,
	type DivergenceSummary,
	type JobSnapshot,
	type RunSummary,
} from "../src/ui/index.ts";
import { parkedIn, settled } from "./helpers/graph.ts";
import { MACHINE_PLAN_ID, jobDocOf, openMachine } from "./helpers/machine.ts";
import { PLAN } from "./helpers/plan.ts";

const PLAN_ID = MACHINE_PLAN_ID;
const START = Date.UTC(2026, 11, 9, 9);
const VERBS = GATE_VERBS satisfies readonly DashboardVerb[];

/** The amendment every follow case commits: same plan, a summary a rendered frame can be told apart by. */
const AMENDED: PlanContent = {
	...PLAN,
	summary: "Amended: add a last-write-wins cache whose clock is injectable.",
};

/** The loop's linear phases, as the renderer brackets them; `needs-human` is the side exit. */
const LINEAR_PHASES = ["plan-gate", "red", "spec-gate", "green", "prove", "promote-gate", "promote"] as const;

/**
 * A controller-like object whose every verb records the call and refuses it.
 *
 * Why refuse instead of returning a benign value: a projection that quietly reached for a capability must fail the suite
 * with the verb's name, never pass because the stub happened to be harmless dead code (R-8.5).
 */
function refusingController(): { readonly calls: readonly string[]; readonly controller: Controller } {
	const calls: string[] = [];
	const refuse =
		(verb: DashboardVerb) =>
		(..._args: readonly unknown[]): never => {
			calls.push(verb);
			throw new Error(`${verb} was called: a projection never invokes a verb (R-8.5)`);
		};
	const controller: Controller = {
		commitPlan: refuse("commitPlan"),
		amendPlan: refuse("amendPlan"),
		start: refuse("start"),
		approve: refuse("approve"),
		promote: refuse("promote"),
		retry: refuse("retry"),
		intervene: refuse("intervene"),
		abortJob: refuse("abortJob"),
		cancelPlan: refuse("cancelPlan"),
	};
	return { calls, controller };
}

/**
 * The renders a follow loop delivered, and a wait for the next one that satisfies a predicate.
 *
 * No sleeps: a wait is resolved by the source's own frame tick, which is exactly the event under test. The wait is
 * bounded because the follow loop deliberately drops a failed snapshot (a closing session) instead of throwing into the
 * host's event loop — so a projection that reached for a verb would have thrown in the recorder and rendered nothing. A
 * bound turns that regression into a named failure instead of a hung suite.
 */
function renderLog(): {
	readonly paints: string[];
	render(text: string): void;
	when(where: (text: string) => boolean): Promise<string>;
} {
	const paints: string[] = [];
	const waiters: Array<{
		where: (text: string) => boolean;
		resolve: (text: string) => void;
		timer: ReturnType<typeof setTimeout>;
	}> = [];
	return {
		paints,
		render(text) {
			paints.push(text);
			for (const waiter of [...waiters]) {
				if (!waiter.where(text)) continue;
				waiters.splice(waiters.indexOf(waiter), 1);
				clearTimeout(waiter.timer);
				waiter.resolve(text);
			}
		},
		when(where) {
			const seen = paints.find((text) => where(text));
			if (seen !== undefined) return Promise.resolve(seen);
			return new Promise((resolve, reject) => {
				const timer = setTimeout(() => {
					const index = waiters.findIndex((waiter) => waiter.timer === timer);
					if (index >= 0) waiters.splice(index, 1);
					reject(
						new Error(
							"timed out waiting for a dashboard render: a projection that called a verb would have thrown in the recorder and had its frame dropped",
						),
					);
				}, 5_000);
				waiters.push({ where, resolve, timer });
			});
		},
	};
}

/** A source opened over the machine's real Harness and controller: the seam a projection receives. */
function sourceOver(machine: Machine, planId: string): DashboardSource {
	return createDashboardSource(
		{ harness: machine.harness, controller: machine },
		{ planId, context: BACKGROUND_CONTEXT },
	);
}

/** One run as the boundary shape carries it, copied field for field from the committed registry. */
function committedRun(run: JobSnapshot["runs"][number]): RunSummary {
	return {
		phase: run.phase,
		attempt: run.attempt,
		startedAt: run.startedAt,
		...(run.conversationId === undefined ? {} : { conversationId: run.conversationId }),
		...(run.requestId === undefined ? {} : { requestId: run.requestId }),
	};
}

/** A snapshot with every field a render can show, so each phase renders the whole loop rather than one slice. */
function wholeLoop(phase: JobPhase): DashboardSnapshot {
	const divergence: DivergenceSummary = {
		kind: "target-diverged",
		targetHead: "a".repeat(40),
		receiptTip: "b".repeat(40),
		sourceTip: "c".repeat(40),
		at: START + 180_000,
	};
	const plan: JobSnapshot = {
		plan: {
			planId: PLAN_ID,
			summary: "Add a last-write-wins cache to the session store.",
			steps: 2,
			committedAt: START,
			amendedAt: START + 60_000,
		},
		phase,
		outcome: phase === "promote" ? "proved" : null,
		gates: {
			start: { key: `espec.start:${PLAN_ID}`, entry: 1, at: START },
			spec: { key: `espec.spec:${PLAN_ID}`, entry: 1, approved: true, note: "ship it", at: START + 60_000 },
			promote: { key: `espec.promote:${PLAN_ID}`, entry: 2, at: START + 120_000 },
		},
		park: phase === "needs-human" ? { round: 1, from: "spec-gate", reason: "disapproved" } : null,
		runs: [
			{
				phase: "red",
				attempt: 1,
				conversationId: 12,
				requestId: `espec.red:${PLAN_ID}:1`,
				startedAt: START,
			},
			{
				phase: "green",
				attempt: 1,
				conversationId: 13,
				requestId: `espec.green:${PLAN_ID}:1`,
				startedAt: START + 60_000,
			},
		],
		attempts: { red: 1, green: 1, prove: 1 },
		proof: { verdict: "passed", attempt: 1, checks: 2, at: START + 120_000 },
		divergence,
		task: { id: 7, status: "sleeping", phase },
	};
	return { plans: [plan] };
}

test("phase conversations come from JobDoc.runs, and a stored commit is only a frame tick", async () => {
	const session = await openMachine({ steps: [fauxAssistantMessage("RED wrote the failing suite.")] });
	try {
		const { machine } = session;
		const { jobTaskId } = await machine.commitPlan(PLAN_ID, PLAN);
		await machine.start(PLAN_ID);
		await parkedIn(machine.harness, jobTaskId, "spec-gate");

		// The projection is opened over a machine whose every verb records and refuses; the real machine drives the loop.
		const refusing = refusingController();
		const source = createDashboardSource({ ...machine, controller: refusing.controller }, {
			planId: PLAN_ID,
			context: BACKGROUND_CONTEXT,
		});
		const before = await jobDocOf(machine.harness);
		assert.ok(before !== undefined, "the job committed its receipts");
		const frame = await source.snapshot();
		const runs = frame.plans[0]?.runs ?? [];
		assert.equal(runs.length, 1, "one RED run was joined before the spec gate");
		assert.deepEqual(runs, before.runs.map(committedRun), "every run field is the committed registry's");
		assert.notEqual(runs[0]?.conversationId, undefined, "the frame carries the committed conversation");
		assert.notEqual(runs[0]?.requestId, undefined, "the frame carries the committed requestId");
		assert.notEqual(
			runs[0]?.conversationId,
			ROOT_CONVERSATION_ID,
			"a root commit's conversation is never mistaken for a phase conversation",
		);

		// Amend while following: the commit is a tick and nothing more. If the source inferred conversations from a
		// publication's changes it would now be naming the root's conversation or the plan's; it must re-read the doc.
		const log = renderLog();
		const detach = followDashboard(source, log.render);
		try {
			await log.when((text) => text.includes(PLAN.summary));
			await machine.amendPlan(PLAN_ID, AMENDED);
			await log.when((text) => text.includes(AMENDED.summary));
		} finally {
			detach();
		}

		const after = await jobDocOf(machine.harness);
		const reframed = await source.snapshot();
		assert.deepEqual(
			reframed.plans[0]?.runs,
			(after?.runs ?? []).map(committedRun),
			"the tick re-read JobDoc.runs; it contributed no conversation of its own",
		);
		assert.equal(reframed.plans[0]?.runs.length, 1, "the amendment added no run");
		assert.equal(reframed.plans[0]?.plan.summary, AMENDED.summary, "the frame shows the amended plan");
		assert.deepEqual(refusing.calls, [], "following and reading executed no controller verb");
	} finally {
		await session.dispose();
	}
});

test("the whole loop renders through a recording machine and executes no controller verb", async () => {
	const session = await openMachine({
		steps: [fauxAssistantMessage("RED wrote the failing suite."), fauxAssistantMessage("GREEN implemented it.")],
	});
	try {
		const { machine } = session;
		const { jobTaskId } = await machine.commitPlan(PLAN_ID, PLAN);

		// The same seam as the follow cases: the projection receives a controller that records and throws, while the real
		// controller performs every commit below. A projection that gained a verb dependency fails with its name.
		const refusing = refusingController();
		const source = createDashboardSource({ ...machine, controller: refusing.controller }, {
			planId: PLAN_ID,
			context: BACKGROUND_CONTEXT,
		});

		await parkedIn(machine.harness, jobTaskId, "plan-gate");
		const backlog = await currentDashboard(source);
		assert.match(backlog, /phase: plan-gate/, "admission is the plan gate");
		assert.match(backlog, /waiting on verb: start/, "the plan gate names start");

		await machine.start(PLAN_ID);
		await parkedIn(machine.harness, jobTaskId, "spec-gate");
		const atSpec = await currentDashboard(source);
		assert.match(atSpec, /phase: spec-gate/, "RED joined and the spec gate is current");
		assert.match(atSpec, /runs: red#1/, "the committed RED run is rendered");
		assert.match(atSpec, /waiting on verb: approve/, "the spec gate names approve");

		await machine.approve(PLAN_ID, { approved: true, note: "ship it" });
		await parkedIn(machine.harness, jobTaskId, "promote-gate");
		const atPromote = await currentDashboard(source);
		assert.match(atPromote, /phase: promote-gate/, "GREEN and PROVE joined the promote gate");
		assert.match(atPromote, /proof: passed/, "the rendered proof is the committed receipt, not a recomputation");
		assert.match(atPromote, /waiting on verb: promote/, "the promote gate names promote");

		await machine.promote(PLAN_ID);
		await settled(machine.harness, jobTaskId);
		const terminal = await currentDashboard(source);
		assert.match(terminal, /phase: promote \(proved\)/, "the job records its proved outcome after the one effect");
		assert.match(terminal, /job task: \d+ \(terminal\)/, "the supervisor task left the live graph");
		assert.doesNotMatch(terminal, /waiting on verb:/, "a terminal job awaits no verb");

		assert.deepEqual(refusing.calls, [], "the projection executed no controller verb across the whole loop");
	} finally {
		await session.dispose();
	}
});

test("a job snapshot at every phase renders the whole loop, and the same snapshot renders identically", () => {
	for (const phase of JOB_PHASES) {
		const snapshot = wholeLoop(phase);
		const text = renderDashboard(snapshot, VERBS);

		assert.equal(text, renderDashboard(snapshot, VERBS), `phase ${phase}: identical input renders identically`);
		assert.match(text, /^espec dashboard\n/, "the frame names itself");
		assert.ok(text.includes(`verbs: ${GATE_VERBS.join(" ")}`), "the verb names are shown, not the methods");
		assert.ok(text.includes(`plan ${PLAN_ID}`), "the plan summary block appears");
		assert.ok(text.includes("summary: Add a last-write-wins cache"), "the plan's one-paragraph summary appears");
		assert.ok(text.includes("steps: 2"), "the step count appears");
		assert.ok(text.includes(`phase: ${phase}`), "the job's phase appears");
		assert.ok(text.includes(`[${phase}]`), "the phase path brackets the current phase");
		assert.ok(text.includes("gates: start="), "the start receipt appears");
		assert.ok(text.includes("spec=") && text.includes("approved (ship it)"), "the spec decision and note appear");
		assert.ok(text.includes("promote=") && text.includes("#2"), "the promote receipt appears");
		assert.ok(text.includes("attempts: red=1 green=1 prove=1"), "the attempt counters appear");
		assert.ok(text.includes("runs: red#1 conversation=12"), "the red run appears with its conversation");
		assert.ok(text.includes("requestId=espec.green"), "the green run appears with its requestId");
		assert.ok(text.includes("proof: passed (attempt 1, 2 checks)"), "the proof verdict appears");
		assert.ok(text.includes("job task: 7 (sleeping"), "the supervisor's task fact appears");
		assert.ok(
			text.includes("divergence: target-diverged target=aaaaaaaa"),
			"the reconciliation divergence appears when present",
		);
		if (phase === "needs-human") {
			assert.ok(text.includes("park: round 1 from spec-gate reason disapproved"), "the park reason appears");
			assert.ok(text.includes("waiting on verb: intervene | retry"), "both park exits are named");
		} else {
			assert.ok(text.includes("park: none"), "an unparked job says so");
		}
		if (phase === "plan-gate") assert.ok(text.includes("waiting on verb: start"), "the plan gate names start");
		if (phase === "spec-gate") assert.ok(text.includes("waiting on verb: approve"), "the spec gate names approve");
		if (phase === "promote-gate") assert.ok(text.includes("waiting on verb: promote"), "the promote gate names promote");
	}

	// The side exit is bracketed where it is, and the linear path is the loop in order.
	const path = renderDashboard(wholeLoop("red"), VERBS).match(/path: (.*)/)?.[1];
	assert.equal(
		path,
		`${LINEAR_PHASES.map((each) => (each === "red" ? "[red]" : each)).join(" → ")} | needs-human`,
		"the path line is the loop's phases with only the current one bracketed",
	);
	assert.ok(
		renderDashboard(wholeLoop("needs-human"), VERBS).includes("promote | [needs-human]"),
		"needs-human is the side exit beside the linear path",
	);
	// An empty session is a legal snapshot: the renderer says so instead of inventing a plan.
	assert.equal(renderDashboard({ plans: [] }, VERBS).includes("no committed plans"), true);
});

test("boundary.ts names no engine: its only specifier is the state barrel, and every import is type-only (R-8.1)", () => {
	const text = readFileSync(fileURLToPath(new URL("../src/ui/boundary.ts", import.meta.url)), "utf8");
	const specifiers = [...text.matchAll(/\b(?:from|import|require)\s*\(?\s*["']([^"']+)["']/g)].map(
		(match) => match[1] ?? "",
	);
	assert.deepEqual(specifiers, ["../state/index.ts"], "the boundary reads vocabulary types and nothing else");
	for (const specifier of specifiers) {
		assert.doesNotMatch(specifier, /pi-durable|storage|workflow/, "no engine, storage, or workflow specifier");
	}
	for (const line of text.split("\n").filter((candidate) => /^\s*import\b/.test(candidate))) {
		assert.match(line, /^\s*import type\b/, "vocabulary types cross as types only, never as values");
	}
});

test("dashboard.ts is a pure renderer: no clock, no randomness, no I/O (R-8.2)", () => {
	const text = readFileSync(fileURLToPath(new URL("../src/ui/dashboard.ts", import.meta.url)), "utf8");
	const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
	assert.doesNotMatch(code, /Date\.now|Math\.random|performance\.now|node:|process\./);
	assert.match(code, /export function renderDashboard/, "the renderer is the file's one export");
});

test("following an amendment repaints the amended summary, and a refusing controller records zero calls", async () => {
	const session = await openMachine({});
	try {
		const { machine } = session;
		await machine.commitPlan(PLAN_ID, PLAN);
		// The projection receives a recorder for every verb and the real Harness; the real controller makes the commits.
		const refusing = refusingController();
		const source = createDashboardSource({ ...machine, controller: refusing.controller }, {
			planId: PLAN_ID,
			context: BACKGROUND_CONTEXT,
		});

		// The source's whole surface is names, one read, and one tick: no Harness, no watch handle, no verb method.
		assert.deepEqual(Object.keys(source).sort(), ["snapshot", "subscribe", "verbs"]);
		assert.deepEqual([...source.verbs], [...GATE_VERBS], "the exposed verbs are the controller's names");
		for (const verb of source.verbs) {
			assert.equal(
				(source as unknown as Record<string, unknown>)[verb],
				undefined,
				`the source names ${verb} but carries no callable for it`,
			);
		}

		const log = renderLog();
		const detach = followDashboard(source, log.render);
		await log.when((text) => text.includes(PLAN.summary));
		await machine.amendPlan(PLAN_ID, AMENDED);
		const repainted = await log.when((text) => text.includes(AMENDED.summary));
		assert.match(repainted, new RegExp(`plan ${PLAN_ID}`), "the amended frame is still the plan's block");
		assert.equal(await currentDashboard(source), repainted, "a one-shot read renders the same committed state");

		// Nothing the projection did touched a verb: the refusing controller saw no call during the repaint (R-8.5).
		assert.deepEqual(refusing.calls, [], "the repaint executed no controller verb");

		// Detaching releases the source's commit observation: a later commit repaints nothing (R-8.4).
		detach();
		const painted = log.paints.length;
		await machine.amendPlan(PLAN_ID, PLAN);
		assert.equal(log.paints.length, painted, "no frame arrives after the detach: no watcher leaked");
		assert.deepEqual(refusing.calls, [], "the whole drive, detach included, executed no controller verb");
	} finally {
		await session.dispose();
	}
});

test("a frame carries the newest reconciliation verdict the machine recorded for the plan", async () => {
	const session = await openMachine({});
	try {
		const { machine } = session;
		await machine.commitPlan(PLAN_ID, PLAN);
		const root = await machine.harness.root(BACKGROUND_CONTEXT);
		// What `composition/reconcile.ts` appends on divergence: the verdict shape the boundary shows, verbatim.
		await root.commit(
			(tx) =>
				tx.appendEntry(ReconciliationEvent, root.id, {
					data: {
						planId: PLAN_ID,
						kind: "landed-unreceipted",
						targetHead: "d".repeat(40),
						sourceTip: "e".repeat(40),
						at: START,
					},
				}),
			BACKGROUND_CONTEXT,
		);

		const source = sourceOver(machine, PLAN_ID);
		const frame = await source.snapshot();
		assert.deepEqual(frame.plans[0]?.divergence, {
			kind: "landed-unreceipted",
			targetHead: "d".repeat(40),
			sourceTip: "e".repeat(40),
			at: START,
		});
		assert.match(
			renderDashboard(frame, source.verbs),
			/divergence: landed-unreceipted target=dddd/,
			"the recorded verdict is rendered",
		);

		// A source for another plan shows its own (absent) verdict, never this one's.
		const other = sourceOver(machine, "another-plan");
		assert.deepEqual((await other.snapshot()).plans, [], "a plan nobody admitted renders nothing");
	} finally {
		await session.dispose();
	}
});

test("a frame reads the divergence the abort path journaled on the job", async () => {
	const session = await openMachine({});
	try {
		const { machine } = session;
		await machine.commitPlan(PLAN_ID, PLAN);
		// What `workflow/job.ts` commits when a `landed`/`unknown` abort settles the job (design §6/R-6.9).
		const recorded: DivergenceSummary = {
			kind: "landed-unreceipted",
			targetHead: "f".repeat(40),
			sourceTip: "g".repeat(40),
			at: START,
		};
		await machine.harness.commit(async (tx) => {
			const doc = await tx.doc(JobDoc, PLAN_ID, { planId: PLAN_ID });
			doc.divergence = recorded;
		}, BACKGROUND_CONTEXT);

		// No `ReconciliationEvent` exists: the job's committed record alone must reach the frame, deterministically.
		const frame = await sourceOver(machine, PLAN_ID).snapshot();
		assert.deepEqual(frame.plans[0]?.divergence, recorded, "the job's own verdict is the frame's divergence");
		assert.match(
			renderDashboard(frame, GATE_VERBS),
			/divergence: landed-unreceipted target=ffff/,
			"the job-recorded verdict is rendered",
		);
	} finally {
		await session.dispose();
	}
});

test("a divergence verdict stays reachable behind more than a page of newer root entries", async () => {
	const session = await openMachine({});
	try {
		const { machine } = session;
		await machine.commitPlan(PLAN_ID, PLAN);
		const root = await machine.harness.root(BACKGROUND_CONTEXT);
		const recorded: DivergenceSummary = {
			kind: "landed-unreceipted",
			targetHead: "h".repeat(40),
			sourceTip: "i".repeat(40),
			at: START,
		};
		await root.commit(
			(tx) =>
			tx.appendEntry(ReconciliationEvent, root.id, {
				data: { planId: PLAN_ID, ...recorded },
			}),
			BACKGROUND_CONTEXT,
		);

		// More than one 200-entry page of unrelated traffic commits after the verdict. A windowed scan read `null` here;
		// the cursor scan must continue to the page that holds the plan's record.
		await root.commit(async (tx) => {
			for (let index = 0; index < 250; index += 1) {
				await tx.appendEntry(PlanEvent, root.id, {
					data: { planId: "unrelated-plan", event: "amended", at: START + index },
				});
			}
		}, BACKGROUND_CONTEXT);

		const frame = await sourceOver(machine, PLAN_ID).snapshot();
		assert.deepEqual(frame.plans[0]?.divergence, recorded, "the verdict survives a page of newer unrelated entries");
	} finally {
		await session.dispose();
	}
});
