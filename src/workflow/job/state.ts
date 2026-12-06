/**
 * The job checkpoint shapes and the small helpers every lifecycle step shares:
 * the immutable task input, the `JobState` union, and the readers that turn the
 * checkpoint document back into a `Job`.
 */
import type { Context } from "@earendil-works/chord/context";
import type { RunningTask, SignalKey, TaskId, TaskRuntime, Tx } from "@earendil-works/pi-durable";

import { ERROR_CODES, EspecError } from "../../domain/errors.ts";
import type { Job } from "../../domain/models.ts";
import { JobDoc } from "../../runtime/store/index.ts";
import { stageRetry, type StageRetryPayload } from "../signals.ts";

// Under Node's 2^31-1 ms timer ceiling; a parked phase wakes and re-parks.
export const PARK_MS = 1000 * 60 * 60 * 24 * 20;

export interface JobInput {
  readonly planId: string;
  readonly rev: number;
  readonly baselineOid: string;
}

export type JobTaskPhase = "red" | "awaiting_spec" | "green" | "proving" | "proved" | "needs_human";
export type JobStep = "start" | "decide" | "capture" | "gate" | "prove" | "promote" | "parked";

export interface JobWork {
  readonly step: JobStep;
  readonly attemptIndex?: number;
  readonly stageTaskId?: number;
  /** Persisted at the spec gate: the approval subject is never re-derived. */
  readonly specCommitOid?: string;
  /** Persisted with the passed PROVE: names the sleep's single-use signal key. */
  readonly proofId?: string;
}

export type JobState =
  | { phase: "red"; work: JobWork }
  | { phase: "awaiting_spec"; work: JobWork }
  | { phase: "green"; work: JobWork }
  | { phase: "proving"; work: JobWork }
  | { phase: "proved"; work: JobWork }
  | { phase: "needs_human"; work: JobWork }
  // Phase 1's fake-job fixture created `espec.job` task records with a `parked`
  // checkpoint and no definition; keep those records parkable rather than
  // faulting them when this definition is installed.
  | { phase: "parked"; work?: JobWork };

export type JobRuntime = TaskRuntime<JobInput, JobState, null, object>;

/**
 * The PROVE id a job's current attempt set deterministically yields, e.g.
 * `<jobId>-green-1` (MVP.md §3: derived from the checkpoint, never a clock).
 * Shared with the commands so `/promote` names the key the workflow sleeps on.
 */
export function proofIdFor(job: Job): string {
  return `${job.jobId}-green-${greenAttemptCount(job, job.attempts.length)}`;
}

/** GREEN attempts among the first `upTo` attempts: the ordinal of the latest one. */
export function greenAttemptCount(job: Job, upTo: number): number {
  return job.attempts.slice(0, upTo).filter((attempt) => attempt.stage === "green").length;
}

/**
 * The retry key a park sleeps on: the last attempt's task id. A retry appends a new
 * attempt, so its next park lists a different, unused key: the key is single-use and
 * a park can only be retried once. No attempt yet: no key, so time alone wakes it.
 */
export function retryKeys(job: Job): readonly SignalKey<StageRetryPayload>[] {
  const lastAttempt = job.attempts.at(-1);
  return lastAttempt === undefined ? [] : [stageRetry.key(lastAttempt.taskId)];
}

/** The checkpoint work a park keeps: its index and the approved spec commit, never a proof id. */
export function parkedWork(work: JobWork): JobWork {
  return {
    step: "parked",
    ...(work.attemptIndex === undefined ? {} : { attemptIndex: work.attemptIndex }),
    ...(work.specCommitOid === undefined ? {} : { specCommitOid: work.specCommitOid }),
  };
}

export type RunningJob = RunningTask<JobInput, JobState, null>;

export async function readJob(runtime: JobRuntime, taskId: TaskId<null>, context: Context): Promise<Job> {
  const job = await runtime.snapshot(JobDoc, taskId, context);
  if (job === undefined) {
    throw new EspecError(ERROR_CODES.notFound, `job checkpoint for task ${String(taskId)} is missing`);
  }
  return job as unknown as Job;
}

export async function draftJob(tx: Tx, taskId: TaskId): Promise<Job> {
  return (await tx.doc(JobDoc, taskId)) as unknown as Job;
}

export function requiredIndex(work: JobWork): number {
  if (work.attemptIndex === undefined) {
    throw new Error(`espec.job ${work.step} step has no attempt index`);
  }
  return work.attemptIndex;
}

export function oneLine(value: string): string {
  const flattened = value.replace(/\s+/g, " ").trim();
  return flattened.length <= 500 ? flattened : `${flattened.slice(0, 497)}...`;
}

export function assignJson(target: object, value: object): void {
  const record = target as Record<string, unknown>;
  for (const [key, entry] of Object.entries(value)) {
    record[key] = entry;
  }
}
