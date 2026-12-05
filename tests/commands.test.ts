import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { runApp } from "../src/app/app.ts";
import {
  dispatchCommand,
  parseCommand,
  routeEditorText,
  type CommandResult,
  type CommandRuntime,
  type HostCommand,
} from "../src/app/commands.ts";
import type { PlanTurn } from "../src/app/views/plan.ts";
import { buildPlanPrompt, loadPrompt, parseModel, type ConversationAgent } from "../src/execution/agent.ts";
import { openStore, type JobEntry, type Store } from "../src/runtime/store.ts";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  defaultWorkflowConfig,
  fakeAgent,
  prepareProject,
  waitForJobPhase,
  writeInStage,
} from "./helpers/workflow.ts";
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
