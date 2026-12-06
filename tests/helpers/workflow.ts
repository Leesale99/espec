/**
 * Workflow test fixtures: a real Git project with `espec.json`, prompt files,
 * a Plan record, fake agent runners, and small Git/polling helpers. No model
 * call and no network access is involved.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";

import type { EspecConfig } from "../../src/config.ts";
import type { Plan, Proof } from "../../src/domain/models.ts";
import type { AgentRequest, AgentResult, AgentRunner } from "../../src/execution/agent/index.ts";
import { JobDoc, PlanDoc, type Store } from "../../src/runtime/store/index.ts";
import { specApproval } from "../../src/workflow/signals.ts";
import { tempProject, writeConfig } from "./project.ts";

export interface GitProject {
  readonly dir: string;
  readonly baselineOid: string;
}

export interface GitProjectOptions {
  readonly files?: Readonly<Record<string, string>>;
}

/** A real repository on `main` with one baseline commit. */
export function initGitProject(t: TestContext, options: GitProjectOptions = {}): GitProject {
  const dir = tempProject(t);
  const files: Record<string, string> = {
    "README.md": "# workflow fixture\n",
    "spec/example.md": "baseline spec\n",
    ...options.files,
  };
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), content);
  }

  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.name", "Espec Test"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "commit.gpgsign", "false"]);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-m", "baseline"]);
  return { dir, baselineOid: git(dir, ["rev-parse", "HEAD"]).trim() };
}

export const NODE = process.execPath;

export function defaultWorkflowConfig(overrides: Partial<EspecConfig> = {}): EspecConfig {
  return {
    version: 1,
    specPaths: overrides.specPaths ?? ["spec/"],
    branch: overrides.branch ?? "main",
    model: overrides.model ?? "anthropic/claude-sonnet-4-5",
    prompts: overrides.prompts ?? {
      red: "prompts/red.md",
      green: "prompts/green.md",
      plan: "prompts/plan.md",
    },
    checks: overrides.checks ?? {
      red: [[NODE, "-e", "process.exit(0)"]],
      prove: [[NODE, "-e", "process.exit(0)"]],
    },
  };
}

export function writeWorkflowPrompts(dir: string): void {
  mkdirSync(join(dir, "prompts"), { recursive: true });
  writeFileSync(
    join(dir, "prompts", "red.md"),
    [
      "You are RED for {{planId}} rev {{rev}}.",
      "Goal: {{goal}}",
      "Plan: {{body}}",
      "Baseline: {{baselineOid}}",
      "Spec paths: {{specPaths}}",
      "Stage: {{stageDir}}",
    ].join("\n"),
  );
  writeFileSync(join(dir, "prompts", "green.md"), "GREEN {{goal}}\n");
  writeFileSync(join(dir, "prompts", "plan.md"), "PLAN\n");
}

export function prepareProject(t: TestContext, config: EspecConfig = defaultWorkflowConfig()): GitProject {
  const project = initGitProject(t);
  writeConfig(project.dir, config);
  writeWorkflowPrompts(project.dir);
  return project;
}

export async function seedPlan(store: Store, plan: Partial<Plan> = {}): Promise<Plan> {
  const value: Plan = {
    planId: plan.planId ?? "plan-1",
    rev: plan.rev ?? 1,
    goal: plan.goal ?? "ship one RED stage",
    body: plan.body ?? "write failing specs for the goal",
    createdAt: plan.createdAt ?? "2024-01-01T00:00:00.000Z",
  };
  const root = await store.harness.root(BACKGROUND_CONTEXT);
  await root.commit(async (tx) => {
    const draft = await tx.doc(PlanDoc, value.planId, value.planId);
    assign(draft, value);
  }, BACKGROUND_CONTEXT);
  return value;
}

export interface FakeAgent extends AgentRunner {
  readonly calls: AgentRequest[];
}

/** A fake agent runner; tests inspect calls and never touch a model. */
export function fakeAgent(handler: (request: AgentRequest) => string | Promise<string>): FakeAgent {
  const calls: AgentRequest[] = [];
  return {
    calls,
    async run(request: AgentRequest): Promise<AgentResult> {
      calls.push(request);
      return { output: await handler(request) };
    },
  };
}

