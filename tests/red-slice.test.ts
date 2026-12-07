/**
 * The RED slice, end to end: commitPlan → start → RED's own conversation → capture check → join → spec gate.
 *
 * Why: RED is the first phase that owns a conversation, so this is where three contract decisions become
 * observable — a fresh task-owned conversation whose context is a projection of committed documents (D1), the
 * attempt machine living in the task's own checkpoint (D2), and the capture check journaling its evidence before
 * the supervisor can read it (D6). A faux model supplies RED's turns and a fake command runner supplies the
 * capture outcome, so both attempts and both outcomes are deterministic.
 *
 * Depends on: the workflow and context barrels, the state vocabulary, and the installed pi-durable 1.8.0 surface.
 * Reading task records and submissions through `tx` is deliberate test reach; `src/` keeps the zone rules.
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai";
import {
  Harness,
  MemoryStorage,
  createRegistry,
  type Conversation,
  type ConversationRecord,
  type SignalToken,
  type TaskGraphNode,
  type TaskId,
} from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { RedRolePack, createEspecContext } from "../src/context/index.ts";
import {
  GateDecision,
  JobDoc,
  PlanDoc,
  PlanEvent,
  SandboxDoc,
  StartRequest,
  ToolAudit,
  planSignalKey,
  type GateVerb,
  type PlanContent,
} from "../src/state/index.ts";
import {
  CaptureTask,
  CommandCheckTask,
  GreenTask,
  JobTask,
  PromoteTask,
  ProveTask,
  RedTask,
} from "../src/workflow/index.ts";

const PLAN: PlanContent = {
  summary: "Add a greeting helper and cover it with a test.",
  steps: [
    { action: "Add greet(name) to src/greet.ts", files: ["src/greet.ts"] },
    { action: "Assert greet output in tests/greet.test.ts", files: ["tests/greet.test.ts"] },
  ],
  capture: { command: "pnpm test" },
};

const FAUX_MODEL = { provider: "faux", modelId: "faux-1" } as const;

/** One scripted command result: TAP lines printed, and the exit status the capture check reads. */
type ScriptedRun = {
  /** Failing test lines printed; zero means "the suite passes". */
  failures: number;
  exitCode: number;
};

/**
 * A real file environment over a temp worktree whose shell is scripted: it prints TAP output and exits as the test
 * says, one scripted result per capture check. File operations are the real `NodeExecutionEnv`'s, so RED's audited
 * `write` tool actually authors a file; only `exec` is replaced.
 */
function scriptedEnv(runs: readonly ScriptedRun[], cwd: string): ExecutionEnv {
  let call = 0;
  const env = new NodeExecutionEnv({ cwd });
  return Object.assign(env, {
    exec: async (_command: string | readonly string[], options: unknown, context: Context) => {
      const run = runs[Math.min(call, runs.length - 1)] ?? { failures: 0, exitCode: 0 };
      call += 1;
      const output = options as
        | { onOutput?: (text: string, ctx: Context, info: { stream: "stdout" | "stderr" }) => void }
        | undefined;
      for (let index = 1; index <= run.failures; index += 1) {
        output?.onOutput?.(`not ok ${index} - greet returns a greeting\n`, context, { stream: "stdout" });
      }
      if (run.failures === 0) {
        output?.onOutput?.("ok 1 - greet returns a greeting\n", context, { stream: "stdout" });
      }
      return { ok: true as const, value: { exitCode: run.exitCode, spillPath: "/test-worktree/.espec/capture.log" } };
    },
  }) as ExecutionEnv;
}

type Opened = {
  harness: Harness;
  /** The root conversation the controller verbs commit on. */
  root: Conversation;
  /** The temp worktree RED's audited write tool authors files in. */
  worktree: string;
};

