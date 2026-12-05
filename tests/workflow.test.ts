import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  createRegistry,
  defineExtension,
  defineTask,
  Harness,
  MemoryStorage,
} from "@earendil-works/pi-durable";

import { EspecError } from "../src/domain/errors.ts";
import type { Job } from "../src/domain/models.ts";
import { capture } from "../src/git/capture.ts";
import { openStore, type Store } from "../src/runtime/store.ts";
import { configureWorkflow, startJob } from "../src/workflow/job.ts";
import { specApproval } from "../src/workflow/signals.ts";
import type { AgentRunner } from "../src/execution/agent.ts";
import {
  defaultWorkflowConfig,
  deleteRef,
  fakeAgent,
  git,
  prepareProject,
  readJob,
  refOid,
  seedPlan,
  unreachableCommits,
  waitForJobPhase,
  writeInStage,
  type GitProject,
} from "./helpers/workflow.ts";
import type { EspecConfig } from "../src/config.ts";

interface WorkflowFixture {
  readonly project: GitProject;
  readonly store: Store;
  readonly planId: string;
}

async function openWorkflow(t: TestContext, config: EspecConfig): Promise<WorkflowFixture> {
  const project = prepareProject(t, config);
  const store = await openStore({ projectDir: project.dir });
  t.after(async () => {
    await store.close().catch(() => undefined);
  });
  const plan = await seedPlan(store, { planId: "plan-1" });
  return { project, store, planId: plan.planId };
}

function passAgent(): AgentRunner {
  return fakeAgent((request) => {
    writeInStage(request, "spec/new-spec.md", "new spec\n");
    return "RED wrote the spec";
  });
}

function attemptOf(job: Record<string, unknown>, index = 0): Record<string, unknown> {
  const attempts = job.attempts as Record<string, unknown>[];
  const attempt = attempts[index];
  assert.ok(attempt !== undefined, "expected an attempt");
  return attempt;
}

test("/start is immutable and a second live job is SLOT_BUSY", async (t) => {
  const { project, store, planId } = await openWorkflow(t, defaultWorkflowConfig());
  const agents = passAgent();
  const started = await startJob(store, planId, { agents });
  const job = (await waitForJobPhase(store, started.taskId, "awaiting_spec")) as unknown as Job;

  assert.equal(job.phase, "awaiting_spec");
  assert.equal(job.attempts.length, 1);
  assert.deepEqual(
    agents.calls.map((call) => call.role),
    ["red"],
    "Validate RED is one sub-part: the RED agent is the only model turn",
  );
  assert.equal(started.job.baselineOid, git(project.dir, ["rev-parse", "HEAD"]).trim());

  const before = await store.harness.getTask(started.taskId, BACKGROUND_CONTEXT);
  assert.ok(before !== undefined);

  await assert.rejects(
    () => startJob(store, planId, { agents }),
    (error: unknown) => error instanceof EspecError && error.code === "SLOT_BUSY",
  );

  const after = await store.harness.getTask(started.taskId, BACKGROUND_CONTEXT);
  assert.ok(after !== undefined);
  assert.deepEqual(after.input, { planId, rev: 1, baselineOid: started.job.baselineOid });
  assert.deepEqual(after.input, before.input);
  assert.notEqual(after.state.status, "terminal");
});

test("checks.red non-zero goes to needs_human with no capture and no retention ref", async (t) => {
  const config = defaultWorkflowConfig({
    checks: { red: [[process.execPath, "-e", "process.exit(3)"]], prove: [[process.execPath, "-e", "process.exit(0)"]] },
  });
  const { project, store, planId } = await openWorkflow(t, config);
  const agents = fakeAgent(() => "RED");
  const started = await startJob(store, planId, { agents });
  const job = (await waitForJobPhase(store, started.taskId, "needs_human")) as unknown as Job;

  assert.match(String(job.reason), /checks\.red failed/);
  const attempt = attemptOf(job as unknown as Record<string, unknown>);
  assert.equal(attempt.capturedOid, undefined);
  assert.equal(attempt.captureAt, undefined);
  assert.equal(refOid(project.dir, `refs/espec/${String(attempt.taskId)}`), undefined);
  assert.deepEqual(unreachableCommits(project.dir), []);
  assert.deepEqual(
    agents.calls.map((call) => call.role),
    ["red"],
    "the RED agent is the only model turn; a failing check ends the stage",
  );
});

