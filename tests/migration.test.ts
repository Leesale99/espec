/**
 * Version migration, end to end: a job stored under `JobTask` version 1 survives and behaves under version 2.
 *
 * Why: the routing change bumps the supervisor's definition, and the contract says a parked checkpoint is a
 * promise — a version bump must convert it, not reinterpret it. This suite seeds a real SQLite session with a
 * stand-in version-1 `espec.job` definition parked exactly as version 1 parked it (the same round-scoped keys,
 * the same checkpoint shapes), closes it, reopens the same storage with the real registry, and drives the v2
 * verbs: a legacy `needs-human` park routes through a retry, and a legacy `spec-gate` park still sleeps on the
 * plan key (the receipt has no `entry`, which means 1) and accepts the v2 `approve` verb.
 *
 * Depends on: the composition barrel (the real machine, the session lock), the state and workflow barrels for the
 * vocabulary and the park keys, and the installed pi-durable 1.8.0 surface. The stand-in definition is test-only:
 * `src/` keeps one `espec.job`.
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import {
  Harness,
  createRegistry,
  defineTask,
  type Conversation,
  type TaskGraphNode,
  type TaskId,
} from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { openEspec, openSession, type EspecMachine } from "../src/composition/index.ts";
import {
  ABSENT_PLAN_SEED,
  HumanIntervention,
  JobDoc,
  PlanDoc,
  RetryRequest,
  SpecApproval,
  planSignalKey,
  type PlanContent,
} from "../src/state/index.ts";
import { humanKey, retryKey } from "../src/workflow/index.ts";

const FAUX_MODEL = { provider: "faux", modelId: "faux-1" } as const;

const PLAN: PlanContent = {
  summary: "Add a greeting helper and cover it with a test.",
  steps: [{ action: "Add greet(name) to src/greet.ts", files: ["src/greet.ts"] }],
  capture: { command: "pnpm test" },
  prove: [{ name: "tests", command: "pnpm prove" }],
  workspace: "/workspace/legacy",
};

/** A command runner whose PROVE command passes; no capture check runs in this suite. */
function scriptedEnv(cwd: string): ExecutionEnv {
  return {
    id: "espec-migration-test-env",
    cwd,
    exec: async (command, options, context) => {
      const text = Array.isArray(command) ? command.join(" ") : command;
      options?.onOutput?.("ok 1 - greet returns a greeting\n", context, { stream: "stdout" });
      return { ok: true as const, value: { exitCode: text === "pnpm prove" ? 0 : 1 } };
    },
  } as unknown as ExecutionEnv;
}

/** Where the version-1 job was parked; the two exits the real v2 verbs must route. */
type LegacyPark = "needs-human" | "spec-gate";

type LegacyInput = {
  planId: string;
  park: LegacyPark;
  capture?: PlanContent["capture"];
  prove?: PlanContent["prove"];
  workspace?: { kind: "worktree"; path: string };
};

type LegacyState = { phase: "needs-human"; round: number } | { phase: "spec-gate" };

type LegacyResult = { planId: string; outcome: "proved" | "aborted" };

/**
 * A version-1 `espec.job` stand-in: it only has to store the same kind, input, and parked checkpoint a real
 * version-1 supervisor stored. On reopen the real `JobTask` (version 2) owns the record and migrates it.
 */
const LegacyJob = defineTask<LegacyInput, LegacyState, LegacyResult>({
  name: "espec.job",
  version: 1,
  initial: (input) =>
    input.park === "spec-gate" ? { phase: "spec-gate" } : { phase: "needs-human", round: 0 },
  phases: {
    "needs-human": async (task, runtime, context) => {
      const planId = task.input.planId;
      await runtime.commit(
        () => ({
          status: "sleeping",
          checkpoint: { phase: "needs-human", round: 0 },
          signals: [
            HumanIntervention.key(humanKey(planId, 0)),
            RetryRequest.key(retryKey(planId, 0)),
          ],
        }),
        context,
      );
    },
    "spec-gate": async (task, runtime, context) => {
      const planId = task.input.planId;
      await runtime.commit(
        () => ({
          status: "sleeping",
          checkpoint: { phase: "spec-gate" },
          signals: [SpecApproval.key(planSignalKey(planId))],
        }),
        context,
      );
    },
  },
  abort: async (_task, runtime, context) => {
    await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
  },
  migrate: (input, checkpoint) => ({
    input: input as unknown as LegacyInput,
    checkpoint: checkpoint as LegacyState,
  }),
});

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

/** The durable records of one task kind, oldest first. */
async function taskRecords(machine: EspecMachine, kind: string) {
  const page = await machine.root.commit((tx) => tx.scanTasks({}, 128), BACKGROUND_CONTEXT);
  return page.items.filter((record) => record.kind === kind);
}

/**
 * Seed one SQLite session with two version-1 jobs: one parked in `needs-human`, one parked in `spec-gate`.
 * A real version-1 `espec.job` task is created and run so the stored sleep is the one version 1 committed.
 */
