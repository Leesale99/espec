/**
 * `/start` (`MVP.md` §1, §2, §6): resolve the plan's latest revision, resolve the
 * baseline once, refuse a second live job, then create the job task and its
 * initial checkpoint atomically. The task input stays
 * `{ planId, rev, baselineOid }` forever.
 */
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { TaskId } from "@earendil-works/pi-durable";

import { CONFIG_FILE, loadConfig, type EspecConfig } from "../../config.ts";
import { ERROR_CODES, EspecError } from "../../domain/errors.ts";
import type { Job, Plan } from "../../domain/models.ts";
import { loadPrompt, type AgentRunner } from "../../execution/agent/index.ts";
import { JOB_TASK_KIND, JobDoc, PlanDoc, type Store } from "../../runtime/store/index.ts";
import {
  configureWorkflow,
  restoreWorkflowRuntime,
  workflowRuntimeState,
  type WorkflowHooks,
} from "./runtime.ts";
import { assignJson, type JobInput } from "./state.ts";
import { JobTask } from "./task.ts";

/** A failed `git` spawn, distinct from a branch that does not exist. */
const GIT_SPAWN_FAILED = "GIT_SPAWN_FAILED";

export interface StartJobOptions {
  readonly agents?: AgentRunner;
  readonly hooks?: WorkflowHooks;
  readonly config?: EspecConfig;
}

export interface StartedJob {
  readonly jobId: string;
  readonly taskId: TaskId<null>;
  readonly job: Job;
}

/**
 * Resolve the plan's latest revision, resolve the baseline once, refuse a second
 * live job, then create the job task and its initial checkpoint atomically. The
 * task input stays `{ planId, rev, baselineOid }` forever.
 */
export async function startJob(
  store: Store,
  planId: string,
  options: StartJobOptions = {},
): Promise<StartedJob> {
  const previous = workflowRuntimeState;
  const sameProject = previous?.projectDir === resolve(store.projectDir) ? previous : undefined;
  const config = options.config ?? sameProject?.config ?? loadConfig(join(store.projectDir, CONFIG_FILE));

  // Fail before creating a task if a prompt a stage needs is unreadable. This
  // also runs before the slot check, so a rejected `/start` leaves no config
  // mutation behind either.
  loadPrompt(store.projectDir, config.prompts.red);
  loadPrompt(store.projectDir, config.prompts.green);

  const plan = await store.harness.snapshot(PlanDoc, planId, BACKGROUND_CONTEXT);
  if (plan === undefined) {
    throw new EspecError(ERROR_CODES.notFound, `plan ${planId} does not exist`);
  }
  const resolvedPlan = plan as unknown as Plan;

  await assertSlotFree(store);

  // Only now is this `/start` admitted: install its workflow config. If the
  // rest of the start rejects, put the previous global config back so a failed
  // command cannot leave injected agents or hooks installed.
  configureWorkflow({
    projectDir: store.projectDir,
    agents: options.agents ?? sameProject?.agents,
    hooks: options.hooks,
    config,
  });

  try {
    const baselineOid = await resolveBaseline(store.projectDir, config.branch);

    const root = await store.harness.root(BACKGROUND_CONTEXT);
    const input: JobInput = { planId: resolvedPlan.planId, rev: resolvedPlan.rev, baselineOid };

    const created = await root.commit(async (tx) => {
      const taskId = await tx.createTask(JobTask, input, {
        ownership: { kind: "conversation" },
        conversationId: root.id,
        // The plan view's conversation stays usable; the job is still scheduled and
        // still survives a close/reopen.
        background: true,
      });

      const job: Job = {
        jobId: String(taskId),
        planId: resolvedPlan.planId,
        rev: resolvedPlan.rev,
        baselineOid,
        phase: "red",
        attempts: [],
      };
      const draft = await tx.doc(JobDoc, taskId);
      assignJson(draft, job);
      return { taskId, job };
    }, BACKGROUND_CONTEXT);

    store.resume();
    return { jobId: created.job.jobId, taskId: created.taskId as TaskId<null>, job: created.job };
  } catch (error) {
    restoreWorkflowRuntime(previous);
    throw error;
  }
}

async function assertSlotFree(store: Store): Promise<void> {
  let cursor: Awaited<ReturnType<Store["storage"]["scanTasks"]>>["next"];
  do {
    const page = await store.storage.scanTasks({ kind: JOB_TASK_KIND }, 100, cursor, BACKGROUND_CONTEXT);
    const live = page.items.find((task) => task.state.status !== "terminal");
    if (live !== undefined) {
      throw new EspecError(
        ERROR_CODES.slotBusy,
        `job ${String(live.id)} is still ${live.state.status}; only one job slot is available`,
      );
    }
    cursor = page.next;
  } while (cursor !== undefined);
}

function resolveBaseline(projectDir: string, branch: string): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn("git", ["rev-parse", `refs/heads/${branch}^{commit}`], {
      cwd: projectDir,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.once("error", (error: Error) => {
      reject(
        new EspecError(
          GIT_SPAWN_FAILED,
          `cannot run git to resolve the baseline: ${error.message}`,
          error,
        ),
      );
    });
    child.once("close", (code: number | null) => {
      if (code === 0 && stdout.trim().length > 0) {
        resolvePromise(stdout.trim());
        return;
      }
      reject(
        new EspecError(
          ERROR_CODES.notFound,
          `cannot resolve refs/heads/${branch} in ${projectDir}: ${stderr.trim() || `exit ${String(code)}`}`,
        ),
      );
    });
  });
}
