/**
 * The durable agent path (MVP.md §11): the production `createDurableAgentRunner`
 * and `AgentTask` run against a real pi-durable harness, with pi-ai's faux
 * provider playing the model. Every workflow test injects a fake runner, so this
 * file is the only place the child-task wiring, the submission sleep/wake, the
 * per-turn deadline, and the "the answer is the settled entry, never a fallback"
 * rule are exercised end to end.
 *
 * No network, no real model: a faux response is either scripted immediately,
 * held behind a gate the test releases, or timed out.
 */
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  fauxAssistantMessage,
  fauxProvider,
  type FauxProviderHandle,
} from "@earendil-works/pi-ai/providers/faux";
import {
  AssistantEntry,
  createRegistry,
  defineExtension,
  defineTask,
  Harness,
  MemoryStorage,
  SubmissionSettled,
  type ConversationId,
} from "@earendil-works/pi-durable";

import { EspecError } from "../src/domain/errors.ts";
import {
  AgentChildDoc,
  AgentTask,
  buildGreenPrompt,
  buildPlanPrompt,
  buildRedPrompt,
  createConversationAgent,
  createDurableAgentRunner,
  loadPrompt,
  renderPrompt,
  type AgentModel,
  type PromptContext,
} from "../src/execution/agent/index.ts";
import { tempProject } from "./helpers/project.ts";
import { TEST_POLL_INTERVAL_MS, TEST_POLL_TIMEOUT_MS, delay } from "./helpers/workflow.ts";

/* -------------------------------------------------------------------------- */
/* Harness fixture                                                            */
/* -------------------------------------------------------------------------- */

interface ProbeInput {
  readonly model: AgentModel;
  readonly role?: "red" | "green";
  readonly prompt?: string;
  readonly cwd?: string;
  readonly timeoutMs?: number;
}

interface ProbeResult {
  readonly output?: string;
  readonly error?: string;
  readonly elapsedMs?: number;
  /** The agent child the runner created, captured before the probe's terminal commit retires the slot. */
  readonly childId?: number;
}

/**
 * A stage-task stand-in: it calls the production runner with its own real
 * `TaskRuntime`, so the agent child, the task-scoped child document, and the
 * `waitForTask` receipt all run exactly as they do inside `workflow/job.ts`.
 * The task types match `AgentTaskRuntime` exactly (`JsonValue` input/result), so
 * no cast hides a shape the runner would reject.
 */
