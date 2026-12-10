/**
 * Where a job waits for a human — the one gate sleep, the needs-human park, the derived keys, and the wake router that
 * resumes a parked job.
 *
 * What: `gateSleep` (the only way a job gate parks on typed signals), `gateAnswer` (read a woken gate's answer),
 * `parkForHuman` (the only way a job enters `needs-human`), the pure key functions
 * `gateEntryKey`/`nextEntry`/`humanKey`/`retryKey` that the Phase-7 verbs call too, and `routeParkedJob`, which turns
 * one wake into a re-opened gate, a re-run phase (carrying a human instruction as `feedback`), or one park further out.
 * Why: a gate is an address both sides derive from committed receipts, so the sleeping task and the answering verb
 * cannot disagree about it (D3/D5); and a wake is routed only by what the committed park receipt and the delivered
 * signal say, never by prose a model could soften. Two rules keep the addresses safe: a re-opened gate sleeps one entry
 * outward, and a re-park sleeps one round outward, because the engine refuses to sleep on a key a wake already consumed.
 * A park is signals-only by construction (Z2 deferred, D26): no `until` is ever committed, so the engine can wake it
 * only on a listed key, never on a deadline, and a consumed key therefore always names a real answer.
 * Depends on: the state vocabulary (`JobDoc`, the two park signals, `planSignalKey`/`attemptSignalKey`) and pi-durable's
 * task runtime. Consumers: `job.ts` and `phase-runs.ts`, this zone's only callers; the controller verbs (Phase 7) import
 * `gateEntryKey`/`nextEntry` through the workflow barrel so sleep and verb share one derivation.
 *
 * The two structural helpers at the bottom — reading the committed job document and naming the checkpoint of a phase —
 * live here because the park is their first user: the round derives from the receipt the read returns, and the park
 * sleeps at a checkpoint only `checkpointAt` can build for every phase.
 */
import {
	JobDoc,
	HumanIntervention,
	RetryRequest,
	attemptSignalKey,
	planSignalKey,
	type GateReceipt,
	type JobDocValue,
	type JobPhase,
	type ParkReason,
} from "../state/index.ts";
import type { SignalToken, TaskId } from "@earendil-works/pi-durable";
import type { JobCheckpoint, JobContext, JobRuntime, JobTaskRecord } from "./job.ts";

/** The key string a gate's next entry sleeps on: the plan key on a first entry, one entry outward after a receipt. */
export function gateEntryKey(planId: string, receipt?: GateReceipt): string {
	return receipt === undefined ? planSignalKey(planId) : attemptSignalKey(planId, nextEntry(receipt));
}

/** The entry number that follows `receipt`: entry 1 is the plan key, so a first gate entry is entry 1 with no receipt. */
export function nextEntry(receipt: GateReceipt): number {
	return receipt.entry + 1;
}

/**
 * The key of the human-intervention half of a park.
 *
 * Round 0 is the plan key string (the same address `StartRequest` used), and every later round is one attempt key
 * outward; a re-park therefore always moves, because a consumed key cannot be slept on again.
 */
export function humanKey(planId: string, round: number): string {
	return round === 0 ? planSignalKey(planId) : attemptSignalKey(planId, round + 1);
}

/** The key of the retry half of a park: always one attempt key past the round, so it never reuses the human key. */
export function retryKey(planId: string, round: number): string {
	return attemptSignalKey(planId, round + 1);
}

/** One gate's address: the key string to sleep on or deliver under, and the entry number a receipt must record. */
export type GateEntry = { key: string; entry: number };

/** What a gate sleep needs: the job runtime, the address, the signal it waits on, and the phase it sleeps at. */
export type GateSleepInput = {
	runtime: JobRuntime;
	context: JobContext;
	planId: string;
	/** The checkpoint the job resumes at, always the gate's own phase. */
	checkpoint: JobCheckpoint;
	/** The token whose delivery opens this gate. */
	token: SignalToken<unknown>;
	/** The gate's committed receipt, absent on a first entry. */
	receipt?: GateReceipt;
};

/**
 * Park a gate on its typed signal: the one sanctioned gate sleep.
 *
 * The key comes from the committed receipt, so the sleeping state and the verb that will answer it derive the same
 * address from the same committed receipt. No `until` is committed (Z2 deferred, D26): a gate wakes only when a real
 * answer lands on its key, which is what makes the consumed key mean "answered" on both sides.
 */
