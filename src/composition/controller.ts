/**
 * The nine controller verbs — admission and every human decision, each one atomic commit except the recorded abort pair.
 *
 * What: `createController(options)` returns `commitPlan`, `amendPlan`, `start`, `approve`, `promote`, `retry`,
 * `intervene`, `abortJob`, and `cancelPlan`. Every verb validates its precondition *before* it writes, then commits
 * exactly one transaction: `commitPlan` materializes `PlanDoc`, creates the parked `espec.job` with `PlanEvent` and a
 * `GateDecision`, and returns once the job sleeps in `plan-gate`; `amendPlan` rewrites the content with its own event
 * and decision; the five signal verbs deliver `tx.signal` before the first table write and then journal
 * `GateDecision { planId, verb, key, payload, planDigest }` with the digest of the `PlanDoc` content read in that same
 * commit; the abort pair commits the intent decision, then calls `harness.abortTask`, waits for the terminal receipt
 * (returning its outcome), then runs the reconciliation pass.
 * Why: a human steers the workflow only through typed signals under keys both sides derive from committed receipts
 * (D3/D5), so the verbs are the whole client interface and each one is a single commit a client can retry. Validation
 * outside the commit is what makes "wrong gate" a zero-write refusal instead of a latched signal for a gate nobody
 * saw (Rule 7.3): the engine stores a signal delivered before a sleep, so an early `approve` would otherwise authorise a
 * gate that never opened. The plan digest binds the decision to the bytes it decided about (Z3/R-7.4), and the abort
 * pair is the one documented exception to one-commit-per-verb (design record §4, D3): its commit records intent, then
 * the engine's cascade is the outcome. Commands serialize through one promise queue so two clients cannot interleave a
 * verb's validation with another's commit; an abort jumps the queue, waiting only for the command already in flight.
 * Depends on: the state vocabulary (`PlanDoc`, `JobDoc`, the five signals, the two entry tokens, the plan seed
 * validator), the workflow barrel (the gate/park key derivations and the `JobInput` contract), pi-durable's Harness, and
 * the zone's own `command-queue`, `first-park`, `plan-digest`, `registry`, `errors`, and reconciliation modules.
 * Consumers: `composition/main.ts`
 * (the machine a host drives), the composition and spec-gate suites, and every future client adapter.
 */
import type {
	Conversation,
	Harness,
	SignalResult,
	SignalToken,
	TaskId,
	TaskOutcome,
	Tx,
} from "@earendil-works/pi-durable";
import {
	ABSENT_PLAN_SEED,
	GateDecision,
	GateDecisionValidator,
	HumanIntervention,
	JobDoc,
	PlanDoc,
	PlanEvent,
	PlanSeedValidator,
	PromoteRequest,
	RetryRequest,
	SpecApproval,
	StartRequest,
	isUncommittedPlan,
	planSignalKey,
	type GateDecisionData,
	type GateVerb,
	type JobDocValue,
	type JobPhase,
	type PlanContent,
	type JobBackend,
	type PlanDocValue,
	type ReconciliationEventData,
	type RetryScope,
	type SignalPayload,
} from "../state/index.ts";
import { gateEntryKey, humanKey, retryKey, type JobInput } from "../workflow/index.ts";
import {
	PlanAlreadyCommittedError,
	PlanValidationError,
	UnknownPlanError,
	WrongGateError,
} from "./errors.ts";
import { commandQueue } from "./command-queue.ts";
import { awaitFirstPark } from "./first-park.ts";
import { planDigest } from "./plan-digest.ts";
import type { ReconcileContext } from "./reconcile.ts";
import { reconcile } from "./reconcile.ts";
import type { EspecRegistry } from "./registry.ts";

/** What one verb call may take from its caller: the two payload fields of a spec-gate decision. */
export type ApproveInput = {
	approved: boolean;
	/** Why the human approved or rejected the RED evidence. */
	note?: string;
};

