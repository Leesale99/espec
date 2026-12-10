/**
 * Reconciliation observer (Z4) — the read-only backstop that compares each plan's promote target with its promotion
 * receipts and surfaces divergence once. It is the sole non-workflow external probe, and its verdicts are the backend
 * probe's own, never invented repairs (design §8/§10).
 */
import type { Conversation, Cursor, Harness } from "@earendil-works/pi-durable";
import {
	JobDoc,
	PlanDoc,
	PlanEvent,
	ReconciliationEvent,
	jobBranch,
	type JobBackend,
	type JobDocValue,
	type JobVerifyResult,
	type ReconciliationEventData,
} from "../state/index.ts";

/** Page size for the root-entry scan; one page is enough for a session, and the loop is the real bound. */
const PAGE_LIMIT = 200;

/**
 * The target head an entry records when no probe could read one: `ReconciliationEvent` requires a non-empty string, and
 * the sentinel keeps the dedupe key stable for a repeated pass over one unreadable target.
 */
const UNREADABLE_TARGET = "(unreadable)";

/** The context type the pass reads and commits under, derived from the Harness so this file needs no chord import. */
export type ReconcileContext = Parameters<Harness["root"]>[0];

/** What a reconciliation pass needs: its context, the clock it stamps with, and the host's report sink. */
export type ReconcileOptions = {
	/** The context every scan, snapshot, and the one append commit run under (Phase 7 passes the session context). */
	context: ReconcileContext;
	/** The engine clock, so an entry's `at` agrees with the session; default `Date.now`. */
	now?: () => number;
	/** Called once for each divergence the pass actually records, after its entry committed. */
	onReport?: (event: ReconciliationEventData) => void;
};

/**
 * One reconciliation pass: probe every plan whose promotion began and record each new divergence once. Returns the
 * entries this pass appended, so a caller can await it and a test can assert idempotency.
 */
export async function reconcile(
	harness: Harness,
	backend: JobBackend,
	options: ReconcileOptions,
): Promise<readonly ReconciliationEventData[]> {
	const { context } = options;
	const now = options.now ?? Date.now;
	const root = await harness.root(context);
	const index = await rootIndex(root, context);
	const appended: ReconciliationEventData[] = [];
	for (const planId of index.planIds) {
		const event = await reconcilePlan(harness, backend, root, planId, index.recorded, now, context);
		if (event === undefined) continue;
		appended.push(event);
		options.onReport?.(event);
	}
	return appended;
}

/**
 * The root conversation's reconciliation index: the planIds its admission events name and the divergences already
 * reported there — the session's own index, since the Harness exposes no cross-family document scan.
 */
async function rootIndex(
	root: Conversation,
	context: ReconcileContext,
): Promise<{ planIds: string[]; recorded: Set<string> }> {
	const planIds = new Set<string>();
	const recorded = new Set<string>();
	let cursor: Cursor | undefined;
	do {
		const page = await root.entries({ order: "ascending" }, PAGE_LIMIT, cursor, context);
		for (const entry of page.items) {
			if (PlanEvent.is(entry)) planIds.add(entry.data.planId);
			else if (ReconciliationEvent.is(entry)) recorded.add(divergenceKey(entry.data.planId, entry.data.targetHead));
		}
		cursor = page.next;
	} while (cursor !== undefined);
	return { planIds: [...planIds], recorded };
}

/**
 * Probe and, when the verdict is a divergence not already reported, append its one entry. A plan is in scope once its
 * promotion began; a settled `not-landed` abort is excluded because its handler's verdict is the better observation,
 * and a promotion merely in flight may get one read-only repair note (the `{ planId, targetHead }` key dedupes it).
 */
async function reconcilePlan(
	harness: Harness,
	backend: JobBackend,
	root: Conversation,
	planId: string,
	recorded: Set<string>,
	now: () => number,
	context: ReconcileContext,
): Promise<ReconciliationEventData | undefined> {
	const plan = await harness.snapshot(PlanDoc, planId, context);
	const target = plan?.plan.workspace?.target;
	if (target === undefined) return undefined;
	const job = await harness.snapshot(JobDoc, planId, context);
	if (job === undefined || !promotionBegan(job)) return undefined;

	const receipt = job.promotion;
	const divergence = job.divergence;
	const found = await probe(backend, planId, receipt?.branch ?? jobBranch(planId), target, receipt?.tip);
	// The abort handler's record, when present, is the observation of record for an aborted job; otherwise this pass's
	// own read-only probe classifies. A consistent target is never a divergence and writes nothing.
	const kind = divergence?.kind ?? found.kind;
	if (kind === "consistent") return undefined;
	const targetHead = firstHead(divergence?.targetHead, found.targetHead);
	const key = divergenceKey(planId, targetHead);
	if (recorded.has(key)) return undefined;

	const receiptTip = divergence?.receiptTip ?? found.receiptTip ?? receipt?.tip;
	const sourceTip = divergence?.sourceTip ?? found.sourceTip;
	const event: ReconciliationEventData = {
		planId,
		kind,
		targetHead,
		...(receiptTip === undefined ? {} : { receiptTip }),
		...(sourceTip === undefined ? {} : { sourceTip }),
		at: now(),
	};
	recorded.add(key);
	await root.commit((tx) => tx.appendEntry(ReconciliationEvent, root.id, { data: event }), context);
	return event;
}

/**
 * Whether a job has reached the one external effect: a receipt, a divergence, or the promote phase itself. A settled
 * `not-landed` abort is out of scope, because widening it would journal a repair note for a landing that never happened.
 */
function promotionBegan(job: Readonly<JobDocValue>): boolean {
	if (job.promotion !== undefined || job.divergence !== undefined) return true;
	if (job.outcome === "aborted") return false;
	return job.phase === "promote";
}

/** Run the backend's read-only probe; a thrown probe is `unknown`, never a guess and never a crash. */
async function probe(
	backend: JobBackend,
	planId: string,
	branch: string,
	target: string,
	receiptTip: string | undefined,
): Promise<JobVerifyResult> {
	try {
		return await backend.verify({
			planId,
			branch,
			target,
			...(receiptTip === undefined ? {} : { receiptTip }),
		});
	} catch {
		return { kind: "unknown" };
	}
}

/** The first readable head, or the sentinel when every candidate is absent or an honest empty string. */
function firstHead(...heads: ReadonlyArray<string | undefined>): string {
	for (const head of heads) {
		if (head !== undefined && head.length > 0) return head;
	}
	return UNREADABLE_TARGET;
}

/** The dedupe key: one divergence per plan and observed target head. */
function divergenceKey(planId: string, targetHead: string): string {
	return `${planId}\u0000${targetHead}`;
}
