/**
 * The store's typed surface: the read views every caller sees (`JobRow`,
 * `JobEntry`, the settled `JobHistoryRow`) and the writer `Store` that adds the
 * harness and scheduling. Types only, so a viewer can be typed as `ReadStore`
 * and never reach a write. The module barrel exports these; open.ts implements
 * them.
 */
import type { Harness, Storage, TaskId } from "@earendil-works/pi-durable";

import type { EspecConfig } from "../../config.ts";
import type { Job, Plan, Proof } from "../../domain/models.ts";
import type { AgentRunner } from "../../execution/agent/index.ts";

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
  /** `outcome.status` for the settled task this row was rebuilt from. */
  readonly status: string;
  readonly planId?: string;
  readonly rev?: number;
  readonly baselineOid?: string;
  readonly startedAt?: number;
  readonly endedAt?: number;
  readonly proof?: Proof;
}

export interface JobHistoryInput {
  readonly planId?: string;
  readonly rev?: number;
  readonly baselineOid?: string;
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
  /**
   * Optional config for the default durable agent runner's timeout. A writer
   * may also pass explicit agents (tests), which are never replaced by a later
   * open of the same project.
   */
  readonly config?: EspecConfig;
  readonly agents?: AgentRunner;
}
