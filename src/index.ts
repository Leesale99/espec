/** Package entry point: domain shapes, config, and the Phase 1 runtime seams. */
export { ERROR_CODES, EspecError } from "./domain/errors.ts";
export type { ErrorCode } from "./domain/errors.ts";
export { PHASES, isTerminal, needsHuman } from "./domain/phase.ts";
export type { Phase } from "./domain/phase.ts";
export type { Attempt, Job, Plan, Proof } from "./domain/models.ts";
export { CONFIG_FILE, loadConfig } from "./config.ts";
export type { ChecksConfig, EspecConfig, PromptsConfig } from "./config.ts";
export {
  ESPEC_DIR,
  JOB_DOC_KIND,
  JOB_TASK_KIND,
  JobDoc,
  PLAN_DOC_KIND,
  PROOF_DOC_KIND,
  PlanDoc,
  ProofDoc,
  STATE_FILE,
  openStore,
  openStoreReadOnly,
} from "./runtime/store.ts";
export type { JobRow, OpenStoreOptions, ReadStore, Store } from "./runtime/store.ts";
export { LOCK_FILE, LOCK_STALE_MS, acquireLock } from "./runtime/lock.ts";
export type { LockOptions, StoreLock } from "./runtime/lock.ts";
export {
  AGENT_TASK_KIND,
  GREEN_STAGE_TASK_KIND,
  GreenStageTask,
  RED_STAGE_TASK_KIND,
  JobTask,
  RedStageTask,
  especTasks,
  startJob,
} from "./workflow/job.ts";
export type { StartedJob, StartJobOptions } from "./workflow/job.ts";
export { commitPlan, newPlanId } from "./workflow/plan.ts";
export type { PlanCommitInput, PlanCommitOptions } from "./workflow/plan.ts";
export { specApproval } from "./workflow/signals.ts";
export type { SpecApprovalPayload } from "./workflow/signals.ts";
export { AgentTask } from "./execution/agent.ts";
export type { AgentRunner } from "./execution/agent.ts";
export { exportProofBundle } from "./export.ts";
export type { ExportBundle, ExportOptions } from "./export.ts";
