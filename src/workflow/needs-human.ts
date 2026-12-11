/**
 * Where a job waits for a human — the one gate sleep, the needs-human park, the derived keys, and the wake router that
 * resumes a parked job; every park is signals-only, never a deadline.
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
 * The key of a park's intervention half: round 0 is the plan key, every later round one attempt key outward, so a
 * re-park always moves past a consumed key.
 */
export function humanKey(planId: string, round: number): string {
	return round === 0 ? planSignalKey(planId) : attemptSignalKey(planId, round + 1);
}

/** The key of the retry half of a park: one attempt key past the round. It matches the human key from round 1 on —
 * the wake router tells the halves apart by the signal a wake carries, not by the key. */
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
 * Park a gate on its typed signal: the one sanctioned gate sleep. The key comes from the committed receipt, and no
 * `until` is committed (D26), so a gate wakes only on a real answer.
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

/** Read a woken gate's answer; there is no expiry branch (D26), so an absent or expired state fails closed. */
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
	/** In-commit bookkeeping the parking commit also carries, so the park and the record land in one commit. */
	record?: (job: JobDocValue, at: number) => void;
};

/** The round one park further out: no committed receipt ⇒ 0, otherwise the committed round plus one. */
function nextRound(park: JobDocValue["park"]): number {
	return park === null ? 0 : park.round + 1;
}

/**
 * Park the job in `needs-human`: the one sanctioned park. The round derives from the committed receipt inside the
 * parking commit, and the sleep holds the intervention and retry keys (no `until`, D26).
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

/** The phase a `RetryRequest` scope or a park's `from` routes to; an unknown phase fails closed. */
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
 * The wake router (R-2.6): resume a parked job from the signal that woke it — `HumanIntervention` resumes `park.from`,
 * `RetryRequest` re-runs its scope, anything else fails closed. It reads the wake's signal, not both keys, because the
 * engine consumes the first listed key (the human one) and reading the retry key first would drop a human instruction.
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
		// The instruction travels on the checkpoint for exactly one spawn; the spawn's own commit drops it again.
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

/** Leave the park: one commit hands the job back to `phase`, keeping the park receipt so the next park moves one round
 * outward instead of re-sleeping on a spent key. */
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

/** The checkpoint of a job at `phase`; the members differ only in that literal, so one cast builds all of them. */
export function checkpointAt(phase: JobPhase, child?: TaskId, feedback?: string): JobCheckpoint {
	const checkpoint: { phase: JobPhase; child?: TaskId; feedback?: string } = { phase };
	if (child !== undefined) checkpoint.child = child;
	if (feedback !== undefined) checkpoint.feedback = feedback;
	return checkpoint as JobCheckpoint;
}
