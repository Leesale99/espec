/**
 * The sole job lifecycle writer (MVP.md §1, §11). This module creates the job
 * task, writes its `Job` checkpoint document, starts and waits for the RED stage
 * child, performs the host capture, sleeps on the spec-approval signal, sleeps on
 * the promote signal, and writes the next phase.
 *
 * Everything durable is a small step derived from the checkpoint plus Git:
 *
 *   red/start   → create the attempt + `espec.red` child, wait
 *   red/decide  → checks.red; persist captureAt
 *   red/capture → capture (stable metadata); sleep on the spec signal
 *   awaiting_spec/gate → match the signal; remember the approved OID
 *   green/start → create the attempt + `espec.green` child, wait
 *   green/decide → persist captureAt (no checks.green: post-mvp)
 *   green/capture → candidate capture (no restrictTo); phase proving
 *   proving/prove → runProve; persist the Proof; phase proved | needs_human
 *   proved/promote → match the promote signal; CAS the branch; phase done
 *   needs_human → sleep on the retry key; a `/retry` re-runs red or green
 *
 * A kill mid-agent leaves no capture. A kill after checks but before capture
 * leaves `captureAt` committed; resume re-runs the capture step and
 * `git/capture.ts` recomputes the same commit and rewrites the ref. The
 * approval subject is persisted on the checkpoint at the spec gate, never
 * re-derived, because retries add attempts later.
 *
 * A retry never re-baselines and never re-resolves `refs/heads/<branch>`: the job
 * input is immutable for its whole life, and attempts are only ever appended.
 */

export { AGENT_TASK_KIND, especTasks } from "./extension.ts";
export { configureWorkflow, currentWorkflowConfiguration } from "./runtime.ts";
export { startJob } from "./start.ts";
export { RED_STAGE_TASK_KIND, RedStageTask } from "./stages/red.ts";
export { GREEN_STAGE_TASK_KIND, GreenStageTask } from "./stages/green.ts";
export { proofIdFor } from "./state.ts";
export { JobTask } from "./task.ts";
export type {
  AfterPromoteInfo,
  BeforeCaptureInfo,
  WorkflowConfiguration,
  WorkflowHooks,
} from "./runtime.ts";
export type { StartJobOptions, StartedJob } from "./start.ts";
