/**
 * The evidence-check module's public surface.
 *
 * Why: checks are tasks like any other, so the registry installs them and the workflow barrel re-exports them; a
 * barrel keeps the growing set reachable without naming files. Each check stays one file with one intent — an
 * external command whose journaled outcome a gate may read — while the sandwich they share lives in the skeleton.
 *
 * Depends on: the check definitions beside it. Consumers: the workflow barrel and the registry.
 */
export {
  CaptureTask,
  DEFAULT_FAILURE_PATTERN,
  type CaptureInput,
  type CaptureResult,
} from "./capture.ts";
export {
  CommandCheckTask,
  type CommandCheckInput,
  type CommandCheckResult,
} from "./command.ts";
export {
  commandCheck,
  type CommandJudgement,
  type CommandProbe,
  type CommandRun,
  type CommandSpec,
  type EvidenceCheckpoint,
} from "./skeleton.ts";
