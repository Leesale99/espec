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
  PlanDoc,
  STATE_FILE,
  openStore,
  openStoreReadOnly,
} from "./runtime/store.ts";
export type { JobRow, OpenStoreOptions, ReadStore, Store } from "./runtime/store.ts";
export { LOCK_FILE, LOCK_STALE_MS, acquireLock } from "./runtime/lock.ts";
export type { LockOptions, StoreLock } from "./runtime/lock.ts";