/**
 * Open a machine for one plan. The context extension is installed under the plan's own name and the RED role pack
 * beside it — exactly the two extensions the RED conversation selects, because a stored agent resolves code by
 * name from the registry. `src/composition/` owns this wiring in production; the test deliberately duplicates the
 * registry setup and reaches the internals directly (the guards scan `src/` only).
 */
async function open(planId: string, runs: readonly ScriptedRun[], steps: readonly FauxResponseStep[]): Promise<Opened> {
  const faux = fauxProvider();
  faux.setResponses([...steps]);
  const models = createModels();
  models.setProvider(faux.provider);

  const registry = createRegistry();
  registry.install({
    name: "espec.workflow",
    tasks: [JobTask, RedTask, GreenTask, ProveTask, PromoteTask, CaptureTask, CommandCheckTask],
  });
  registry.install(createEspecContext(planId));
  registry.install(RedRolePack);

  const worktree = await mkdtemp(join(tmpdir(), "espec-red-slice-"));
  const environment = scriptedEnv(runs, worktree);
  const harness = await Harness.open(
    new MemoryStorage(),
    // One environment per machine: the scripted runs advance per capture check, across env resolutions.
    { models, registry, env: () => environment },
    BACKGROUND_CONTEXT,
  );
  harness.resume();
  // The phase conversation copies its owner task's conversation agent, so the root carries the model.
  const root = await harness.createConversation(
    { ownership: { kind: "ownerless" }, agent: { model: FAUX_MODEL } },
    BACKGROUND_CONTEXT,
  );
  return { harness, root, worktree };
}

/** `commitPlan`: one commit stamps PlanDoc, creates the supervisor, and appends the plan entry. */
async function commitPlan(root: Conversation, planId: string, plan: PlanContent): Promise<TaskId> {
  return root.commit(async (tx) => {
    const record = await tx.doc(PlanDoc, planId, plan);
    const jobTaskId = await tx.createTask(
      JobTask,
      {
        planId,
        ...(plan.capture === undefined ? {} : { capture: plan.capture }),
        ...(plan.workspace === undefined ? {} : { workspace: { kind: "worktree" as const, path: plan.workspace } }),
      },
      { ownership: { kind: "conversation" } },
    );
    record.jobTaskId = jobTaskId;
    record.createdAt = Date.now();
    record.amendedAt = record.createdAt;
    await tx.appendEntry(PlanEvent, root.id, {
      data: { planId, event: "committed", at: record.createdAt },
    });
    return jobTaskId;
  }, BACKGROUND_CONTEXT);
}

/** `start`: one commit delivering the typed signal on the plan key, with its GateDecision entry. */
async function start(root: Conversation, planId: string, jobTaskId: TaskId): Promise<void> {
  const key = planSignalKey(planId);
  const value = { by: "test", at: Date.now() };
  const delivered = await root.commit(async (tx) => {
    const result = await tx.signal(jobTaskId, StartRequest as SignalToken<typeof value>, key, value);
    await tx.appendEntry(GateDecision, root.id, { data: { planId, verb: "start" as GateVerb, key, payload: value } });
    return result;
  }, BACKGROUND_CONTEXT);
  assert.equal(delivered, "delivered", "start should deliver its signal");
}

/** Resolve with the job's task-graph node once it matches, e.g. "sleeping at the spec gate". */
async function untilJob(harness: Harness, id: TaskId, matches: (node: TaskGraphNode) => boolean): Promise<TaskGraphNode> {
  let settle = (_node: TaskGraphNode): void => undefined;
  let fail = (_reason: unknown): void => undefined;
  const reached = new Promise<TaskGraphNode>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  const observation = await harness.observeTaskGraph(
    {
      advance(call) {
        if (call.kind === "failed") {
          fail(call.error);
          return;
        }
        const node = call.value.tasks[String(id)];
        if (node !== undefined && matches(node)) settle(node);
      },
      end(end) {
        fail(new Error(`task graph observation ended: ${end.kind}`));
      },
    },
    BACKGROUND_CONTEXT,
  );
  try {
    const node = observation.value.tasks[String(id)];
    if (node !== undefined && matches(node)) return node;
    return await reached;
  } finally {
    observation.detach();
  }
}