test("restrictTo: inside specPaths captures, outside CAPTURE_FAILED keeps captureAt and captures nothing", async (t) => {
  await t.test("inside", async (t) => {
    const { project, store, planId } = await openWorkflow(t, defaultWorkflowConfig());
    const started = await startJob(store, planId, { agents: passAgent() });
    const job = (await waitForJobPhase(store, started.taskId, "awaiting_spec")) as unknown as Job;
    const attempt = attemptOf(job as unknown as Record<string, unknown>);
    assert.equal(typeof attempt.capturedOid, "string");
    assert.equal(refOid(project.dir, `refs/espec/${String(attempt.taskId)}`), attempt.capturedOid);
  });

  await t.test("outside", async (t) => {
    const { project, store, planId } = await openWorkflow(t, defaultWorkflowConfig());
    const agents = fakeAgent((request) => {
      writeInStage(request, "src/not-a-spec.ts", "export const nope = 1;\n");
      return "RED also touched code";
    });
    const started = await startJob(store, planId, { agents });
    const job = (await waitForJobPhase(store, started.taskId, "needs_human")) as unknown as Job;
    const attempt = attemptOf(job as unknown as Record<string, unknown>);

    assert.match(String(job.reason), /CAPTURE_FAILED/);
    assert.match(String(job.reason), /outside/);
    assert.equal(typeof attempt.captureAt, "string", "captureAt was persisted before capture");
    assert.equal(attempt.capturedOid, undefined);
    assert.equal(refOid(project.dir, `refs/espec/${String(attempt.taskId)}`), undefined);
    assert.deepEqual(unreachableCommits(project.dir), []);
  });
});

test("a commit object without its retention ref is recomputed and the ref is rewritten", async (t) => {
  const project = prepareProject(t, defaultWorkflowConfig());
  const agents = passAgent();
  const reached = deferredReached();

  const hooks = {
    async beforeCapture(info: { attempt: { dir: string; taskId: string; captureAt?: string } }, signal: AbortSignal) {
      const attempt = info.attempt;
      reached.resolve(attempt);
      await new Promise<void>((_, reject) => {
        if (signal.aborted) {
          reject(new Error("closed"));
          return;
        }
        signal.addEventListener("abort", () => reject(new Error("closed")), { once: true });
      });
    },
  };

  const firstStore = await openStore({ projectDir: project.dir });
  const plan = await seedPlan(firstStore, { planId: "plan-1" });
  const started = await startJob(firstStore, plan.planId, { agents, hooks });
  const pending = await reached.promise;

  const jobBefore = (await readJob(firstStore, started.taskId)) as unknown as Job;
  const attemptBefore = attemptOf(jobBefore as unknown as Record<string, unknown>);
  assert.equal(typeof attemptBefore.captureAt, "string");
  assert.equal(attemptBefore.capturedOid, undefined);

  const expected = await capture(
    `${project.dir}/${pending.dir}`,
    {
      baselineOid: String(jobBefore.baselineOid),
      taskId: String(attemptBefore.taskId),
      captureAt: String(attemptBefore.captureAt),
      message: `espec capture ${String(attemptBefore.taskId)}`,
    },
    { restrictTo: ["spec/"], repo: project.dir },
  );
  deleteRef(project.dir, `refs/espec/${String(attemptBefore.taskId)}`);
  assert.equal(refOid(project.dir, `refs/espec/${String(attemptBefore.taskId)}`), undefined);

  await firstStore.close();

  const reopened = await openStore({ projectDir: project.dir });
  t.after(async () => {
    await reopened.close().catch(() => undefined);
  });
  configureWorkflow({ projectDir: project.dir, agents });
  reopened.resume();

  const jobAfter = (await waitForJobPhase(reopened, started.taskId, "awaiting_spec")) as unknown as Job;
  const attemptAfter = attemptOf(jobAfter as unknown as Record<string, unknown>);
  assert.equal(attemptAfter.captureAt, attemptBefore.captureAt);
  assert.equal(attemptAfter.capturedOid, expected.oid);
  assert.equal(refOid(project.dir, `refs/espec/${String(attemptAfter.taskId)}`), expected.oid);
});