const RunnerProbe = defineTask<JsonValue, { phase: string }, JsonValue, object>({
  name: "espec.test.runnerProbe",
  version: 1,
  initial: () => ({ phase: "run" }),
  phases: {
    run: async (task, runtime, context) => {
      const input = task.input as unknown as ProbeInput;
      const started = Date.now();
      try {
        const runner = createDurableAgentRunner(
          input.timeoutMs === undefined ? {} : { agentTimeoutMs: input.timeoutMs },
        );
        const result = await runner.run(
          {
            role: input.role ?? "red",
            prompt: input.prompt ?? "the RED prompt",
            cwd: input.cwd ?? process.cwd(),
            model: input.model,
          },
          { runtime, context },
        );
        // The task-scoped child slot retires with this probe, so read it now.
        const slot = await runtime.snapshot(
          AgentChildDoc,
          task.id,
          input.role ?? "red",
          context,
        );
        const childId = (slot as { taskId?: number } | undefined)?.taskId;
        await runtime.commit(
          () => ({
            status: "terminal",
            outcome: {
              status: "completed",
              result: {
                output: result.output,
                elapsedMs: Date.now() - started,
                ...(childId === undefined ? {} : { childId }),
              },
            },
          }),
          context,
        );
      } catch (error) {
        await runtime.commit(
          () => ({
            status: "terminal",
            outcome: {
              status: "completed",
              result: { error: messageOf(error), elapsedMs: Date.now() - started },
            },
          }),
          context,
        );
      }
    },
  },
  abort: (_task, runtime, context) =>
    runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

interface AgentFixture {
  readonly harness: Harness;
  readonly faux: FauxProviderHandle;
  readonly model: AgentModel;
}

async function openAgentHarness(t: TestContext): Promise<AgentFixture> {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);

  const registry = createRegistry();
  registry.install(defineExtension({ name: "espec-agent-test", tasks: [AgentTask, RunnerProbe] }));

  const harness = await Harness.open(new MemoryStorage(), { models, registry }, BACKGROUND_CONTEXT);
  t.after(async () => {
    await harness.close(BACKGROUND_CONTEXT).catch(() => undefined);
  });

  const first = faux.models[0];
  return { harness, faux, model: { provider: first.provider, modelId: first.id } };
}

async function startProbe(harness: Harness, input: ProbeInput): Promise<number> {
  const root = await harness.root(BACKGROUND_CONTEXT);
  const created = await root.commit(
    (tx) =>
      tx.createTask(RunnerProbe, input as unknown as JsonValue, {
        ownership: { kind: "conversation" },
        conversationId: root.id,
        background: true,
      }),
    BACKGROUND_CONTEXT,
  );
  harness.resume();
  return created as number;
}

async function settleProbe(harness: Harness, taskId: number): Promise<ProbeResult> {
  const settled = await harness.waitForTask(taskId as never, BACKGROUND_CONTEXT);
  assert.equal(settled.state.status, "terminal");
  assert.equal(settled.state.outcome.status, "completed");
  return settled.state.outcome.result as unknown as ProbeResult;
}

interface AgentChild {
  readonly childId: number;
  readonly conversationId: ConversationId;
}

/**
 * Wait for the runner's `espec.agent` child to exist and sleep on the
 * submission. The slot is the task-scoped document the production runner writes
 * in the same commit that creates the child.
 */
async function agentChildId(harness: Harness, parentId: number, role = "red"): Promise<number> {
  const deadline = Date.now() + TEST_POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const slot = (await harness.snapshot(
      AgentChildDoc,
      parentId as never,
      role,
      BACKGROUND_CONTEXT,
    )) as { taskId?: number } | undefined;
    const childId = slot?.taskId ?? 0;
    if (childId !== 0) return childId;
    await delay(TEST_POLL_INTERVAL_MS);
  }
  throw new Error(`no agent child for task ${parentId}`);
}

async function waitForAgentChild(harness: Harness, parentId: number, role = "red"): Promise<AgentChild> {
  const childId = await agentChildId(harness, parentId, role);
  const deadline = Date.now() + TEST_POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const task = await harness.getTask(childId as never, BACKGROUND_CONTEXT);
    const state = task?.state;
    if (state?.status === "sleeping") {
      const checkpoint = (state as { checkpoint?: { conversationId?: ConversationId } }).checkpoint;
      if (checkpoint?.conversationId !== undefined) {
        return { childId, conversationId: checkpoint.conversationId };
      }
    }
    await delay(TEST_POLL_INTERVAL_MS);
  }
  throw new Error(`agent child ${childId} never slept`);
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/* -------------------------------------------------------------------------- */
/* The durable runner                                                         */
/* -------------------------------------------------------------------------- */

test("the durable runner returns exactly the answer entry its agent task settled", async (t) => {
  const { harness, faux, model } = await openAgentHarness(t);
  faux.setResponses([fauxAssistantMessage("RED wrote exactly this answer")]);

  const taskId = await startProbe(harness, { model, role: "red", prompt: "write a failing spec" });
  const result = await settleProbe(harness, taskId);
  assert.equal(result.error, undefined);
  assert.equal(result.output, "RED wrote exactly this answer");
  assert.equal(faux.state.callCount, 1, "one model request, one answer");

  assert.equal(typeof result.childId, "number");
  const receipt = await harness.getTask(result.childId as never, BACKGROUND_CONTEXT);
  assert.equal(receipt?.state.status, "terminal");
  assert.equal(receipt?.state.outcome.status, "completed");
  assert.deepEqual(
    (receipt?.state.outcome as { result?: { output?: string } }).result,
    { output: "RED wrote exactly this answer" },
    "the child's terminal result is the single returned answer",
  );
});