export async function gateSleep(input: GateSleepInput): Promise<void> {
	const key = gateEntryKey(input.planId, input.receipt);
	await input.runtime.commit(async (tx) => {
		const job = await tx.doc(JobDoc, input.planId, { planId: input.planId });
		job.phase = input.checkpoint.phase;
		return {
			status: "sleeping",
			checkpoint: input.checkpoint,
			signals: [input.token.key(key)],
		};
	}, input.context);
}

/** A woken gate's answer: the address it came in on and the payload it carried. */
export type GateAnswer<T> = GateEntry & { value: T };

/** What reading a woken gate needs: the runtime, the same address the sleep used, and the signal token. */
export type GateAnswerInput<T> = {
	runtime: JobRuntime;
	context: JobContext;
	planId: string;
	token: SignalToken<T>;
	receipt?: GateReceipt;
};

/**
 * Read a woken gate's answer.
 *
 * There is no expiry branch (Z2 deferred, D26): a signal wake always names a key a real answer was delivered under, so
 * an absent or `{ kind: "expired" }` state is corruption this zone never produces. It is a proof obligation — the
 * guards assert no sleeping state in `src/` carries `until`, so nothing can mark a key expired — and the honest
 * response to a broken obligation is to fail closed with a named error, not to invent a park.
 */
export async function gateAnswer<T>(input: GateAnswerInput<T>): Promise<GateAnswer<T>> {
	const key = gateEntryKey(input.planId, input.receipt);
	const entry = input.receipt === undefined ? 1 : nextEntry(input.receipt);
	const state = await input.runtime.readSignal(input.token, key, input.context);
	if (state === undefined || state.kind === "expired") {
		throw new Error(
			`plan ${input.planId}: gate ${input.token.name} woke on ${key} without an answer; signals-only gates cannot expire`,
		);
	}
	return { key, entry, value: state.value };
}

/** What entering `needs-human` needs: where to resume, why the job parked, and what the parking commit also records. */
export type ParkInput = {
	runtime: JobRuntime;
	context: JobContext;
	planId: string;
	/** The phase a human wake resumes. */
	from: JobPhase;
	reason: ParkReason;
	/**
	 * In-commit bookkeeping the parking commit must also carry — a phase run's `endedAt`, the spec gate's own receipt —
	 * so the park and the record land in one commit instead of two (a crash between them would leave a record with no
	 * park, and the rerun would have to re-derive which it did).
	 */
	record?: (job: JobDocValue, at: number) => void;
};

/** The round one park further out: no committed receipt ⇒ 0, otherwise the committed round plus one. */
function nextRound(park: JobDocValue["park"]): number {
	return park === null ? 0 : park.round + 1;
}

/**
 * Park the job in `needs-human`: the one sanctioned park.
 *
 * The round is derived from the committed receipt *inside* the parking commit (never passed in), and the receipt is
 * written whole-field. The sleep holds both keys a human decision can arrive on — the intervention key and the retry
 * key — which are the same key string, delivered as distinct signal tokens, so a retry and an intervention never consume
 * each other's address. No `until` is committed (Z2 deferred, D26), so the engine can wake the park only on one of
 * those two keys.
 */
export async function parkForHuman(input: ParkInput): Promise<void> {
	await input.runtime.commit(async (tx) => {
		const job = await tx.doc(JobDoc, input.planId, { planId: input.planId });
		const round = nextRound(job.park);
		job.park = { round, from: input.from, reason: input.reason };
		job.phase = "needs-human";
		input.record?.(job, input.runtime.now());
		return {
			status: "sleeping",
			checkpoint: checkpointAt("needs-human"),
			signals: [
				HumanIntervention.key(humanKey(input.planId, round)),
				RetryRequest.key(retryKey(input.planId, round)),
			],
		};
	}, input.context);
}

/**
 * The phase a `RetryRequest` scope — or a park's `from` — routes to; the two vocabularies name the same checkpoints.
 *
 * Fails closed on an unknown phase: a park receipt this zone wrote always names one, so anything else is corruption,
 * and routing a job to a phase that does not exist would be worse than a fault a human reads.
 */
export function routedCheckpoint(scope: string, planId: string): JobPhase {
	switch (scope) {
		case "plan-gate":
		case "red":
		case "spec-gate":
		case "green":
		case "prove":
		case "promote-gate":
		case "promote":
		case "needs-human":
			return scope as JobPhase;
		default:
			throw new Error(`plan ${planId}: parked job routes to unknown phase ${JSON.stringify(scope)}`);
	}
}

/** What routing a parked job needs: the woken task (its wake names the key) and its runtime. */
export type ParkedJobInput = {
	runtime: JobRuntime;
	context: JobContext;
	task: JobTaskRecord;
};

