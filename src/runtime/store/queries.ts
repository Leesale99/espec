/**
 * The store's read queries: snapshot a job, plan, or proof, and page through job
 * task records for the dashboard and job history. Every value passes through
 * `validate.ts` before it leaves the module, and a retired task-scoped `Job`
 * document is rebuilt from its task record rather than invented. `open.ts`
 * wires these into the store surface.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { Harness, Storage, TaskId } from "@earendil-works/pi-durable";

import type { Job, Plan, Proof } from "../../domain/models.ts";
import { JobDoc, JOB_TASK_KIND, PLAN_DOC_KIND, PlanDoc, ProofDoc } from "./docs.ts";
import type { JobEntry, JobHistoryInput, JobHistoryRow } from "./types.ts";
import { validateJob, validatePlan, validateProof } from "./validate.ts";

export async function readJob(harness: Harness, taskId: TaskId): Promise<Job | undefined> {
  const value = await harness.snapshot(JobDoc, taskId, BACKGROUND_CONTEXT);
  return value === undefined ? undefined : validateJob(value, `Job ${String(taskId)}`);
}

export async function readPlan(harness: Harness, planId: string): Promise<Plan | undefined> {
  const value = await harness.snapshot(PlanDoc, planId, BACKGROUND_CONTEXT);
  return value === undefined ? undefined : validatePlan(value, `Plan ${planId}`);
}

export async function readProof(harness: Harness, jobId: string): Promise<Proof | undefined> {
  const value = await harness.snapshot(ProofDoc, jobId, BACKGROUND_CONTEXT);
  return value === undefined ? undefined : validateProof(value, `Proof ${jobId}`);
}

export async function listJobEntries(harness: Harness, storage: Storage): Promise<JobEntry[]> {
  const rows: JobEntry[] = [];
  let cursor: Awaited<ReturnType<Storage["scanTasks"]>>["next"];

  do {
    const page = await storage.scanTasks({ kind: JOB_TASK_KIND, order: "ascending" }, 100, cursor, BACKGROUND_CONTEXT);

    for (const task of page.items) {
      const job = await readJob(harness, task.id);
      if (job === undefined) continue;

      const plan = job.planId.length === 0 ? undefined : await readPlan(harness, job.planId);
      const proof = await readProof(harness, job.jobId);
      const row = {
        job,
        ...(plan === undefined ? {} : { plan }),
        ...(proof === undefined ? {} : { proof }),
      };
      rows.push({ ...row, taskId: task.id as TaskId<null>, status: task.state.status });
    }

    cursor = page.next;
  } while (cursor !== undefined);

  return rows;
}

export async function listHistory(harness: Harness, storage: Storage): Promise<JobHistoryRow[]> {
  const rows: JobHistoryRow[] = [];
  let cursor: Awaited<ReturnType<Storage["scanTasks"]>>["next"];

  do {
    const page = await storage.scanTasks({ kind: JOB_TASK_KIND, order: "ascending" }, 100, cursor, BACKGROUND_CONTEXT);

    for (const task of page.items) {
      if (task.state.status !== "terminal") continue;

      const jobId = String(task.id);
      const input = historyInput(task.input);
      const proof = await readProof(harness, jobId);
      rows.push({
        jobId,
        status: task.state.outcome.status,
        ...(input.planId === undefined ? {} : { planId: input.planId }),
        ...(input.rev === undefined ? {} : { rev: input.rev }),
        ...(input.baselineOid === undefined ? {} : { baselineOid: input.baselineOid }),
        ...(task.startedAt === undefined ? {} : { startedAt: task.startedAt }),
        ...(task.endedAt === undefined ? {} : { endedAt: task.endedAt }),
        ...(proof === undefined ? {} : { proof }),
      });
    }

    cursor = page.next;
  } while (cursor !== undefined);

  return rows;
}

/** Read the job task input defensively: history never invents a field it cannot see. */
function historyInput(value: JsonValue): JobHistoryInput {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const record = value as Record<string, JsonValue>;
  const planId = record.planId;
  const rev = record.rev;
  const baselineOid = record.baselineOid;
  return {
    ...(typeof planId === "string" ? { planId } : {}),
    ...(typeof rev === "number" ? { rev } : {}),
    ...(typeof baselineOid === "string" ? { baselineOid } : {}),
  };
}

export async function listPlans(harness: Harness, storage: Storage): Promise<Plan[]> {
  const found: { readonly plan: Plan; readonly createdAt: number }[] = [];
  let cursor: Awaited<ReturnType<Storage["scanDocuments"]>>["next"];

  do {
    const page = await storage.scanDocuments(
      { scope: { kind: "session" }, at: "current", kind: PLAN_DOC_KIND },
      100,
      cursor,
      BACKGROUND_CONTEXT,
    );

    for (const record of page.items) {
      if (record.key === undefined) continue;
      const plan = await readPlan(harness, record.key);
      if (plan === undefined) continue;
      found.push({ plan, createdAt: Number(record.createdAt) });
    }

    cursor = page.next;
  } while (cursor !== undefined);

  found.sort(
    (left, right) =>
      left.plan.createdAt.localeCompare(right.plan.createdAt) ||
      left.createdAt - right.createdAt ||
      left.plan.planId.localeCompare(right.plan.planId),
  );
  return found.map((entry) => entry.plan);
}