test("/approve is single-use and a matching signal advances to green", async (t) => {
  const { project, store, planId } = await openWorkflow(t, defaultWorkflowConfig());
  const started = await startJob(store, planId, { agents: passAgent() });
  const waiting = (await waitForJobPhase(store, started.taskId, "awaiting_spec")) as unknown as Job;
  const attempt = attemptOf(waiting as unknown as Record<string, unknown>);
  const capturedOid = String(attempt.capturedOid);
  assert.equal(refOid(project.dir, `refs/espec/${String(attempt.taskId)}`), capturedOid);

  const delivered = await store.harness.signal(
    started.taskId,
    specApproval,
    String(attempt.taskId),
    { specCommitOid: capturedOid },
    BACKGROUND_CONTEXT,
  );
  assert.equal(delivered, "delivered");

  const green = (await waitForJobPhase(store, started.taskId, "green")) as unknown as Job;
  assert.equal(green.phase, "green");

  const duplicate = await store.harness.signal(
    started.taskId,
    specApproval,
    String(attempt.taskId),
    { specCommitOid: capturedOid },
    BACKGROUND_CONTEXT,
  );
  assert.equal(duplicate, "duplicate", "the key is consumed by the first wake");

  const task = await store.harness.getTask(started.taskId, BACKGROUND_CONTEXT);
  assert.ok(task !== undefined);
  assert.notEqual(task.state.status, "terminal", "green stays live for Phase 3");
});

test("a mismatched specCommitOid goes to needs_human and never advances", async (t) => {
  const { store, planId } = await openWorkflow(t, defaultWorkflowConfig());
  const started = await startJob(store, planId, { agents: passAgent() });
  const waiting = (await waitForJobPhase(store, started.taskId, "awaiting_spec")) as unknown as Job;
  const attempt = attemptOf(waiting as unknown as Record<string, unknown>);

  await store.harness.signal(
    started.taskId,
    specApproval,
    String(attempt.taskId),
    { specCommitOid: "0".repeat(40) },
    BACKGROUND_CONTEXT,
  );

  const job = (await waitForJobPhase(store, started.taskId, "needs_human")) as unknown as Job;
  assert.match(String(job.reason), /spec approval mismatch/);
  assert.notEqual(job.phase, "green");
});

test("crash window mid-agent: no capture; resume re-runs the attempt", async (t) => {
  const project = prepareProject(t, defaultWorkflowConfig());
  const called = deferredReached();
  const hanging: AgentRunner = {
    async run(request, context) {
      assert.equal(request.role, "red", "RED is the only stage agent");
      called.resolve(undefined);
      await new Promise<void>((_, reject) => {
        if (context.runtime.signal.aborted) {
          reject(new Error("closed"));
          return;
        }
        context.runtime.signal.addEventListener("abort", () => reject(new Error("closed")), { once: true });
      });
      return { output: "never" };
    },
  };

  let store = await openStore({ projectDir: project.dir });
  const plan = await seedPlan(store, { planId: "plan-1" });
  const started = await startJob(store, plan.planId, { agents: hanging });
  await called.promise;

  const before = (await readJob(store, started.taskId)) as unknown as Job;
  const attemptBefore = attemptOf(before as unknown as Record<string, unknown>);
  assert.equal(before.phase, "red");
  assert.equal(attemptBefore.capturedOid, undefined);
  assert.equal(refOid(project.dir, `refs/espec/${String(attemptBefore.taskId)}`), undefined);
  assert.deepEqual(unreachableCommits(project.dir), []);

  await store.close();

  store = await openStore({ projectDir: project.dir });
  t.after(async () => {
    await store.close().catch(() => undefined);
  });
  configureWorkflow({ projectDir: project.dir, agents: passAgent() });
  store.resume();

  const after = (await waitForJobPhase(store, started.taskId, "awaiting_spec")) as unknown as Job;
  const attemptAfter = attemptOf(after as unknown as Record<string, unknown>);
  assert.equal(after.attempts.length, 1, "resume re-runs the same attempt");
  assert.equal(typeof attemptAfter.capturedOid, "string");
  assert.equal(refOid(project.dir, `refs/espec/${String(attemptAfter.taskId)}`), attemptAfter.capturedOid);
  assert.equal(git(project.dir, ["for-each-ref", "--format=%(refname)", "refs/espec"]).trim().split("\n").length, 1);
});

