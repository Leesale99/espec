/**
 * The Workflow zone's public surface: the durable task tree, one intent per file.
 *
 * Why: the composition root installs these definitions in the registry and creates `JobTask` at admission;
 * projections read nothing from here beyond task kinds. Checks are tasks like any other, so their barrel is
 * re-exported here rather than reached across the zone. Nothing here touches storage, a Harness, or a conversation.
 *
 * Depends on: nothing; consumers import this barrel only. Files inside the zone import each other directly.
 */
export { JobTask, type JobCheckpoint, type JobInput, type JobPhaseName, type JobResult } from "./job.ts";
export {
  RedTask,
  RED_ATTEMPT_BUDGET,
  type CaptureSpec,
  type RedCapture,
  type RedCheckpoint,
  type RedInput,
} from "./red.ts";
export { GreenTask, GREEN_ATTEMPT_BUDGET, type GreenCheckpoint, type GreenInput, type GreenSession, type GreenSummary } from "./green.ts";
// The park's round-scoped keys: the controller's `retry` and `intervene` verbs address the parked round with them.
export { humanKey, retryKey } from "./needs-human.ts";
export { ProveTask, type ProveCheckpoint, type ProveInput, type ProveResult } from "./prove.ts";
export { PromoteTask, type PromoteCheckpoint, type PromoteInput, type PromoteResult } from "./promote.ts";
export {
  CaptureTask,
  CommandCheckTask,
  DEFAULT_FAILURE_PATTERN,
  commandCheck,
  type CaptureInput,
  type CaptureResult,
  type CommandCheckInput,
  type CommandCheckResult,
  type CommandJudgement,
  type CommandProbe,
  type CommandRun,
  type CommandSpec,
  type EvidenceCheckpoint,
} from "./checks/index.ts";
