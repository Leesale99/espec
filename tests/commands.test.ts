import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";

import { createSubmitQueue, runApp } from "../src/app/app.ts";
import {
  dispatchCommand,
  parseCommand,
  routeEditorText,
  type CommandResult,
  type CommandRuntime,
  type HostCommand,
} from "../src/app/commands.ts";
import type { PlanTurn } from "../src/app/views/plan.ts";
import type { Attempt, Job } from "../src/domain/models.ts";
import { buildPlanPrompt, loadPrompt, parseModel, type ConversationAgent } from "../src/execution/agent/index.ts";
import { JobDoc, ProofDoc, openStore, type JobEntry, type Store } from "../src/runtime/store/index.ts";
import { proofIdFor, startJob } from "../src/workflow/job/index.ts";
import { promoteRequest, specApproval, stageRetry } from "../src/workflow/signals.ts";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  defaultWorkflowConfig,
  fakeAgent,
  prepareProject,
  refOid,
  seedPlan,
  sendSpecApproval,
  waitForJobPhase,
  waitForProof,
  writeInStage,
  type GitProject,
} from "./helpers/workflow.ts";
import { seedFakeJob } from "./helpers/fakeJob.ts";
import { tempProject } from "./helpers/project.ts";

function hostCommand(text: string): HostCommand {
  const parsed = parseCommand(text);
  assert.notEqual(parsed.kind, "text");
  return parsed as HostCommand;
}

async function openForCommands(t: TestContext): Promise<{ dir: string; store: Store }> {
  const dir = tempProject(t);
  const store = await openStore({ projectDir: dir });
  t.after(async () => {
    await store.close().catch(() => undefined);
  });
  return { dir, store };
}

function runtime(
  dir: string,
  store: Store,
  overrides: Partial<CommandRuntime> = {},
): CommandRuntime {
  return {
    projectDir: dir,
    store,
    config: defaultWorkflowConfig(),
    turns: [],
    ...overrides,
  };
}

test("parseCommand recognizes the three host commands and their argument shapes", () => {
  assert.deepEqual(parseCommand("/commit plan ship the M1 loop"), {
    kind: "commit-plan",
    goal: "ship the M1 loop",
  });
  assert.deepEqual(parseCommand("  /commit   plan   spaces   collapse "), {
    kind: "commit-plan",
    goal: "spaces collapse",
  });
  assert.deepEqual(parseCommand("/start"), { kind: "start" });
  assert.deepEqual(parseCommand("/start plan-9"), { kind: "start", planId: "plan-9" });
  assert.deepEqual(parseCommand("/approve"), { kind: "approve" });
  assert.deepEqual(parseCommand("/approve abc123"), { kind: "approve", specCommitOid: "abc123" });
});

test("parseCommand returns notice-shaped invalids for unknown and malformed input", () => {
  assert.deepEqual(parseCommand("/unknown"), { kind: "invalid", message: "unknown command: /unknown" });
  assert.deepEqual(parseCommand("/commit"), { kind: "invalid", message: "usage: /commit plan <goal ...>" });
  assert.deepEqual(parseCommand("/commit plan"), { kind: "invalid", message: "usage: /commit plan <goal ...>" });
  assert.deepEqual(parseCommand("/commit nope"), { kind: "invalid", message: "usage: /commit plan <goal ...>" });
  assert.deepEqual(parseCommand("/start one two"), { kind: "invalid", message: "usage: /start [planId]" });
  assert.deepEqual(parseCommand("/approve one two"), { kind: "invalid", message: "usage: /approve [specCommitOid]" });
});

test("parseCommand treats plain and empty text as conversation, not a command", () => {
  assert.deepEqual(parseCommand("write the plan"), { kind: "text", text: "write the plan" });
  assert.deepEqual(parseCommand("   "), { kind: "text", text: "" });
});

