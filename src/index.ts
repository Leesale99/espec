/**
 * Package entry point: the complete intentional public API. This barrel exposes
 * the domain and config shapes, the store/lock seams, the workflow commands, the
 * app entry point, and the CLI verbs. Internal helpers stay unexported unless a
 * caller outside the package has a documented reason to use them.
 */
export { ERROR_CODES, EspecError, formatEspecError } from "./domain/errors.ts";
export type { ErrorCode } from "./domain/errors.ts";
export { PHASES, isTerminal, needsHuman } from "./domain/phase.ts";
export type { Phase } from "./domain/phase.ts";
export type { Attempt, Job, Plan, Proof } from "./domain/models.ts";
export { AGENT_TIMEOUT_MS, CHECK_TIMEOUT_MS, CONFIG_FILE, loadConfig } from "./config.ts";
export type { ChecksConfig, EspecConfig, PromptsConfig, TimeoutsConfig } from "./config.ts";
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
} from "./runtime/store/index.ts";
export type { JobHistoryRow, JobRow, OpenStoreOptions, ReadStore, Store } from "./runtime/store/index.ts";
export { LOCK_FILE, LOCK_STALE_MS, acquireLock } from "./runtime/lock.ts";
export type { LockOptions, StoreLock } from "./runtime/lock.ts";
export {
  AGENT_TASK_KIND,
  GREEN_STAGE_TASK_KIND,
  GreenStageTask,
  RED_STAGE_TASK_KIND,
  JobTask,
  RedStageTask,
  configureWorkflow,
  currentWorkflowConfiguration,
  especTasks,
  proofIdFor,
  startJob,
} from "./workflow/job/index.ts";
export type {
  StartedJob,
  StartJobOptions,
  WorkflowConfiguration,
  WorkflowHooks,
} from "./workflow/job/index.ts";
export { commitPlan, newPlanId } from "./workflow/plan.ts";
export type { PlanCommitInput, PlanCommitOptions } from "./workflow/plan.ts";
export { promoteRequest, specApproval, stageRetry } from "./workflow/signals.ts";
export type { PromotePayload, RetryStage, SpecApprovalPayload, StageRetryPayload } from "./workflow/signals.ts";
export { AgentTask, createDurableAgentRunner } from "./execution/agent/index.ts";
export type { AgentRunner } from "./execution/agent/index.ts";
export { promote } from "./git/promote.ts";
export type { PromoteOptions } from "./git/promote.ts";
export { changedPaths } from "./git/materialize.ts";
export type { ChangedPathsOptions } from "./git/materialize.ts";
export { validateAndPromote } from "./operations/promote.ts";
export type { PromoteResult, PromotionRequest, ValidateAndPromoteInput } from "./operations/promote.ts";
export { exportProofBundle } from "./export.ts";
export type { ExportBundle, ExportOptions } from "./export.ts";
export { DashboardView, formatHistoryRow, formatJobRow } from "./app/views/dashboard.ts";
export { PlanView, planGate, planRecovery } from "./app/views/plan.ts";
export type { PlanGate, PlanTurn } from "./app/views/plan.ts";
export {
  dispatchCommand,
  parseCommand,
  routeEditorText,
} from "./app/commands.ts";
export type {
  CommandResult,
  CommandRuntime,
  EditorRoute,
  HostCommand,
  ParsedCommand,
} from "./app/commands.ts";
export { createSubmitQueue, runApp, runDashboard } from "./app/app.ts";
export type { AppSession, RunAppOptions } from "./app/app.ts";
export {
  exportCommand,
  logCommand,
  main,
  reportError,
  runCli,
  statusCommand,
} from "./cli.ts";
export type {
  CliOptions,
  ExportCommandOptions,
  LogCommandOptions,
  Output,
  StatusOptions,
} from "./cli.ts";
