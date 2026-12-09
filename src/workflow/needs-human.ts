/**
 * Where a job waits for a human — the one gate sleep, the needs-human park, the derived keys, the Z2 deadline, and the
 * wake router that resumes a parked job.
 *
 * What: `gateSleep` (the only way a job gate parks on typed signals), `gateAnswer` (read a woken gate's answer, or park
 * it because nothing answerable came), `parkForHuman` (the only way a job enters `needs-human`), the pure key functions
 * `gateEntryKey`/`nextEntry`/`humanKey`/`retryKey` that the Phase-7 verbs call too, the first-write-wins deadline memo,
 * and `routeParkedJob`, which turns one wake into a re-opened gate, a re-run phase, or one park further out.
 * Why: a gate is an address both sides derive from committed receipts, so the sleeping task and the answering verb
 * cannot disagree about it (D3/D5); and a wake is routed only by what the committed park receipt and the delivered
 * signal say, never by prose a model could soften. Two rules keep the addresses safe: a re-opened gate sleeps one entry
 * outward, and a re-park sleeps one round outward, because the engine refuses to sleep on a key a wake already consumed
 * or a deadline expired. The deadline is memoized first-write-wins per wait so a rerun (wake, registry publication,
 * crash) can never slide it (Z2).
 * Depends on: the state vocabulary (`JobDoc`, the five signals, `planSignalKey`/`attemptSignalKey`) and pi-durable's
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
import type { PhaseHandler, SignalToken, TaskId, TaskRuntime } from "@earendil-works/pi-durable";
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
 * outward; a re-park therefore always moves, because a consumed or expired key cannot be slept on again.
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

/** The address of a gate's next entry: both halves derived together, so a sleep and its receipt cannot disagree. */
export function gateEntry(planId: string, receipt?: GateReceipt): GateEntry {
	return receipt === undefined
		? { key: planSignalKey(planId), entry: 1 }
		: { key: attemptSignalKey(planId, nextEntry(receipt)), entry: nextEntry(receipt) };
}

/** The memo name of one wait's deadline; gates and parks are scoped apart because they can share a key string. */
export function deadlineName(scope: "gate" | "park", key: string): string {
	return scope === "park" ? `gate.until.park.${key}` : `gate.until.${key}`;
}

/**
 * The committed deadline of one wait, memoized first-write-wins: `now() + gateTimeoutMs` the first time, and the same
 * instant on every rerun at that address. Undefined when the host set no `gateTimeoutMs`, so the sleep is signals-only.
 *
 * Generic over the task's runtime because it only reads the clock and one memo: a suite can exercise the memo on a
 * throwaway task without inventing a job.
 */
export async function waitUntil<I, S extends { phase: string }, R, H extends object>(
	runtime: TaskRuntime<I, S, R, H>,
	context: Parameters<PhaseHandler<I, S, S, R, H>>[2],
	gateTimeoutMs: number | undefined,
	name: string,
): Promise<number | undefined> {
	if (gateTimeoutMs === undefined) return undefined;
	return runtime.memo<number>(name, runtime.now() + gateTimeoutMs, context);
}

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
	/** The host's gate policy snapshotted into the job's input (Z2). */
	gateTimeoutMs?: number;
};

/**
 * Park a gate on its typed signal: the one sanctioned gate sleep.
 *
 * The key comes from the committed receipt, and the deadline — when the host set one — from the first-write-wins memo,
 * so the sleeping state and the verb that will answer it derive the same address from the same committed receipt.
 */
export async function gateSleep(input: GateSleepInput): Promise<void> {
	const key = gateEntryKey(input.planId, input.receipt);
	const until = await waitUntil(input.runtime, input.context, input.gateTimeoutMs, deadlineName("gate", key));
	await input.runtime.commit(async (tx) => {
		const job = await tx.doc(JobDoc, input.planId, { planId: input.planId });
		job.phase = input.checkpoint.phase;
		return {
			status: "sleeping",
			checkpoint: input.checkpoint,
			signals: [input.token.key(key)],
			...(until === undefined ? {} : { until }),
		};
	}, input.context);
}

/** A woken gate's answer: the address it came in on and the payload it carried. */
export type GateAnswer<T> = GateEntry & { value: T };

/** What reading a woken gate needs: the same address the sleep used, and the phase a park would resume. */
export type GateAnswerInput<T> = {
	runtime: JobRuntime;
	context: JobContext;
	task: JobTaskRecord;
	planId: string;
	token: SignalToken<T>;
	receipt?: GateReceipt;
	/** The gate's phase: a park from here resumes the gate, not some other checkpoint. */
	from: JobPhase;
	gateTimeoutMs?: number;
};

