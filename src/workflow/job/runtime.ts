/**
 * The process-global workflow runtime: the installed project directory, agent
 * runner, test hooks, and resolved configuration (`MVP.md` §1, §11). The
 * configuration is process-wide because pi-durable extensions are installed
 * before open; this module is its only writer.
 */
import { join, resolve } from "node:path";

import { CONFIG_FILE, loadConfig, type EspecConfig } from "../../config.ts";
import { ERROR_CODES, EspecError } from "../../domain/errors.ts";
import type { Attempt, Job } from "../../domain/models.ts";
import type { AgentRunner } from "../../execution/agent/index.ts";

/* -------------------------------------------------------------------------- */
/* Workflow runtime (explicit dependencies, one writer per process)            */
/* -------------------------------------------------------------------------- */

export interface BeforeCaptureInfo {
  readonly projectDir: string;
  readonly job: Job;
  readonly attempt: Attempt;
}

export interface AfterPromoteInfo {
  readonly projectDir: string;
  readonly job: Job;
  readonly candidateOid: string;
}

/** Test-only observation points; production passes nothing. */
export interface WorkflowHooks {
  beforeCapture?(info: BeforeCaptureInfo, signal: AbortSignal): void | Promise<void>;
  /**
   * Right after the CAS moved the branch and before the `done` + terminal commit:
   * the window where the ref is promoted but the job still looks live.
   */
  afterPromote?(info: AfterPromoteInfo, signal: AbortSignal): void | Promise<void>;
}

export interface WorkflowConfiguration {
  readonly projectDir: string;
  readonly agents?: AgentRunner;
  readonly hooks?: WorkflowHooks;
  readonly config?: EspecConfig;
}

export interface WorkflowRuntimeState {
  readonly projectDir: string;
  readonly agents?: AgentRunner;
  readonly hooks?: WorkflowHooks;
  readonly config?: EspecConfig;
}

export let workflowRuntimeState: WorkflowRuntimeState | undefined;

/**
 * Install the process-wide workflow dependencies. `runtime/store/index.ts` calls this
 * on first writer open and callers may replace it explicitly. The configuration
 * is process-global because pi-durable extensions are installed before open;
 * one process can only drive one project's workflow at a time.
 */
export function configureWorkflow(options: WorkflowConfiguration): void {
  workflowRuntimeState = {
    projectDir: resolve(options.projectDir),
    agents: options.agents,
    hooks: options.hooks,
    config: options.config,
  };
}

/** The installed workflow configuration, for callers that must not clobber it. */
export function currentWorkflowConfiguration(): WorkflowConfiguration | undefined {
  const state = workflowRuntimeState;
  if (state === undefined) return undefined;
  return {
    projectDir: state.projectDir,
    ...(state.agents === undefined ? {} : { agents: state.agents }),
    ...(state.hooks === undefined ? {} : { hooks: state.hooks }),
    ...(state.config === undefined ? {} : { config: state.config }),
  };
}

export function workflowRuntime(): WorkflowRuntimeState {
  if (workflowRuntimeState === undefined) {
    throw new EspecError(ERROR_CODES.configInvalid, "workflow runtime is not configured");
  }
  return workflowRuntimeState;
}

export function runtimeConfig(): EspecConfig {
  const runtime = workflowRuntime();
  return runtime.config ?? loadConfig(join(runtime.projectDir, CONFIG_FILE));
}

export function runtimeAgents(): AgentRunner {
  const agents = workflowRuntime().agents;
  if (agents === undefined) {
    throw new EspecError(ERROR_CODES.configInvalid, "no agent runner configured");
  }
  return agents;
}

/**
 * Put back a previously read state, including "not configured". `/start` uses
 * this to undo its own installation when the rest of the command rejects.
 */
export function restoreWorkflowRuntime(state: WorkflowRuntimeState | undefined): void {
  workflowRuntimeState = state;
}
