/**
 * The composition root, end to end: the real controller verbs, a real locked SQLite session, and the real
 * environment callback over a scripted command runner.
 *
 * Why: changes 1–3 proved the workflow on in-test verb helpers and memory storage. This suite exercises the
 * admission zone exactly as a host will — `openEspec()` → `controller.*` — so the contract that only
 * `src/composition/` opens storage, takes the lock, delivers signals, and admits plans is proven by use, not
 * only by the guards. The durability case closes and reopens the same database, because a parked gate and its
 * receipts surviving a process boundary is the whole point of the engine.
 *
 * Depends on: the composition barrel (the only surface a client gets), the state vocabulary for reads, and
 * the installed pi-durable/pi-ai surfaces. Tests may reach the Harness for observation; clients would use
 * watches, but the suite needs deterministic waiting.
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels, fauxAssistantMessage, fauxProvider, type FauxResponseStep } from "@earendil-works/pi-ai";
import type { Conversation, Harness, TaskGraphNode, TaskId } from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import {
  createSandboxEnvironment,
  openEspec,
  openSession,
  PlanAlreadyCommittedError,
  PlanValidationError,
  SessionLockedError,
  UnknownPlanError,
  WrongGateError,
  type EspecMachine,
} from "../src/composition/index.ts";
import {
  GateDecision,
  JobDoc,
  PlanDoc,
  PlanEvent,
  ProofDoc,
  SandboxDoc,
  planSignalKey,
  type PlanContent,
} from "../src/state/index.ts";

const FAUX_MODEL = { provider: "faux", modelId: "faux-1" } as const;

const PLAN: PlanContent = {
  summary: "Add a greeting helper and cover it with a test.",
  steps: [
    { action: "Add greet(name) to src/greet.ts", files: ["src/greet.ts"] },
    { action: "Assert greet output in tests/greet.test.ts", files: ["tests/greet.test.ts"] },
  ],
  capture: { command: "pnpm test" },
  // PROVE runs the plan's declared suite; here it only has to pass so the supervisor reaches the promote gate.
  prove: [{ name: "tests", command: "pnpm prove" }],
  workspace: "/workspace/plan-greeting",
};

/**
 * A command runner whose capture command spends one TAP failure per call, so RED captures on its first attempt,
 * while every other command (PROVE's declared check) passes.
 */
function scriptedEnv(cwd: string): ExecutionEnv {
  return {
    id: "espec-composition-test-env",
    cwd,
    exec: async (
      command: string | readonly string[],
      options: unknown,
      context: Parameters<ExecutionEnv["exec"]>[2],
    ) => {
      const text = Array.isArray(command) ? command.join(" ") : command;
      const output = options as
        | { onOutput?: (text: string, ctx: typeof context, info: { stream: "stdout" | "stderr" }) => void }
        | undefined;
      const failing = text === "pnpm test";
      output?.onOutput?.(
        failing ? "not ok 1 - greet returns a greeting\n" : "ok 1 - greet returns a greeting\n",
        context,
        { stream: "stdout" },
      );
      return { ok: true as const, value: { exitCode: failing ? 1 : 0 } };
    },
  } as unknown as ExecutionEnv;
}

type Opened = {
  machine: EspecMachine;
  /** Every workspace path the environment callback was asked to realize. */
  envPaths: string[];
};

