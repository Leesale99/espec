/**
 * The `espec.job` task definition: the phase map that dispatches each checkpoint
 * step to its handler, plus the one abort path. Step logic lives in `steps/`.
 */
import { defineTask } from "@earendil-works/pi-durable";

import { JobDoc } from "../../runtime/store/index.ts";
import { draftJob, type JobInput, type JobState } from "./state.ts";
import { captureGreen, decideGreen, startGreen } from "./steps/green.ts";
import { park } from "./steps/park.ts";
import { promoteProved } from "./steps/promote.ts";
import { proveJob } from "./steps/prove.ts";
import { retryOrPark } from "./steps/retry.ts";
import { captureRed, decideRed, startRed } from "./steps/red.ts";
import { gate } from "./steps/spec-gate.ts";

const JOB_TASK_NAME = "espec.job";

/** The job lifecycle. Only this task writes the `Job` document. */
export const JobTask = defineTask<JobInput, JobState, null>({
  name: JOB_TASK_NAME,
  version: 1,
  initial: () => ({ phase: "red", work: { step: "start" } }),
  phases: {
    red: async (task, runtime, context) => {
      const work = task.state.checkpoint.work;
      switch (work.step) {
        case "start":
          return startRed(task, runtime, context);
        case "decide":
          return decideRed(task, runtime, context, work);
        case "capture":
          return captureRed(task, runtime, context, work);
        default:
          throw new Error(`espec.job red step ${work.step} is not runnable`);
      }
    },
    awaiting_spec: async (task, runtime, context) => {
      const work = task.state.checkpoint.work;
      return gate(task, runtime, context, work);
    },
    green: async (task, runtime, context) => {
      const work = task.state.checkpoint.work;
      switch (work.step) {
        case "start":
          return startGreen(task, runtime, context, work);
        case "decide":
          return decideGreen(task, runtime, context, work);
        case "capture":
          return captureGreen(task, runtime, context, work);
        default:
          throw new Error(`espec.job green step ${work.step} is not runnable`);
      }
    },
    proving: async (task, runtime, context) => {
      const work = task.state.checkpoint.work;
      if (work.step !== "prove") {
        throw new Error(`espec.job proving step ${work.step} is not runnable`);
      }
      return proveJob(task, runtime, context, work);
    },
    proved: async (task, runtime, context) => {
      const work = task.state.checkpoint.work;
      if (work.step === "promote" && work.proofId !== undefined) {
        return promoteProved(task, runtime, context, work, work.proofId);
      }
      // A checkpoint from before Phase 4 (`parked`/`prove`) parks forever, as it always did.
      return park(task, runtime, context, task.state.checkpoint);
    },
    needs_human: async (task, runtime, context) =>
      retryOrPark(task, runtime, context, task.state.checkpoint.work),
    parked: async (task, runtime, context) => park(task, runtime, context, task.state.checkpoint),
  },
  // The only abort path. pi-durable aborts the tasks this one owns before the
  // abort invocation runs, so a live stage child never outlives the job. The
  // phase write is durable evidence only for the window before this commit's
  // terminal transition retires the task-scoped `Job` document, so a legacy or
  // absent checkpoint skips it and still ends the task `aborted`.
  abort: async (task, runtime, context) => {
    const existing = await runtime.snapshot(JobDoc, task.id, context);
    await runtime.commit(async (tx) => {
      if (existing !== undefined) {
        const job = await draftJob(tx, task.id);
        job.phase = "aborted";
      }
      return { status: "terminal", outcome: { status: "aborted" } };
    }, context);
  },
});
