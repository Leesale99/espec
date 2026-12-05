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
import type { Job, Plan } from "../domain/models.ts";

/** Disposable project state lives under this directory; only state.sqlite is not regenerable. */
export const ESPEC_DIR = ".espec";
export const STATE_FILE = "state.sqlite";

/** Job task kind (MVP.md §2: `/start` refuses SLOT_BUSY if any `espec.job` task is non-terminal). */
export const JOB_TASK_KIND = "espec.job";
export const JOB_DOC_KIND = "espec.job";
export const PLAN_DOC_KIND = "espec.plan";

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
 * The session-scoped `Plan` record, keyed by `planId` (MVP.md §3). Phase 1 has
 * no writer; the dashboard only reads the goal of the plan a fake job points at.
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

/** One dashboard row: the live checkpoint plus the plan it references, when present. */
export interface JobRow {
  readonly job: Job;
  readonly plan?: Plan;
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

  let harness: Harness;
  try {
    harness = await Harness.open(
      storage,
      {
        models: createModels(),
        registry: createRegistry(),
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
      return listJobRows(harness, storage);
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

async function listJobRows(harness: Harness, storage: Storage): Promise<JobRow[]> {
  const rows: JobRow[] = [];
  let cursor: Awaited<ReturnType<Storage["scanTasks"]>>["next"];

  do {
    const page = await storage.scanTasks({ kind: JOB_TASK_KIND, order: "ascending" }, 100, cursor, BACKGROUND_CONTEXT);

    for (const task of page.items) {
      const job = await readJob(harness, task.id);
      if (job === undefined) continue;

      const plan = job.planId.length === 0 ? undefined : await readPlan(harness, job.planId);
      rows.push(plan === undefined ? { job } : { job, plan });
    }

    cursor = page.next;
  } while (cursor !== undefined);

  return rows;
}

async function readJob(harness: Harness, taskId: TaskId): Promise<Job | undefined> {
  const value = await harness.snapshot(JobDoc, taskId, BACKGROUND_CONTEXT);
  return value === undefined ? undefined : (value as unknown as Job);
}

async function readPlan(harness: Harness, planId: string): Promise<Plan | undefined> {
  const value = await harness.snapshot(PlanDoc, planId, BACKGROUND_CONTEXT);
  return value === undefined ? undefined : (value as unknown as Plan);
}
