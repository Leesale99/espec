import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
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
import { exportProofBundle } from "../src/export.ts";
import { capture } from "../src/git/capture.ts";
import { PROOF_DOC_KIND, openStore, type Store } from "../src/runtime/store/index.ts";
import { configureWorkflow, currentWorkflowConfiguration, startJob } from "../src/workflow/job/index.ts";
import { specApproval } from "../src/workflow/signals.ts";
import type { AgentRequest, AgentRunner } from "../src/execution/agent/index.ts";
import {
  defaultWorkflowConfig,
  deleteRef,
  fakeAgent,
  git,
  prepareProject,
  readJob,
  refOid,
  seedPlan,
  sendSpecApproval,
  unreachableCommits,
  waitForJobPhase,
  waitForProof,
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

test("a rejected /start leaves the installed workflow config untouched", async (t) => {
  const { store, planId } = await openWorkflow(t, defaultWorkflowConfig());
  const original = passAgent();
  const started = await startJob(store, planId, { agents: original });
  await waitForJobPhase(store, started.taskId, "awaiting_spec");

  const before = currentWorkflowConfiguration();
  assert.equal(before?.agents, original);

  const injected = fakeAgent(() => "a rejected start must not install me");
  await assert.rejects(
    () => startJob(store, planId, { agents: injected, hooks: {} }),
    (error: unknown) => error instanceof EspecError && error.code === "SLOT_BUSY",
  );

  const after = currentWorkflowConfiguration();
  assert.equal(after?.agents, original, "the previous agent runner is restored/kept");
  assert.equal(after?.hooks, before?.hooks, "the previous hooks are restored/kept");
});

test("a second open of the same project keeps an injected workflow agent", async (t) => {
  const project = prepareProject(t, defaultWorkflowConfig());
  const first = await openStore({ projectDir: project.dir });
  t.after(async () => {
    await first.close().catch(() => undefined);
  });

  const injected = passAgent();
  configureWorkflow({ projectDir: project.dir, agents: injected });
  const second = await openStore({ projectDir: project.dir });
  t.after(async () => {
    await second.close().catch(() => undefined);
  });

  assert.equal(currentWorkflowConfiguration()?.agents, injected);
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
  assert.match(String(job.reason), /recovery: \/retry red/);
  assert.ok(!String(job.reason).includes("\n"), "the reason stays one line");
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

/* -------------------------------------------------------------------------- */
/* M2: GREEN → capture → PROVE → Proof                                        */
/* -------------------------------------------------------------------------- */

type AgentHandler = (request: AgentRequest) => string | Promise<string>;

function m2Agent(): AgentHandler {
  return (request) => {
    if (request.role === "red") {
      writeInStage(request, "spec/new-spec.md", "new spec\n");
      return "RED wrote the spec";
    }
    writeInStage(request, "src/impl.ts", "export const impl = 1;\n");
    return "GREEN implemented it";
  };
}

async function startApproved(
  t: TestContext,
  handler: AgentHandler,
  config: EspecConfig = defaultWorkflowConfig(),
): Promise<{
  project: GitProject;
  store: Store;
  started: Awaited<ReturnType<typeof startJob>>;
  agents: ReturnType<typeof fakeAgent>;
  redAttempt: Record<string, unknown>;
}> {
  const { project, store, planId } = await openWorkflow(t, config);
  const agents = fakeAgent(handler);
  const started = await startJob(store, planId, { agents });
  const waiting = (await waitForJobPhase(store, started.taskId, "awaiting_spec")) as unknown as Job;
  const redAttempt = attemptOf(waiting as unknown as Record<string, unknown>);
  await sendSpecApproval(store, started.taskId, {
    taskId: String(redAttempt.taskId),
    capturedOid: String(redAttempt.capturedOid),
  });
  return { project, store, started, agents, redAttempt };
}

function filesUnder(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    files.push(relative(dir, join(entry.parentPath, entry.name)));
  }
  return files;
}

test("M2 demo: RED spec → approve → GREEN (specs absent) → capture → PROVE → proved", async (t) => {
  const { project, store, started, agents, redAttempt } = await startApproved(t, m2Agent());
  const job = (await waitForJobPhase(store, started.taskId, "proved")) as unknown as Job;

  assert.equal(job.phase, "proved");
  assert.equal(job.reason, undefined, "a passed proof clears the reason");
  assert.deepEqual(
    job.attempts.map((attempt) => attempt.stage),
    ["red", "green"],
  );
  assert.equal(job.attempts.length, 2, "attempts are add-only: one RED, one GREEN");
  for (const attempt of job.attempts) {
    assert.equal(typeof attempt.capturedOid, "string", `${attempt.stage} was captured`);
    assert.equal(typeof attempt.captureAt, "string", `${attempt.stage} has a stable captureAt`);
  }

  const red = job.attempts[0];
  const green = job.attempts[1];
  assert.ok(red !== undefined && green !== undefined);
  assert.equal(red.capturedOid, String(redAttempt.capturedOid), "the approved subject is the RED capture");
  assert.equal(refOid(project.dir, `refs/espec/${green.taskId}`), green.capturedOid);

  assert.deepEqual(
    agents.calls.map((call) => call.role),
    ["red", "green"],
    "GREEN is one model turn after the approval",
  );
  const greenCall = agents.calls[1];
  assert.ok(greenCall !== undefined);
  assert.equal(greenCall.cwd, join(project.dir, ".espec", "work", job.jobId, "green-1"));

  const proof = await waitForProof(store, job.jobId);
  assert.equal(proof.proofId, `${job.jobId}-green-1`);
  assert.equal(proof.jobId, job.jobId);
  assert.equal(proof.verdict, "passed");
  assert.equal(proof.specCommitOid, red.capturedOid);
  assert.equal(proof.candidateOid, green.capturedOid);
  assert.equal(proof.baselineOid, job.baselineOid);
  assert.ok(proof.checks.length > 0, "PROVE records at least one check");
  for (const check of proof.checks) {
    assert.ok(existsSync(check.logPath), `check log ${check.logPath} exists on disk`);
  }

  // The proof satisfies the export bundle, which renders exactly the stored record.
  const bundle = await exportProofBundle(store, job.jobId);
  const rendered: unknown = JSON.parse(readFileSync(join(bundle.dir, "proof.json"), "utf8"));
  assert.deepEqual(rendered, proof);
  assert.deepEqual(bundle.proof, proof);
});

test("GREEN sees no specs and its prompt does not carry the approved spec body", async (t) => {
  const { project, store, started, agents } = await startApproved(t, m2Agent());
  const job = (await waitForJobPhase(store, started.taskId, "proved")) as unknown as Job;

  const greenDir = join(project.dir, ".espec", "work", job.jobId, "green-1");
  assert.equal(existsSync(join(greenDir, "spec")), false, "the spec path itself is gone");
  const files = filesUnder(greenDir);
  for (const file of files) {
    assert.ok(!file.startsWith("spec/"), `${file} must not survive under a specPath prefix`);
  }
  assert.ok(files.includes("README.md"), "non-spec baseline files survive");
  assert.ok(files.includes("src/impl.ts"), "the GREEN agent wrote its implementation");

  const greenCall = agents.calls.find((call) => call.role === "green");
  assert.ok(greenCall !== undefined);
  assert.ok(!greenCall.prompt.includes("new spec"), "the approved spec body is not in the GREEN prompt");
});

test("a failing checks.prove persists a failed Proof and parks needs_human with one reason line", async (t) => {
  const failing = [process.execPath, "-e", "process.exit(1)"];
  const config = defaultWorkflowConfig({
    checks: {
      red: [[process.execPath, "-e", "process.exit(0)"]],
      prove: [failing],
    },
  });
  const { store, started } = await startApproved(t, m2Agent(), config);
  const job = (await waitForJobPhase(store, started.taskId, "needs_human")) as unknown as Job;

  assert.match(String(job.reason), /checks\.prove failed/);
  assert.ok(String(job.reason).includes(failing.join(" ")), "the reason names the failing argv");
  assert.ok(String(job.reason).includes("(exit 1)"));
  assert.ok(!String(job.reason).includes("\n"), "the reason is one line");

  const proof = await store.getProof(job.jobId);
  assert.ok(proof !== undefined, "the failed Proof is persisted too");
  assert.equal(proof.verdict, "failed");
  assert.deepEqual(
    proof.checks.map((check) => check.exitCode),
    [1],
  );
});

test("SPEC_MISMATCH mid-run is a failed verdict and needs_human starting with SPEC_MISMATCH", async (t) => {
  const mutate = [
    process.execPath,
    "-e",
    "require('node:fs').appendFileSync('spec/new-spec.md', 'mutated in a check\\n')",
  ];
  const config = defaultWorkflowConfig({
    checks: {
      red: [[process.execPath, "-e", "process.exit(0)"]],
      prove: [mutate],
    },
  });
  const { store, started } = await startApproved(t, m2Agent(), config);
  const job = (await waitForJobPhase(store, started.taskId, "needs_human")) as unknown as Job;

  assert.ok(String(job.reason).startsWith("SPEC_MISMATCH"), `reason was ${String(job.reason)}`);
  assert.ok(!String(job.reason).includes("\n"), "the reason is one line");

  const proof = await store.getProof(job.jobId);
  assert.ok(proof !== undefined);
  assert.equal(proof.verdict, "failed");
  assert.equal(proof.checks[0]?.exitCode, 0, "the mutating check itself exited 0");
});

test("Proof lives in the session doc family keyed by jobId, never on the job task", async (t) => {
  const { store, started } = await startApproved(t, m2Agent());
  const job = (await waitForJobPhase(store, started.taskId, "proved")) as unknown as Job;
  const proof = await waitForProof(store, job.jobId);

  let sessionKey: string | undefined;
  let cursor: Awaited<ReturnType<Store["storage"]["scanDocuments"]>>["next"];
  do {
    const page = await store.storage.scanDocuments(
      { scope: { kind: "session" }, at: "current", kind: PROOF_DOC_KIND },
      100,
      cursor,
      BACKGROUND_CONTEXT,
    );
    for (const record of page.items) {
      if (record.key === job.jobId) sessionKey = record.key;
    }
    cursor = page.next;
  } while (cursor !== undefined);
  assert.equal(sessionKey, job.jobId, "the session record is keyed by jobId");

  let taskProof: unknown;
  cursor = undefined;
  do {
    const page = await store.storage.scanDocuments(
      { scope: { kind: "task", taskId: started.taskId }, at: "current" },
      100,
      cursor,
      BACKGROUND_CONTEXT,
    );
    for (const record of page.items) {
      if (record.kind === PROOF_DOC_KIND) taskProof = record;
    }
    cursor = page.next;
  } while (cursor !== undefined);
  assert.equal(taskProof, undefined, "no task-scoped Proof exists on the job task");

  assert.deepEqual(proof, await store.getProof(job.jobId));
});