/** Every conversation the session has created, newest last: the test's deliberate read of the task graph's source. */
async function conversations(root: Conversation): Promise<ConversationRecord[]> {
  const page = await root.commit((tx) => tx.scanConversations({}, 32), BACKGROUND_CONTEXT);
  return [...page.items];
}

/** The one conversation RedTask owns: the RED phase conversation, discovered through ownership, not ancestry. */
async function redConversation(root: Conversation, redTaskId: TaskId): Promise<ConversationRecord> {
  const found = (await conversations(root)).filter((record) => record.owner?.taskId === redTaskId);
  assert.equal(found.length, 1, "the RED task owns exactly one conversation");
  const conversation = found[0];
  assert.ok(conversation);
  return conversation;
}

/** The system prompt text of a conversation, by section key: what the model was actually sent. */
async function section(harness: Harness, conversationId: number, key: string): Promise<string | undefined> {
  const conversation = await harness.conversation(conversationId as ConversationRecord["id"], BACKGROUND_CONTEXT);
  assert.ok(conversation, "the conversation should be reachable");
  const page = await conversation.entries({ order: "ascending" }, 200, undefined, BACKGROUND_CONTEXT);
  for (const entry of page.items) {
    if (entry.kind !== "pi.system") continue;
    for (const message of entry.model ?? []) {
      if (message.role !== "system") continue;
      const value = message.sections?.[key];
      if (value !== null && value !== undefined) return value;
    }
  }
  return undefined;
}

/** The failing suite RED authors with its audited `write`; its content is what the unit test asserts on disk. */
const RED_TEST = [
  'import assert from "node:assert/strict";',
  'import { test } from "node:test";',
  'test("greet returns a greeting", async () => {',
  '  const { greet } = await import("../src/greet.ts");',
  '  assert.equal(greet("Ada"), "Hello, Ada!");',
  "});",
  "",
].join("\n");

