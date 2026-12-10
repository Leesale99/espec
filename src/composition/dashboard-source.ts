/**
 * The dashboard source: composition turns the open machine's watches into the ui zone's plain boundary. It returns no
 * Harness or watch handle and no controller method — verb names only (rule 7) — and phase conversations come from
 * `JobDoc.runs` alone, never from commit publications (D1/R-8.6).
 */
import {
	ROOT_CONVERSATION_ID,
	type Conversation,
	type Cursor,
	type Harness,
	type JsonObject,
	type Observation,
	type Observer,
	type TaskGraph,
	type TaskGraphNode,
} from "@earendil-works/pi-durable";
import {
	GATE_VERBS,
	JobDoc,
	PlanDoc,
	ProofDoc,
	ReconciliationEvent,
	type JobDocValue,
	type PlanDocValue,
	type ProofDocValue,
} from "../state/index.ts";
import type {
	DashboardSnapshot,
	DashboardSource,
	DashboardVerb,
	DivergenceSummary,
	GatesSummary,
	JobSnapshot,
	JobTaskFact,
	PlanSummary,
	ProofSummary,
	RunSummary,
	SpecGateSummary,
} from "../ui/index.ts";
import type { Controller } from "./controller.ts";
import type { EspecContext } from "./main.ts";

/**
 * The machine a dashboard source is opened over: the Harness that answers its reads, and the controller whose verbs it
 * must never call. Holding the controller names the capability a regression would reach for; the ui suite replaces
 * every verb with a thrower (R-8.5).
 */
export type DashboardMachine = {
	readonly harness: Harness;
	readonly controller: Controller;
};

/** What a dashboard source needs: the session context every read runs under, and the plan it displays. */
export type DashboardSourceOptions = {
	/** The session context `openEspec` opened with; the source only reads under it. */
	context: EspecContext;
	/** The plan this projection shows. A host opens one source per plan it wants to watch. */
	planId: string;
};

/** How many root entries one page of the verdict scan reads; a page boundary is continued, never a truncation. */
const PAGE_LIMIT = 200;

/** Compile-time equality of two string unions, used for the verb-set assertion below. */
type SameVerbSet<Left extends string, Right extends string> = [Left] extends [Right]
	? [Right] extends [Left]
		? true
		: never
	: never;

/** The source shows the controller's verb *names*: a verb added without being named in the boundary fails typecheck. */
const VERBS_MATCH_CONTROLLER: SameVerbSet<DashboardVerb, keyof Controller> = true;
void VERBS_MATCH_CONTROLLER;

/** The committed plan, reduced to what a dashboard line shows. */
function planSummary(planId: string, plan: PlanDocValue): PlanSummary {
	return {
		planId,
		summary: plan.plan.summary,
		steps: plan.plan.steps.length,
		committedAt: plan.createdAt,
		amendedAt: plan.amendedAt,
	};
}

/** One gate receipt, absent receipts reading `null`; the spec gate keeps its decision and note. */
function gateSummary(gates: JobDocValue["gates"]): GatesSummary {
	const start = gates.start;
	const spec = gates.spec;
	const promote = gates.promote;
	const specSummary: SpecGateSummary | null =
		spec === undefined
			? null
			: {
					key: spec.key,
					entry: spec.entry,
					approved: spec.approved,
					at: spec.at,
					...(spec.note === undefined ? {} : { note: spec.note }),
				};
	return {
		start: start === undefined ? null : { key: start.key, entry: start.entry, at: start.at },
		spec: specSummary,
		promote: promote === undefined ? null : { key: promote.key, entry: promote.entry, at: promote.at },
	};
}

/** The run registry as plain values: the five identifying fields, copied, nothing reinterpreted (R-8.6). */
function runSummary(run: JobDocValue["runs"][number]): RunSummary {
	return {
		phase: run.phase,
		attempt: run.attempt,
		startedAt: run.startedAt,
		...(run.conversationId === undefined ? {} : { conversationId: run.conversationId }),
		...(run.requestId === undefined ? {} : { requestId: run.requestId }),
	};
}

/**
 * The proof verdict: the supervisor's joined receipt when it exists, else the ProofDoc's own verdict. Both are
 * committed evidence; the receipt wins because it is what the gate read (D6).
 */
function proofSummary(job: JobDocValue | undefined, proof: ProofDocValue | undefined): ProofSummary | null {
	const receipt = job?.proof;
	if (receipt !== undefined) {
		return { verdict: receipt.verdict, attempt: receipt.attempt, checks: receipt.checks, at: receipt.at };
	}
	const verdict = proof?.verdict;
	if (verdict === null || verdict === undefined) return null;
	const checks = proof?.checks.filter((check) => check.attempt === verdict.attempt).length ?? 0;
	return { verdict: verdict.verdict, attempt: verdict.attempt, checks, at: verdict.at };
}

/** A recorded verdict as the boundary carries it: `JobDoc.divergence` and `ReconciliationEvent` share this shape (Z4). */
function divergenceSummary(record: {
	readonly kind: DivergenceSummary["kind"];
	readonly targetHead: string;
	readonly receiptTip?: string;
	readonly sourceTip?: string;
	readonly at: number;
}): DivergenceSummary {
	return {
		kind: record.kind,
		targetHead: record.targetHead,
		at: record.at,
		...(record.receiptTip === undefined ? {} : { receiptTip: record.receiptTip }),
		...(record.sourceTip === undefined ? {} : { sourceTip: record.sourceTip }),
	};
}