/**
 * What an abort settles to: the job task's terminal outcome exactly as the engine committed it.
 *
 * An abort call on an already-terminal job reports that job's existing outcome (`completed` for a proved job, for
 * example), never a fabricated `aborted`: the receipt is the truth the caller's next read would see anyway.
 */
export type AbortOutcome = TaskOutcome<unknown>;

/** The nine verbs: the whole client-facing surface of a machine. */
export type Controller = {
	/**
	 * Validate and admit one plan: `PlanDoc` + parked `espec.job` in one commit; resolves with the job's task id once
	 * the job is sleeping in `plan-gate`, so a following verb never races the first park.
	 */
	commitPlan(planId: string, plan: unknown): Promise<{ jobTaskId: TaskId }>;
	/** Re-validate and rewrite an admitted plan's content in one commit; the next freeze reads what this wrote. */
	amendPlan(planId: string, plan: unknown): Promise<void>;
	/** Deliver `StartRequest` to the parked plan gate. */
	start(planId: string): Promise<SignalResult>;
	/** Deliver `SpecApproval` to the spec gate, carrying the digest of the plan read in this commit. */
	approve(planId: string, decision: ApproveInput): Promise<SignalResult>;
	/** Deliver `PromoteRequest` to the promote gate. */
	promote(planId: string): Promise<SignalResult>;
	/** Deliver `RetryRequest` on the committed park round. */
	retry(planId: string, scope: RetryScope): Promise<SignalResult>;
	/** Deliver `HumanIntervention` on the committed park round. */
	intervene(planId: string, instruction: string): Promise<SignalResult>;
	/** Record the abort intent, cascade the job tree, and return the settled job's terminal outcome. */
	abortJob(planId: string): Promise<AbortOutcome>;
	/** The same abandonment for a backlog or parked plan; the `PlanDoc` stays readable and its outcome is returned. */
	cancelPlan(planId: string): Promise<AbortOutcome>;
};

/** What a controller needs: the open machine, its root conversation, the backend, the registry, and the session clock. */
export type ControllerOptions = {
	harness: Harness;
	/** The session's root conversation: the transaction the admission entries are appended to. */
	root: Conversation;
	/** The host backend, for the reconciliation pass the abort pair runs after it settles. */
	backend: JobBackend;
	/** The process registry, so admission installs the new plan's context extension. */
	registry: EspecRegistry;
	context: ReconcileContext;
	/** The one clock the engine also uses; every payload and receipt stamp reads it. */
	now: () => number;
	/** Who the verbs speak for in signal payloads (`by`); default `"host"`. */
	actor?: string;
	/** Called once per divergence the post-abort reconciliation pass records. */
	onReport?: (event: ReconciliationEventData) => void;
};

/** The plan a `PlanDoc` draft holds, as a plain JSON copy: the digest is over committed bytes, not a draft proxy. */
function contentOf(doc: PlanDocValue): PlanContent {
	return JSON.parse(JSON.stringify(doc.plan)) as PlanContent;
}

/**
 * The plan content admission writes: validated, then normalized so documents, digests and the job input are canonical.
 *
 * Validation never inserts values, so the two MVP defaults are applied here and nowhere else: a declared workspace
 * without a backend is the `host` backend (the only tier implemented), and an evidence check without a join mode is
 * `allSettled` (the mode PROVE implements by default). A backend the MVP does not implement is refused as a validation
 * failure naming `/workspace/backend`, so no job is ever admitted onto a tier that would fail under it.
 */
