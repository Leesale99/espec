/**
 * The `needs-human` park: the sleep a human resumes, its round-scoped signal keys, the commit that parks, and the
 * two rules that route a wake back into the loop.
 *
 * Why: a park is the one state a job can hold indefinitely, and its exits are typed signals, so both the sleep and
 * the keys it listens on are one concern the supervisor can share with nothing else. Round-scoped keys are the
 * subtle part: a signal memo that already woke a sleep is consumed and cannot be slept on again, so every re-park
 * listens one round further out, and the controller derives both exits' keys from the same receipts: a retry on
 * `retryKey()` and a human intervention on `humanKey()`. The round is derived from those receipts inside the
 * parking commit, never passed in, so repeated failures advance it monotonically (the old literal `0` re-parked on
 * a dead key after the first wake).
 *
 * Gate entries are the other key scheme: a gate first entered sleeps on the plan key, and every later entry (a human
 * re-opened their own gate) sleeps on an entry-scoped key derived by `gateEntryKey()`. The controller's `approve`
 * and `promote` verbs derive the same key from the same committed receipt, so the two sides cannot disagree.
 *
 * Depends on: pi-durable's task DSL, the state barrel's vocabulary, and the supervisor's input/checkpoint/result
 * types. Consumers: the JobTask's park sites, its `needs-human` phase, the phase spawn handlers (feedback), and the
 * controller verbs (parked round and gate-entry keys, through the workflow barrel).
 */
import type { NextTaskState, TaskId, TaskRuntime } from "@earendil-works/pi-durable";
import {
  HumanIntervention,
  JobDoc,
  RetryRequest,
  SpecApproval,
  attemptSignalKey,
  planSignalKey,
  type JobDocValue,
  type RetryScope,
} from "../state/index.ts";
import type { JobCheckpoint, JobInput, JobPhaseName, JobResult } from "./job.ts";

/** The runtime the supervisor is handed, named here so the park helpers can take it. */
type JobRuntime = TaskRuntime<JobInput, JobCheckpoint, JobResult, object>;

/** The invocation context, derived from the not-re-exported `Context` type pi-durable passes through. */
type JobContext = Parameters<JobRuntime["commit"]>[1];

/**
 * The key the `round`-th needs-human park listens on for a human intervention. The first park uses the plan key;
 * later parks must use attempt-scoped keys because a signal memo that already woke a sleep is consumed and cannot be
 * slept on again (pi-durable's `checkSleep` refuses it). The controller's `intervene` verb derives the same key from
 * the JobDoc receipts, so both sides share one rule.
 */
export function humanKey(planId: string, round: number): string {
  return round === 0 ? planSignalKey(planId) : attemptSignalKey(planId, round);
}

/**
 * The attempt-scoped key a retry delivered while the job is parked at `round` listens on. It is one round ahead of
 * the human key so a retry wake and a later human intervention never share a memo; the controller derives the same
 * key from the receipt's `round`.
 */
export function retryKey(planId: string, round: number): string {
  return attemptSignalKey(planId, round + 1);
}

/**
 * The key a gate's `entry`-th sleep listens on. The first entry keeps the plan key, so every pre-existing parked
 * gate (and every first visit) is untouched; a re-entered gate (a spec gate a human re-opened) uses an
 * entry-scoped key so its previous signal memo cannot wake it a second time.
 */
export function gateEntryKey(planId: string, entry: number): string {
  return entry <= 1 ? planSignalKey(planId) : attemptSignalKey(planId, entry);
}

/**
 * The next entry of a gate, from the receipt its last decision wrote: absent means the first entry. The skip keeps
 * every pre-existing gate on the plan key and gives only a re-entered gate an entry-scoped key.
 */
export function nextEntry(receipt: { entry?: number } | undefined): number {
  return (receipt?.entry ?? 0) + 1;
}

/** The running checkpoint of a phase a retry or a human instruction routes back to. */
export function routedCheckpoint(phase: RetryScope | "promote"): JobCheckpoint {
  switch (phase) {
    case "red":
      return { phase: "red" };
    case "green":
      return { phase: "green" };
    case "prove":
      return { phase: "prove" };
    case "promote":
      return { phase: "promote" };
  }
}

/**
 * Normalize a stored checkpoint for the current task version. The phase variants are unchanged; a parked
 * `needs-human` checkpoint gains the `from` routing field (absent in version 1) and a validated round, so an old
 * park resumes and routes instead of dead-keying.
 */
export function normalizeNeedsHumanCheckpoint(checkpoint: unknown): JobCheckpoint {
  const stored = (checkpoint ?? {}) as { phase?: unknown; round?: unknown; from?: unknown };
  if (stored.phase !== "needs-human") return checkpoint as JobCheckpoint;
  const round =
    typeof stored.round === "number" && Number.isInteger(stored.round) && stored.round >= 0 ? stored.round : 0;
  return {
    phase: "needs-human",
    round,
    ...(typeof stored.from === "string" ? { from: stored.from as JobPhaseName } : {}),
  };
}

/**
 * The current park round, from the last receipts: whichever exit (human or retry) woke the park wrote the newest
 * round. Absent receipts mean the first park. Both `parkForHuman` and the controller's park-exit verbs derive the
 * same round from the same committed value.
 */
