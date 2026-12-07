/**
 * The GREEN slice, end to end: commitPlan → start → RED → approve → GREEN's own conversation → PROVE (real evidence).
 *
 * Why: GREEN is the first phase that changes the worktree, so this is where four promises become observable —
 * a fresh task-owned conversation that works from the *frozen approved* plan (D1/D4), coding tools whose calls
 * are journaled by the audit wrap, `run_tests` as a replay-safe capability rather than evidence (D6), and a
 * retry that forks the phase's own conversation while `SandboxDoc.fork: "current"` keeps the same workspace.
 * The real controller and session drive the verbs; a faux model scripts the agents and a command runner over a
 * temp worktree scripts the suite, so both the full path and the failure paths are deterministic.
 *
 * Depends on: the composition barrel (the real machine and verbs), the context/state/workflow barrels for the
 * vocabulary, and the installed pi-durable 1.8.0 surface. Reading task records and conversations through `tx`
 * is deliberate test reach; `src/` keeps the zone rules.
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type FauxResponseStep,
} from "@earendil-works/pi-ai";
import type { ConversationRecord, Harness, TaskGraphNode, TaskId } from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { openEspec, type EspecMachine } from "../src/composition/index.ts";
import { GreenRolePack } from "../src/context/index.ts";
import { JobDoc, SandboxDoc, ToolAudit, type PlanContent } from "../src/state/index.ts";

const FAUX_MODEL = { provider: "faux", modelId: "faux-1" } as const;

/**
 * The plan's declared test command: RED's capture check and GREEN's `run_tests` both run it, because the tool takes
 * no command of its own. The scripted runner makes only the first run (RED's evidence) fail.
 */
const CAPTURE_COMMAND = "pnpm test:capture";

/** The approved plan, with the workspace the composition root resolves into the GREEN SandboxDoc. */
function planFor(worktree: string): PlanContent {
  return {
    summary: "Add a greeting helper and cover it with a test.",
    steps: [
      { action: "Add greet(name) to src/greet.ts", files: ["src/greet.ts"] },
      { action: "Assert greet output in tests/greet.test.ts", files: ["tests/greet.test.ts"] },
    ],
    capture: { command: CAPTURE_COMMAND },
    // PROVE's own suite: the scripted runner passes anything that is not the capture command.
    prove: [{ name: "tests", command: "pnpm test" }],
    workspace: worktree,
  };
}

/**
 * A real file environment over a temp worktree whose shell is scripted: the first run of the plan's capture command
 * prints one TAP failure (RED captures), and every later run passes — the same command, now run by GREEN's
 * `run_tests` after the work exists. File operations are the real `NodeExecutionEnv`'s, so a `write` tool call
 * actually lands in the worktree. `evidence` is shared across the environment instances one test resolves.
 */
function scriptedEnvironment(cwd: string, evidence: { captured: boolean }): ExecutionEnv {
  const env = new NodeExecutionEnv({ cwd });
  return Object.assign(env, {
    exec: async (
      command: string | readonly string[],
      options: unknown,
      context: Parameters<ExecutionEnv["exec"]>[2],
    ) => {
      const text = Array.isArray(command) ? command.join(" ") : command;
      const failing = text.includes("capture") && !evidence.captured;
      evidence.captured = evidence.captured || failing;
      const output = options as
        | { onOutput?: (chunk: string, ctx: typeof context, info: { stream: "stdout" | "stderr" }) => void }
        | undefined;
      output?.onOutput?.(
        failing ? "not ok 1 - greet returns a greeting\n" : "ok 1 - greet returns a greeting\n",
        context,
        { stream: "stdout" },
      );
      return { ok: true as const, value: { exitCode: failing ? 1 : 0 } };
    },
  }) as ExecutionEnv;
}

type Opened = {
  machine: EspecMachine;
  /** Every workspace path the environment callback was asked to realize. */
  envPaths: string[];
};

/** Open the real machine with the faux model and the scripted command runner over `worktree`. */
async function open(sessionDir: string, worktree: string, responses: readonly FauxResponseStep[]): Promise<Opened> {
  const faux = fauxProvider();
  faux.setResponses([...responses]);
  const models = createModels();
  models.setProvider(faux.provider);
  const envPaths: string[] = [];
  const evidence = { captured: false };
  const machine = await openEspec({
    sessionDir,
    models,
    context: BACKGROUND_CONTEXT,
    agent: { model: FAUX_MODEL },
    environment: (ref) => {
      assert.equal(ref.kind, "worktree", "this host realizes worktree refs only");
      envPaths.push(ref.path);
      return scriptedEnvironment(ref.path, evidence);
    },
  });
  return { machine, envPaths };
}