function admittedContent(planId: string, seed: unknown): PlanContent {
	const validated = PlanSeedValidator.validate(seed);
	if (!validated.ok) throw new PlanValidationError(planId, validated.errors);
	const plan = validated.value;
	const workspace =
		plan.workspace === undefined
			? undefined
			: { ...plan.workspace, backend: plan.workspace.backend ?? ("host" as const) };
	if (workspace !== undefined && workspace.backend !== "host") {
		throw new PlanValidationError(
			planId,
			[
				{
					path: "/workspace/backend",
					keyword: "oneOf",
					message: `the MVP admits only the host backend, not ${workspace.backend}`,
				},
			],
			`workspace backend ${workspace.backend} is not implemented yet; admit the plan on host`,
		);
	}
	const prove = plan.prove?.map((check) => ({ ...check, mode: check.mode ?? "allSettled" }));
	return {
		...plan,
		...(workspace === undefined ? {} : { workspace }),
		...(prove === undefined ? {} : { prove }),
	};
}

/** The frozen job input admission writes into the task: the plan's capture, evidence suite, and workspace (D23). */
function jobInput(planId: string, plan: PlanContent): JobInput {
	return {
		planId,
		...(plan.capture === undefined ? {} : { capture: plan.capture }),
		...(plan.prove === undefined ? {} : { prove: plan.prove }),
		...(plan.workspace === undefined ? {} : { workspace: plan.workspace }),
	};
}

/** Append one validated `GateDecision` on the root conversation, inside the verb's own commit. */
async function journal(tx: Tx, conversationId: Conversation["id"], decision: GateDecisionData): Promise<void> {
	const validated = GateDecisionValidator.validate(decision);
	if (!validated.ok) {
		const first = validated.errors[0];
		throw new Error(
			`${decision.verb} on ${decision.planId}: the gate decision is malformed at ${JSON.stringify(first?.path ?? "")}: ${first?.message ?? "unknown error"}`,
		);
	}
	await tx.appendEntry(GateDecision, conversationId, { data: decision });
}

