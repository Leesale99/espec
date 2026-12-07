/**
 * The engine loop, end to end, on signals and journaled outcomes: commitPlan → start → red → approve → green →
 * prove → promote → terminal, plus a disapproval that parks the job for a human.
 *
 * Why: the JobTask supervisor must be proven on the durable mechanics alone — parked sleeping checkpoints, typed
 * signal wakes, spawned children joined on their journaled outcomes, and JobDoc/ProofDoc receipts written in the
 * commits that store each transition. A scripted faux model and a scripted command runner stand in for the phase
 * tasks' collaborators only (RED's capture, PROVE's check, PROMOTE's git): the supervisor itself never calls a model,
 * and the root conversation — where every verb is committed — stays free of model turns.
 *
 * Depends on: the workflow barrel (the task definitions), the context barrel (the extensions the phase
 * conversations select), the state barrel (the vocabulary), and the installed pi-durable 1.8.0 surface. Tests may
 * open storage directly; the zone rule binds `src/`.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import { createModels, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import {
  Harness,
  MemoryStorage,
  createRegistry,
  type Conversation,
  type SignalToken,
  type TaskGraph,
  type TaskGraphNode,
  type TaskId,
} from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { GreenRolePack, RedRolePack, createEspecContext } from "../src/context/index.ts";
import {
  GateDecision,
  JobDoc,
  PlanDoc,
  PlanEvent,
  ProofDoc,
  PromoteRequest,
  SpecApproval,
  StartRequest,
  planSignalKey,
  type GateVerb,
  type PlanContent,
  type SignalPayload,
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

/** The model ref the faux provider registers; RED's conversation inherits it from the root's agent. */
const FAUX_MODEL = { provider: "faux", modelId: "faux-1" } as const;

/**
 * The command runner the evidence checks and the promotion effect use. RED's capture sees one TAP failure (the
 * plan's tests fail as approved), PROVE's own check passes, and git answers as a worktree with a fast-forwardable
 * main would. This test is about the supervisor's joins on journaled outcomes, so git state is scripted here; the
 * real repository, the real commands, and the real merge are `tests/prove-promote.test.ts`.
 */
function loopEnv(): ExecutionEnv {
  const ok = (exitCode = 0): { ok: true; value: { exitCode: number } } => ({ ok: true, value: { exitCode } });
  return {
    id: "espec-loop-test-env",
    cwd: "/repo/.worktree",
    exec: async (command, options, context) => {
      const text = Array.isArray(command) ? command.join(" ") : command;
      const emit = (output: string): void => {
        options?.onOutput?.(output, context, { stream: "stdout" });
      };
      if (!text.startsWith("git ")) {
        if (text.includes("espec-prove")) {
          emit("ok 1 - greet returns a greeting\n");
          return ok();
        }
        emit("not ok 1 - greet returns a greeting\n");
        return ok(1);
      }
      if (text.includes("--git-common-dir")) {
        emit("feature\n/repo/.git\n");
      } else if (text.includes("rev-parse --abbrev-ref HEAD")) {
        emit("main\n");
      } else if (text.includes("merge-base --is-ancestor")) {
        return ok(1);
      } else if (text.includes("rev-parse HEAD")) {
        emit("417b0b1\n");
      }
      return ok();
    },
  } as unknown as ExecutionEnv;
}

const WORKTREE = "/repo/.worktree";

const PLAN: PlanContent = {
  summary: "Add a greeting helper and cover it with a test.",
  steps: [
    { action: "Add greet(name) to src/greet.ts", files: ["src/greet.ts"] },
    { action: "Assert greet output in tests/greet.test.ts", files: ["tests/greet.test.ts"] },
  ],
  capture: { command: "pnpm test" },
  prove: [{ name: "tests", command: "pnpm espec-prove", mode: "failFast" }],
  workspace: WORKTREE,
};

type Opened = {
  harness: Harness;
  /** The conversation the controller verbs are committed on; the design's root conversation. */
  root: Conversation;
};

/**
 * Open a machine over memory storage with the workflow tasks installed. The faux model and the fake command
 * runner are the RED phase's collaborators; this test deliberately wires them itself instead of through
 * `src/composition/`, reaching the machine internals an admission root owns in production (the guards scan only
 * `src/`, so test reach is intentional).
 */
