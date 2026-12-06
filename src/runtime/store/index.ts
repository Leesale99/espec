/**
 * The only storage opener in the tree (MVP.md §11): the writer app opens the
 * project store read-write, and read-only verbs open the same SQLite file as a
 * viewer beside the live writer.
 *
 * The `Job` checkpoint is a task-scoped document on the job task (`MVP.md` §3),
 * and the job task kind is `espec.job` (`MVP.md` §2). Callers enumerate job rows
 * through this module so nothing outside `runtime/` has to know pi-durable.
 */
export {
  ESPEC_DIR,
  JOB_DOC_KIND,
  JOB_TASK_KIND,
  PLAN_DOC_KIND,
  PROOF_DOC_KIND,
  JobDoc,
  PlanDoc,
  ProofDoc,
  STATE_FILE,
} from "./docs.ts";
export { openStore, openStoreReadOnly } from "./open.ts";
export type {
  JobEntry,
  JobHistoryRow,
  JobRow,
  OpenStoreOptions,
  ReadStore,
  Store,
} from "./types.ts";
