/**
 * Test-only fake-job factory. This is the only place a fake job is produced:
 * it builds a `Job` shape and, for integration tests, seeds a real pi-durable
 * job task (`kind: "espec.job"`) plus its task-scoped `Job` checkpoint and the
 * session-scoped `Plan` it references.
 *
 * No production code path writes `Job` in Phase 1; `workflow/job.ts` owns that
 * in Phase 2.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineTask, type TaskId } from "@earendil-works/pi-durable";

import type { Attempt, Job, Plan } from "../../src/domain/models.ts";
import type { Phase } from "../../src/domain/phase.ts";
import { JOB_TASK_KIND, JobDoc, PlanDoc, type Store } from "../../src/runtime/store/index.ts";

interface FakeJobInput {
  readonly planId: string;
  readonly rev: number;
  readonly baselineOid: string;
}

interface FakeJobState {
  readonly phase: "parked";
}

/**
 * A real task record with the production job kind. Tests never install this
 * definition in the app's registry, so the task stays `pending` (non-terminal)
 * across close/reopen — exactly the "a close is not a crash" property.
 */
const FakeJobTask = defineTask<FakeJobInput, FakeJobState, null>({
  name: JOB_TASK_KIND,
  version: 1,
  initial: () => ({ phase: "parked" }),
  phases: {
    parked: (_task, runtime, context) =>
      runtime.sleepUntil(runtime.now() + 24 * 60 * 60 * 1_000, { phase: "parked" }, context),
  },
  abort: (_task, runtime, context) =>
    runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

export interface FakeJobOptions {
  readonly jobId?: string;
  readonly planId?: string;
  readonly rev?: number;
  readonly goal?: string;
  readonly baselineOid?: string;
  readonly phase?: Phase;
  readonly attempts?: Attempt[];
  readonly note?: string;
  readonly reason?: string;
}

export interface SeededFakeJob {
  readonly job: Job;
  readonly plan: Plan;
  readonly taskId: TaskId<null>;
}

export function makeFakePlan(options: FakeJobOptions = {}): Plan {
  return {
    planId: options.planId ?? "plan-1",
    rev: options.rev ?? 1,
    goal: options.goal ?? "fake job for the M0 dashboard",
    body: "M0 test fixture",
    createdAt: "2024-01-01T00:00:00.000Z",
  };
}

export function makeFakeJob(options: FakeJobOptions = {}, plan: Plan = makeFakePlan(options)): Job {
  const jobId = options.jobId ?? "job-1";
  const attempts = options.attempts ?? [
    {
      taskId: `${jobId}-red-1`,
      stage: "red" as const,
      dir: `.espec/work/${jobId}/red-1`,
    },
  ];

  return {
    jobId,
    planId: plan.planId,
    rev: plan.rev,
    baselineOid: options.baselineOid ?? "0".repeat(40),
    phase: options.phase ?? "red",
    attempts,
    ...(options.note === undefined ? {} : { note: options.note }),
    ...(options.reason === undefined ? {} : { reason: options.reason }),
  };
}

/** Seed a plan, a non-terminal `espec.job` task, and its task-scoped `Job` checkpoint. */
export async function seedFakeJob(store: Store, options: FakeJobOptions = {}): Promise<SeededFakeJob> {
  const plan = makeFakePlan(options);
  const job = makeFakeJob(options, plan);
  const root = await store.harness.root(BACKGROUND_CONTEXT);

  const taskId = await root.commit(async (tx) => {
    const planDraft = await tx.doc(PlanDoc, plan.planId, plan.planId);
    assignJson(planDraft, plan);

    const created = await tx.createTask(
      FakeJobTask,
      { planId: job.planId, rev: job.rev, baselineOid: job.baselineOid },
      {
        ownership: { kind: "conversation" },
        conversationId: root.id,
        background: true,
      },
    );

    const jobDraft = await tx.doc(JobDoc, created);
    assignJson(jobDraft, job);
    return created;
  }, BACKGROUND_CONTEXT);

  return { job, plan, taskId };
}

function assignJson(target: object, value: object): void {
  const record = target as Record<string, unknown>;
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined) record[key] = entry;
  }
}