async function open(planId: string): Promise<Opened> {
  const faux = fauxProvider();
  faux.setResponses([
    fauxAssistantMessage("Wrote tests/greet.test.ts; the suite fails as the plan requires."),
    fauxAssistantMessage("Implemented greet; the suite is green."),
  ]);
  const models = createModels();
  models.setProvider(faux.provider);

  const registry = createRegistry();
  registry.install({
    name: "espec.workflow",
    tasks: [JobTask, RedTask, GreenTask, ProveTask, PromoteTask, CaptureTask, CommandCheckTask],
  });
  // The extensions a phase conversation selects; composition installs the same instances.
  registry.install(createEspecContext(planId));
  registry.install(RedRolePack);
  registry.install(GreenRolePack);

  const harness = await Harness.open(
    new MemoryStorage(),
    { models, registry, env: () => loopEnv() },
    BACKGROUND_CONTEXT,
  );
  harness.resume();
  const root = await harness.createConversation(
    { ownership: { kind: "ownerless" }, agent: { model: FAUX_MODEL } },
    BACKGROUND_CONTEXT,
  );
  return { harness, root };
}

/**
 * `commitPlan`: one commit stamps PlanDoc, creates the JobTask (conversation-owned), and appends the plan
 * entry. This duplicates the admission commit `src/composition/controller.ts` owns; the test deliberately
 * reaches the internals rather than the verb, since the guards scan `src/` only.
 */