test("/commit plan delegates to the workflow's plan commit: a rev 1 Plan, transcript body, same notice", async (t) => {
  const { dir, store } = await openForCommands(t);
  const turns: PlanTurn[] = [
    { role: "user", text: "plan the first slice" },
    { role: "assistant", text: "here is the plan" },
  ];

  const result = await dispatchCommand(
    hostCommand("/commit plan ship one RED stage"),
    runtime(dir, store, {
      turns,
      newPlanId: () => "plan-fixed",
      now: () => new Date("2024-02-03T04:05:06.000Z"),
    }),
  );

  const expected = {
    planId: "plan-fixed",
    rev: 1,
    goal: "ship one RED stage",
    body: "user: plan the first slice\n\nassistant: here is the plan",
    createdAt: "2024-02-03T04:05:06.000Z",
  };

  // The delegation outcome: the workflow wrote the record, the command returned it.
  assert.equal(result.notice, "committed plan plan-fixed rev 1");
  assert.deepEqual(result.plan, expected);
  assert.deepEqual(await store.getPlan("plan-fixed"), expected);
  assert.deepEqual(await store.latestPlan(), expected);
});

test("/commit plan falls back to the goal when the conversation has no turns", async (t) => {
  const { dir, store } = await openForCommands(t);
  const result = await dispatchCommand(
    hostCommand("/commit plan goal only"),
    runtime(dir, store, { newPlanId: () => "plan-empty", turns: [] }),
  );

  assert.equal(result.plan?.body, "goal only");
  assert.equal((await store.getPlan("plan-empty"))?.body, "goal only");
});

test("/start binds the requested plan and defaults to the latest committed plan", async (t) => {
  const project = prepareProject(t);
  const store = await openStore({ projectDir: project.dir });
  t.after(async () => {
    await store.close().catch(() => undefined);
  });
  const agents = fakeAgent((request) => {
    writeInStage(request, "spec/one.md", "one\n");
    return "RED";
  });

  const commit = await dispatchCommand(
    hostCommand("/commit plan default plan"),
    runtime(project.dir, store, {
      agents,
      newPlanId: () => "plan-default",
      now: () => new Date("2024-03-03T00:00:00.000Z"),
    }),
  );
  assert.equal(commit.plan?.planId, "plan-default");

  const started = await dispatchCommand(hostCommand("/start"), runtime(project.dir, store, { agents }));
  assert.ok(started.started !== undefined);
  assert.equal(started.started.job.planId, "plan-default");
  assert.equal(started.started.job.rev, 1);
  await waitForJobPhase(store, started.started.taskId, "awaiting_spec");
});

test("/start surfaces SLOT_BUSY as a notice instead of throwing", async (t) => {
  const project = prepareProject(t);
  const store = await openStore({ projectDir: project.dir });
  t.after(async () => {
    await store.close().catch(() => undefined);
  });
  const agents = fakeAgent((request) => {
    writeInStage(request, "spec/one.md", "one\n");
    return "RED";
  });

  await dispatchCommand(
    hostCommand("/commit plan live job"),
    runtime(project.dir, store, { agents, newPlanId: () => "plan-live" }),
  );
  const first = await dispatchCommand(hostCommand("/start plan-live"), runtime(project.dir, store, { agents }));
  assert.ok(first.started !== undefined);

  const second = await dispatchCommand(hostCommand("/start plan-live"), runtime(project.dir, store, { agents }));
  assert.match(second.notice, /SLOT_BUSY/);
  assert.equal(second.started, undefined);
});

test("/approve signals the current attempt with its captured OID by default", async (t) => {
  const project = prepareProject(t);
  const store = await openStore({ projectDir: project.dir });
  t.after(async () => {
    await store.close().catch(() => undefined);
  });
  const agents = fakeAgent((request) => {
    writeInStage(request, "spec/one.md", "one\n");
    return "RED";
  });

  await dispatchCommand(
    hostCommand("/commit plan approve me"),
    runtime(project.dir, store, { agents, newPlanId: () => "plan-approve" }),
  );
  const started = await dispatchCommand(hostCommand("/start"), runtime(project.dir, store, { agents }));
  assert.ok(started.started !== undefined);

  const waiting = (await waitForJobPhase(store, started.started.taskId, "awaiting_spec")) as {
    attempts: { taskId: string; capturedOid?: string }[];
  };
  const attempt = waiting.attempts[0];
  assert.ok(attempt?.capturedOid !== undefined);

  const approved = await dispatchCommand(hostCommand("/approve"), runtime(project.dir, store, { agents }));
  assert.match(approved.notice, /spec approval delivered/);

  const green = (await waitForJobPhase(store, started.started.taskId, "green")) as {
    attempts: { capturedOid?: string }[];
  };
  assert.equal(green.attempts[0]?.capturedOid, attempt.capturedOid);
});