test("crash window after checks before capture: captureAt is reused and the same OID is captured", async (t) => {
  const project = prepareProject(t, defaultWorkflowConfig());
  const agents = passAgent();
  const reached = deferredReached();
  const hooks = {
    async beforeCapture(info: { attempt: { captureAt?: string } }, signal: AbortSignal) {
      reached.resolve(undefined);
      await new Promise<void>((_, reject) => {
        if (signal.aborted) {
          reject(new Error("closed"));
          return;
        }
        signal.addEventListener("abort", () => reject(new Error("closed")), { once: true });
      });
    },
  };

  let store = await openStore({ projectDir: project.dir });
  const plan = await seedPlan(store, { planId: "plan-1" });
  const started = await startJob(store, plan.planId, { agents, hooks });
  await reached.promise;

  const before = (await readJob(store, started.taskId)) as unknown as Job;
  const attemptBefore = attemptOf(before as unknown as Record<string, unknown>);
  assert.equal(before.phase, "red");
  assert.equal(typeof attemptBefore.captureAt, "string");
  assert.equal(attemptBefore.capturedOid, undefined);
  assert.equal(refOid(project.dir, `refs/espec/${String(attemptBefore.taskId)}`), undefined);

  await store.close();

  store = await openStore({ projectDir: project.dir });
  t.after(async () => {
    await store.close().catch(() => undefined);
  });
  configureWorkflow({ projectDir: project.dir, agents });
  store.resume();

  const after = (await waitForJobPhase(store, started.taskId, "awaiting_spec")) as unknown as Job;
  const attemptAfter = attemptOf(after as unknown as Record<string, unknown>);
  assert.equal(attemptAfter.captureAt, attemptBefore.captureAt);

  const expected = await capture(
    `${project.dir}/${String(attemptAfter.dir)}`,
    {
      baselineOid: String(after.baselineOid),
      taskId: String(attemptAfter.taskId),
      captureAt: String(attemptAfter.captureAt),
      message: `espec capture ${String(attemptAfter.taskId)}`,
    },
    { restrictTo: ["spec/"], repo: project.dir },
  );
  assert.equal(attemptAfter.capturedOid, expected.oid);
  assert.equal(refOid(project.dir, `refs/espec/${String(attemptAfter.taskId)}`), expected.oid);
});

function deferredReached(): { promise: Promise<{ dir: string; taskId: string; captureAt?: string } | undefined>; resolve(value: { dir: string; taskId: string; captureAt?: string } | undefined): void } {
  let resolve!: (value: { dir: string; taskId: string; captureAt?: string } | undefined) => void;
  const promise = new Promise<{ dir: string; taskId: string; captureAt?: string } | undefined>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

test("pi-durable rejects a second sleep on a consumed signal key", async () => {
  let observed = "";
  const ReSleep = defineTask<Record<string, never>, { phase: "first" } | { phase: "second" }, null>({
    name: "test.resleep",
    version: 1,
    initial: () => ({ phase: "first" }),
    phases: {
      first: (_task, runtime, context) =>
        runtime.commit(
          () => ({
            status: "sleeping",
            signals: [specApproval.key("attempt-1")],
            checkpoint: { phase: "second" },
          }),
          context,
        ),
      second: async (_task, runtime, context) => {
        try {
          await runtime.commit(
            () => ({
              status: "sleeping",
              signals: [specApproval.key("attempt-1")],
              checkpoint: { phase: "second" },
            }),
            context,
          );
        } catch (error) {
          observed = error instanceof Error ? error.message : String(error);
          await runtime.commit(
            () => ({ status: "terminal", outcome: { status: "completed", result: null } }),
            context,
          );
          return;
        }
        await runtime.commit(
          () => ({
            status: "terminal",
            outcome: { status: "failed", error: { message: "a second sleep on the key was accepted" } },
          }),
          context,
        );
      },
    },
    abort: (_task, runtime, context) =>
      runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
  });

  const registry = createRegistry();
  registry.install(defineExtension({ name: "test-resleep", tasks: [ReSleep] }));
  const harness = await Harness.open(
    new MemoryStorage(),
    { models: createModels(), registry },
    BACKGROUND_CONTEXT,
  );

  try {
    const root = await harness.root(BACKGROUND_CONTEXT);
    const taskId = await root.commit(
      (tx) =>
        tx.createTask(
          ReSleep,
          {},
          { ownership: { kind: "conversation" }, conversationId: root.id },
        ),
      BACKGROUND_CONTEXT,
    );
    harness.resume();
    assert.equal(
      await harness.signal(
        taskId,
        specApproval,
        "attempt-1",
        { specCommitOid: "a".repeat(40) },
        BACKGROUND_CONTEXT,
      ),
      "delivered",
    );

    const settled = await harness.waitForTask(taskId, BACKGROUND_CONTEXT);
    assert.equal(settled.state.outcome.status, "completed");
    assert.match(observed, /already woke a wait/);
  } finally {
    await harness.close(BACKGROUND_CONTEXT);
  }
});