test("RED renders the committed plan into a fresh conversation and its capture evidence is journaled", async () => {
  const context = BACKGROUND_CONTEXT;
  const planId = "plan-red-happy";
  const { harness, root, worktree } = await open(
    planId,
    [
      { failures: 1, exitCode: 1 },
      { failures: 1, exitCode: 1 },
    ],
    // RED authors the failing suite and runs it as a progress check, then answers.
    [
      fauxAssistantMessage(
        [fauxToolCall("write", { path: "tests/greet.test.ts", content: RED_TEST })],
        { stopReason: "toolUse" },
      ),
      // `run_tests` takes no command: it always runs the plan's declared capture command.
      fauxAssistantMessage([fauxToolCall("run_tests", {})], { stopReason: "toolUse" }),
      fauxAssistantMessage("Wrote tests/greet.test.ts; it fails."),
    ],
  );

  try {
    const jobTaskId = await commitPlan(root, planId, PLAN);
    await untilJob(harness, jobTaskId, (node) => node.state.status === "sleeping" && node.state.phase === "plan-gate");
    await start(root, planId, jobTaskId);
    const parked = await untilJob(
      harness,
      jobTaskId,
      (node) => node.state.status === "sleeping" && node.state.phase === "spec-gate",
    );
    assert.equal(parked.state.status, "sleeping");

    const job = await harness.snapshot(JobDoc, planId, context);
    assert.equal(job?.phase, "spec-gate", "RED's capture evidence carried the job to the spec gate");
    assert.equal(job?.gates.start?.key, planSignalKey(planId));
    assert.deepEqual(
      job?.runs.map((run) => [run.phase, run.attempt]),
      [["red", 1]],
      "the JobDoc registers the RED run",
    );

    // The RED conversation exists, is owned by the RED task, and inherits no history from the root.
    const reds = (await conversations(root)).filter((record) => record.owner !== undefined);
    assert.equal(reds.length, 1, "RED created exactly one phase conversation");
    const red = reds[0];
    assert.ok(red);
    assert.equal(red.parent, undefined, "the phase conversation is fresh, not a fork of the root");
    const redTaskId = red.owner?.taskId;
    assert.ok(redTaskId);

    // Its context is the committed plan and the committed job document, rendered as sections.
    const planSection = await section(harness, red.id, "espec-plan");
    assert.ok(planSection, "the plan is rendered into the RED request");
    assert.match(planSection, /Add a greeting helper and cover it with a test\./);
    assert.match(planSection, /Add greet\(name\) to src\/greet\.ts \(files: src\/greet\.ts\)/);
    assert.match(planSection, /not yet approved/, "the plan document is the source before the spec gate freezes it");
    const jobSection = await section(harness, red.id, "espec-job");
    assert.ok(jobSection, "the job's receipts are rendered into the RED request");
    assert.match(jobSection, /phase red/);

    // The RED prompt asks for tests and carries no plan prose: the plan can only have arrived as a section.
    const conversation = await harness.conversation(red.id, context);
    assert.ok(conversation);
    const page = await conversation.entries({ order: "ascending" }, 200, undefined, context);
    const userText = page.items
      .filter((entry) => entry.kind === "pi.user")
      .flatMap((entry) => entry.model ?? [])
      .map((message) => (message.role === "user" && typeof message.content === "string" ? message.content : ""))
      .join("\n");
    assert.match(userText, /Write the failing tests for plan "plan-red-happy"\./);
    assert.doesNotMatch(userText, /Add greet\(name\)/, "the plan is not pasted into the prompt as prose");
    assert.deepEqual(
      page.items.filter((entry) => entry.kind === "espec.plan-event"),
      [],
      "no root entry is inherited by the phase conversation",
    );

    // The pack's calls really ran through the phase environment: the audited write authored the suite on disk,
    // and the progress check ran the suite (a capability, not evidence).
    const toolResults = page.items.filter((entry) => entry.kind === "pi.tool-result");
    assert.equal(toolResults.length, 2, "write and run_tests each produced a tool result");
    assert.match(JSON.stringify(toolResults[1]?.model), /"run_tests"/);
    assert.match(JSON.stringify(toolResults[1]?.model), /exit code: 1/);
    assert.equal(await readFile(join(worktree, "tests/greet.test.ts"), "utf8"), RED_TEST);

    // The audit wrapped both calls: one evidence entry each, stamped with the RED phase, in the phase conversation.
    const audit = page.items.filter(ToolAudit.is);
    assert.deepEqual(
      audit.map((entry) => [entry.data.phase, entry.data.tool, entry.data.arguments["path"]]),
      [
        ["red", "write", "tests/greet.test.ts"],
        ["red", "run_tests", undefined],
      ],
      "RED's own write is journaled like GREEN's",
    );
    assert.deepEqual(audit[1]?.data.arguments, {}, "run_tests takes no model-chosen command");
    assert.equal(audit[0]?.data.outcome.isError, false);
    assert.match(audit[0]?.data.outcome.summary ?? "", /Successfully wrote/);

    // RED's agent is the role pack: read, audited write/edit, and the replay-safe progress check — nothing else.
    const agent = await conversation.agent(context);
    assert.deepEqual(
      agent.tools.map((tool) => tool.name).sort(),
      ["edit", "read", "run_tests", "write"],
      "RED authors tests but has no shell, git, or promotion tool",
    );
    assert.deepEqual(
      agent.extensions.map((extension) => extension.name).sort(),
      [`espec-context:${planId}`, "espec-red"],
    );
    // The mutating file tools keep the default unsafe policy; only the progress check is replay-safe.
    const registered = (name: string) => RedRolePack.tools?.find((tool) => tool.name === name);
    assert.equal(registered("run_tests")?.replay, "safe");
    assert.equal(registered("write")?.replay, undefined, "a file write is not replay-safe by policy");
    assert.equal(registered("edit")?.replay, undefined);
    assert.equal(RedRolePack.hooks?.length, 1, "the pack carries the beforeTool boundary");

    // The phase conversation's sandbox document was written by the phase task that created it.
    const sandbox = await harness.snapshot(SandboxDoc, red.id, context);
    assert.equal(sandbox?.ref, null, "composition has not resolved a workspace yet");
    assert.ok((sandbox?.createdAt ?? 0) > 0, "the sandbox document records its creation");

    // The capture check is a durable task in the phase conversation, journaled before the gate read it.
    const checkTask = await root.commit(
      (tx) => tx.scanTasks({ conversationId: red.id }, 16),
      context,
    );
    const checks = checkTask.items.filter((record) => record.kind === "espec.check.capture");
    assert.equal(checks.length, 1, "one capture check per RED attempt");
    const check = checks[0];
    assert.ok(check);
    assert.equal(check.conversationId, red.id, "the check runs in the phase conversation, not the job's");
    assert.equal(check.owner, undefined, "a conversation-owned check follows its conversation's ownership");
    assert.equal(check.state.status, "terminal");
    assert.equal(check.state.outcome.status, "completed");
    if (check.state.outcome.status === "completed") {
      assert.deepEqual(check.state.outcome.result, {
        planId,
        attempt: 1,
        matchedSpec: true,
        failures: 1,
        outputRef: "/test-worktree/.espec/capture.log",
      });
    }

    // RED settled a typed capture receipt the supervisor joined.
    const redRecord = await harness.getTask(redTaskId, context);
    assert.equal(redRecord?.state.status === "terminal" ? redRecord.state.outcome.status : undefined, "completed");
    assert.deepEqual(
      redRecord?.state.status === "terminal" && redRecord.state.outcome.status === "completed"
        ? redRecord.state.outcome.result
        : undefined,
      {
        planId,
        attempt: 1,
        captured: true,
        conversationId: red.id,
        requestId: `espec.red:${planId}:1`,
      },
    );

    // The submission carries the deterministic requestId the design requires.
    const submission = await root.commit(
      (tx) => tx.submissionByRequest(red.id, `espec.red:${planId}:1`),
      context,
    );
    assert.equal(submission?.status, "done", "the RED prompt was answered under its deterministic requestId");
    assert.equal(submission?.notify?.taskId, redTaskId, "the settle notification went to the RED task");
  } finally {
    await harness.close(context);
    await rm(worktree, { recursive: true, force: true });
  }
});