test("an answer id missing from the transcript fails instead of falling back to an earlier assistant entry", async (t) => {
  const gate = deferred<void>();
  const { harness, faux, model } = await openAgentHarness(t);
  faux.setResponses([
    async () => {
      await gate.promise;
      return fauxAssistantMessage("the real, later answer");
    },
  ]);

  const taskId = await startProbe(harness, { model, role: "red" });
  const child = await waitForAgentChild(harness, taskId);

  // Seed a stale assistant turn with text: the pre-wave-1 fallback would have
  // returned this string silently. It is appended directly, so it is durable
  // before the runner's wait phase reads the transcript.
  const conversation = await harness.conversation(child.conversationId, BACKGROUND_CONTEXT);
  assert.ok(conversation !== undefined);
  const stale = await conversation.commit(
    (tx) =>
      tx.appendEntry(AssistantEntry, child.conversationId, {
        model: [fauxAssistantMessage("STALE PRIOR ANSWER")],
      }),
    BACKGROUND_CONTEXT,
  );

  // Settle the submission with an answer id that is not in the transcript. The
  // real generation is still gated, so this delivery owns the key.
  const delivered = await harness.signal(
    child.childId as never,
    SubmissionSettled,
    "answered",
    {
      id: 1 as never,
      conversationId: child.conversationId,
      type: "input",
      status: "done",
      entry: stale.id,
      answer: 999_999 as never,
    },
    BACKGROUND_CONTEXT,
  );
  assert.equal(delivered, "delivered");

  // Let the abandoned generation finish so the child can drain its owned work.
  gate.resolve();
  const result = await settleProbe(harness, taskId);

  assert.equal(result.output, undefined, "no silent success");
  assert.match(
    result.error ?? "",
    /^agent turn ended failed: agent answer entry 999999 is not in conversation \d+$/,
    "the error names the missing entry and the conversation",
  );
  assert.ok(!(result.error ?? "").includes("\n"), "the reason is one line");
  assert.ok(
    !(result.error ?? "").includes("STALE PRIOR ANSWER"),
    "the previous assistant turn is never returned as this turn's answer",
  );

  const receipt = await harness.getTask(child.childId as never, BACKGROUND_CONTEXT);
  assert.equal(receipt?.state.outcome.status, "failed");
});

test("agentTimeoutMs rejects a turn whose submission never settles, with the one-line deadline reason", async (t) => {
  const { harness, faux, model } = await openAgentHarness(t);
  // The model answer arrives well after the 120 ms deadline. The response is
  // delayed from the model request, so the deadline always comes first, even on
  // a loaded machine; the late answer still lets the child's work drain.
  faux.setResponses([
    async () => {
      await delay(300);
      return fauxAssistantMessage("too late to matter");
    },
  ]);

  const taskId = await startProbe(harness, { model, role: "red", timeoutMs: 120 });
  const result = await settleProbe(harness, taskId);

  assert.equal(result.output, undefined);
  assert.match(
    result.error ?? "",
    /^agent turn timed out after 120ms: red task \d+ did not settle$/,
    "the deadline reason is one line and names the role and child task",
  );
  assert.ok((result.elapsedMs ?? 0) >= 120, "the runner did not fail before its deadline");
  assert.ok((result.elapsedMs ?? 0) < 10_000, "the default deadline must not be the one applied");
});

test("createConversationAgent returns the plan answer and applies its own agentTimeoutMs", async (t) => {
  const { harness, faux, model } = await openAgentHarness(t);
  const conversation = await harness.root(BACKGROUND_CONTEXT);

  faux.setResponses([fauxAssistantMessage("the plan answer")]);
  const respond = createConversationAgent(harness);
  const answer = await respond({ prompt: "plan this", cwd: process.cwd(), model });
  assert.equal(answer.output, "the plan answer");

  const gate = deferred<void>();
  faux.setResponses([
    async () => {
      await gate.promise;
      return fauxAssistantMessage("a late plan answer");
    },
  ]);
  const timed = createConversationAgent(harness, { agentTimeoutMs: 100 });

  await assert.rejects(
    () => timed({ prompt: "plan slowly", cwd: process.cwd(), model }),
    (error: unknown) =>
      error instanceof Error &&
      /^plan agent turn timed out after 100ms$/.test(error.message),
  );

  gate.resolve();
  await conversation.waitForIdle(BACKGROUND_CONTEXT);
});