async function seedLegacySession(
  sessionDir: string,
  plans: readonly { planId: string; park: LegacyPark }[],
): Promise<Map<string, TaskId>> {
  const faux = fauxProvider();
  faux.setResponses([]);
  const models = createModels();
  models.setProvider(faux.provider);

  const session = await openSession(sessionDir);
  const registry = createRegistry();
  registry.install({ name: "espec.workflow", tasks: [LegacyJob] });
  const harness = await Harness.open(
    session.storage,
    { models, registry, env: () => undefined },
    BACKGROUND_CONTEXT,
  );
  const root: Conversation = await harness.root(BACKGROUND_CONTEXT, { agent: { model: FAUX_MODEL } });
  const ids = await root.commit(async (tx) => {
    const created = new Map<string, TaskId>();
    for (const { planId, park } of plans) {
      const jobTaskId = await tx.createTask(
        LegacyJob,
        {
          planId,
          park,
          ...(PLAN.capture === undefined ? {} : { capture: PLAN.capture }),
          ...(PLAN.prove === undefined ? {} : { prove: PLAN.prove }),
          ...(PLAN.workspace === undefined ? {} : { workspace: { kind: "worktree" as const, path: PLAN.workspace } }),
        },
        { ownership: { kind: "conversation" }, conversationId: root.id },
      );
      const plan = await tx.doc(PlanDoc, planId, ABSENT_PLAN_SEED);
      plan.plan = PLAN;
      plan.jobTaskId = jobTaskId;
      plan.createdAt = 1;
      plan.amendedAt = 1;
      const job = await tx.doc(JobDoc, planId, { planId });
      job.phase = park;
      created.set(planId, jobTaskId);
    }
    return created;
  }, BACKGROUND_CONTEXT);
  harness.resume();
  for (const { planId, park } of plans) {
    const id = ids.get(planId);
    assert.ok(id !== undefined);
    await parkedIn(harness, id, park);
  }
  await harness.close(BACKGROUND_CONTEXT);
  await session.close(BACKGROUND_CONTEXT);
  return ids;
}

test("version-1 parked jobs migrate and the version-2 verbs route them", async () => {
  const dir = await mkdtemp(join(tmpdir(), "espec-migration-"));
  const humanPlan = "plan-legacy-human";
  const specPlan = "plan-legacy-spec";
  let machine: EspecMachine | undefined;

  try {
    const ids = await seedLegacySession(dir, [
      { planId: humanPlan, park: "needs-human" },
      { planId: specPlan, park: "spec-gate" },
    ]);
    const humanJob = ids.get(humanPlan);
    const specJob = ids.get(specPlan);
    assert.ok(humanJob !== undefined);
    assert.ok(specJob !== undefined);

    const faux = fauxProvider();
    faux.setResponses([fauxAssistantMessage("Implemented greet; the suite is green.")]);
    const models = createModels();
    models.setProvider(faux.provider);
    machine = await openEspec({
      sessionDir: dir,
      models,
      context: BACKGROUND_CONTEXT,
      agent: { model: FAUX_MODEL },
      environment: (ref) => {
        assert.equal(ref.kind, "worktree");
        return scriptedEnv(ref.path);
      },
    });

    // The legacy needs-human park has no recorded `from`; a retry carries its own scope, so it routes and re-parks
    // from PROVE (no GREEN conversation exists to prove), one round further out.
    await parkedIn(machine.harness, humanJob, "needs-human");
    assert.equal(await machine.controller.retry(humanPlan, "prove"), "delivered");
    await untilTask(
      machine.harness,
      humanJob,
      (node) =>
        node.state.status === "sleeping" &&
        node.state.phase === "needs-human" &&
        node.state.signals?.[0]?.key === `${humanPlan}#1`,
    );
    const retried = await machine.harness.snapshot(JobDoc, humanPlan, BACKGROUND_CONTEXT);
    assert.equal(retried?.phase, "needs-human");
    assert.equal(retried?.gates.retry?.scope, "prove", "the retry routed the legacy park");
    assert.equal(retried?.gates.retry?.round, 1);
    assert.equal(retried?.gates.retry?.key, retryKey(humanPlan, 0));
    assert.equal(retried?.gates.human, undefined, "a retry writes a retry receipt, not a human one");

    const humanRecord = (await taskRecords(machine, "espec.job")).find((record) => record.id === humanJob);
    assert.equal(humanRecord?.version, 2, "the resumed supervisor is stored at the current version");

    // A legacy spec-gate park has no receipt `entry`, which means entry 1: it still sleeps on the plan key, and the
    // v2 `approve` verb derives that same key. Approval then proves the loop resumes normally.
    const specParked = await parkedIn(machine.harness, specJob, "spec-gate");
    assert.equal(specParked.state.status, "sleeping");
    if (specParked.state.status === "sleeping") {
      assert.equal(specParked.state.signals?.[0]?.key, planSignalKey(specPlan));
    }
    const legacyJob = await machine.harness.snapshot(JobDoc, specPlan, BACKGROUND_CONTEXT);
    assert.equal(legacyJob?.gates.specApproval, undefined, "nothing was approved under version 1");

    assert.equal(await machine.controller.approve(specPlan, { approved: true }), "delivered");
    await parkedIn(machine.harness, specJob, "promote-gate");

    const approved = await machine.harness.snapshot(JobDoc, specPlan, BACKGROUND_CONTEXT);
    assert.equal(approved?.gates.specApproval?.key, planSignalKey(specPlan), "entry absent means 1, the plan key");
    assert.equal(approved?.gates.specApproval?.entry, 1);
    assert.equal(approved?.approvedPlan?.key, planSignalKey(specPlan));
    assert.deepEqual(approved?.approvedPlan?.plan, PLAN);
    assert.equal(approved?.attempts.green, 1, "the migrated input still carries the plan facts GREEN needs");

    const specRecord = (await taskRecords(machine, "espec.job")).find((record) => record.id === specJob);
    assert.equal(specRecord?.version, 2, "the legacy gate resumed at the current version");
  } finally {
    await machine?.close();
    await rm(dir, { recursive: true, force: true });
  }
});