test("an unanswered RED attempt terminates immediately instead of retrying", async () => {
  const context = BACKGROUND_CONTEXT;
  const planId = "plan-red-unanswered";
  // A deterministic, non-retryable provider failure: the first RED prompt settles unanswered, before any capture.
  const { harness, root, worktree } = await open(planId, [], [
    fauxAssistantMessage("Partial tests.", { stopReason: "error", errorMessage: "scripted model failure" }),
  ]);

  try {
    const jobTaskId = await commitPlan(root, planId, PLAN);
    await untilJob(harness, jobTaskId, (node) => node.state.status === "sleeping" && node.state.phase === "plan-gate");
    await start(root, planId, jobTaskId);
    const parked = await untilJob(
      harness,
      jobTaskId,
      (node) => node.state.status === "sleeping" && node.state.phase === "needs-human",
    );
    assert.equal(parked.state.status, "sleeping");

    // RED has no answer to judge, so it settles its typed failure at once: unlike GREEN, it does not spend a second
    // attempt, because the missing answer is not capture evidence an attempt can improve.
    const scan = await root.commit((tx) => tx.scanTasks({}, 32), context);
    const red = scan.items.find((record) => record.kind === "espec.red");
    assert.ok(red);
    assert.equal(red.state.status, "terminal");
    assert.equal(red.state.outcome.status, "failed");
    if (red.state.outcome.status === "failed") {
      assert.match(red.state.outcome.error.message, /attempt 1 was not answered/);
      assert.match(red.state.outcome.error.message, /not answered: model_error/);
    }
    assert.equal(
      scan.items.filter((record) => record.kind === "espec.check.capture").length,
      0,
      "no capture check was ever spawned for an unanswered attempt",
    );
    assert.deepEqual(
      scan.items
        .map((record) => record.kind)
        .filter((kind) => kind === "espec.green" || kind === "espec.prove" || kind === "espec.promote"),
      [],
      "the park creates no later phase",
    );

    // Exactly one attempt's conversation exists: there is no retry fork to branch from.
    const owned = (await conversations(root)).filter((record) => record.owner !== undefined);
    assert.equal(owned.length, 1, "an unanswered RED attempt is not retried");
    const only = owned[0];
    assert.ok(only);
    assert.equal(only.parent, undefined, "the sole conversation is the fresh first attempt");
    const submission = await root.commit(
      (tx) => tx.submissionByRequest(only.id, `espec.red:${planId}:1`),
      context,
    );
    assert.equal(submission?.status, "unanswered");

    const job = await harness.snapshot(JobDoc, planId, context);
    assert.equal(job?.phase, "needs-human");
    assert.equal(job?.gates.specApproval, undefined, "nothing was approved for evidence that never existed");
    assert.deepEqual(
      job?.runs.map((run) => [run.phase, run.attempt]),
      [["red", 1]],
      "the JobDoc registers the single RED run and no retry",
    );
    assert.equal(job?.runs[0]?.requestId, undefined, "a failed join closes no run with a submission receipt");
  } finally {
    await harness.close(context);
    await rm(worktree, { recursive: true, force: true });
  }
});