/* -------------------------------------------------------------------------- */
/* Prompt loading and rendering                                               */
/* -------------------------------------------------------------------------- */

test("loadPrompt refuses escapes and reports a missing prompt as CONFIG_INVALID", (t) => {
  const project = tempProject(t);
  const outside = tempProject(t);
  const outsideFile = join(outside, "secret.md");
  writeFileSync(outsideFile, "not a prompt\n");

  mkdirSync(join(project, "prompts"));
  writeFileSync(join(project, "prompts", "red.md"), "red for {{goal}}\n");
  symlinkSync(outsideFile, join(project, "linked.md"));

  assert.equal(loadPrompt(project, "prompts/red.md"), "red for {{goal}}\n");

  const cases: Record<string, string> = {
    "relative escape": "../secret.md",
    "nested escape": "prompts/../../secret.md",
    "absolute path": outsideFile,
    "symlink escape": "linked.md",
  };
  for (const [name, path] of Object.entries(cases)) {
    assert.throws(
      () => loadPrompt(project, path),
      (error: unknown) => error instanceof EspecError && error.code === "CONFIG_INVALID",
      name,
    );
  }

  const missing = join(project, "prompts", "missing.md");
  assert.throws(
    () => loadPrompt(project, "prompts/missing.md"),
    (error: unknown) =>
      error instanceof EspecError &&
      error.code === "CONFIG_INVALID" &&
      error.message.includes(missing),
    "a missing prompt names the resolved path",
  );
});

test("buildRedPrompt/buildGreenPrompt render body, specPaths, and stageDir placeholders", () => {
  const context: PromptContext = {
    planId: "plan-7",
    rev: 3,
    goal: "make the suite green",
    body: "line one\nline two",
    baselineOid: "a".repeat(40),
    specPaths: ["spec/", "specs/contract.md"],
  };
  const template = [
    "plan={{planId}} rev={{rev}} goal={{goal}}",
    "body={{body}}",
    "baseline={{baselineOid}}",
    "specs={{specPaths}}",
    "stage={{stageDir}}",
    "unknown={{notAValue}}",
  ].join("\n");

  const red = buildRedPrompt(template, context, "/work/stage-red");
  assert.ok(red.includes("plan=plan-7 rev=3 goal=make the suite green"));
  assert.ok(red.includes("body=line one\nline two"));
  assert.ok(red.includes(`baseline=${"a".repeat(40)}`));
  assert.ok(red.includes("specs=spec/, specs/contract.md"), "multiple specPaths join with a comma and space");
  assert.ok(red.includes("stage=/work/stage-red"));
  assert.ok(red.includes("unknown={{notAValue}}"), "unknown placeholders are left untouched");

  const green = buildGreenPrompt(template, context, "/work/stage-green");
  assert.ok(green.includes("stage=/work/stage-green"));
  assert.ok(green.includes("specs=spec/, specs/contract.md"));

  const greenWithoutStage = buildGreenPrompt(template, context);
  assert.ok(greenWithoutStage.includes("stage={{stageDir}}"), "no stage directory leaves the placeholder");

  assert.equal(renderPrompt("{{a}}-{{b}}-{{a}}", { a: "1", b: "2" }), "1-2-1");
  assert.equal(renderPrompt("{{missing}}", {}), "{{missing}}");

  assert.equal(
    buildPlanPrompt("T:{{transcript}}\nM:{{message}}", [], "start"),
    "T:(no earlier turns)\nM:start",
  );
  assert.equal(
    buildPlanPrompt(
      "T:{{transcript}}\nM:{{message}}",
      [
        { role: "user", text: "first" },
        { role: "assistant", text: "answer" },
      ],
      "next",
    ),
    "T:user: first\n\nassistant: answer\nM:next",
  );
});