/**
 * The wake router (R-2.6): resume a parked job from the signal that woke it.
 *
 * The router reads the wake's *signal*, not both keys. The engine consumes the first listed key a wake finds — the
 * park lists the human key first — so reading the retry key first would silently drop a human instruction whenever
 * both arrived before one wake (the B2 review finding). Routing by `task.state.wake.signal` makes the wake's own choice
 * the decision: `HumanIntervention` resumes the park's `from`, `RetryRequest` re-runs its scope, and anything else at
 * a park is corruption. With no `until` committed (Z2 deferred, D26) the engine cannot produce a time/expired wake
 * here, so a non-signal wake is likewise corruption and fails closed.
 *
 * Known honest limit: a crash between the park's wake and this routing commit can consume an intervention whose
 * instruction text is not journaled; the route is re-derivable only from `park.from` (the gate re-opens, the text is
 * lost). That window comes from the engine's consume-on-wake semantics, predates this removal, and is carried in D26 for
 * the post-MVP `expireJob`/prose-steering work rather than repaired here.
 */
export async function routeParkedJob(input: ParkedJobInput): Promise<void> {
	const planId = input.task.input.planId;
	const job = await readJob(input.runtime, input.context, planId);
	const park = job?.park ?? null;
	const round = park?.round ?? 0;
	const from = park?.from ?? "needs-human";
	const wake = input.task.state.wake;
	if (wake?.reason !== "signal") {
		throw new Error(
			`plan ${planId}: needs-human woke without a signal (${wake?.reason ?? "no wake"}); a signals-only park cannot expire`,
		);
	}
	if (wake.signal === HumanIntervention.name) {
		const human = await input.runtime.readSignal(HumanIntervention, humanKey(planId, round), input.context);
		if (human === undefined || human.kind !== "value") {
			throw new Error(
				`plan ${planId}: park wake named ${HumanIntervention.name} on ${humanKey(planId, round)} but no value is readable`,
			);
		}
		// The instruction travels on the resumed checkpoint for exactly one spawn: the routing commit cannot pass an
		// argument into the next handler invocation, and the spawn's own commit drops it again.
		await resumeAt(input, routedCheckpoint(from, planId), human.value.instruction);
		return;
	}
	if (wake.signal === RetryRequest.name) {
		const retry = await input.runtime.readSignal(RetryRequest, retryKey(planId, round), input.context);
		if (retry === undefined || retry.kind !== "value") {
			throw new Error(
				`plan ${planId}: park wake named ${RetryRequest.name} on ${retryKey(planId, round)} but no value is readable`,
			);
		}
		await resumeAt(input, routedCheckpoint(retry.value.scope, planId));
		return;
	}
	throw new Error(
		`plan ${planId}: park woke on signal ${wake.signal}, which is neither ${HumanIntervention.name} nor ${RetryRequest.name}`,
	);
}

/** Leave the park: one commit hands the job back to `phase` at a fresh checkpoint, with an intervention's instruction
 * when the wake carried one (the phase task folds it into its next prompt).
 *
 * The park receipt deliberately stays: the round is the park's entry counter, and a consumed key can never be slept on
 * again, so the *next* park must derive its round from the last one or it would re-sleep on a spent key. The job's
 * phase — not the presence of a receipt — is what says whether it is parked right now, which is also what the UI
 * boundary reads.
 */
async function resumeAt(input: ParkedJobInput, phase: JobPhase, feedback?: string): Promise<void> {
	const planId = input.task.input.planId;
	await input.runtime.commit(async (tx) => {
		const job = await tx.doc(JobDoc, planId, { planId });
		job.phase = phase;
		return { status: "running", checkpoint: checkpointAt(phase, undefined, feedback) };
	}, input.context);
}

/** The committed job document, or undefined when the plan was never admitted. */
export async function readJob(
	runtime: JobRuntime,
	context: JobContext,
	planId: string,
): Promise<JobDocValue | undefined> {
	return runtime.snapshot(JobDoc, planId, context);
}

/**
 * The checkpoint of a job at `phase`.
 *
 * The checkpoint type is a per-phase union so a phase handler narrows to the `child` only a spawn/join phase carries;
 * the members differ only in that literal, so one documented cast builds all of them.
 */
export function checkpointAt(phase: JobPhase, child?: TaskId, feedback?: string): JobCheckpoint {
	const checkpoint: { phase: JobPhase; child?: TaskId; feedback?: string } = { phase };
	if (child !== undefined) checkpoint.child = child;
	if (feedback !== undefined) checkpoint.feedback = feedback;
	return checkpoint as JobCheckpoint;
}
