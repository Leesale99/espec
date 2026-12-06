/**
 * The only storage opener in the tree (MVP.md §11): the writer app opens the
 * project store read-write, and read-only verbs open the same SQLite file as a
 * viewer beside the live writer.
 *
 * The `Job` checkpoint is a task-scoped document on the job task (`MVP.md` §3),
 * and the job task kind is `espec.job` (`MVP.md` §2). Callers enumerate job rows
 * through this module so nothing outside `runtime/` has to know pi-durable.
 */
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import { createModels } from "@earendil-works/pi-ai/models";
import type { Storage, TaskId } from "@earendil-works/pi-durable";
import { createRegistry, defineDoc, defineDocFamily, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

import { ERROR_CODES, EspecError } from "../domain/errors.ts";
import type { Job, Plan, Proof } from "../domain/models.ts";
import { createDurableAgentRunner } from "../execution/agent.ts";
import { configureWorkflow, especTasks } from "../workflow/job.ts";

/** Disposable project state lives under this directory; only state.sqlite is not regenerable. */
export const ESPEC_DIR = ".espec";
export const STATE_FILE = "state.sqlite";

/** Job task kind (MVP.md §2: `/start` refuses SLOT_BUSY if any `espec.job` task is non-terminal). */
export const JOB_TASK_KIND = "espec.job";
export const JOB_DOC_KIND = "espec.job";
export const PLAN_DOC_KIND = "espec.plan";
export const PROOF_DOC_KIND = "espec.proof";

/**
 * pi-durable document tokens require a `JsonObject` (an implicit index
 * signature), while the domain shapes are plain interfaces. The stored value is
 * the `Job` shape; this module casts at the typed boundary and never changes the
 * domain interface.
 */
type JsonDoc = Record<string, JsonValue>;

/**
 * The task-scoped `Job` checkpoint. Only `workflow/job.ts` will write it in later
 * phases; Phase 1 seeds it from the test factory and only reads it here.
 */
export const JobDoc = defineDoc<JsonDoc>({
  kind: JOB_DOC_KIND,
  version: 1,
  scope: "task",
  initial: () => ({
    jobId: "",
    planId: "",
    rev: 0,
    baselineOid: "",
    phase: "red",
    attempts: [],
  }),
  checkpointWhen: () => true,
});

/**
 * The session-scoped `Plan` record, keyed by `planId` (MVP.md §3). `workflow/plan.ts`
 * is its only writer; this module reads it for the dashboard and the default
 * `/start` subject.
 */
export const PlanDoc = defineDocFamily<JsonDoc, string>({
  kind: PLAN_DOC_KIND,
  version: 1,
  scope: "session",
  family: true,
  initial: (planId) => ({
    planId,
    rev: 0,
    goal: "",
    body: "",
    createdAt: new Date().toISOString(),
  }),
  checkpointWhen: () => true,
});

/**
 * The session-scoped `Proof` record, keyed by `jobId` (MVP.md §3). It must not
 * live on the job task, because task-scoped documents retire when the task turns
 * terminal (§14 fact 4). `operations/prove.ts` is its only writer; the workflow
 * persists it as `tx.doc(ProofDoc, jobId, jobId)`, exactly as `workflow/plan.ts`
 * does for `PlanDoc`.
 */
export const ProofDoc = defineDocFamily<JsonDoc, string>({
  kind: PROOF_DOC_KIND,
  version: 1,
  scope: "session",
  family: true,
  initial: (jobId) => ({
    proofId: "",
    jobId,
    specCommitOid: "",
    candidateOid: "",
    baselineOid: "",
    checks: [],
    verdict: "failed",
  }),
  checkpointWhen: () => true,
});

/** One dashboard row: the live checkpoint plus the plan and proof it references, when present. */
export interface JobRow {
  readonly job: Job;
  readonly plan?: Plan;
  readonly proof?: Proof;
}

/** A live job checkpoint with the task record id the signals are keyed against. */
export interface JobEntry extends JobRow {
  readonly taskId: TaskId<null>;
  readonly status: string;
}

/**
 * One settled job, rebuilt from its `espec.job` task record after the task-scoped
 * `Job` document has retired. Only the task record's immutable input, status,
 * timestamps, and the session `Proof` are available; `dir`, `note`, `reason`, and
 * `attempts` are gone with the checkpoint and are never invented here.
 */
export interface JobHistoryRow {
  readonly jobId: string;
  /** `outcome.status` for a settled task; `state.status` while it is still live. */
  readonly status: string;
  readonly planId?: string;
  readonly rev?: number;
  readonly baselineOid?: string;
  readonly startedAt?: string | number;
  readonly endedAt?: string | number;
  readonly proof?: Proof;
}

/** The read surface both open modes share. */
export interface ReadStore {
  readonly projectDir: string;
  readonly dir: string;
  readonly statePath: string;
  /** Retained so the read path can scan task records without a Session write. */
  readonly storage: Storage;
  listJobs(): Promise<Job[]>;
  listJobRows(): Promise<JobRow[]>;
  listJobEntries(): Promise<JobEntry[]>;
  /** Terminal job tasks, rebuilt without their retired `Job` checkpoint. */
  listHistory(): Promise<JobHistoryRow[]>;
  /** The most recent live job checkpoint, or undefined when no job is live. */
  currentJob(): Promise<JobEntry | undefined>;
  getPlan(planId: string): Promise<Plan | undefined>;
  /** The `Proof` session record for a job, or undefined when no proof was written. */
  getProof(jobId: string): Promise<Proof | undefined>;
  listPlans(): Promise<Plan[]>;
  /** The most recently committed plan, the default subject of an argument-less `/start`. */
  latestPlan(): Promise<Plan | undefined>;
  close(): Promise<void>;
}

/** The writer view. A read-only viewer never gets this type, so it cannot resume or create a root. */
export interface Store extends ReadStore {
  readonly harness: Harness;
  /** Enable scheduling after the store is open. */
  resume(): void;
}

export interface OpenStoreOptions {
  /** Project root that contains `.espec/`; defaults to the process cwd. */
  readonly projectDir?: string;
}

/** Open the project store read-write. Creates `.espec/` (and the store) when absent. */
export async function openStore(options: OpenStoreOptions = {}): Promise<Store> {
  const projectDir = resolve(options.projectDir ?? process.cwd());
  const dir = join(projectDir, ESPEC_DIR);
  mkdirSync(dir, { recursive: true });
  return openAt(projectDir, dir, false);
}

/**
 * Open the project store as a viewer of the live writer (`Harness.open(...,
 * { readOnly: true })`). Never creates the store, never calls `resume()`.
 */
export async function openStoreReadOnly(options: OpenStoreOptions = {}): Promise<ReadStore> {
  const projectDir = resolve(options.projectDir ?? process.cwd());
  const dir = join(projectDir, ESPEC_DIR);
  const statePath = join(dir, STATE_FILE);

  if (!existsSync(statePath)) {
    throw new EspecError(ERROR_CODES.notFound, `no espec store at ${statePath}`);
  }

  return openAt(projectDir, dir, true);
}

async function openAt(projectDir: string, dir: string, readOnly: boolean): Promise<Store> {
  const statePath = join(dir, STATE_FILE);
  const storage = await openNodeSqliteStorage(statePath);

  const registry = createRegistry();
  registry.install(especTasks);
  if (!readOnly) {
    // The workflow extension must be installed before open/resume, and the
    // default agent runner is the real durable conversation wiring.
    configureWorkflow({ projectDir, agents: createDurableAgentRunner() });
  }

  let harness: Harness;
  try {
    harness = await Harness.open(
      storage,
      {
        models: createModels(),
        registry,
        readOnly,
      },
      BACKGROUND_CONTEXT,
    );
  } catch (error) {
    await storage.close(BACKGROUND_CONTEXT).catch(() => undefined);
    throw error;
  }

  let closed = false;
  const store: Store = {
    projectDir,
    dir,
    statePath,
    storage,
    harness,
    resume() {
      harness.resume();
    },
    async listJobs() {
      return (await store.listJobRows()).map((row) => row.job);
    },
    async listJobRows() {
      return (await listJobEntries(harness, storage)).map(({ taskId: _taskId, status: _status, ...row }) => row);
    },
    async listJobEntries() {
      return listJobEntries(harness, storage);
    },
    async listHistory() {
      return listHistory(harness, storage);
    },
    async currentJob() {
      const entries = await listJobEntries(harness, storage);
      return entries.at(-1);
    },
    async getPlan(planId: string) {
      return readPlan(harness, planId);
    },
    async getProof(jobId: string) {
      return readProof(harness, jobId);
    },
    async listPlans() {
      return listPlans(harness, storage);
    },
    async latestPlan() {
      const plans = await listPlans(harness, storage);
      return plans.at(-1);
    },
    async close() {
      if (closed) return;
      closed = true;
      // `Session.close()` seals admission and closes storage as well.
      await harness.close(BACKGROUND_CONTEXT);
    },
  };

  return store;
}

async function listJobEntries(harness: Harness, storage: Storage): Promise<JobEntry[]> {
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

async function listHistory(harness: Harness, storage: Storage): Promise<JobHistoryRow[]> {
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

interface JobHistoryInput {
  readonly planId?: string;
  readonly rev?: number;
  readonly baselineOid?: string;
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

async function readJob(harness: Harness, taskId: TaskId): Promise<Job | undefined> {
  const value = await harness.snapshot(JobDoc, taskId, BACKGROUND_CONTEXT);
  return value === undefined ? undefined : (value as unknown as Job);
}

async function readPlan(harness: Harness, planId: string): Promise<Plan | undefined> {
  const value = await harness.snapshot(PlanDoc, planId, BACKGROUND_CONTEXT);
  return value === undefined ? undefined : (value as unknown as Plan);
}

async function readProof(harness: Harness, jobId: string): Promise<Proof | undefined> {
  const value = await harness.snapshot(ProofDoc, jobId, BACKGROUND_CONTEXT);
  return value === undefined ? undefined : (value as unknown as Proof);
}

async function listPlans(harness: Harness, storage: Storage): Promise<Plan[]> {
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