async function commitPlan(root: Conversation, planId: string, plan: PlanContent): Promise<TaskId> {
  return root.commit(async (tx) => {
    // The family member materializes from its seed, so this read must precede the commit's writes.
    const record = await tx.doc(PlanDoc, planId, plan);
    const jobTaskId = await tx.createTask(
      JobTask,
      {
        planId,
        ...(plan.capture === undefined ? {} : { capture: plan.capture }),
        ...(plan.prove === undefined ? {} : { prove: plan.prove }),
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

/** A gate verb: one commit with the typed GateDecision entry and the signal delivered on the plan key. */
async function deliver<T extends SignalPayload>(
  root: Conversation,
  planId: string,
  jobTaskId: TaskId,
  verb: GateVerb,
  token: SignalToken<T>,
  value: T,
): Promise<void> {
  const key = planSignalKey(planId);
  const result = await root.commit(async (tx) => {
    // A signal delivery reads the task, so it precedes the commit's first write.
    const delivered = await tx.signal(jobTaskId, token, key, value);
    await tx.appendEntry(GateDecision, root.id, { data: { planId, verb, key, payload: value } });
    return delivered;
  }, BACKGROUND_CONTEXT);
  assert.equal(result, "delivered", `${verb} should deliver its signal`);
}

/** Bounded wait: a transient state a fast task settles before attachment must fail loudly, never hang the suite. */
const WAIT_TIMEOUT_MS = 5_000;

/**
 * Resolve with the job's task-graph node once it matches, for example "waiting on the RED child". The observation
 * is attached *before* `trigger` runs, so a transient state cannot settle between the trigger and attachment; the
 * baseline value also covers a transition that landed before attachment. A transient wait (one with a trigger) is
 * bounded, and its timeout names the awaited state; a durable `sleeping` gate wait passes no trigger and stays
 * exactly as it was, parked as long as the job is.
 */
async function untilTask(
  harness: Harness,
  id: TaskId,
  what: string,
  matches: (node: TaskGraphNode) => boolean,
  trigger?: () => Promise<unknown>,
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
  const timer =
    trigger === undefined
      ? undefined
      : setTimeout(() => {
          fail(new Error(`timed out after ${WAIT_TIMEOUT_MS}ms waiting for task ${String(id)} to be ${what}`));
        }, WAIT_TIMEOUT_MS);
  try {
    const node = observation.value.tasks[String(id)];
    if (node !== undefined && matches(node)) return node;
    if (trigger !== undefined) await trigger();
    return await reached;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    observation.detach();
  }
}

/** The live task graph as one observation, ended immediately: the engine's read of what exists now. */
async function graphNow(harness: Harness): Promise<TaskGraph> {
  const watch = await harness.watchTaskGraph(BACKGROUND_CONTEXT);
  const graph = watch.value;
  await watch.stop();
  return graph;
}

type Traced = {
  id: TaskId;
  kind: string;
  owner: TaskId | undefined;
  /** The conversation the task runs in: phase work belongs to the phase's own conversation, not the root. */
  conversationId: number;
  /** Statuses seen, oldest first; a terminal task leaves the live graph, so its record is read separately. */
  seen: string[];
};

/**
 * Follow the task graph for a whole scenario, remembering every task ever live and who owns it. A child can
 * be created and finish between two awaited states, so its id is discovered here rather than from a state
 * the test would have to catch in flight.
 */
async function traceGraph(harness: Harness): Promise<{ traced: Map<string, Traced>; detach(): void }> {
  const traced = new Map<string, Traced>();
  const record = (graph: TaskGraph): void => {
    for (const [id, node] of Object.entries(graph.tasks)) {
      const found = traced.get(id);
      if (found === undefined) {
        traced.set(id, {
          id: node.id,
          kind: node.kind,
          owner: node.owner,
          conversationId: node.conversationId,
          seen: [node.state.status],
        });
      } else if (found.seen[found.seen.length - 1] !== node.state.status) {
        found.seen.push(node.state.status);
      }
    }
  };
  const observation = await harness.observeTaskGraph(
    {
      advance(call) {
        if (call.kind === "value") record(call.value);
      },
      end() {
        // Ending is expected at close; the test detaches first.
      },
    },
    BACKGROUND_CONTEXT,
  );
  record(observation.value);
  return { traced, detach: () => observation.detach() };
}

/** The single task of `kind` the trace saw, asserted rather than assumed. */
function onlyOfKind(traced: Map<string, Traced>, kind: string): Traced {
  const found = [...traced.values()].filter((node) => node.kind === kind);
  assert.equal(found.length, 1, `exactly one ${kind} task should have been created`);
  const first = found[0];
  assert.ok(first, `a ${kind} task should exist`);
  return first;
}

/** Await the terminal receipt of a task and assert it completed. */
async function completed(harness: Harness, id: TaskId, context: Context): Promise<unknown> {
  const settled = await harness.waitForTask(id, context);
  assert.equal(settled.state.status, "terminal");
  assert.equal(settled.state.outcome.status, "completed", `task ${id} should complete`);
  return settled.state.outcome.status === "completed" ? settled.state.outcome.result : undefined;
}

test("the full loop runs on signals and journaled outcomes alone", async () => {
  const context = BACKGROUND_CONTEXT;
  const planId = "plan-greeting";
  const { harness, root } = await open(planId);
  const trace = await traceGraph(harness);

  try {
    const jobTaskId = await commitPlan(root, planId, PLAN);

    // commitPlan leaves a committed, unstarted job: exactly one live task, asleep at phase 0.
    const parked = await untilTask(
      harness,
      jobTaskId,
      "sleeping at plan-gate",
      (node) => node.state.status === "sleeping" && node.state.phase === "plan-gate",
    );
    assert.equal(parked.kind, "espec.job");
    assert.equal(parked.owner, undefined, "a job is conversation-owned, not a child task");
    assert.deepEqual(Object.keys((await graphNow(harness)).tasks), [String(jobTaskId)]);
    const committedPlan = await harness.snapshot(PlanDoc, planId, context);
    assert.equal(committedPlan?.jobTaskId, jobTaskId, "PlanDoc indexes the planId to its supervisor");
    assert.equal((await harness.snapshot(JobDoc, planId, context))?.phase, "plan-gate");

    // start: the plan-gate sleep wakes on the typed signal and spawns RED in the same decision. The observation is
    // attached before the signal is delivered, so the transient `waiting` state cannot be missed.
    const redWait = await untilTask(
      harness,
      jobTaskId,
      "waiting on the RED child",
      (node) => node.state.status === "waiting" && node.state.phase === "red",
      () => deliver(root, planId, jobTaskId, "start", StartRequest, { by: "test", at: Date.now() }),
    );
    assert.equal(redWait.state.status, "waiting");
    if (redWait.state.status !== "waiting") throw new Error("unreachable");
    assert.equal(redWait.state.policy, "allSettled");
    assert.equal(redWait.state.on.length, 1, "the supervisor joins exactly one RED child");
    const redTaskId = redWait.state.on[0];
    assert.ok(redTaskId);

    // The RED child is a real task: owned by the job, kind-prefixed, and terminal by the spec gate.
    await untilTask(
      harness,
      jobTaskId,
      "sleeping at spec-gate",
      (node) => node.state.status === "sleeping" && node.state.phase === "spec-gate",
    );
    assert.equal(trace.traced.get(String(redTaskId))?.kind, "espec.red");
    assert.equal(trace.traced.get(String(redTaskId))?.owner, jobTaskId);
    const redRecord = await harness.getTask(redTaskId, context);
    assert.equal(redRecord?.state.status === "terminal" ? redRecord.state.outcome.status : undefined, "completed");
    const startedJob = await harness.snapshot(JobDoc, planId, context);
    const redRun = startedJob?.runs[0];
    assert.ok(redRun?.conversationId, "the RED run registers its phase conversation");
    assert.equal(redRun.requestId, `espec.red:${planId}:1`);
    assert.deepEqual(
      await completed(harness, redTaskId, context),
      {
        planId,
        attempt: 1,
        captured: true,
        conversationId: redRun.conversationId,
        requestId: redRun.requestId,
      },
      "the RED child settles a typed capture outcome the supervisor joins",
    );
    assert.equal(startedJob?.phase, "spec-gate");
    assert.equal(startedJob?.gates.start?.key, planSignalKey(planId), "the receipt names the signal key used");
    assert.equal(startedJob?.gates.start?.by, "test");
    assert.deepEqual(
      startedJob?.runs.map((run) => [run.phase, run.attempt]),
      [["red", 1]],
      "the JobDoc registers the RED run",
    );

    // approve: the plan is frozen verbatim into JobDoc before GREEN is spawned. Again the observation precedes the
    // signal, because `waiting` on the GREEN child is transient.
    const greenWait = await untilTask(
      harness,
      jobTaskId,
      "waiting on the GREEN child",
      (node) => node.state.status === "waiting" && node.state.phase === "green",
      () => deliver(root, planId, jobTaskId, "approve", SpecApproval, { approved: true, note: "looks right" }),
    );
    if (greenWait.state.status !== "waiting") throw new Error("unreachable");
    await untilTask(
      harness,
      jobTaskId,
      "sleeping at promote-gate",
      (node) => node.state.status === "sleeping" && node.state.phase === "promote-gate",
    );
    const approvedJob = await harness.snapshot(JobDoc, planId, context);
    assert.equal(approvedJob?.phase, "promote-gate");
    assert.equal(approvedJob?.gates.specApproval?.approved, true);
    assert.equal(approvedJob?.gates.specApproval?.note, "looks right");
    assert.deepEqual(approvedJob?.approvedPlan?.plan, PLAN, "the approval freezes the plan verbatim");
    assert.equal(approvedJob?.approvedPlan?.key, planSignalKey(planId));
    assert.equal(onlyOfKind(trace.traced, "espec.green").owner, jobTaskId);
    assert.equal(onlyOfKind(trace.traced, "espec.prove").owner, jobTaskId);

    // PROVE wrote ProofDoc as its sole writer before the gate could read a verdict: real evidence, not a stub.
    const proof = await harness.snapshot(ProofDoc, planId, context);
    assert.equal(proof?.verdict?.verdict, "passed");
    assert.deepEqual(
      proof?.checks.map((check) => [check.check, check.status, check.command]),
      [["tests", "passed", "pnpm espec-prove"]],
      "the plan's declared suite is what PROVE ran and journaled",
    );
    const proveId = onlyOfKind(trace.traced, "espec.prove").id;
    assert.deepEqual(await completed(harness, proveId, context), {
      planId,
      attempt: 1,
      verdict: "passed",
      checks: 1,
    });

    // promote: the git effect's task joins, then the supervisor settles terminal.
    await deliver(root, planId, jobTaskId, "promote", PromoteRequest, { by: "test" });
    const settled = await harness.waitForTask(jobTaskId, context);
    assert.equal(settled.state.status, "terminal");
    assert.equal(settled.state.outcome.status, "completed");
    assert.deepEqual(
      settled.state.outcome.status === "completed" ? settled.state.outcome.result : undefined,
      { planId, outcome: "proved" },
    );
    const finished = await harness.snapshot(JobDoc, planId, context);
    assert.equal(finished?.phase, "terminal");
    assert.equal(finished?.outcome, "proved");
    assert.equal(finished?.gates.promote?.key, planSignalKey(planId));
    assert.equal(finished?.attempts.red + finished?.attempts.green + finished?.attempts.prove, 3);
    assert.deepEqual(
      finished?.proof,
      {
        verdict: "passed",
        attempt: 1,
        checks: 1,
        doc: "espec.proof",
        at: finished?.proof?.at,
      },
      "the JobDoc references the verdict and its evidence instead of recomputing it",
    );
    assert.equal(finished?.promotion?.commit, "417b0b1", "the promotion receipt names the commit the target now holds");
    assert.equal(finished?.promotion?.branch, "feature");
    assert.equal(finished?.promotion?.target, "main");
    assert.equal(finished?.promotion?.alreadyDone, false);

    // The phase tasks are the supervisor's children; the promotion effect is owned by GREEN's conversation, because
    // that is the conversation whose environment resolves the worktree.
    for (const kind of ["espec.red", "espec.green"]) {
      const child = onlyOfKind(trace.traced, kind);
      assert.equal(child.owner, jobTaskId);
      const record = await harness.getTask(child.id, context);
      assert.equal(
        record?.state.status === "terminal" ? record.state.outcome.status : undefined,
        "completed",
        `${kind} settles completed`,
      );
    }
    const greenConversation = finished?.runs.find((run) => run.phase === "green")?.conversationId;
    const promotion = onlyOfKind(trace.traced, "espec.promote");
    assert.equal(promotion.owner, undefined, "the effect is owned by GREEN's conversation, not the supervisor");
    assert.equal(promotion.conversationId, greenConversation);
    const promotionRecord = await harness.getTask(promotion.id, context);
    assert.equal(
      promotionRecord?.state.status === "terminal" ? promotionRecord.state.outcome.status : undefined,
      "completed",
      "espec.promote settles completed",
    );

    // Every verb was one commit carrying a typed GateDecision entry.
    const entries = await root.entries({ order: "ascending" }, 100, undefined, context);
    assert.deepEqual(
      entries.items.filter(GateDecision.is).map((entry) => entry.data.verb),
      ["start", "approve", "promote"],
    );
    assert.equal(entries.items.filter((entry) => PlanEvent.is(entry)).length, 1);

    // The supervisor is engine code: the root conversation never talks to a model. RED's own conversation is the
    // only place a generation task may run, and it does so as RED's child work.
    assert.deepEqual(
      entries.items.filter((entry) => entry.kind === "pi.assistant"),
      [],
      "no model answer may exist in the root conversation",
    );
    assert.deepEqual(
      [...trace.traced.values()].filter((node) => node.kind.startsWith("pi.") && node.conversationId === root.id),
      [],
      "no built-in generation task may run in the root conversation",
    );
  } finally {
    trace.detach();
    await harness.close(context);
  }
});

test("a duplicate approve signal is an idempotent no-op at the spec gate", async () => {
  const context = BACKGROUND_CONTEXT;
  const planId = "plan-duplicate-approve";
  const { harness, root } = await open(planId);
  const trace = await traceGraph(harness);

  try {
    const jobTaskId = await commitPlan(root, planId, PLAN);
    await untilTask(
      harness,
      jobTaskId,
      "sleeping at plan-gate",
      (node) => node.state.status === "sleeping" && node.state.phase === "plan-gate",
    );
    await untilTask(
      harness,
      jobTaskId,
      "sleeping at spec-gate",
      (node) => node.state.status === "sleeping" && node.state.phase === "spec-gate",
      () => deliver(root, planId, jobTaskId, "start", StartRequest, { by: "test", at: Date.now() }),
    );

    // Two deliveries of the same gate signal while the job is parked: the key already holds a value, so the second
    // is the engine's duplicate. Both invocations are still journaled — the *receipt* is what must not double.
    const key = planSignalKey(planId);
    const approveAgain = (note: string) =>
      root.commit(async (tx) => {
        const delivered = await tx.signal(jobTaskId, SpecApproval, key, { approved: true, note });
        await tx.appendEntry(GateDecision, root.id, {
          data: { planId, verb: "approve", key, payload: { approved: true, note } },
        });
        return delivered;
      }, context);
    const first = await approveAgain("first decision");
    const second = await approveAgain("second decision");
    assert.deepEqual([first, second], ["delivered", "duplicate"], "the second delivery is idempotent");

    await untilTask(
      harness,
      jobTaskId,
      "sleeping at promote-gate",
      (node) => node.state.status === "sleeping" && node.state.phase === "promote-gate",
    );

    // One receipt, holding the value the key stored first: the duplicate neither overwrote it nor advanced twice.
    const job = await harness.snapshot(JobDoc, planId, context);
    assert.equal(job?.gates.specApproval?.approved, true);
    assert.equal(job?.gates.specApproval?.note, "first decision");
    assert.deepEqual(
      job?.runs.map((run) => [run.phase, run.attempt]),
      [
        ["red", 1],
        ["green", 1],
        ["prove", 1],
      ],
      "every phase advanced exactly once",
    );
    assert.equal(job?.attempts.green, 1);
    assert.equal(job?.attempts.prove, 1);
    assert.equal(onlyOfKind(trace.traced, "espec.green").owner, jobTaskId, "exactly one GREEN child was spawned");
    assert.equal(onlyOfKind(trace.traced, "espec.prove").owner, jobTaskId, "exactly one PROVE child was spawned");
    const proof = await harness.snapshot(ProofDoc, planId, context);
    assert.equal(proof?.checks.length, 1, "one PROVE run means one check, not two");

    const decisions = (await root.entries({ order: "ascending" }, 100, undefined, context)).items.filter(
      GateDecision.is,
    );
    assert.deepEqual(
      decisions.map((entry) => entry.data.verb),
      ["start", "approve", "approve"],
      "both invocations are journaled even though only the first was consumed",
    );
  } finally {
    trace.detach();
    await harness.close(context);
  }
});

test("a disapproved spec parks the job for a human instead of spawning GREEN", async () => {
  const context = BACKGROUND_CONTEXT;
  const planId = "plan-rejected";
  const { harness, root } = await open(planId);
  const trace = await traceGraph(harness);

  try {
    const jobTaskId = await commitPlan(root, planId, PLAN);
    await untilTask(
      harness,
      jobTaskId,
      "sleeping at plan-gate",
      (node) => node.state.status === "sleeping" && node.state.phase === "plan-gate",
    );
    await deliver(root, planId, jobTaskId, "start", StartRequest, { by: "test", at: Date.now() });
    await untilTask(
      harness,
      jobTaskId,
      "sleeping at spec-gate",
      (node) => node.state.status === "sleeping" && node.state.phase === "spec-gate",
    );

    await deliver(root, planId, jobTaskId, "approve", SpecApproval, { approved: false, note: "spec is vague" });
    const parked = await untilTask(
      harness,
      jobTaskId,
      "sleeping at needs-human",
      (node) => node.state.status === "sleeping" && node.state.phase === "needs-human",
    );
    assert.equal(parked.state.status, "sleeping");
    if (parked.state.status !== "sleeping") throw new Error("unreachable");
    assert.deepEqual(
      parked.state.signals?.map((signal) => signal.signal),
      ["espec.human-intervention", "espec.retry-request"],
      "the park waits on the typed intervention and retry signals",
    );
    assert.equal(parked.state.signals?.[0]?.key, planSignalKey(planId));
    assert.equal(parked.state.signals?.[1]?.key, `${planId}#1`, "a retry addresses the parked round on its attempt key");

    const rejected = await harness.snapshot(JobDoc, planId, context);
    assert.equal(rejected?.phase, "needs-human");
    assert.equal(rejected?.gates.specApproval?.approved, false);
    assert.equal(rejected?.gates.specApproval?.note, "spec is vague");
    assert.equal(rejected?.approvedPlan, null, "nothing is approved, so nothing is frozen");
    assert.deepEqual(
      [...trace.traced.values()]
        .map((node) => node.kind)
        .filter((kind) => kind === "espec.green" || kind === "espec.prove" || kind === "espec.promote"),
      [],
      "a disapproval creates no GREEN, PROVE, or PROMOTE child",
    );
    const live = await graphNow(harness);
    assert.deepEqual(Object.keys(live.tasks), [String(jobTaskId)], "only the parked supervisor is live");
  } finally {
    trace.detach();
    await harness.close(context);
  }
});