test("a capture that shows the wrong evidence retries in a fork of the phase's own conversation", async () => {
  const context = BACKGROUND_CONTEXT;
  const planId = "plan-red-retry";
  // First attempt: the suite passes (no failing tests) → no capture. Second attempt: one failing test.
  const { harness, root, worktree } = await open(
    planId,
    [
      { failures: 0, exitCode: 0 },
      { failures: 1, exitCode: 1 },
    ],
    [fauxAssistantMessage("Wrote tests but they pass."), fauxAssistantMessage("Fixed the test so it fails as the plan requires.")],
  );

  try {
    const jobTaskId = await commitPlan(root, planId, PLAN);
    await untilJob(harness, jobTaskId, (node) => node.state.status === "sleeping" && node.state.phase === "plan-gate");
    await start(root, planId, jobTaskId);
    await untilJob(harness, jobTaskId, (node) => node.state.status === "sleeping" && node.state.phase === "spec-gate");

    const all = await conversations(root);
    const owned = all.filter((record) => record.owner !== undefined);
    assert.equal(owned.length, 2, "the retry branched the RED conversation instead of starting a third one");
    const first = owned.find((record) => record.parent === undefined);
    assert.ok(first, "the first attempt's conversation is the fresh one");
    const second = owned.find((record) => record.parent?.conversationId === first.id);
    assert.ok(second, "the second attempt forks the phase's own conversation");

    // The retry inherits the workspace (SandboxDoc.fork: "current") but writes no new sandbox document.
    const firstSandbox = await harness.snapshot(SandboxDoc, first.id, context);
    const secondSandbox = await harness.snapshot(SandboxDoc, second.id, context);
    assert.deepEqual(secondSandbox, firstSandbox, "the fork starts in the same workspace as the attempt it branched from");

    // Each attempt's capture check is journaled in its own attempt's conversation, keyed by attempt.
    const scan = await root.commit((tx) => tx.scanTasks({}, 32), context);
    const checks = scan.items.filter((record) => record.kind === "espec.check.capture");
    assert.equal(checks.length, 2, "one check per attempt");
    const outcomes = checks.map((record) =>
      record.state.status === "terminal" && record.state.outcome.status === "completed"
        ? { conversationId: record.conversationId, result: record.state.outcome.result }
        : { conversationId: record.conversationId, result: undefined },
    );
    assert.deepEqual(
      outcomes.map((entry) => [entry.conversationId, entry.result?.attempt, entry.result?.matchedSpec]),
      [
        [first.id, 1, false],
        [second.id, 2, true],
      ],
      "the failed capture belongs to attempt 1, the accepted one to attempt 2",
    );

    const job = await harness.snapshot(JobDoc, planId, context);
    assert.equal(job?.phase, "spec-gate");
    assert.deepEqual(
      job?.runs.map((run) => [run.phase, run.attempt]),
      [["red", 1]],
      "the job registers one RED run; the attempts are the phase task's own checkpoint (D2)",
    );

    const redTaskId = first.owner?.taskId;
    assert.ok(redTaskId);
    const redRecord = await harness.getTask(redTaskId, context);
    assert.deepEqual(
      redRecord?.state.status === "terminal" && redRecord.state.outcome.status === "completed"
        ? redRecord.state.outcome.result
        : undefined,
      {
        planId,
        attempt: 2,
        captured: true,
        conversationId: second.id,
        requestId: `espec.red:${planId}:2`,
      },
      "RED settles the attempt that captured evidence",
    );

    // Both attempts admitted their submission under attempt-scoped deterministic request ids.
    const firstSubmission = await root.commit((tx) => tx.submissionByRequest(first.id, `espec.red:${planId}:1`), context);
    const secondSubmission = await root.commit(
      (tx) => tx.submissionByRequest(second.id, `espec.red:${planId}:2`),
      context,
    );
    assert.equal(firstSubmission?.status, "done");
    assert.equal(secondSubmission?.status, "done");
  } finally {
    await harness.close(context);
    await rm(worktree, { recursive: true, force: true });
  }
});

