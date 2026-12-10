/**
 * Reconciliation observer (Z4) — the read-only backstop that compares each plan's promote target with its promotion
 * receipts and surfaces divergence exactly once.
 *
 * What: `reconcile(harness, backend, options)` reads the root conversation's admission events for the session's
 * admitted plans, snapshots each `PlanDoc`, reads each job's committed promotion receipt and divergence record, asks the
 * job backend's read-only `verify` probe, and appends at most one `ReconciliationEvent` on the root conversation per
 * `{ planId, targetHead }`. It runs after the host opens and after each abort verb settles (Phase 7's open order), so
 * the crash window between a landed merge and its outcome commit is observed even when the promote abort handler never
 * ran. The verdict vocabulary is the backend probe's own: `consistent`, `landed-unreceipted`, `target-diverged`,
 * `unknown`.
 * Why: the one external effect must never be repaired by a guess. A read-only probe can say "the target contains the
 * landing" or "it moved somewhere else", and saying it once — as an entry plus an `onReport` call — is all reconciliation
 * is allowed to do. It never mutates `JobDoc` or `ProofDoc`, never runs a shell command, never fixes a checkout, and never
 * blocks the workflow: the job is already terminal or parked, and the observation is a repair note, not a second truth.
 * The abort handler journals its own divergence on the job at abort time; this pass is the backstop that reports the
 * same `{ planId, targetHead }` once, reading the root's existing entries and the job's record before writing.
 * Depends on: the state barrel (`PlanDoc`, `JobDoc`, `ReconciliationEvent`, the `JobBackend` port, `jobBranch`), and
 * pi-durable's committed root-entry scan and document snapshots. Consumers: `composition/index.ts` (the client surface)
 * and Phase 7's `openEspec`, which calls it after `harness.root()` and after each abort verb settles;
 * `tests/reconcile.test.ts` drives it standalone over a hand-made Harness and real git.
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
 * The target head an entry records when no probe could read one.
 *
 * `JobDivergence.targetHead` is honestly `""` for an `unknown` abort whose probes failed, but `ReconciliationEvent`
 * requires a non-empty string. The sentinel keeps the entry valid and the dedupe key stable: `""` and a missing head
 * both normalize here, so a repeated pass over one unreadable target still appends nothing.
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
 * One reconciliation pass: probe every plan whose promotion began, and record each new divergence once.
 *
 * Returns the entries this pass appended (empty on a repeat pass), so a caller can await the pass and a test can assert
 * idempotency without scanning. Consistent observations and already-recorded keys write nothing.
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
 * The root conversation's reconciliation index: the planIds its admission events name, and the divergences already
 * reported there. The event stream is the session's own index — the Harness exposes no cross-family document scan — and
 * each planId is still read back through `PlanDoc` before it is reconciled.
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
 * Probe and, when the verdict is a divergence not already reported, append its one entry.
 *
 * A plan is in scope once its promotion began: it carries a completed receipt, an abort's divergence record, or is
 * currently in the `promote` phase (the crash window this pass is the backstop for). A plan parked before PROMOTE has
 * touched nothing external, so it has nothing to reconcile, and neither has a job the abort handler settled `not-landed`:
 * its committed outcome is the better observation of an effect that never ran. The target comes from `PlanDoc.workspace`
 * — the admission declaration PROMOTE lands into — and the branch from the receipt, falling back to the deterministic
 * job branch.
 *
 * One degenerate probe is known and accepted: a job still in the `promote` phase whose landing has not happened yet has
 * the job branch and the target sitting on the same base commit, and `verify` reads that as `landed-unreceipted` (the
 * source tip is reachable from the target head). The pass may therefore append one repair note for a promotion that is
 * merely in flight; the `{ planId, targetHead }` dedupe key keeps it to one, and the note is read-only either way. A
 * settled abort is excluded for exactly this reason — its branch and target share the base too, and its handler's
 * `not-landed` verdict must not be rewritten as a repair note.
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
 * Whether a job has reached the one external effect: a receipt, a divergence, or the promote phase itself.
 *
 * A job that settled `aborted` with no divergence record did reach the landing but its handler verified `not-landed`:
 * the branch and the target still sit on the shared base, so the degenerate probe would misread the clean abort as
 * `landed-unreceipted` and journal a repair note for a landing that never happened. The handler's verdict is the better
 * observation, so a settled abort with no divergence is out of scope; a crash between the effect and the handler leaves
 * the job unsettled in `promote` and is still reconciled.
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