export function writeInStage(request: AgentRequest, path: string, content: string): void {
  const full = join(request.cwd, path);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content);
}

export function git(dir: string, args: readonly string[]): string {
  return execFileSync("git", [...args], { cwd: dir, encoding: "utf8" });
}

export function refOid(dir: string, ref: string): string | undefined {
  try {
    return execFileSync("git", ["show-ref", "--verify", "--hash", ref], {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return undefined;
  }
}

export function deleteRef(dir: string, ref: string): void {
  git(dir, ["update-ref", "-d", ref]);
}

export function unreachableCommits(dir: string): string[] {
  const out = git(dir, ["fsck", "--unreachable", "--no-reflogs"]);
  return out
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("unreachable commit"));
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Deadline for test polling. A loaded CI machine can be an order of magnitude
 * slower than a laptop, so the default is generous; `ESPEC_TEST_TIMEOUT_MS`
 * overrides it per run. The interval stays small, so the common case is fast.
 */
export const TEST_POLL_TIMEOUT_MS = positiveFromEnv("ESPEC_TEST_TIMEOUT_MS", 30_000);
export const TEST_POLL_INTERVAL_MS = 20;

function positiveFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim().length === 0) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/** The memo key a delivered signal occupies on its task; absent means it was never delivered. */
export function signalMemoKey(signalName: string, key: string): string {
  return `pi.signal.${signalName}/${key}`;
}

/** Read the durable memo of one signal key, without spending it or waking the task. */
export async function readSignalMemo<T>(
  store: Store,
  taskId: number,
  signalName: string,
  key: string,
): Promise<T | undefined> {
  const task = await store.harness.getTask(taskId as never, BACKGROUND_CONTEXT);
  const memos = task?.memos as Record<string, { value?: T }> | undefined;
  return memos?.[signalMemoKey(signalName, key)]?.value;
}

/** Wait for the job checkpoint document to reach `phase`. */
export async function waitForJobPhase(
  store: Store,
  taskId: number,
  phase: string,
  timeoutMs = TEST_POLL_TIMEOUT_MS,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    const value = await store.harness.snapshot(JobDoc, taskId as never, BACKGROUND_CONTEXT);
    last = value;
    if (value !== undefined && value.phase === phase) {
      return value as Record<string, unknown>;
    }
    const task = await store.harness.getTask(taskId as never, BACKGROUND_CONTEXT);
    if (task?.state.status === "terminal") {
      throw new Error(
        `job task ${taskId} ended ${task.state.outcome.status} before reaching ${phase}: ${JSON.stringify(value)}`,
      );
    }
    await delay(TEST_POLL_INTERVAL_MS);
  }
  throw new Error(`job did not reach ${phase}: ${JSON.stringify(last)}`);
}

export async function readJob(store: Store, taskId: number): Promise<Record<string, unknown>> {
  const value = await store.harness.snapshot(JobDoc, taskId as never, BACKGROUND_CONTEXT);
  if (value === undefined) throw new Error(`job checkpoint for ${taskId} is missing`);
  return value as Record<string, unknown>;
}

/** Deliver `/approve` with the RED attempt's task id and captured OID. */
export async function sendSpecApproval(
  store: Store,
  jobTaskId: number,
  attempt: { readonly taskId: string; readonly capturedOid?: string },
): Promise<void> {
  const delivered = await store.harness.signal(
    jobTaskId as never,
    specApproval,
    attempt.taskId,
    { specCommitOid: String(attempt.capturedOid) },
    BACKGROUND_CONTEXT,
  );
  if (delivered !== "delivered") {
    throw new Error(`spec approval for attempt ${attempt.taskId} was ${delivered}`);
  }
}

/** Wait for the `Proof` session document a job writes once PROVE runs. */
export async function waitForProof(
  store: Store,
  jobId: string,
  timeoutMs = TEST_POLL_TIMEOUT_MS,
): Promise<Proof> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const proof = await store.getProof(jobId);
    if (proof !== undefined) return proof;
    await delay(TEST_POLL_INTERVAL_MS);
  }
  throw new Error(`no proof for job ${jobId}`);
}

function assign(target: object, value: object): void {
  const record = target as Record<string, unknown>;
  for (const [key, entry] of Object.entries(value)) {
    record[key] = entry;
  }
}