test("the editor route never submits command text to a model", async () => {
  const commandInputs = [
    "/commit plan do the thing",
    "/start",
    "/start plan-1",
    "/approve",
    "/approve abc123",
    "/commit",
    "/commit nope",
    "/start one two",
    "/approve one two",
    "/unknown",
  ];

  for (const input of commandInputs) {
    let submits = 0;
    let dispatches = 0;
    const route = await routeEditorText(input, {
      async dispatch(): Promise<CommandResult> {
        dispatches++;
        return { notice: "ok" };
      },
      async submitPlan(): Promise<string> {
        submits++;
        return "model answer";
      },
    });

    assert.equal(route.kind, "command", `${input} must be a command`);
    assert.equal(submits, 0, `${input} must not reach the model`);
    assert.equal(dispatches, 1, `${input} must reach the dispatcher`);
  }

  let planSubmits = 0;
  let planDispatches = 0;
  const plain = await routeEditorText("write the plan", {
    async dispatch(): Promise<CommandResult> {
      planDispatches++;
      return { notice: "unexpected" };
    },
    async submitPlan(text: string): Promise<string> {
      planSubmits++;
      assert.equal(text, "write the plan");
      return "the plan";
    },
  });
  assert.deepEqual(plain, { kind: "plan", reply: "the plan" });
  assert.equal(planSubmits, 1);
  assert.equal(planDispatches, 0);

  const empty = await routeEditorText("   ", {
    async dispatch(): Promise<CommandResult> {
      planDispatches++;
      return { notice: "unexpected" };
    },
    async submitPlan(): Promise<string> {
      planSubmits++;
      return "unexpected";
    },
  });
  assert.deepEqual(empty, { kind: "empty" });
  assert.equal(planSubmits, 1);
  assert.equal(planDispatches, 0);
});

test("M1 demo: plan → /start → RED → checks.red → capture → awaiting_spec → /approve → GREEN → proved", async (t) => {
  const project = prepareProject(t);
  writeFileSync(join(project.dir, "prompts", "plan.md"), "Conversation:\n{{transcript}}\nOperator: {{message}}\n");
  const planCalls: string[] = [];
  const planResponder: ConversationAgent = async (request) => {
    planCalls.push(request.prompt);
    return { output: "Plan: add a new spec and a failing test." };
  };
  const stageCalls: string[] = [];
  const agents = fakeAgent((request) => {
    stageCalls.push(request.role);
    if (request.role === "red") {
      writeInStage(request, "spec/new-spec.md", "approved spec\n");
      return "RED wrote the spec";
    }
    return "GREEN implemented the goal";
  });

  let startedTaskId = 0;
  let liveEntry: JobEntry | undefined;

  await runApp({
    projectDir: project.dir,
    agents,
    planResponder,
    newPlanId: () => "plan-demo",
    now: () => new Date("2024-04-05T06:07:08.000Z"),
    run: async (session) => {
      const turns: PlanTurn[] = [];
      const commandRuntime = (): CommandRuntime => ({
        projectDir: session.projectDir,
        store: session.store,
        config: session.config,
        agents,
        turns: turns.slice(),
        newPlanId: session.newPlanId,
        now: session.now,
      });

      const route = (text: string) =>
        routeEditorText(text, {
          dispatch: (command) => dispatchCommand(command, commandRuntime()),
          submitPlan: async (message) => {
            const prior = turns.slice();
            turns.push({ role: "user", text: message });
            const template = loadPrompt(session.projectDir, session.config.prompts.plan);
            const result = await planResponder({
              prompt: buildPlanPrompt(template, prior, message),
              cwd: session.projectDir,
              model: parseModel(session.config.model),
            });
            turns.push({ role: "assistant", text: result.output });
            return result.output;
          },
        });

      const planned = await route("write the plan for the M1 loop");
      assert.equal(planned.kind, "plan");
      assert.equal(planCalls.length, 1);
      assert.match(planCalls[0] ?? "", /write the plan for the M1 loop/);

      const committed = await route("/commit plan ship the M1 loop");
      assert.equal(committed.kind, "command");
      assert.equal(committed.kind === "command" ? committed.result.plan?.planId : undefined, "plan-demo");

      const stored = await session.store.getPlan("plan-demo");
      assert.ok(stored !== undefined);
      assert.match(stored.body, /user: write the plan for the M1 loop/);
      assert.match(stored.body, /assistant: Plan: add a new spec/);

      const started = await route("/start");
      assert.equal(started.kind, "command");
      const job = started.kind === "command" ? started.result.started : undefined;
      assert.ok(job !== undefined);
      startedTaskId = job.taskId;

      const waiting = (await waitForJobPhase(session.store, job.taskId, "awaiting_spec")) as {
        attempts: ({ capturedOid?: string })[];
      };
      liveEntry = await session.store.currentJob();
      assert.equal(liveEntry?.job.phase, "awaiting_spec");
      assert.equal(typeof waiting.attempts[0]?.capturedOid, "string");

      const approved = await route("/approve");
      assert.equal(approved.kind, "command");
      assert.match(approved.kind === "command" ? approved.result.notice : "", /delivered/);

      await waitForJobPhase(session.store, job.taskId, "proved");
    },
  });

  assert.deepEqual(stageCalls, ["red", "green"], "the M2 loop runs GREEN after /approve");
  assert.ok(startedTaskId > 0);
  assert.equal(liveEntry?.job.phase, "awaiting_spec");
});