export function parkedRound(job: Pick<JobDocValue, "gates">): number {
  return Math.max(job.gates.human?.round ?? 0, job.gates.retry?.round ?? 0);
}

/**
 * The instruction a re-run carries, if a human (rather than a retry) routed it. The newest decision wins: a human
 * instruction routes its `from` phase with feedback, while a later retry of the same phase carries none.
 */
export function routedFeedback(job: Pick<JobDocValue, "gates">, phase: RetryScope): string | undefined {
  const human = job.gates.human;
  if (human === undefined || human.from !== phase) return undefined;
  if ((human.round ?? 0) <= (job.gates.retry?.round ?? 0)) return undefined;
  return human.instruction;
}

/** The sleeping state of a needs-human park, for a given round and the phase the park came from. */
export function needsHumanSleep(
  planId: string,
  round: number,
  from: JobPhaseName,
): NextTaskState<JobCheckpoint, JobResult> {
  return {
    status: "sleeping",
    checkpoint: { phase: "needs-human", round, from },
    signals: [
      HumanIntervention.key(humanKey(planId, round)),
      RetryRequest.key(retryKey(planId, round)),
    ],
  };
}

/**
 * Park the job in `needs-human` in one commit, deriving the round from the last receipts. The cause of a park is
 * evidence the supervisor joined (a gate decision, a child's journaled outcome); only a park that also receipts the
 * decision passes `receipt`, which runs in the same commit so the receipt and the park are one durable fact. `from`
 * is the phase (or gate) the wake routes back to and is stored with the sleep, so the wake reads the park's own
 * record rather than guessing.
 */
export async function parkForHuman(
  runtime: JobRuntime,
  planId: string,
  from: JobPhaseName,
  context: JobContext,
  receipt?: (job: JobDocValue) => void,
): Promise<void> {
  await runtime.commit(async (tx) => {
    const job = await tx.doc(JobDoc, planId, { planId });
    const round = parkedRound(job);
    job.phase = "needs-human";
    receipt?.(job);
    return needsHumanSleep(planId, round, from);
  }, context);
}

/** The parked supervisor's shape: the router needs its id, input, and the committed park checkpoint. */
type ParkedJobTask = {
  readonly id: TaskId;
  readonly input: JobInput;
  readonly state: { readonly checkpoint: Extract<JobCheckpoint, { phase: "needs-human" }> };
};

/**
 * Route one wake of the `needs-human` park in one commit. A retry re-runs its scope; a human instruction re-runs
 * the phase the park came from with the instruction as feedback, re-opens the spec gate at its next entry for a
 * spec-gate park, or lets the promote handler re-check its prerequisites (parking again if they are still missing).
 * A park stored before routing existed has no `from`; re-opening the spec gate is the one decision a human can
 * always make about their own gate, and the instruction is journaled either way.
 */
export async function routeParkedJob(
  task: ParkedJobTask,
  runtime: JobRuntime,
  context: JobContext,
): Promise<void> {
  const planId = task.input.planId;
  const { round } = task.state.checkpoint;
  const human = await runtime.readSignal(HumanIntervention, humanKey(planId, round), context);
  const retry = await runtime.readSignal(RetryRequest, retryKey(planId, round), context);
  const at = runtime.now();

  if (retry?.kind === "value" && human?.kind !== "value") {
    const scope = retry.value.scope;
    await runtime.commit(async (tx) => {
      const job = await tx.doc(JobDoc, planId, { planId });
      job.phase = scope;
      job.gates.retry = { key: retryKey(planId, round), scope, at, round: round + 1 };
      return { status: "running", checkpoint: routedCheckpoint(scope) };
    }, context);
    return;
  }

  if (human?.kind === "value") {
    const from = task.state.checkpoint.from ?? "spec-gate";
    const receipt = {
      key: humanKey(planId, round),
      instruction: human.value.instruction,
      at,
      round: round + 1,
      from,
    };
    if (from === "spec-gate") {
      await runtime.commit(async (tx) => {
        const job = await tx.doc(JobDoc, planId, { planId });
        job.phase = "spec-gate";
        job.gates.human = receipt;
        const entry = nextEntry(job.gates.specApproval);
        return {
          status: "sleeping",
          checkpoint: { phase: "spec-gate" },
          signals: [SpecApproval.key(gateEntryKey(planId, entry))],
        };
      }, context);
      return;
    }
    await runtime.commit(async (tx) => {
      const job = await tx.doc(JobDoc, planId, { planId });
      job.phase = from;
      job.gates.human = receipt;
      const phase = from === "promote" ? "promote" : (from as RetryScope);
      return { status: "running", checkpoint: routedCheckpoint(phase) };
    }, context);
    return;
  }

  // The park's keys are the only way to wake it; a wake without a value is a corrupt checkpoint, and re-sleeping
  // on the same round's consumed key is what the engine refuses. Name the invariant instead of looping.
  throw new Error(
    `espec.job ${task.id}: woke at phase needs-human (round ${round}) without a decision value — session state is inconsistent`,
  );
}