/** Resolve with a task-graph node once it matches; the observation's baseline covers an earlier transition. */
async function untilTask(
  harness: Harness,
  id: TaskId,
  matches: (node: TaskGraphNode) => boolean,
): Promise<TaskGraphNode> {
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

/** Wait for the job to sleep in one phase. */
function parkedIn(harness: Harness, id: TaskId, phase: string): Promise<TaskGraphNode> {
  return untilTask(harness, id, (node) => node.state.status === "sleeping" && node.state.phase === phase);
}

/** Every conversation the session has created, newest last. */
async function conversations(machine: EspecMachine): Promise<ConversationRecord[]> {
  const page = await machine.root.commit((tx) => tx.scanConversations({}, 64), BACKGROUND_CONTEXT);
  return [...page.items];
}

/** The conversations one task owns. */
async function ownedConversations(machine: EspecMachine, taskId: TaskId): Promise<ConversationRecord[]> {
  return (await conversations(machine)).filter((record) => record.owner?.taskId === taskId);
}

/** The single task record of `kind`. */
async function taskOfKind(machine: EspecMachine, kind: string) {
  const page = await machine.root.commit((tx) => tx.scanTasks({}, 64), BACKGROUND_CONTEXT);
  const found = page.items.filter((record) => record.kind === kind);
  assert.equal(found.length, 1, `exactly one ${kind} task should exist`);
  const first = found[0];
  assert.ok(first);
  return first;
}

/** All entries of one conversation, oldest first. */
async function entriesOf(machine: EspecMachine, conversationId: number) {
  const conversation = await machine.harness.conversation(
    conversationId as ConversationRecord["id"],
    BACKGROUND_CONTEXT,
  );
  assert.ok(conversation, "the conversation should be reachable");
  const page = await conversation.entries({ order: "ascending" }, 400, undefined, BACKGROUND_CONTEXT);
  return [...page.items];
}

/** The system prompt text of a conversation, by section key: what the model was actually sent. */
async function section(machine: EspecMachine, conversationId: number, key: string): Promise<string | undefined> {
  for (const entry of await entriesOf(machine, conversationId)) {
    if (entry.kind !== "pi.system") continue;
    for (const message of entry.model ?? []) {
      if (message.role !== "system") continue;
      const value = message.sections?.[key];
      if (value !== null && value !== undefined) return value;
    }
  }
  return undefined;
}

/** The user prompts a conversation was sent, joined. */
async function userText(machine: EspecMachine, conversationId: number): Promise<string> {
  return (await entriesOf(machine, conversationId))
    .filter((entry) => entry.kind === "pi.user")
    .flatMap((entry) => entry.model ?? [])
    .map((message) => (message.role === "user" && typeof message.content === "string" ? message.content : ""))
    .join("\n");
}

async function dispose(machine: EspecMachine | undefined, ...dirs: string[]): Promise<void> {
  await machine?.close();
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
}

test("GREEN implements the frozen approved plan with audited coding tools and hands over to PROVE", async () => {
  const sessionDir = await mkdtemp(join(tmpdir(), "espec-green-"));
  const worktree = await mkdtemp(join(tmpdir(), "espec-green-worktree-"));
  const planId = "plan-green-happy";
  const plan = planFor(worktree);
  let machine: EspecMachine | undefined;

  const { machine: opened, envPaths } = await open(sessionDir, worktree, [
    fauxAssistantMessage("Wrote tests/greet.test.ts; the suite fails as the plan requires."),
    fauxAssistantMessage([fauxToolCall("write", { path: "src/greet.ts", content: "export const greet = (name: string) => `Hello, ${name}!`;\n" })], {
      stopReason: "toolUse",
    }),
    // `run_tests` takes no command: it always runs the plan's declared capture command (the one RED proved failing).
    fauxAssistantMessage([fauxToolCall("run_tests", {})], { stopReason: "toolUse" }),
    fauxAssistantMessage("Implemented greet; the suite is green."),
  ]);
  machine = opened;

  try {
    const jobTaskId = await machine.controller.commitPlan(planId, plan);
    await parkedIn(machine.harness, jobTaskId, "plan-gate");
    assert.equal(await machine.controller.start(planId, { by: "test" }), "delivered");
    await parkedIn(machine.harness, jobTaskId, "spec-gate");

    assert.equal(await machine.controller.approve(planId, { approved: true, note: "looks right" }), "delivered");
    // PROVE runs the plan's declared suite (scripted to pass here), so GREEN's join lands the supervisor at the gate.
    await parkedIn(machine.harness, jobTaskId, "promote-gate");

    const job = await machine.harness.snapshot(JobDoc, planId, BACKGROUND_CONTEXT);
    assert.equal(job?.phase, "promote-gate");
    assert.deepEqual(
      job?.runs.map((run) => run.phase),
      ["red", "green", "prove"],
      "the JobDoc registers the GREEN run and the PROVE run that followed it",
    );
    const greenRun = job?.runs.find((run) => run.phase === "green");
    assert.ok(greenRun);
    assert.equal(greenRun.requestId, `espec.green:${planId}:1`);
    assert.ok(greenRun.conversationId !== undefined, "GREEN hands its conversation up in the outcome");
    assert.ok(greenRun.endedAt !== undefined, "the supervisor closes the run when it joins");

    // The GREEN child is the concrete phase task, not the old stub.
    const greenTask = await taskOfKind(machine, "espec.green");
    assert.equal(greenTask.owner, jobTaskId);
    assert.deepEqual(greenTask.input, {
      planId,
      capture: { command: CAPTURE_COMMAND },
      workspace: { kind: "worktree", path: worktree },
      startAttempt: 1,
    });
    assert.equal(greenTask.state.status, "terminal");

    // A fresh, task-owned conversation: not a fork of the root and not RED's conversation.
    const greenConversations = await ownedConversations(machine, greenTask.id);
    assert.equal(greenConversations.length, 1, "the first GREEN attempt is one fresh conversation");
    const green = greenConversations[0];
    assert.ok(green);
    assert.equal(green.parent, undefined, "a phase conversation is fresh, never a fork of the root");
    assert.notEqual(green.id, machine.root.id);
    const redTask = await taskOfKind(machine, "espec.red");
    const redConversations = await ownedConversations(machine, redTask.id);
    const red = redConversations[0];
    assert.ok(red);
    assert.notEqual(green.id, red.id, "GREEN does not reuse RED's conversation");
    assert.equal(greenRun.conversationId, green.id);

    // GREEN's request renders the plan frozen at spec approval, not the (mutable) plan document.
    const planSection = await section(machine, green.id, "espec-plan");
    assert.ok(planSection, "the plan is rendered into the GREEN request");
    assert.match(planSection, /frozen verbatim at spec approval/);
    assert.match(planSection, new RegExp(`key ${planId}`));
    assert.match(planSection, /Add greet\(name\) to src\/greet\.ts/);
    const jobSection = await section(machine, green.id, "espec-job");
    assert.ok(jobSection, "the job's receipts are rendered into the GREEN request");

    // The prompt names the approved plan and carries no plan prose.
    const prompt = await userText(machine, green.id);
    assert.match(prompt, /Implement the approved plan "plan-green-happy" in this phase's workspace\./);
    assert.doesNotMatch(prompt, /Add greet\(name\)/, "the plan is not pasted into the prompt as prose");

    // The audit wrap journaled both tool calls, with arguments and outcomes, in the phase conversation.
    const entries = await entriesOf(machine, green.id);
    const audit = entries.filter(ToolAudit.is);
    assert.deepEqual(
      audit.map((entry) => entry.data.tool),
      ["write", "run_tests"],
      "each audited tool call left one evidence entry",
    );
    const writeAudit = audit[0];
    assert.ok(writeAudit);
    assert.equal(writeAudit.data.phase, "green");
    assert.equal(writeAudit.data.arguments["path"], "src/greet.ts");
    assert.equal(writeAudit.data.outcome.isError, false);
    assert.match(writeAudit.data.outcome.summary, /Successfully wrote/);
    const testsAudit = audit[1];
    assert.ok(testsAudit);
    assert.deepEqual(testsAudit.data.arguments, {}, "the model supplies no command; the plan does");
    assert.equal(testsAudit.data.outcome.isError, false);
    assert.match(testsAudit.data.outcome.summary, /exit code: 0/);

    // The capability calls really ran: the tool result is in the transcript and the file is in the worktree.
    const toolResults = entries.filter((entry) => entry.kind === "pi.tool-result");
    assert.equal(toolResults.length, 2, "write and run_tests each produced a result");
    assert.match(JSON.stringify(toolResults[1]?.model), /run_tests/);
    assert.match(JSON.stringify(toolResults[1]?.model), /ok 1 - greet returns a greeting/);
    assert.match(await readFile(join(worktree, "src/greet.ts"), "utf8"), /export const greet/);

    // `run_tests` is the replay-safe progress check; the mutating file tools keep the default unsafe policy.
    const registered = (name: string) => GreenRolePack.tools?.find((tool) => tool.name === name);
    assert.equal(registered("run_tests")?.replay, "safe");
    assert.equal(registered("write")?.replay, undefined, "a file write is not replay-safe by policy");
    assert.equal(registered("edit")?.replay, undefined);
    assert.equal(GreenRolePack.hooks?.length, 1, "the pack carries the beforeTool boundary");

    // The phase task wrote the SandboxDoc for its fresh conversation; the environment resolved that workspace.
    const sandbox = await machine.harness.snapshot(SandboxDoc, green.id, BACKGROUND_CONTEXT);
    assert.deepEqual(sandbox?.ref, { kind: "worktree", path: worktree });
    assert.ok((sandbox?.createdAt ?? 0) > 0, "the sandbox document records its creation");
    assert.ok(envPaths.includes(worktree), "tools resolved the GREEN conversation's workspace, not the host");

    // GREEN settles a typed session receipt carrying its conversation, requestId, and summary.
    const record = await machine.harness.getTask(greenTask.id, BACKGROUND_CONTEXT);
    assert.equal(record?.state.status, "terminal");
    if (record?.state.status !== "terminal" || record.state.outcome.status !== "completed") {
      throw new Error("GREEN should complete on a settled answer");
    }
    const session = record.state.outcome.result;
    assert.equal(session.planId, planId);
    assert.equal(session.attempt, 1);
    assert.equal(session.implemented, true);
    assert.equal(session.conversationId, green.id);
    assert.equal(session.requestId, `espec.green:${planId}:1`);
    assert.deepEqual(session.summary.filesTouched, ["src/greet.ts"], "the summary names the file the agent edited");
    assert.ok(session.summary.turns >= 2, "the summary counts the model's turns");

    // The submission carries the deterministic requestId the design requires.
    const submission = await machine.root.commit(
      (tx) => tx.submissionByRequest(green.id, `espec.green:${planId}:1`),
      BACKGROUND_CONTEXT,
    );
    assert.equal(submission?.status, "done");
    assert.equal(submission?.notify?.taskId, greenTask.id, "the settle notification went to the GREEN task");
  } finally {
    await dispose(machine, sessionDir, worktree);
  }
});

test("an unanswered GREEN attempt retries in a fork that keeps the same SandboxDoc workspace", async () => {
  const sessionDir = await mkdtemp(join(tmpdir(), "espec-green-retry-"));
  const worktree = await mkdtemp(join(tmpdir(), "espec-green-retry-worktree-"));
  const planId = "plan-green-retry";
  const plan = planFor(worktree);
  let machine: EspecMachine | undefined;

  const { machine: opened } = await open(sessionDir, worktree, [
    fauxAssistantMessage("Wrote tests/greet.test.ts; the suite fails as the plan requires."),
    // A deterministic, non-retryable provider failure: the run ends unanswered on the first attempt.
    fauxAssistantMessage("Partial implementation.", { stopReason: "error", errorMessage: "scripted model failure" }),
    fauxAssistantMessage("Implemented greet on the retry; the suite is green."),
  ]);
  machine = opened;

  try {
    const jobTaskId = await machine.controller.commitPlan(planId, plan);
    await parkedIn(machine.harness, jobTaskId, "plan-gate");
    await machine.controller.start(planId, { by: "test" });
    await parkedIn(machine.harness, jobTaskId, "spec-gate");
    await machine.controller.approve(planId, { approved: true, note: "looks right" });
    await parkedIn(machine.harness, jobTaskId, "promote-gate");

    const greenTask = await taskOfKind(machine, "espec.green");
    const greenConversations = await ownedConversations(machine, greenTask.id);
    assert.equal(greenConversations.length, 2, "the retry branches GREEN's own conversation instead of starting a third");
    const first = greenConversations.find((record) => record.parent === undefined);
    assert.ok(first, "the first attempt's conversation is the fresh one");
    const second = greenConversations.find((record) => record.parent?.conversationId === first.id);
    assert.ok(second, "the second attempt forks the phase's own conversation");

    // The fork inherits the workspace (SandboxDoc.fork: "current") but writes no new sandbox document.
    const firstSandbox = await machine.harness.snapshot(SandboxDoc, first.id, BACKGROUND_CONTEXT);
    const secondSandbox = await machine.harness.snapshot(SandboxDoc, second.id, BACKGROUND_CONTEXT);
    assert.deepEqual(firstSandbox, secondSandbox, "the fork starts in the same workspace as the attempt it branched from");
    assert.deepEqual(secondSandbox?.ref, { kind: "worktree", path: worktree });

    // Each attempt admitted its submission under an attempt-scoped deterministic request id.
    const firstSubmission = await machine.root.commit(
      (tx) => tx.submissionByRequest(first.id, `espec.green:${planId}:1`),
      BACKGROUND_CONTEXT,
    );
    const secondSubmission = await machine.root.commit(
      (tx) => tx.submissionByRequest(second.id, `espec.green:${planId}:2`),
      BACKGROUND_CONTEXT,
    );
    assert.equal(firstSubmission?.status, "unanswered", "the failed run settled the first prompt unanswered");
    assert.equal(secondSubmission?.status, "done");

    // GREEN settles the attempt that answered; the supervisor records that conversation in the GREEN run.
    const record = await machine.harness.getTask(greenTask.id, BACKGROUND_CONTEXT);
    if (record?.state.status !== "terminal" || record.state.outcome.status !== "completed") {
      throw new Error("GREEN should complete on its second attempt");
    }
    assert.equal(record.state.outcome.result.attempt, 2);
    assert.equal(record.state.outcome.result.conversationId, second.id);
    assert.equal(record.state.outcome.result.requestId, `espec.green:${planId}:2`);

    const job = await machine.harness.snapshot(JobDoc, planId, BACKGROUND_CONTEXT);
    const greenRun = job?.runs.find((run) => run.phase === "green");
    assert.ok(greenRun);
    assert.equal(greenRun.attempt, 1, "attempts inside a phase are the phase task's checkpoint, not JobDoc fields (D2)");
    assert.equal(greenRun.conversationId, second.id);
    assert.equal(greenRun.requestId, `espec.green:${planId}:2`);
  } finally {
    await dispose(machine, sessionDir, worktree);
  }
});

test("an exhausted GREEN attempt budget settles a typed failure the supervisor parks on", async () => {
  const sessionDir = await mkdtemp(join(tmpdir(), "espec-green-exhausted-"));
  const worktree = await mkdtemp(join(tmpdir(), "espec-green-exhausted-worktree-"));
  const planId = "plan-green-exhausted";
  const plan = planFor(worktree);
  let machine: EspecMachine | undefined;

  const { machine: opened } = await open(sessionDir, worktree, [
    fauxAssistantMessage("Wrote tests/greet.test.ts; the suite fails as the plan requires."),
    fauxAssistantMessage("Partial implementation.", { stopReason: "error", errorMessage: "scripted model failure" }),
    fauxAssistantMessage("Still no answer.", { stopReason: "error", errorMessage: "scripted model failure" }),
  ]);
  machine = opened;

  try {
    const jobTaskId = await machine.controller.commitPlan(planId, plan);
    await parkedIn(machine.harness, jobTaskId, "plan-gate");
    await machine.controller.start(planId, { by: "test" });
    await parkedIn(machine.harness, jobTaskId, "spec-gate");
    await machine.controller.approve(planId, { approved: true, note: "looks right" });
    await parkedIn(machine.harness, jobTaskId, "needs-human");

    const job = await machine.harness.snapshot(JobDoc, planId, BACKGROUND_CONTEXT);
    assert.equal(job?.phase, "needs-human", "no GREEN answer means a human decides, not PROVE");
    assert.equal(job?.outcome, null);

    const greenTask = await taskOfKind(machine, "espec.green");
    assert.equal(greenTask.state.status, "terminal");
    assert.equal(greenTask.state.outcome.status, "failed");
    if (greenTask.state.outcome.status === "failed") {
      assert.match(greenTask.state.outcome.error.message, /was not answered/);
      assert.equal(greenTask.state.outcome.error.message.includes("attempt 2"), true);
    }

    const greenConversations = await ownedConversations(machine, greenTask.id);
    assert.equal(greenConversations.length, 2, "the budget spent exactly two attempts, the second a fork");
    const first = greenConversations.find((record) => record.parent === undefined);
    assert.ok(first);
    const second = greenConversations.find((record) => record.parent?.conversationId === first.id);
    assert.ok(second);
    assert.deepEqual(
      await machine.harness.snapshot(SandboxDoc, second.id, BACKGROUND_CONTEXT),
      await machine.harness.snapshot(SandboxDoc, first.id, BACKGROUND_CONTEXT),
      "both attempts ran in the same workspace",
    );
  } finally {
    await dispose(machine, sessionDir, worktree);
  }
});