/** Build the nine verbs over one open machine and its typed refusals. */
export function createController(options: ControllerOptions): Controller {
	const { harness, root, backend, registry, context, now } = options;
	const actor = options.actor ?? "host";
	const queue = commandQueue();

	/** The committed plan document, or `UnknownPlanError` — the one existence check every non-admission verb shares. */
	async function committedPlan(planId: string): Promise<PlanDocValue> {
		const doc = await harness.snapshot(PlanDoc, planId, context);
		if (doc === undefined || isUncommittedPlan(doc)) throw new UnknownPlanError(planId);
		return doc;
	}

	/** The committed job snapshot, refused unless it is parked in `phase` — the validation every gate verb runs first. */
	async function parkedJob(planId: string, phase: JobPhase): Promise<JobDocValue> {
		const job = await harness.snapshot(JobDoc, planId, context);
		// A freshly admitted job has no job document until its first run commits the plan-gate sleep: it is pending, not
		// in a phase a decision could answer, so the refusal names that instead of inventing `plan-gate`.
		if (job === undefined) throw new WrongGateError(planId, phase, "pending");
		if (job.phase !== phase) throw new WrongGateError(planId, phase, job.phase);
		return job;
	}

	/**
	 * One signal verb's commit: read the plan in the commit (digest source), deliver the signal, journal the decision.
	 *
	 * The `tx.signal` call precedes the first table write because the engine refuses a table read after one (a signal
	 * delivery reads the task); the plan is read with `tx.doc` because a `snapshot` inside a commit would queue on the
	 * line the commit holds. The digest is therefore over the content this commit saw — an amendment that landed before
	 * it is included, one that lands after it cannot be.
	 */
	async function signalGate<T extends SignalPayload>(input: {
		planId: string;
		verb: GateVerb;
		key: string;
		token: SignalToken<T>;
		payload: T;
	}): Promise<SignalResult> {
		const result = await root.commit(async (tx) => {
			const doc = await tx.doc(PlanDoc, input.planId, ABSENT_PLAN_SEED);
			if (isUncommittedPlan(doc)) throw new UnknownPlanError(input.planId);
			const digest = planDigest(contentOf(doc));
			const delivered = await tx.signal(doc.jobTaskId, input.token, input.key, input.payload);
			await journal(tx, root.id, {
				planId: input.planId,
				verb: input.verb,
				key: input.key,
				payload: input.payload,
				planDigest: digest,
			});
			return delivered;
		}, context);
		harness.resume();
		return result;
	}

	async function commitPlan(planId: string, seed: unknown): Promise<{ jobTaskId: TaskId }> {
		return queue.enqueue(async () => {
			// Validation and the duplicate check both run before the commit: a refused admission leaves zero writes.
			const plan = admittedContent(planId, seed);
			const existing = await harness.snapshot(PlanDoc, planId, context);
			if (existing !== undefined && !isUncommittedPlan(existing)) throw new PlanAlreadyCommittedError(planId);
			const at = now();
			const jobTaskId = await root.commit(async (tx) => {
				// The one sanctioned background anchor (rule 11): the job tree outlives the root turn that admitted it.
				const created = await tx.createTask(registry.tasks.JobTask, jobInput(planId, plan), {
					ownership: { kind: "conversation" },
					background: true,
				});
				const doc = await tx.doc(PlanDoc, planId, plan);
				doc.plan = plan;
				// The digest is written with the content it hashes, so a freeze that reads this member names these bytes.
				doc.planDigest = planDigest(plan);
				doc.jobTaskId = created;
				doc.createdAt = at;
				doc.amendedAt = at;
				await tx.appendEntry(PlanEvent, root.id, { data: { planId, event: "committed", at } });
				await journal(tx, root.id, {
					planId,
					verb: "commitPlan",
					key: planSignalKey(planId),
					payload: null,
					planDigest: planDigest(plan),
				});
				return created;
			}, context);
			// The plan's sections are process state; scheduling then runs only the job's first handler, which commits the
			// plan-gate sleep this verb waits for. Returning after that park is what makes "when commitPlan returns, the job
			// is in plan-gate" literal instead of racing the scheduler.
			registry.admit(planId);
			harness.resume();
			await awaitFirstPark(harness, jobTaskId, "plan-gate", context);
			return { jobTaskId };
		});
	}

	async function amendPlan(planId: string, seed: unknown): Promise<void> {
		return queue.enqueue(async () => {
			const plan = admittedContent(planId, seed);
			await committedPlan(planId);
			const at = now();
			await root.commit(async (tx) => {
				const doc = await tx.doc(PlanDoc, planId, plan);
				doc.plan = plan;
				// Same commit, same bytes: an amendment restamps the digest beside the content the freeze will read.
				doc.planDigest = planDigest(plan);
				doc.amendedAt = at;
				await tx.appendEntry(PlanEvent, root.id, { data: { planId, event: "amended", at } });
				await journal(tx, root.id, {
					planId,
					verb: "amendPlan",
					key: planSignalKey(planId),
					payload: null,
					planDigest: planDigest(plan),
				});
			}, context);
		});
	}

	async function start(planId: string): Promise<SignalResult> {
		return queue.enqueue(async () => {
			await committedPlan(planId);
			await parkedJob(planId, "plan-gate");
			const at = now();
			const payload = { by: actor, at };
			const result = await root.commit(async (tx) => {
				const doc = await tx.doc(PlanDoc, planId, ABSENT_PLAN_SEED);
				if (isUncommittedPlan(doc)) throw new UnknownPlanError(planId);
				const digest = planDigest(contentOf(doc));
				const delivered = await tx.signal(doc.jobTaskId, StartRequest, planSignalKey(planId), payload);
				await journal(tx, root.id, {
					planId,
					verb: "start",
					key: planSignalKey(planId),
					payload,
					planDigest: digest,
				});
				return delivered;
			}, context);
			harness.resume();
			return result;
		});
	}

	async function approve(planId: string, decision: ApproveInput): Promise<SignalResult> {
		return queue.enqueue(async () => {
			await committedPlan(planId);
			const job = await parkedJob(planId, "spec-gate");
			const key = gateEntryKey(planId, job.gates.spec);
			const note = decision.note === undefined ? {} : { note: decision.note };
			const result = await root.commit(async (tx) => {
				const doc = await tx.doc(PlanDoc, planId, ABSENT_PLAN_SEED);
				if (isUncommittedPlan(doc)) throw new UnknownPlanError(planId);
				const payload = { approved: decision.approved, ...note, planDigest: planDigest(contentOf(doc)) };
				const delivered = await tx.signal(doc.jobTaskId, SpecApproval, key, payload);
				await journal(tx, root.id, { planId, verb: "approve", key, payload, planDigest: payload.planDigest });
				return delivered;
			}, context);
			harness.resume();
			return result;
		});
	}

	async function promote(planId: string): Promise<SignalResult> {
		return queue.enqueue(async () => {
			await committedPlan(planId);
			const job = await parkedJob(planId, "promote-gate");
			const key = gateEntryKey(planId, job.gates.promote);
			return signalGate({
				planId,
				verb: "promote",
				key,
				token: PromoteRequest,
				payload: { by: actor },
			});
		});
	}

	async function retry(planId: string, scope: RetryScope): Promise<SignalResult> {
		return queue.enqueue(async () => {
			await committedPlan(planId);
			const job = await parkedJob(planId, "needs-human");
			if (job.park === null) throw new WrongGateError(planId, "needs-human", `${job.phase} (no park receipt)`);
			return signalGate({
				planId,
				verb: "retry",
				key: retryKey(planId, job.park.round),
				token: RetryRequest,
				payload: { scope },
			});
		});
	}

	async function intervene(planId: string, instruction: string): Promise<SignalResult> {
		return queue.enqueue(async () => {
			await committedPlan(planId);
			const job = await parkedJob(planId, "needs-human");
			if (job.park === null) throw new WrongGateError(planId, "needs-human", `${job.phase} (no park receipt)`);
			return signalGate({
				planId,
				verb: "intervene",
				key: humanKey(planId, job.park.round),
				token: HumanIntervention,
				payload: { instruction },
			});
		});
	}

	/**
	 * The abort pair: intent commit, engine cascade, terminal receipt, reconciliation.
	 *
	 * The commit records what the abort decided and against which plan bytes; the cascade is the engine's
	 * `abortTask`, whose abort handlers settle the job tree (the supervisor's own commits `JobDoc.outcome`). The
	 * terminal receipt is awaited even when the task was already terminal, so a caller's next read observes the settle —
	 * and that receipt is returned: an abort of a proved job reports `completed`, not an abort that did not happen.
	 * Then reconciliation probes the target read-only and journals any divergence the crash window left.
	 */
	async function abortPlan(planId: string, verb: "abortJob" | "cancelPlan"): Promise<AbortOutcome> {
		return queue.jump(async () => {
			await committedPlan(planId);
			const jobTaskId = await root.commit(async (tx) => {
				const doc = await tx.doc(PlanDoc, planId, ABSENT_PLAN_SEED);
				if (isUncommittedPlan(doc)) throw new UnknownPlanError(planId);
				await journal(tx, root.id, {
					planId,
					verb,
					key: planSignalKey(planId),
					payload: null,
					planDigest: planDigest(contentOf(doc)),
				});
				return doc.jobTaskId;
			}, context);
			harness.resume();
			await harness.abortTask(jobTaskId, context);
			const settled = await harness.waitForTask(jobTaskId, context);
			await reconcile(harness, backend, {
				context,
				now,
				...(options.onReport === undefined ? {} : { onReport: options.onReport }),
			});
			return settled.state.outcome;
		});
	}

	return {
		commitPlan,
		amendPlan,
		start,
		approve,
		promote,
		retry,
		intervene,
		abortJob: (planId) => abortPlan(planId, "abortJob"),
		cancelPlan: (planId) => abortPlan(planId, "cancelPlan"),
	};
}