/* -------------------------------------------------------------------------- */
/* §6 structural: the Phase 4 host commands                                   */
/* -------------------------------------------------------------------------- */

const FAIL = [process.execPath, "-e", "process.exit(1)"];

interface HarnessSpy {
  readonly harness: Harness;
  readonly signals: { readonly token: unknown; readonly key: string; readonly value: unknown }[];
  readonly aborted: number[];
}

/**
 * Wrap the real harness and observe the two verbs a command may use: `signal`
 * (deliver one decision) and `abortTask` (ask the harness to abort). The wrapper
 * records and answers, but never delivers, so a command's own writes — if any —
 * are the only ones observable after it returns.
 */
function spyHarness(harness: Harness): HarnessSpy {
  const signals: { token: unknown; key: string; value: unknown }[] = [];
  const aborted: number[] = [];
  const proxy = new Proxy(harness, {
    get(target, property) {
      if (property === "signal") {
        return async (_taskId: unknown, token: unknown, key: string, value: unknown) => {
          signals.push({ token, key, value });
          return "delivered";
        };
      }
      if (property === "abortTask") {
        return async (taskId: unknown) => {
          aborted.push(Number(taskId));
          return "marked";
        };
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
  return { harness: proxy as Harness, signals, aborted };
}

/** What a command may never change: the checkpoint, the session Proof, and the branch. */
async function durableState(store: Store, projectDir: string, taskId: number, jobId: string) {
  return {
    checkpoint: await store.harness.snapshot(JobDoc, taskId as never, BACKGROUND_CONTEXT),
    proof: await store.getProof(jobId),
    branch: refOid(projectDir, "refs/heads/main"),
  };
}

async function openWorkflowForCommands(
  t: TestContext,
  config = defaultWorkflowConfig(),
): Promise<{ project: GitProject; store: Store; planId: string }> {
  const project = prepareProject(t, config);
  const store = await openStore({ projectDir: project.dir });
  t.after(async () => {
    await store.close().catch(() => undefined);
  });
  const plan = await seedPlan(store, { planId: "plan-commands" });
  return { project, store, planId: plan.planId };
}

/** The RED-only agent the approval test needs: one spec write, then stop. */
function redOnlyAgent() {
  return fakeAgent((request) => {
    writeInStage(request, "spec/one.md", "one\n");
    return "RED wrote the spec";
  });
}

test("§6 structural: no host command path submits editor text to a model", async (t) => {
  const { dir, store } = await openForCommands(t);
  const hostCommands = [
    "/commit plan ship one slice",
    "/start",
    "/start plan-1",
    "/approve",
    "/approve abc123",
    "/promote",
    "/promote abc123",
    "/retry red",
    "/retry green --note try again",
    "/abort",
  ];

  const spy = spyHarness(store.harness);

  for (const input of hostCommands) {
    let submits = 0;
    let dispatches = 0;
    const route = await routeEditorText(input, {
      async dispatch(command): Promise<CommandResult> {
        dispatches++;
        return dispatchCommand(
          command,
          runtime(dir, { ...store, harness: spy.harness }, { agents: fakeAgent(() => "never a model") }),
        );
      },
      async submitPlan(): Promise<string> {
        submits++;
        return "model answer";
      },
    });

    assert.equal(route.kind, "command", `${input} must be a command`);
    assert.equal(submits, 0, `${input} must not reach the model`);
    assert.equal(dispatches, 1, `${input} must reach the dispatcher`);
    // Nothing here is a signal-only command with a live job: `/commit plan` and
    // `/start` never signal or abort, and the rest have nothing to act on.
    assert.deepEqual(spy.signals, [], `${input} must not deliver a signal`);
    assert.deepEqual(spy.aborted, [], `${input} must not abort a task`);
  }
});

test("§6 structural: signal-only commands deliver one signal and write nothing else", async (t) => {
  await t.test("/approve delivers the spec approval for the attempt key", async (t) => {
    const { project, store, planId } = await openWorkflowForCommands(t);
    const started = await startJob(store, planId, { agents: redOnlyAgent() });
    const waiting = (await waitForJobPhase(store, started.taskId, "awaiting_spec")) as unknown as Job;
    const attempt = waiting.attempts[0];
    assert.ok(attempt !== undefined);

    const before = await durableState(store, project.dir, started.taskId, waiting.jobId);
    const spy = spyHarness(store.harness);
    const result = await dispatchCommand(
      { kind: "approve" },
      runtime(project.dir, { ...store, harness: spy.harness }),
    );

    assert.equal(result.notice, `spec approval delivered for ${waiting.jobId} attempt ${attempt.taskId}`);
    assert.deepEqual(spy.aborted, [], "/approve never aborts");
    assert.equal(spy.signals.length, 1, "/approve delivers exactly one signal");
    const call = spy.signals[0];
    assert.equal(call?.token, specApproval);
    assert.equal(call?.key, attempt.taskId, "keyed by the RED attempt's task id");
    assert.deepEqual(call?.value, { specCommitOid: attempt.capturedOid });
    assert.deepEqual(await durableState(store, project.dir, started.taskId, waiting.jobId), before);
  });

  await t.test("/promote delivers the promote request for the proof key", async (t) => {
    const { project, store, planId } = await openWorkflowForCommands(t);
    const agents = fakeAgent((request) => {
      if (request.role === "red") {
        writeInStage(request, "spec/new-spec.md", "new spec\n");
        return "RED wrote the spec";
      }
      writeInStage(request, "src/impl.ts", "export const impl = 1;\n");
      return "GREEN implemented it";
    });
    const started = await startJob(store, planId, { agents });
    const waiting = (await waitForJobPhase(store, started.taskId, "awaiting_spec")) as unknown as Job;
    const red = waiting.attempts[0] as Attempt;
    await sendSpecApproval(store, started.taskId, { taskId: red.taskId, capturedOid: String(red.capturedOid) });
    const proved = (await waitForJobPhase(store, started.taskId, "proved")) as unknown as Job;
    const proof = await waitForProof(store, proved.jobId);

    const before = await durableState(store, project.dir, started.taskId, proved.jobId);
    assert.equal(before.branch, project.baselineOid, "the command runs before the workflow wakes");

    const spy = spyHarness(store.harness);
    const result = await dispatchCommand(
      { kind: "promote" },
      runtime(project.dir, { ...store, harness: spy.harness }),
    );

    assert.equal(result.notice, `promote delivered for ${proved.jobId} proof ${proofIdFor(proved)}`);
    assert.deepEqual(spy.aborted, [], "/promote never aborts");
    assert.equal(spy.signals.length, 1, "/promote delivers exactly one signal");
    const call = spy.signals[0];
    assert.equal(call?.token, promoteRequest);
    assert.equal(call?.key, proof.proofId, "keyed by the proof id, the sleep's single-use key");
    assert.deepEqual(call?.value, { candidateOid: proof.candidateOid });
    assert.deepEqual(await durableState(store, project.dir, started.taskId, proved.jobId), before);
  });

  await t.test("/retry delivers the stage retry for the failed attempt key", async (t) => {
    const config = defaultWorkflowConfig({ checks: { red: [FAIL], prove: [[process.execPath, "-e", "process.exit(0)"]] } });
    const { project, store, planId } = await openWorkflowForCommands(t, config);
    const started = await startJob(store, planId, { agents: redOnlyAgent() });
    const parked = (await waitForJobPhase(store, started.taskId, "needs_human")) as unknown as Job;
    const failed = parked.attempts.at(-1);
    assert.ok(failed !== undefined);

    const before = await durableState(store, project.dir, started.taskId, parked.jobId);
    const spy = spyHarness(store.harness);
    const result = await dispatchCommand(
      { kind: "retry", stage: "red", note: "tighten the spec" },
      runtime(project.dir, { ...store, harness: spy.harness }),
    );

    assert.equal(result.notice, `retry delivered for ${parked.jobId} attempt ${failed.taskId}`);
    assert.deepEqual(spy.aborted, [], "/retry never aborts");
    assert.equal(spy.signals.length, 1, "/retry delivers exactly one signal");
    const call = spy.signals[0];
    assert.equal(call?.token, stageRetry);
    assert.equal(call?.key, failed.taskId, "keyed by the failed attempt's task id");
    assert.deepEqual(call?.value, { stage: "red", note: "tighten the spec" });
    assert.deepEqual(await durableState(store, project.dir, started.taskId, parked.jobId), before);
  });

  await t.test("/abort asks the harness to abort and never signals", async (t) => {
    const { project, store, planId } = await openWorkflowForCommands(t);
    const started = await startJob(store, planId, { agents: redOnlyAgent() });
    const waiting = (await waitForJobPhase(store, started.taskId, "awaiting_spec")) as unknown as Job;

    const before = await durableState(store, project.dir, started.taskId, waiting.jobId);
    const spy = spyHarness(store.harness);
    const result = await dispatchCommand({ kind: "abort" }, runtime(project.dir, { ...store, harness: spy.harness }));

    assert.equal(result.notice, `abort marked for job ${waiting.jobId}`);
    assert.deepEqual(spy.signals, [], "/abort never delivers a signal");
    assert.deepEqual(spy.aborted, [started.taskId], "/abort asks the harness to abort the job task");
    assert.deepEqual(await durableState(store, project.dir, started.taskId, waiting.jobId), before);
  });
});

test("editor submissions are serialized: a second command waits for the first", async () => {
  const order: string[] = [];
  let release!: () => void;
  const firstRuns = new Promise<void>((resolve) => {
    release = resolve;
  });

  const enqueue = createSubmitQueue(async (text) => {
    order.push(`start ${text}`);
    if (text === "one") await firstRuns;
    order.push(`end ${text}`);
  });

  enqueue("one");
  enqueue("two");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(order, ["start one"], "the second submission must not start while the first is pending");

  release();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(order, ["start one", "end one", "start two", "end two"]);
});

test("/approve requires awaiting_spec and names the recovery instead of signalling", async (t) => {
  const dir = tempProject(t);
  const store = await openStore({ projectDir: dir });
  t.after(async () => {
    await store.close().catch(() => undefined);
  });
  const seeded = await seedFakeJob(store, {
    phase: "needs_human",
    reason: "spec approval mismatch: approved bad, captured good; recovery: /retry red",
    attempts: [
      { taskId: "red-1", stage: "red", dir: ".espec/work/job-1/red-1", capturedOid: "a".repeat(40) },
    ],
  });

  const spy = spyHarness(store.harness);
  const result = await dispatchCommand(
    { kind: "approve" },
    runtime(dir, { ...store, harness: spy.harness }),
  );

  assert.equal(
    result.notice,
    `job ${seeded.job.jobId} is needs_human; /approve waits for awaiting_spec; recovery: /retry red`,
  );
  assert.deepEqual(spy.signals, [], "a phase refusal never sends a signal");
});

test("/approve keys the latest RED attempt even when a later GREEN attempt exists", async (t) => {
  const dir = tempProject(t);
  const store = await openStore({ projectDir: dir });
  t.after(async () => {
    await store.close().catch(() => undefined);
  });
  const seed = await seedFakeJob(store, {
    phase: "awaiting_spec",
    attempts: [
      { taskId: "red-key", stage: "red", dir: ".espec/work/job-1/red-1", capturedOid: "a".repeat(40) },
      { taskId: "green-key", stage: "green", dir: ".espec/work/job-1/green-1" },
    ],
  });

  const spy = spyHarness(store.harness);
  const result = await dispatchCommand(
    { kind: "approve" },
    runtime(dir, { ...store, harness: spy.harness }),
  );

  assert.equal(result.notice, `spec approval delivered for ${seed.job.jobId} attempt red-key`);
  assert.equal(spy.signals.length, 1);
  assert.equal(spy.signals[0]?.key, "red-key", "a GREEN attempt is never an approval key");
  assert.deepEqual(spy.signals[0]?.value, { specCommitOid: "a".repeat(40) });
});

test("/approve refuses a mistyped OID before it spends the key", async (t) => {
  const dir = tempProject(t);
  const store = await openStore({ projectDir: dir });
  t.after(async () => {
    await store.close().catch(() => undefined);
  });
  const captured = "a".repeat(40);
  const seed = await seedFakeJob(store, {
    phase: "awaiting_spec",
    attempts: [{ taskId: "red-1", stage: "red", dir: ".espec/work/job-1/red-1", capturedOid: captured }],
  });

  const spy = spyHarness(store.harness);
  const result = await dispatchCommand(
    { kind: "approve", specCommitOid: "b".repeat(40) },
    runtime(dir, { ...store, harness: spy.harness }),
  );

  assert.match(result.notice, new RegExp(`captured spec ${captured}`));
  assert.match(result.notice, new RegExp(`/approve ${captured}`));
  assert.deepEqual(spy.signals, [], "nothing was sent, so the single-use key survives");
  assert.equal(seed.job.phase, "awaiting_spec");
});

test("/promote refuses a mistyped candidate OID before it spends the key", async (t) => {
  const dir = tempProject(t);
  const store = await openStore({ projectDir: dir });
  t.after(async () => {
    await store.close().catch(() => undefined);
  });

  const seeded = await seedFakeJob(store, {
    phase: "proved",
    attempts: [
      { taskId: "red-1", stage: "red", dir: ".espec/work/job-1/red-1", capturedOid: "a".repeat(40) },
      {
        taskId: "green-1",
        stage: "green",
        dir: ".espec/work/job-1/green-1",
        capturedOid: "c".repeat(40),
      },
    ],
  });
  const root = await store.harness.root(BACKGROUND_CONTEXT);
  await root.commit(async (tx) => {
    const draft = await tx.doc(ProofDoc, seeded.job.jobId, seeded.job.jobId);
    assignJson(draft, {
      proofId: `${seeded.job.jobId}-green-1`,
      jobId: seeded.job.jobId,
      specCommitOid: "a".repeat(40),
      candidateOid: "c".repeat(40),
      baselineOid: seeded.job.baselineOid,
      checks: [],
      verdict: "passed",
    });
  }, BACKGROUND_CONTEXT);

  const spy = spyHarness(store.harness);
  const result = await dispatchCommand(
    { kind: "promote", candidateOid: "d".repeat(40) },
    runtime(dir, { ...store, harness: spy.harness }),
  );

  assert.match(result.notice, /is not the proven candidate/);
  assert.match(result.notice, /\/promote c{40} or \/retry green/);
  assert.deepEqual(spy.signals, [], "nothing was sent, so the single-use key survives");
});

function assignJson(target: object, value: object): void {
  const record = target as Record<string, unknown>;
  for (const [key, entry] of Object.entries(value)) record[key] = entry;
}