/** Open the real machine over a real session directory, with the faux model and the scripted command runner. */
async function openMachine(
  sessionDir: string,
  responses: readonly FauxResponseStep[] = [],
  now?: () => number,
  factory?: (path: string) => ExecutionEnv,
): Promise<Opened> {
  const faux = fauxProvider();
  faux.setResponses([...responses]);
  const models = createModels();
  models.setProvider(faux.provider);
  const envPaths: string[] = [];
  const machine = await openEspec({
    sessionDir,
    models,
    context: BACKGROUND_CONTEXT,
    agent: { model: FAUX_MODEL },
    ...(now === undefined ? {} : { now }),
    environment: (ref) => {
      assert.equal(ref.kind, "worktree", "this host realizes worktree refs only");
      envPaths.push(ref.path);
      return (factory ?? scriptedEnv)(ref.path);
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

/** All root-conversation entries, oldest first. */
async function rootEntries(machine: EspecMachine) {
  const page = await machine.root.entries({ order: "ascending" }, 200, undefined, BACKGROUND_CONTEXT);
  return page.items;
}

async function dispose(machine: EspecMachine | undefined, dir: string): Promise<void> {
  await machine?.close();
  await rm(dir, { recursive: true, force: true });
}

test("the controller admits a plan, drives RED to the spec gate, and freezes the approved plan", async () => {
  const dir = await mkdtemp(join(tmpdir(), "espec-composition-"));
  const planId = "plan-greeting";
  const { machine, envPaths } = await openMachine(dir, [
    fauxAssistantMessage("Wrote tests/greet.test.ts; the suite fails as the plan requires."),
    fauxAssistantMessage("Implemented greet; the suite is green."),
  ]);

  try {
    const jobTaskId = await machine.controller.commitPlan(planId, PLAN);
    await parkedIn(machine.harness, jobTaskId, "plan-gate");

    const committedPlan = await machine.harness.snapshot(PlanDoc, planId, BACKGROUND_CONTEXT);
    assert.equal(committedPlan?.jobTaskId, jobTaskId, "PlanDoc is the planId → jobTaskId signal index");
    assert.deepEqual(committedPlan?.plan, PLAN);
    const admittedJob = await machine.harness.snapshot(JobDoc, planId, BACKGROUND_CONTEXT);
    assert.equal(admittedJob?.phase, "plan-gate", "admission leaves the supervisor parked before any work");

    assert.equal(await machine.controller.start(planId, { by: "test" }), "delivered");
    await parkedIn(machine.harness, jobTaskId, "spec-gate");

    const job = await machine.harness.snapshot(JobDoc, planId, BACKGROUND_CONTEXT);
    assert.equal(job?.phase, "spec-gate");
    assert.equal(job?.gates.start?.key, planSignalKey(planId));
    assert.equal(job?.gates.start?.by, "test");
    const redRun = job?.runs[0];
    assert.ok(redRun, "the JobDoc registers the RED run");
    assert.equal(redRun.phase, "red");
    assert.equal(redRun.requestId, `espec.red:${planId}:1`);
    assert.ok(redRun.conversationId !== undefined, "the RED phase hands its conversation up in the outcome");
    assert.ok(
      envPaths.includes(PLAN.workspace ?? ""),
      "the environment callback resolved the plan's workspace from the SandboxDoc RED wrote",
    );

    const sandbox = await machine.harness.snapshot(SandboxDoc, redRun.conversationId, BACKGROUND_CONTEXT);
    assert.deepEqual(sandbox?.ref, { kind: "worktree", path: PLAN.workspace }, "the plan's workspace reached the phase conversation");

    assert.equal(await machine.controller.approve(planId, { approved: true, note: "looks right" }), "delivered");
    await parkedIn(machine.harness, jobTaskId, "promote-gate");

    const approved = await machine.harness.snapshot(JobDoc, planId, BACKGROUND_CONTEXT);
    assert.equal(approved?.gates.specApproval?.approved, true);
    assert.equal(approved?.gates.specApproval?.note, "looks right");
    assert.deepEqual(approved?.approvedPlan?.plan, PLAN, "approval freezes the plan verbatim");
    assert.equal(approved?.approvedPlan?.key, planSignalKey(planId));

    const entries = await rootEntries(machine);
    assert.deepEqual(
      entries.filter(GateDecision.is).map((entry) => entry.data.verb),
      ["start", "approve"],
      "every gate verb is one GateDecision entry",
    );
    assert.deepEqual(
      entries.filter(PlanEvent.is).map((entry) => entry.data.event),
      ["committed"],
    );
  } finally {
    await dispose(machine, dir);
  }
});

test("the environment callback fails closed without a SandboxDoc ref", async () => {
  const dir = await mkdtemp(join(tmpdir(), "espec-composition-env-"));
  const { machine } = await openMachine(dir);

  try {
    const resolver = createSandboxEnvironment();
    const conversation: Conversation = await machine.harness.createConversation(
      { ownership: { kind: "ownerless" } },
      BACKGROUND_CONTEXT,
    );
    // No SandboxDoc at all: an absent document is the same "not resolved yet" as a null ref.
    const absent = await resolver(
      { conversationId: conversation.id, read: machine.harness },
      BACKGROUND_CONTEXT,
    );
    assert.equal(absent, undefined, "no SandboxDoc → no environment → tools fail closed");

    // A materialized document whose ref is still null must fail closed too.
    await conversation.commit(async (tx) => {
      const sandbox = await tx.doc(SandboxDoc, conversation.id);
      sandbox.createdAt = 1;
    }, BACKGROUND_CONTEXT);
    const unresolved = await resolver(
      { conversationId: conversation.id, read: machine.harness },
      BACKGROUND_CONTEXT,
    );
    assert.equal(unresolved, undefined, "a null ref never falls through to the host filesystem");

    // A resolved worktree gets the real Node environment, which implements the required FileSystem.flushDir.
    await conversation.commit(async (tx) => {
      const sandbox = await tx.doc(SandboxDoc, conversation.id);
      sandbox.ref = { kind: "worktree", path: dir };
      sandbox.createdAt = 2;
    }, BACKGROUND_CONTEXT);
    const resolved = await resolver(
      { conversationId: conversation.id, read: machine.harness },
      BACKGROUND_CONTEXT,
    );
    assert.ok(resolved, "a worktree ref resolves an environment");
    assert.equal(resolved.cwd, dir);
    assert.equal(typeof resolved.flushDir, "function", "the real environment flushes directories");
  } finally {
    await dispose(machine, dir);
  }
});

test("approve before start is refused instead of latching for the spec gate", async () => {
  const dir = await mkdtemp(join(tmpdir(), "espec-composition-early-approve-"));
  const planId = "plan-early-approve";
  const { machine } = await openMachine(dir, [
    fauxAssistantMessage("Wrote tests/greet.test.ts; the suite fails as the plan requires."),
    fauxAssistantMessage("Implemented greet; the suite is green."),
  ]);

  try {
    const jobTaskId = await machine.controller.commitPlan(planId, PLAN);
    await parkedIn(machine.harness, jobTaskId, "plan-gate");

    // The engine stores a signal for a non-sleeping task rather than refusing it. Before the verb validation this
    // approval would have woken the spec gate later, without a human ever seeing RED's evidence.
    await assert.rejects(
      machine.controller.approve(planId, { approved: true }),
      (error: unknown) => {
        assert.ok(error instanceof WrongGateError);
        assert.equal(error.verb, "approve");
        assert.equal(error.expected, "spec-gate");
        assert.equal(error.actual, "plan-gate");
        return true;
      },
    );
    assert.deepEqual(
      (await rootEntries(machine)).filter(GateDecision.is),
      [],
      "a rejected verb neither delivers its signal nor appends a decision entry",
    );

    // The correct sequence still works, and only the delivered verbs left evidence.
    assert.equal(await machine.controller.start(planId, { by: "test" }), "delivered");
    await parkedIn(machine.harness, jobTaskId, "spec-gate");
    assert.equal(await machine.controller.approve(planId, { approved: true }), "delivered");
    await parkedIn(machine.harness, jobTaskId, "promote-gate");
    assert.deepEqual(
      (await rootEntries(machine)).filter(GateDecision.is).map((entry) => entry.data.verb),
      ["start", "approve"],
      "only the two delivered gates are journaled",
    );
  } finally {
    await dispose(machine, dir);
  }
});

test("promote before approve is refused at the spec gate", async () => {
  const dir = await mkdtemp(join(tmpdir(), "espec-composition-early-promote-"));
  const planId = "plan-early-promote";
  const { machine } = await openMachine(dir, [
    fauxAssistantMessage("Wrote tests/greet.test.ts; the suite fails as the plan requires."),
    fauxAssistantMessage("Implemented greet; the suite is green."),
  ]);

  try {
    const jobTaskId = await machine.controller.commitPlan(planId, PLAN);
    await parkedIn(machine.harness, jobTaskId, "plan-gate");
    assert.equal(await machine.controller.start(planId, { by: "test" }), "delivered");
    await parkedIn(machine.harness, jobTaskId, "spec-gate");

    await assert.rejects(
      machine.controller.promote(planId, { by: "test" }),
      (error: unknown) => {
        assert.ok(error instanceof WrongGateError);
        assert.equal(error.verb, "promote");
        assert.equal(error.expected, "promote-gate");
        assert.equal(error.actual, "spec-gate");
        return true;
      },
    );
    assert.deepEqual(
      (await rootEntries(machine)).filter(GateDecision.is).map((entry) => entry.data.verb),
      ["start"],
      "the refused promotion appended no decision entry",
    );

    assert.equal(await machine.controller.approve(planId, { approved: true }), "delivered");
    await parkedIn(machine.harness, jobTaskId, "promote-gate");
    assert.equal(await machine.controller.promote(planId, { by: "test" }), "delivered");
    const entries = (await rootEntries(machine)).filter(GateDecision.is).map((entry) => entry.data.verb);
    assert.deepEqual(entries, ["start", "approve", "promote"], "the gate accepts the verb once it is parked there");
  } finally {
    await dispose(machine, dir);
  }
});

test("an environment factory that throws fails the check closed instead of faulting its task", async () => {
  const dir = await mkdtemp(join(tmpdir(), "espec-composition-env-throw-"));
  const planId = "plan-env-throw";
  let failing = false;
  const { machine } = await openMachine(
    dir,
    [
      fauxAssistantMessage("Wrote tests/greet.test.ts; the suite fails as the plan requires."),
      fauxAssistantMessage("Implemented greet; the suite is green."),
    ],
    undefined,
    (path) => {
      if (failing) throw new Error("environment factory exploded");
      return scriptedEnv(path);
    },
  );

  try {
    const jobTaskId = await machine.controller.commitPlan(planId, PLAN);
    await parkedIn(machine.harness, jobTaskId, "plan-gate");
    await machine.controller.start(planId, { by: "test" });
    await parkedIn(machine.harness, jobTaskId, "spec-gate");

    // RED's capture resolved an environment; from approval on, the factory throws whenever a task asks for one.
    failing = true;
    await machine.controller.approve(planId, { approved: true });
    await parkedIn(machine.harness, jobTaskId, "needs-human");

    const page = await machine.root.commit((tx) => tx.scanTasks({}, 128), BACKGROUND_CONTEXT);
    const check = page.items.find((record) => record.kind === "espec.check.command");
    assert.ok(check, "PROVE created the command check");
    assert.equal(check.state.status, "terminal");
    if (check.state.status !== "terminal") throw new Error("the check should settle");
    assert.equal(check.state.outcome.status, "failed", "the check settles its typed failure, not a faulted task");
    if (check.state.outcome.status !== "failed") throw new Error("the check should fail closed");
    assert.equal(
      check.state.outcome.error.message,
      "The phase conversation has no environment, so the check command cannot run.",
    );
    assert.equal(check.restarts, undefined, "the check did not enter a crash/restart loop");

    const proof = await machine.harness.snapshot(ProofDoc, planId, BACKGROUND_CONTEXT);
    assert.equal(proof?.verdict?.verdict, "failed", "the missing environment is evidence, not an engine fault");
  } finally {
    await dispose(machine, dir);
  }
});

test("a retry is journaled on the parked round's attempt key and re-parks the job", async () => {
  const dir = await mkdtemp(join(tmpdir(), "espec-composition-retry-"));
  const planId = "plan-retry";
  const { machine } = await openMachine(dir, [
    fauxAssistantMessage("Wrote tests/greet.test.ts; the suite fails as the plan requires."),
  ]);

  try {
    const jobTaskId = await machine.controller.commitPlan(planId, PLAN);
    await parkedIn(machine.harness, jobTaskId, "plan-gate");
    await machine.controller.start(planId, { by: "test" });
    await parkedIn(machine.harness, jobTaskId, "spec-gate");

    await machine.controller.approve(planId, { approved: false, note: "spec is vague" });
    await parkedIn(machine.harness, jobTaskId, "needs-human");
    const rejected = await machine.harness.snapshot(JobDoc, planId, BACKGROUND_CONTEXT);
    assert.equal(rejected?.gates.specApproval?.approved, false);
    assert.equal(rejected?.approvedPlan, null);

    assert.equal(await machine.controller.retry(planId, "red"), "delivered");
    // Round 1 sleeps on planId#1 for a human and planId#2 for a retry; the first park slept on planId.
    const reParked = await untilTask(
      machine.harness,
      jobTaskId,
      (node) =>
        node.state.status === "sleeping" &&
        node.state.phase === "needs-human" &&
        node.state.signals?.[0]?.key === `${planId}#1`,
    );
    assert.equal(reParked.state.status, "sleeping");

    const retried = await machine.harness.snapshot(JobDoc, planId, BACKGROUND_CONTEXT);
    assert.equal(retried?.phase, "needs-human");
    assert.equal(retried?.gates.human?.key, `${planId}#1`, "the receipt names the attempt-scoped retry key");
    assert.equal(retried?.gates.human?.instruction, "retry:red");
    assert.equal(retried?.gates.human?.round, 1, "the receipt records the round the job re-parked at");

    const retryEntry = (await rootEntries(machine)).filter(GateDecision.is).find((entry) => entry.data.verb === "retry");
    assert.ok(retryEntry);
    assert.equal(retryEntry.data.key, `${planId}#1`);
    assert.deepEqual(retryEntry.data.payload, { scope: "red" });
  } finally {
    await dispose(machine, dir);
  }
});

test("intervene answers a needs-human park on its own key and re-parks on the next round's key", async () => {
  const dir = await mkdtemp(join(tmpdir(), "espec-composition-intervene-"));
  const planId = "plan-intervene";
  const { machine } = await openMachine(dir, [
    fauxAssistantMessage("Wrote tests/greet.test.ts; the suite fails as the plan requires."),
  ]);

  try {
    const jobTaskId = await machine.controller.commitPlan(planId, PLAN);
    await parkedIn(machine.harness, jobTaskId, "plan-gate");
    await machine.controller.start(planId, { by: "test" });
    await parkedIn(machine.harness, jobTaskId, "spec-gate");
    await machine.controller.approve(planId, { approved: false, note: "spec is vague" });
    await parkedIn(machine.harness, jobTaskId, "needs-human");

    // The first park listens on the plan key; the verb must deliver on exactly that key.
    assert.equal(await machine.controller.intervene(planId, "write the failing test first"), "delivered");
    const firstWake = await untilTask(
      machine.harness,
      jobTaskId,
      (node) =>
        node.state.status === "sleeping" &&
        node.state.phase === "needs-human" &&
        node.state.signals?.[0]?.key === `${planId}#1`,
    );
    assert.equal(firstWake.state.status, "sleeping");

    const afterFirst = await machine.harness.snapshot(JobDoc, planId, BACKGROUND_CONTEXT);
    assert.equal(afterFirst?.phase, "needs-human");
    assert.equal(afterFirst?.gates.human?.key, planSignalKey(planId), "the receipt names the key the park slept on");
    assert.equal(afterFirst?.gates.human?.instruction, "write the failing test first");
    assert.equal(afterFirst?.gates.human?.round, 1, "the receipt records the round the job re-parked at");

    // The re-park listens on planId#1, so the next intervention must resolve the current round, not reuse the
    // plan key (a consumed key cannot be slept on again).
    assert.equal(await machine.controller.intervene(planId, "still vague: narrow the assertion"), "delivered");
    await untilTask(
      machine.harness,
      jobTaskId,
      (node) =>
        node.state.status === "sleeping" &&
        node.state.phase === "needs-human" &&
        node.state.signals?.[0]?.key === `${planId}#2`,
    );
    const afterSecond = await machine.harness.snapshot(JobDoc, planId, BACKGROUND_CONTEXT);
    assert.equal(afterSecond?.gates.human?.key, `${planId}#1`, "the second wake consumed the round-1 key");
    assert.equal(afterSecond?.gates.human?.instruction, "still vague: narrow the assertion");
    assert.equal(afterSecond?.gates.human?.round, 2);

    const interventions = (await rootEntries(machine))
      .filter(GateDecision.is)
      .filter((entry) => entry.data.verb === "intervene");
    assert.deepEqual(
      interventions.map((entry) => entry.data.key),
      [planSignalKey(planId), `${planId}#1`],
      "each intervention is journaled on the key of the park it answered",
    );
    assert.deepEqual(interventions[0]?.data.payload, { instruction: "write the failing test first" });
  } finally {
    await dispose(machine, dir);
  }
});

test("cancelPlan aborts an unstarted backlog job and leaves the plan readable", async () => {
  const dir = await mkdtemp(join(tmpdir(), "espec-composition-cancel-"));
  const planId = "plan-cancelled";
  const { machine } = await openMachine(dir);

  try {
    const jobTaskId = await machine.controller.commitPlan(planId, PLAN);
    await parkedIn(machine.harness, jobTaskId, "plan-gate");

    await machine.controller.cancelPlan(planId);
    const settled = await machine.harness.waitForTask(jobTaskId, BACKGROUND_CONTEXT);
    assert.equal(settled.state.status, "terminal");
    assert.equal(settled.state.outcome.status, "aborted");

    const job = await machine.harness.snapshot(JobDoc, planId, BACKGROUND_CONTEXT);
    assert.equal(job?.phase, "terminal");
    assert.equal(job?.outcome, "aborted");
    assert.equal(job?.gates.start, undefined, "the cancelled job never started a phase");

    // The plan is still a committed document: cancellation ends the job, not the record of what was admitted.
    const plan = await machine.harness.snapshot(PlanDoc, planId, BACKGROUND_CONTEXT);
    assert.deepEqual(plan?.plan, PLAN);
    assert.equal(plan?.jobTaskId, jobTaskId);

    // The same verb now hits a terminal job, not a parked plan-gate: the gate validation reports the real phase.
    await assert.rejects(
      machine.controller.start(planId, { by: "test" }),
      (error: unknown) => {
        assert.ok(error instanceof WrongGateError);
        assert.equal(error.verb, "start");
        assert.equal(error.expected, "plan-gate");
        assert.equal(error.actual, "terminal");
        return true;
      },
    );

    // No phase task ever ran, and the refused start left no decision entry.
    const tasks = await machine.root.commit((tx) => tx.scanTasks({}, 128), BACKGROUND_CONTEXT);
    assert.deepEqual(
      tasks.items.map((record) => record.kind),
      ["espec.job"],
      "the cancelled backlog job is the only task that ever existed",
    );
    assert.deepEqual(
      (await rootEntries(machine)).filter(GateDecision.is).map((entry) => entry.data.verb),
      ["cancel"],
      "only the cancellation was journaled",
    );
  } finally {
    await dispose(machine, dir);
  }
});

test("commitPlan rejects an invalid plan before writing a document or creating a task", async () => {
  const dir = await mkdtemp(join(tmpdir(), "espec-composition-invalid-"));
  const planId = "plan-invalid";
  const { machine } = await openMachine(dir);

  try {
    // A plan missing the required `summary`: the pi-schema seed rejects it before any commit opens.
    const invalid = { steps: [] } as unknown as PlanContent;
    await assert.rejects(
      machine.controller.commitPlan(planId, invalid),
      (error: unknown) => {
        assert.ok(error instanceof PlanValidationError);
        assert.equal(error.planId, planId);
        assert.ok(error.errors.length > 0);
        assert.ok(error.errors.some((entry) => entry.path.includes("summary")));
        return true;
      },
    );

    assert.equal(
      await machine.harness.snapshot(PlanDoc, planId, BACKGROUND_CONTEXT),
      undefined,
      "a rejected plan never materializes a PlanDoc",
    );
    const tasks = await machine.root.commit((tx) => tx.scanTasks({}, 128), BACKGROUND_CONTEXT);
    assert.deepEqual(tasks.items, [], "a rejected plan creates no supervisor task");
    assert.deepEqual(await rootEntries(machine), [], "a rejected plan journals nothing");
  } finally {
    await dispose(machine, dir);
  }
});

test("commitPlan refuses a duplicate planId and a gate verb refuses an unknown plan", async () => {
  const dir = await mkdtemp(join(tmpdir(), "espec-composition-admission-"));
  const planId = "plan-once";
  const { machine } = await openMachine(dir);

  try {
    const jobTaskId = await machine.controller.commitPlan(planId, PLAN);
    await parkedIn(machine.harness, jobTaskId, "plan-gate");

    await assert.rejects(
      machine.controller.commitPlan(planId, { ...PLAN, summary: "a second lifecycle" }),
      (error: unknown) => error instanceof PlanAlreadyCommittedError && error.planId === planId,
    );
    const plan = await machine.harness.snapshot(PlanDoc, planId, BACKGROUND_CONTEXT);
    assert.deepEqual(plan?.plan, PLAN, "the refused duplicate did not overwrite the committed plan");
    assert.equal(plan?.jobTaskId, jobTaskId, "one planId still indexes one supervisor");
    assert.deepEqual(
      (await rootEntries(machine)).filter(PlanEvent.is).map((entry) => entry.data.event),
      ["committed"],
      "one admission, one plan event",
    );

    // A gate verb on a planId nobody admitted: the PlanDoc read is the sentinel, and the commit rolls back.
    const unknown = "plan-never-committed";
    await assert.rejects(
      machine.controller.start(unknown, { by: "test" }),
      (error: unknown) => error instanceof UnknownPlanError && error.planId === unknown,
    );
    assert.equal(
      await machine.harness.snapshot(PlanDoc, unknown, BACKGROUND_CONTEXT),
      undefined,
      "the failed gate verb left no placeholder PlanDoc",
    );
    assert.deepEqual(
      (await rootEntries(machine)).filter(GateDecision.is),
      [],
      "the unknown plan's gate verb journaled no decision",
    );
    const tasks = await machine.root.commit((tx) => tx.scanTasks({}, 128), BACKGROUND_CONTEXT);
    assert.deepEqual(
      tasks.items.map((record) => record.kind),
      ["espec.job"],
      "only the admitted plan's supervisor exists",
    );
  } finally {
    await dispose(machine, dir);
  }
});

test("the controller and the Harness share one injected clock", async () => {
  const dir = await mkdtemp(join(tmpdir(), "espec-composition-clock-"));
  const planId = "plan-clock";
  const CLOCK = 1_700_000_000_000;
  const { machine } = await openMachine(
    dir,
    [fauxAssistantMessage("Wrote tests/greet.test.ts; the suite fails as the plan requires.")],
    () => CLOCK,
  );

  try {
    const jobTaskId = await machine.controller.commitPlan(planId, PLAN);
    await parkedIn(machine.harness, jobTaskId, "plan-gate");
    const committed = await machine.harness.snapshot(PlanDoc, planId, BACKGROUND_CONTEXT);
    assert.equal(committed?.createdAt, CLOCK, "admission stamps the plan with the injected clock");

    await machine.controller.start(planId, { by: "test" });
    await parkedIn(machine.harness, jobTaskId, "spec-gate");
    await machine.controller.approve(planId, { approved: false, note: "spec is vague" });
    await parkedIn(machine.harness, jobTaskId, "needs-human");

    const job = await machine.harness.snapshot(JobDoc, planId, BACKGROUND_CONTEXT);
    assert.equal(job?.gates.start?.at, CLOCK, "a controller-stamped receipt uses the injected clock");
    // Stamped by `TaskRuntime.now()`: it only matches if `Harness.open` received the clock too.
    assert.equal(job?.gates.specApproval?.at, CLOCK, "the spec gate's receipt is on the same time domain");
    assert.equal(job?.runs[0]?.endedAt, CLOCK, "the run registry is stamped on the same time domain");
  } finally {
    await dispose(machine, dir);
  }
});

test("a parked spec gate and its receipts survive close and reopen of the same storage", async () => {
  const dir = await mkdtemp(join(tmpdir(), "espec-composition-durable-"));
  const planId = "plan-durable";
  let first: EspecMachine | undefined;
  let second: EspecMachine | undefined;

  try {
    const opened = await openMachine(dir, [
      fauxAssistantMessage("Wrote tests/greet.test.ts; the suite fails as the plan requires."),
    ]);
    first = opened.machine;
    const jobTaskId = await first.controller.commitPlan(planId, PLAN);
    await parkedIn(first.harness, jobTaskId, "plan-gate");
    await first.controller.start(planId, { by: "test" });
    await parkedIn(first.harness, jobTaskId, "spec-gate");

    const before = await first.harness.snapshot(JobDoc, planId, BACKGROUND_CONTEXT);
    const redRun = before?.runs[0];
    assert.ok(redRun?.conversationId !== undefined);
    assert.equal(before?.gates.start?.by, "test");

    // One process owns a storage at a time; a second open refuses loudly before touching the database.
    await assert.rejects(
      openSession(dir),
      (error: unknown) => error instanceof SessionLockedError && error.code === "ESPEC_RUNNING",
    );

    await first.close();
    first = undefined;

    const reopened = await openMachine(dir);
    second = reopened.machine;
    const plan = await second.harness.snapshot(PlanDoc, planId, BACKGROUND_CONTEXT);
    assert.equal(plan?.jobTaskId, jobTaskId, "the plan still indexes the same supervisor");

    const parked = await parkedIn(second.harness, jobTaskId, "spec-gate");
    assert.equal(parked.state.status, "sleeping");

    const after = await second.harness.snapshot(JobDoc, planId, BACKGROUND_CONTEXT);
    assert.equal(after?.phase, "spec-gate", "the job resumes exactly at the gate it parked on");
    assert.equal(after?.gates.start?.key, planSignalKey(planId), "the start receipt is intact");
    assert.equal(after?.gates.start?.by, "test");
    assert.equal(after?.gates.specApproval, undefined, "nothing was approved before the close");
    assert.equal(after?.approvedPlan, null);
    assert.equal(after?.runs[0]?.conversationId, redRun.conversationId, "the run registry survives the process boundary");
    assert.equal(after?.runs[0]?.requestId, redRun.requestId);

    const sandbox = await second.harness.snapshot(
      SandboxDoc,
      redRun.conversationId,
      BACKGROUND_CONTEXT,
    );
    assert.deepEqual(sandbox?.ref, { kind: "worktree", path: PLAN.workspace }, "the phase workspace survived too");
  } finally {
    await dispose(second, dir);
    if (first !== undefined) await first.close();
  }
});

test("concurrent verbs serialize in invocation order and an abort jumps the queue", async () => {
  const dir = await mkdtemp(join(tmpdir(), "espec-composition-queue-"));
  const planId = "plan-queue";
  let tick = 0;
  const now = (): number => {
    tick += 1;
    return tick;
  };
  const { machine } = await openMachine(
    dir,
    [
      fauxAssistantMessage("Wrote tests/greet.test.ts; the suite fails as the plan requires."),
      fauxAssistantMessage("Wrote the tests for the second plan."),
    ],
    now,
  );

  try {
    const jobTaskId = await machine.controller.commitPlan(planId, PLAN);
    await parkedIn(machine.harness, jobTaskId, "plan-gate");

    const amended = (summary: string): PlanContent => ({ ...PLAN, summary });
    // Fire four verbs without awaiting: the controller queue must preserve this order in the audit entries.
    await Promise.all([
      machine.controller.amendPlan(planId, amended("first amendment")),
      machine.controller.amendPlan(planId, amended("second amendment")),
      machine.controller.start(planId, { by: "test" }),
      machine.controller.amendPlan(planId, amended("third amendment")),
    ]);

    const plan = await machine.harness.snapshot(PlanDoc, planId, BACKGROUND_CONTEXT);
    assert.equal(plan?.plan.summary, "third amendment", "the last invocation wins, not interleaved content");

    const entries = await rootEntries(machine);
    assert.deepEqual(
      entries.map((entry) => entry.kind),
      ["espec.plan-event", "espec.plan-event", "espec.plan-event", "espec.gate-decision", "espec.plan-event"],
      "commits landed in invocation order: three amendments, start, then the last amendment",
    );
    assert.deepEqual(
      entries.filter(PlanEvent.is).map((entry) => entry.data.event),
      ["committed", "amended", "amended", "amended"],
    );
    // A second plan proves the abort jump: start begins running, an amendment queues behind it, and the abort
    // must land before that queued amendment because it jumps the queue after the in-flight start settles.
    const otherId = "plan-queue-abort";
    const otherJob = await machine.controller.commitPlan(otherId, PLAN);
    await parkedIn(machine.harness, otherJob, "plan-gate");
    const started = machine.controller.start(otherId, { by: "test" });
    const queuedAmendment = machine.controller.amendPlan(otherId, amended("after the abort"));
    const aborted = machine.controller.abortJob(otherId);
    await Promise.all([started, queuedAmendment, aborted]);

    const otherEntries = (await rootEntries(machine)).filter((entry) => {
      if (PlanEvent.is(entry)) return entry.data.planId === otherId;
      return GateDecision.is(entry) && entry.data.planId === otherId;
    });
    assert.deepEqual(
      otherEntries.map((entry) => (PlanEvent.is(entry) ? entry.data.event : `verb:${entry.data.verb}`)),
      ["committed", "verb:start", "verb:abort", "amended"],
      "abort jumped the queued amendment; the amendment still committed afterwards",
    );

    const settled = await machine.harness.waitForTask(otherJob, BACKGROUND_CONTEXT);
    assert.equal(settled.state.status, "terminal");
    assert.equal(settled.state.outcome.status, "aborted");
    const abortedJob = await machine.harness.snapshot(JobDoc, otherId, BACKGROUND_CONTEXT);
    assert.equal(abortedJob?.phase, "terminal");
    assert.equal(abortedJob?.outcome, "aborted");
  } finally {
    await dispose(machine, dir);
  }
});