test("an exhausted attempt budget settles a typed failure the supervisor parks on", async () => {
  const context = BACKGROUND_CONTEXT;
  const planId = "plan-red-exhausted";
  const { harness, root, worktree } = await open(
    planId,
    [
      { failures: 0, exitCode: 0 },
      { failures: 0, exitCode: 0 },
    ],
    [fauxAssistantMessage("Wrote tests that pass."), fauxAssistantMessage("Wrote tests that still pass.")],
  );

  try {
    const jobTaskId = await commitPlan(root, planId, PLAN);
    await untilJob(harness, jobTaskId, (node) => node.state.status === "sleeping" && node.state.phase === "plan-gate");
    await start(root, planId, jobTaskId);
    const parked = await untilJob(
      harness,
      jobTaskId,
      (node) => node.state.status === "sleeping" && node.state.phase === "needs-human",
    );
    assert.equal(parked.state.status, "sleeping");

    const job = await harness.snapshot(JobDoc, planId, context);
    assert.equal(job?.phase, "needs-human", "no capture evidence means a human decides, not GREEN");
    assert.equal(job?.gates.specApproval, undefined, "no approval was recorded for evidence that never existed");

    const scan = await root.commit((tx) => tx.scanTasks({}, 32), context);
    const red = scan.items.find((record) => record.kind === "espec.red");
    assert.ok(red);
    assert.equal(red.state.status, "terminal");
    assert.equal(red.state.outcome.status, "failed");
    if (red.state.outcome.status === "failed") {
      assert.match(red.state.outcome.error.message, /captured no failing-test evidence in 2 attempts/);
    }

    const checks = scan.items.filter((record) => record.kind === "espec.check.capture");
    assert.equal(checks.length, 2, "the budget spent exactly two attempts");
    for (const check of checks) {
      assert.equal(check.state.status === "terminal" ? check.state.outcome.status : undefined, "completed");
    }
  } finally {
    await harness.close(context);
    await rm(worktree, { recursive: true, force: true });
  }
});