/**
 * Read a woken gate's answer, or park reason `expired` when the wait ended without one.
 *
 * The three expiry shapes R-2.6 names are one branch: the wake reason is `expired`, `readSignal` saw nothing, or the
 * key itself is expired (the engine marks a key expired when the deadline came first).
 */
export async function gateAnswer<T>(input: GateAnswerInput<T>): Promise<GateAnswer<T> | undefined> {
	const entry = gateEntry(input.planId, input.receipt);
	const state = await input.runtime.readSignal(input.token, entry.key, input.context);
	if (input.task.state.wake?.reason === "expired" || state === undefined || state.kind === "expired") {
		await parkForHuman({
			runtime: input.runtime,
			context: input.context,
			planId: input.planId,
			from: input.from,
			reason: "expired",
			gateTimeoutMs: input.gateTimeoutMs,
		});
		return undefined;
	}
	return { key: entry.key, entry: entry.entry, value: state.value };
}

/** What entering `needs-human` needs: where to resume, why the job parked, and what the parking commit also records. */
export type ParkInput = {
	runtime: JobRuntime;
	context: JobContext;
	planId: string;
	/** The phase a human wake resumes. */
	from: JobPhase;
	reason: ParkReason;
	gateTimeoutMs?: number;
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
 * each other's address.
 */
export async function parkForHuman(input: ParkInput): Promise<void> {
	const committed = await readJob(input.runtime, input.context, input.planId);
	const memoRound = nextRound(committed?.park ?? null);
	const until = await waitUntil(
		input.runtime,
		input.context,
		input.gateTimeoutMs,
		deadlineName("park", humanKey(input.planId, memoRound)),
	);
	await input.runtime.commit(async (tx) => {
		const job = await tx.doc(JobDoc, input.planId, { planId: input.planId });
		const round = nextRound(job.park);
		// One writer (this task) means the pre-read and the committed round agree; if they ever did not, the memoized
		// deadline would name another park, so fail closed instead of sleeping under a deadline that is not ours.
		if (round !== memoRound) {
			throw new Error(`job ${input.planId} park round moved between reads: ${memoRound} then ${round}`);
		}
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
			...(until === undefined ? {} : { until }),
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

/** What routing a parked job needs: the woken task (its wake names the key), its runtime, and the gate policy. */
export type ParkedJobInput = {
	runtime: JobRuntime;
	context: JobContext;
	task: JobTaskRecord;
	gateTimeoutMs?: number;
};

/**
 * The wake router (R-2.6): resume a parked job from the signal that woke it, or park it one round further out.
 *
 * A retry wake re-runs the scope's phase, a human wake resumes the phase the park receipt names, and a wake with
 * nothing readable behind it (the park's own deadline expired) re-parks one round outward with reason `expired`.
 */
export async function routeParkedJob(input: ParkedJobInput): Promise<void> {
	const planId = input.task.input.planId;
	const job = await readJob(input.runtime, input.context, planId);
	const park = job?.park ?? null;
	const round = park?.round ?? 0;
	const from = park?.from ?? "needs-human";
	if (input.task.state.wake?.reason === "signal") {
		const retry = await input.runtime.readSignal(RetryRequest, retryKey(planId, round), input.context);
		if (retry !== undefined && retry.kind === "value") {
			await resumeAt(input, routedCheckpoint(retry.value.scope, planId));
			return;
		}
		const human = await input.runtime.readSignal(HumanIntervention, humanKey(planId, round), input.context);
		if (human !== undefined && human.kind === "value") {
			await resumeAt(input, routedCheckpoint(from, planId));
			return;
		}
	}
	await parkForHuman({
		runtime: input.runtime,
		context: input.context,
		planId,
		from: routedCheckpoint(from, planId),
		reason: "expired",
		gateTimeoutMs: input.gateTimeoutMs,
	});
}

/** Leave the park: one commit hands the job back to `phase` at a fresh checkpoint.
 *
 * The park receipt deliberately stays: the round is the park's entry counter, and a consumed or expired key can never be
 * slept on again, so the *next* park must derive its round from the last one or it would re-sleep on a spent key. The
 * job's phase — not the presence of a receipt — is what says whether it is parked right now, which is also what the UI
 * boundary reads.
 */
async function resumeAt(input: ParkedJobInput, phase: JobPhase): Promise<void> {
	const planId = input.task.input.planId;
	await input.runtime.commit(async (tx) => {
		const job = await tx.doc(JobDoc, planId, { planId });
		job.phase = phase;
		return { status: "running", checkpoint: checkpointAt(phase) };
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
export function checkpointAt(phase: JobPhase, child?: TaskId): JobCheckpoint {
	return (child === undefined ? { phase } : { phase, child }) as JobCheckpoint;
}