/** The supervisor's live graph fact; a task absent from the graph is `terminal` once the job records an outcome. */
function taskFact(id: number, outcome: JobDocValue["outcome"], node: TaskGraphNode | undefined): JobTaskFact {
	if (node === undefined) return { id, status: outcome === null ? "pending" : "terminal" };
	if (node.blocked !== undefined) return { id, status: "blocked", blocked: node.blocked };
	const phase = "phase" in node.state ? node.state.phase : undefined;
	return { id, status: node.state.status, ...(phase === undefined ? {} : { phase }) };
}

/** One plan plus whatever its job, proof, and live task committed, as one plain value. */
function jobSnapshot(input: {
	planId: string;
	plan: PlanDocValue;
	job: JobDocValue | undefined;
	proof: ProofDocValue | undefined;
	node: TaskGraphNode | undefined;
	divergence: DivergenceSummary | null;
}): JobSnapshot {
	const { planId, plan, job, proof, node, divergence } = input;
	const outcome = job?.outcome ?? null;
	const park = job?.park;
	// An absent job document is the admitted-but-not-yet-run state: the loop's first phase, never an invented one.
	const phase = job?.phase ?? "plan-gate";
	return {
		plan: planSummary(planId, plan),
		phase,
		outcome,
		gates: gateSummary(job?.gates ?? {}),
		park: park === undefined || park === null ? null : { round: park.round, from: park.from, reason: park.reason },
		runs: (job?.runs ?? []).map(runSummary),
		attempts: {
			red: job?.attempts.red ?? 0,
			green: job?.attempts.green ?? 0,
			prove: job?.attempts.prove ?? 0,
		},
		proof: proofSummary(job, proof),
		divergence,
		task: taskFact(plan.jobTaskId, outcome, node),
	};
}

/**
 * Build the projection source a dashboard may hold: plain snapshots, frame ticks, and verb names only. Every watch is
 * attached and released inside one read or one subscription, so a closed projection leaves no watcher behind.
 */
export function createDashboardSource(machine: DashboardMachine, options: DashboardSourceOptions): DashboardSource {
	const { harness } = machine;
	const { planId, context } = options;

	/** One document's committed value through `observeDoc`, attached and released at once: a read, not a witness. */
	async function docNow<T extends JsonObject>(
		attach: (observer: Observer<Readonly<T>>) => Promise<Observation<Readonly<T>> | undefined>,
	): Promise<Readonly<T> | undefined> {
		const observation = await attach({ advance() {}, end() {} });
		if (observation === undefined) return undefined;
		try {
			return observation.value;
		} finally {
			observation.detach();
		}
	}

	/** The live task graph, inspected once: one observation attached for this frame and released with it. */
	async function graphNow(): Promise<TaskGraph> {
		const observation = await harness.observeTaskGraph({ advance() {}, end() {} }, context);
		try {
			return observation.value;
		} finally {
			observation.detach();
		}
	}

	/**
	 * The newest reconciliation verdict `composition/reconcile.ts` appended for this plan: a read, never a write. The scan
	 * follows the entries cursor to the oldest entry because a fixed window would read a real divergence as `null` once
	 * enough unrelated gate decisions accumulated behind it.
	 */
	async function latestDivergence(): Promise<DivergenceSummary | null> {
		const root: Conversation | undefined = await harness.conversation(ROOT_CONVERSATION_ID, context);
		if (root === undefined) return null;
		let cursor: Cursor | undefined;
		do {
			const page = await root.entries({ order: "descending" }, PAGE_LIMIT, cursor, context);
			for (const entry of page.items) {
				if (!ReconciliationEvent.is(entry) || entry.data.planId !== planId) continue;
				return divergenceSummary(entry.data);
			}
			cursor = page.next;
		} while (cursor !== undefined);
		return null;
	}

	/** One frame: the three documents, one graph inspection, and the plan's newest divergence, as plain values. */
	async function snapshot(): Promise<DashboardSnapshot> {
		const [plan, job, proof] = await Promise.all([
			docNow<PlanDocValue>((observer) => harness.observeDoc(PlanDoc, planId, observer, context)),
			docNow<JobDocValue>((observer) => harness.observeDoc(JobDoc, planId, observer, context)),
			docNow<ProofDocValue>((observer) => harness.observeDoc(ProofDoc, planId, observer, context)),
		]);
		if (plan === undefined) return { plans: [] };
		const graph = await graphNow();
		// The abort path journals the same verdict on JobDoc in the commit that settles the job, so it is deterministic and
		// always fresh; the root entry is the backstop for a crash between the effect and that handler.
		const divergence = job?.divergence === undefined ? await latestDivergence() : divergenceSummary(job.divergence);
		return {
			plans: [
				jobSnapshot({
					planId,
					plan,
					job,
					proof,
					node: graph.tasks[String(plan.jobTaskId)],
					divergence,
				}),
			],
		};
	}

	/**
	 * Frame ticks: one stored commit is one frame. The publication's changes are deliberately never inspected — the tick
	 * only says "something committed" and `snapshot()` re-reads (R-8.6); the microtask keeps the listener off the engine's
	 * own dispatch.
	 */
	function subscribe(listener: () => void): () => void {
		let active = true;
		let scheduled = false;
		const ping = (): void => {
			if (!active || scheduled) return;
			scheduled = true;
			queueMicrotask(() => {
				scheduled = false;
				if (active) listener();
			});
		};
		const commits = harness.observeCommits({
			advance() {
				ping();
			},
			end() {},
		});
		return () => {
			active = false;
			commits.detach();
		};
	}

	return { verbs: GATE_VERBS, snapshot, subscribe };
}
