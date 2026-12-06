/**
 * Phase 4 robustness (MVP.md §10): the crash windows of the milestone, the
 * terminal-fault property, and the read path that must never depend on a retired
 * task document. Every test drives the real workflow over a real Git project with
 * fake agents; a crash is a process boundary, simulated the way the Phase 2 tests
 * do it — close the store and reopen it — except the terminal fault, where the
 * storage is closed under a live harness so the record stays `running`, exactly
 * as a killed process leaves it.
 *
 * No journal, postcondition only (MVP.md §10 fact 1): recovery is asserted from
 * Git objects, the one retention ref, the one branch ref, and the durable task
 * record, never from a recovery log.
 */
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  createRegistry,
  defineExtension,
  defineTask,
  Harness,
  type Storage,
  type TaskRecord,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

import { dispatchCommand, type CommandRuntime } from "../src/app/commands.ts";
import { DashboardView, formatHistoryRow } from "../src/app/views/dashboard.ts";
import type { EspecConfig } from "../src/config.ts";
import { ERROR_CODES } from "../src/domain/errors.ts";
import type { Attempt, Job, Proof } from "../src/domain/models.ts";
import { capture } from "../src/git/capture.ts";
import {
  JOB_TASK_KIND,
  JobDoc,
  PROOF_DOC_KIND,
  openStore,
  type JobHistoryRow,
  type Store,
} from "../src/runtime/store/index.ts";
import { configureWorkflow, proofIdFor, startJob } from "../src/workflow/job/index.ts";
import { promoteRequest } from "../src/workflow/signals.ts";
import type { AgentRequest } from "../src/execution/agent/index.ts";
import {
  TEST_POLL_INTERVAL_MS,
  TEST_POLL_TIMEOUT_MS,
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
import { tempProject } from "./helpers/project.ts";

const MAIN = "refs/heads/main";

/* -------------------------------------------------------------------------- */
/* Fixtures and small helpers                                                 */
/* -------------------------------------------------------------------------- */

interface WorkflowFixture {
  readonly project: GitProject;
  readonly store: Store;
  readonly planId: string;
}

async function openWorkflow(
  t: TestContext,
  config: EspecConfig,
  planId = "plan-1",
): Promise<WorkflowFixture> {
  const project = prepareProject(t, config);
  const store = await openStore({ projectDir: project.dir });
  t.after(async () => {
    await store.close().catch(() => undefined);
  });
  const plan = await seedPlan(store, { planId });
  return { project, store, planId: plan.planId };
}

function runtime(project: GitProject, store: Store, config: EspecConfig): CommandRuntime {
  return { projectDir: project.dir, store, config, turns: [] };
}

/** RED writes the spec, GREEN writes an implementation: the only two model turns. */
function stageAgent() {
  return fakeAgent((request: AgentRequest) => {
    if (request.role === "red") {
      writeInStage(request, "spec/new-spec.md", "new spec\n");
      return "RED wrote the spec";
    }
    writeInStage(request, "src/impl.ts", "export const impl = 1;\n");
    return "GREEN implemented it";
  });
}

function attemptsOf(job: unknown): Attempt[] {
  return (job as { attempts: Attempt[] }).attempts;
}

function attemptAt(job: unknown, index: number): Attempt {
  const attempt = attemptsOf(job)[index];
  assert.ok(attempt !== undefined, `expected attempt ${index}`);
  return attempt;
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function delay(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** Wait until the checkpoint holds at least `count` attempts (and, optionally, `phase`). */
async function waitForAttempts(
  store: Store,
  taskId: number,
  count: number,
  phase?: string,
  timeoutMs = TEST_POLL_TIMEOUT_MS,
): Promise<Job> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    const job = (await readJob(store, taskId)) as unknown as Job;
    last = job;
    if (job.attempts.length >= count && (phase === undefined || job.phase === phase)) return job;
    await delay(TEST_POLL_INTERVAL_MS);
  }
  throw new Error(
    `job ${taskId} never reached ${count} attempts${phase === undefined ? "" : ` in ${phase}`}: ${JSON.stringify(last)}`,
  );
}

/** One check argv that exits 1 on its first run and 0 on every later run. */
function failsOnce(t: TestContext): string[] {
  const flag = join(tempProject(t), "already-failed");
  return [
    process.execPath,
    "-e",
    [
      'const fs = require("node:fs");',
      `const flag = ${JSON.stringify(flag)};`,
      'if (!fs.existsSync(flag)) { fs.writeFileSync(flag, "1"); process.exit(1); }',
      "process.exit(0);",
    ].join(" "),
  ];
}

const PASS = [process.execPath, "-e", "process.exit(0)"];
const FAIL = [process.execPath, "-e", "process.exit(1)"];

/** Every `refs/espec/*` retention ref, as `{ ref, oid }`. */
function retentionRefs(dir: string): { readonly ref: string; readonly oid: string }[] {
  const out = git(dir, ["for-each-ref", "--format=%(refname) %(objectname)", "refs/espec"]);
  return out
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => {
      const [ref, oid] = line.split(" ");
      assert.ok(ref !== undefined && oid !== undefined, `unexpected for-each-ref line: ${line}`);
      return { ref, oid };
    });
}

/** Every commit reachable from any ref, in git's own order. */
function reachableCommits(dir: string): string[] {
  const out = git(dir, ["rev-list", "--all"]);
  return out
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function commitType(dir: string, oid: string): string {
  return git(dir, ["cat-file", "-t", oid]).trim();
}

/** RED spec → `/approve` → GREEN → capture → PROVE, leaving the job at `proved`. */
async function startProved(
  t: TestContext,
  config: EspecConfig = defaultWorkflowConfig(),
): Promise<{ project: GitProject; store: Store; started: Awaited<ReturnType<typeof startJob>>; job: Job; proof: Proof }> {
  const { project, store, planId } = await openWorkflow(t, config);
  const started = await startJob(store, planId, { agents: stageAgent() });
  const waiting = (await waitForJobPhase(store, started.taskId, "awaiting_spec")) as unknown as Job;
  const red = attemptAt(waiting, 0);
  await sendSpecApproval(store, started.taskId, { taskId: red.taskId, capturedOid: String(red.capturedOid) });

  const job = (await waitForJobPhase(store, started.taskId, "proved")) as unknown as Job;
  const proof = await waitForProof(store, job.jobId);
  assert.equal(proof.verdict, "passed");
  return { project, store, started, job, proof };
}

function deliverPromote(store: Store, taskId: number, proofId: string, candidateOid: string): Promise<string> {
  return store.harness.signal(taskId, promoteRequest, proofId, { candidateOid }, BACKGROUND_CONTEXT);
}

/* -------------------------------------------------------------------------- */
/* (a) crash window during capture: commit object without its retention ref   */
/* -------------------------------------------------------------------------- */

test("crash window during capture: the commit is recomputed, retained, and never duplicated", async (t) => {
  const project = prepareProject(t, defaultWorkflowConfig());
  const agents = stageAgent();
  const reached = deferred<Attempt>();

  const firstStore = await openStore({ projectDir: project.dir });
  const plan = await seedPlan(firstStore, { planId: "plan-capture-crash" });
  const started = await startJob(firstStore, plan.planId, {
    agents,
    hooks: {
      async beforeCapture(info, signal) {
        reached.resolve(info.attempt);
        await new Promise<void>((_, reject) => {
          if (signal.aborted) {
            reject(new Error("closed"));
            return;
          }
          signal.addEventListener("abort", () => reject(new Error("closed")), { once: true });
        });
      },
    },
  });

  // The kill lands after `captureAt` was persisted and after the commit object
  // and tree exist, but the retention ref is gone: the object is unreachable and
  // only stable metadata can bring it back.
  const attemptBefore = await reached.promise;
  const before = (await readJob(firstStore, started.taskId)) as unknown as Job;
  assert.equal(before.phase, "red");
  assert.equal(typeof attemptBefore.captureAt, "string");
  assert.equal(attemptBefore.capturedOid, undefined);

  const expected = await capture(
    join(project.dir, attemptBefore.dir),
    {
      baselineOid: before.baselineOid,
      taskId: attemptBefore.taskId,
      captureAt: String(attemptBefore.captureAt),
      message: `espec capture ${attemptBefore.taskId}`,
    },
    { restrictTo: ["spec/"], repo: project.dir },
  );
  deleteRef(project.dir, `refs/espec/${attemptBefore.taskId}`);

  assert.equal(commitType(project.dir, expected.oid), "commit", "the commit object exists");
  assert.equal(refOid(project.dir, `refs/espec/${attemptBefore.taskId}`), undefined, "the retention ref is gone");
  assert.ok(
    unreachableCommits(project.dir).some((line) => line.includes(expected.oid)),
    "without its ref the capture commit is unreachable",
  );

  await firstStore.close();

  const store = await openStore({ projectDir: project.dir });
  t.after(async () => {
    await store.close().catch(() => undefined);
  });
  configureWorkflow({ projectDir: project.dir, agents });
  store.resume();

  const after = (await waitForJobPhase(store, started.taskId, "awaiting_spec")) as unknown as Job;
  const attemptAfter = attemptAt(after, 0);

  assert.equal(after.attempts.length, 1, "resume re-runs the same attempt, never a second one");
  assert.equal(attemptAfter.taskId, attemptBefore.taskId);
  assert.equal(attemptAfter.captureAt, attemptBefore.captureAt, "captureAt is reused, never re-stamped");
  assert.equal(attemptAfter.capturedOid, expected.oid, "the same commit OID was recomputed");

  const refs = retentionRefs(project.dir);
  assert.deepEqual(
    refs,
    [{ ref: `refs/espec/${attemptAfter.taskId}`, oid: expected.oid }],
    "exactly one retention ref, written by recovery",
  );
  assert.deepEqual(
    reachableCommits(project.dir).sort(),
    [project.baselineOid, expected.oid].sort(),
    "only the baseline and the recomputed capture are reachable: no second, different commit",
  );
  assert.deepEqual(unreachableCommits(project.dir), [], "the captured commit is retained, not orphaned");
  assert.equal(refOid(project.dir, MAIN), project.baselineOid, "recovery moves no branch");
});

/* -------------------------------------------------------------------------- */
/* (b) crash windows re-asserted across a retry                               */
/* -------------------------------------------------------------------------- */

test("crash window mid-agent on a /retry red attempt: no capture, resume re-runs it", async (t) => {
  const config = defaultWorkflowConfig({ checks: { red: [failsOnce(t)], prove: [PASS] } });
  const project = prepareProject(t, config);

  const secondRed = deferred<void>();
  const firstStore = await openStore({ projectDir: project.dir });
  const plan = await seedPlan(firstStore, { planId: "plan-retry-crash" });
  const firstAgents = fakeAgent(async (request, context) => {
    if (firstAgents.calls.length > 1) {
      // The retried attempt's agent: it reaches the model and is killed there.
      secondRed.resolve();
      await new Promise<void>((_, reject) => {
        if (context.runtime.signal.aborted) {
          reject(new Error("closed"));
          return;
        }
        context.runtime.signal.addEventListener("abort", () => reject(new Error("closed")), { once: true });
      });
    }
    writeInStage(request, "spec/new-spec.md", "new spec\n");
    return "RED wrote the spec";
  });

  const started = await startJob(firstStore, plan.planId, { agents: firstAgents });
  const parked = (await waitForJobPhase(firstStore, started.taskId, "needs_human")) as unknown as Job;
  assert.match(String(parked.reason), /checks\.red failed/);
  const firstAttempt = attemptAt(parked, 0);
  assert.equal(firstAttempt.capturedOid, undefined);

  const retried = await dispatchCommand(
    { kind: "retry", stage: "red" },
    runtime(project, firstStore, config),
  );
  assert.equal(retried.notice, `retry delivered for ${parked.jobId} attempt ${firstAttempt.taskId}`);
  await secondRed.promise;

  // Killed mid-agent: the new attempt has no `captureAt` and no capture, so
  // nothing about it is durable except the attempt record itself.
  const before = (await readJob(firstStore, started.taskId)) as unknown as Job;
  const secondAttempt = attemptAt(before, 1);
  assert.equal(before.phase, "red");
  assert.equal(before.attempts.length, 2, "the retry appended exactly one attempt");
  assert.notEqual(secondAttempt.taskId, firstAttempt.taskId, "a retry is a new attempt, hence a new key");
  assert.equal(secondAttempt.captureAt, undefined);
  assert.equal(secondAttempt.capturedOid, undefined);
  assert.equal(refOid(project.dir, `refs/espec/${secondAttempt.taskId}`), undefined);
  assert.deepEqual(retentionRefs(project.dir), [], "the failed attempt captured nothing, and the retry has not yet");
  assert.deepEqual(unreachableCommits(project.dir), []);

  await firstStore.close();

  const store = await openStore({ projectDir: project.dir });
  t.after(async () => {
    await store.close().catch(() => undefined);
  });
  configureWorkflow({ projectDir: project.dir, agents: stageAgent() });
  store.resume();

  const after = (await waitForAttempts(store, started.taskId, 2, "awaiting_spec")) as unknown as Job;
  assert.equal(after.attempts.length, 2, "resume re-ran the retried attempt, it did not append another");
  assert.deepEqual(after.attempts[0], parked.attempts[0], "the failed attempt is never rewritten");
  const resumed = attemptAt(after, 1);
  assert.equal(resumed.taskId, secondAttempt.taskId);
  assert.equal(typeof resumed.capturedOid, "string");
  assert.equal(refOid(project.dir, `refs/espec/${resumed.taskId}`), resumed.capturedOid);
  assert.deepEqual(
    retentionRefs(project.dir).map((each) => each.oid),
    [resumed.capturedOid],
    "exactly one capture exists for the job",
  );
  assert.equal(refOid(project.dir, MAIN), project.baselineOid, "a retry moves no branch");
});

test("crash window during capture after /retry green: same capture, exactly one proofId", async (t) => {
  const config = defaultWorkflowConfig({ checks: { red: [PASS], prove: [failsOnce(t)] } });
  const project = prepareProject(t, config);

  let store = await openStore({ projectDir: project.dir });
  const plan = await seedPlan(store, { planId: "plan-retry-capture" });
  const agents = stageAgent();
  const reached = deferred<Attempt>();

  const started = await startJob(store, plan.planId, {
    agents,
    hooks: {
      async beforeCapture(info, signal) {
        // Only the retried GREEN capture is killed here.
        if (!info.attempt.dir.endsWith("/green-2")) return;
        reached.resolve(info.attempt);
        await new Promise<void>((_, reject) => {
          if (signal.aborted) {
            reject(new Error("closed"));
            return;
          }
          signal.addEventListener("abort", () => reject(new Error("closed")), { once: true });
        });
      },
    },
  });

  const waiting = (await waitForJobPhase(store, started.taskId, "awaiting_spec")) as unknown as Job;
  const red = attemptAt(waiting, 0);
  await sendSpecApproval(store, started.taskId, { taskId: red.taskId, capturedOid: String(red.capturedOid) });

  const failed = (await waitForJobPhase(store, started.taskId, "needs_human")) as unknown as Job;
  assert.match(String(failed.reason), /checks\.prove failed/);
  const failedProof = await waitForProof(store, failed.jobId);
  assert.equal(failedProof.proofId, `${failed.jobId}-green-1`);

  const retried = await dispatchCommand({ kind: "retry", stage: "green" }, runtime(project, store, config));
  assert.match(retried.notice, /^retry delivered /);

  // Killed during the retried capture, after the commit object exists and the
  // retention ref has been deleted: only stable metadata can bring it back.
  const attemptBefore = await reached.promise;
  assert.equal(attemptBefore.dir, `.espec/work/${failed.jobId}/green-2`);
  assert.equal(typeof attemptBefore.captureAt, "string");

  const expected = await capture(
    join(project.dir, attemptBefore.dir),
    {
      baselineOid: failed.baselineOid,
      taskId: attemptBefore.taskId,
      captureAt: String(attemptBefore.captureAt),
      message: `espec capture ${attemptBefore.taskId}`,
    },
    { repo: project.dir },
  );
  deleteRef(project.dir, `refs/espec/${attemptBefore.taskId}`);
  assert.ok(unreachableCommits(project.dir).some((line) => line.includes(expected.oid)));

  await store.close();

  store = await openStore({ projectDir: project.dir });
  t.after(async () => {
    await store.close().catch(() => undefined);
  });
  const resumedAgents = stageAgent();
  configureWorkflow({ projectDir: project.dir, agents: resumedAgents });
  store.resume();

  const proved = (await waitForJobPhase(store, started.taskId, "proved")) as unknown as Job;
  assert.deepEqual(
    proved.attempts.map((attempt) => attempt.stage),
    ["red", "green", "green"],
    "the retry appended one GREEN attempt and recovery appends nothing",
  );
  const retriedGreen = attemptAt(proved, 2);
  assert.equal(retriedGreen.taskId, attemptBefore.taskId);
  assert.equal(retriedGreen.captureAt, attemptBefore.captureAt);
  assert.equal(retriedGreen.capturedOid, expected.oid, "the same commit OID was recomputed");
  assert.equal(refOid(project.dir, `refs/espec/${retriedGreen.taskId}`), expected.oid);
  const captured = proved.attempts.flatMap((attempt) =>
    attempt.capturedOid === undefined ? [] : [attempt.capturedOid],
  );
  assert.deepEqual(
    reachableCommits(project.dir).sort(),
    [project.baselineOid, ...captured].sort(),
    "the resumed capture produced no second, different commit",
  );
  assert.deepEqual(unreachableCommits(project.dir), []);
  assert.deepEqual(resumedAgents.calls, [], "recovery re-captured without running an agent again");

  const proof = await waitForProof(store, proved.jobId);
  assert.equal(proof.verdict, "passed");
  assert.equal(proof.proofId, `${proved.jobId}-green-2`, "the retried attempt's proof is the one that stands");
  assert.equal(proofIdFor(proved), proof.proofId);
  assert.equal(proof.candidateOid, expected.oid);
  assert.equal(proof.specCommitOid, attemptAt(proved, 0).capturedOid, "the approved spec commit is reused as-is");
  assert.equal(await countProofs(store), 1, "one Proof document, keyed by the job, never one per attempt");
  assert.equal(refOid(project.dir, MAIN), project.baselineOid, "PROVE moves no branch");

  // The new proof's key is the one the promote sleep waits on.
  assert.equal(await deliverPromote(store, started.taskId, proof.proofId, proof.candidateOid), "delivered");
  const settled = await store.harness.waitForTask(started.taskId, BACKGROUND_CONTEXT);
  assert.equal(settled.state.outcome.status, "completed");
  assert.equal(refOid(project.dir, MAIN), proof.candidateOid);
});

/** How many `Proof` session documents the store holds (the family is keyed by jobId). */
async function countProofs(store: Store): Promise<number> {
  let count = 0;
  let cursor: Awaited<ReturnType<Store["storage"]["scanDocuments"]>>["next"];
  do {
    const page = await store.storage.scanDocuments(
      { scope: { kind: "session" }, at: "current", kind: PROOF_DOC_KIND },
      100,
      cursor,
      BACKGROUND_CONTEXT,
    );
    count += page.items.length;
    cursor = page.next;
  } while (cursor !== undefined);
  return count;
}

/* -------------------------------------------------------------------------- */
/* (c) promotion postcondition only: baseline → candidate, or unchanged      */
/* -------------------------------------------------------------------------- */

test("a successful promotion leaves the branch at the candidate and nothing else", async (t) => {
  const { project, store, started, job, proof } = await startProved(t);

  const before = refOid(project.dir, MAIN);
  assert.equal(before, project.baselineOid, "the branch starts at the proven baseline");

  assert.equal(await deliverPromote(store, started.taskId, proofIdFor(job), proof.candidateOid), "delivered");
  const settled = await store.harness.waitForTask(started.taskId, BACKGROUND_CONTEXT);
  assert.equal(settled.state.outcome.status, "completed");

  const after = refOid(project.dir, MAIN);
  assert.equal(after, proof.candidateOid, "the branch now holds the proven candidate");
  assert.ok(
    [before, proof.candidateOid].includes(after),
    `the ref left the allowed pair ${String(before)} → ${proof.candidateOid}: ${String(after)}`,
  );
  assert.deepEqual(unreachableCommits(project.dir), [], "the CAS wrote no extra commit");

  // The ref holds one value, and it is the proven candidate: no third value is
  // ever observable, and the baseline is gone.
  const heads = git(project.dir, ["for-each-ref", "--format=%(objectname)", MAIN]).trim();
  assert.equal(heads.split("\n").length, 1);
  assert.equal(heads, proof.candidateOid);
});

test("a rejected promotion leaves the ref exactly where it was: baseline or the concurrent move", async (t) => {
  await t.test("proof refusal (PROMOTE_STALE): ref still the baseline", async (t) => {
    const { project, store, started, job, proof } = await startProved(t);
    const before = refOid(project.dir, MAIN);
    assert.equal(before, project.baselineOid);

    // A payload naming a candidate the proof never proved: refused before Git.
    const unproven = git(project.dir, ["commit-tree", `${project.baselineOid}^{tree}`, "-p", project.baselineOid, "-m", "unproven"]).trim();
    assert.equal(await deliverPromote(store, started.taskId, proofIdFor(job), unproven), "delivered");

    const parked = (await waitForJobPhase(store, started.taskId, "needs_human")) as unknown as Job;
    assert.ok(
      String(parked.reason).startsWith(`${ERROR_CODES.promoteStale}: `),
      `reason was ${String(parked.reason)}`,
    );

    const after = refOid(project.dir, MAIN);
    assert.equal(after, before, "a refused request never moves the ref");
    assert.deepEqual([before, after], [project.baselineOid, project.baselineOid]);
    assert.ok(!reachableCommits(project.dir).includes(unproven), "the unproven candidate is never reachable");

    const task = await store.harness.getTask(started.taskId, BACKGROUND_CONTEXT);
    assert.notEqual(task?.state.status, "terminal", "a refusal does not end the job");
    assert.deepEqual(await store.getProof(job.jobId), proof, "the proof is never rewritten by a refusal");
  });

  await t.test("CAS refusal (PROMOTE_STALE): ref still the concurrent value", async (t) => {
    const { project, store, started, job, proof } = await startProved(t);
    // A concurrent move while the job waited: the CAS must refuse, not overwrite.
    const elsewhere = git(
      project.dir,
      ["commit-tree", `${project.baselineOid}^{tree}`, "-p", project.baselineOid, "-m", "a concurrent move"],
    ).trim();
    git(project.dir, ["update-ref", MAIN, elsewhere]);
    const before = refOid(project.dir, MAIN);
    assert.equal(before, elsewhere);

    assert.equal(await deliverPromote(store, started.taskId, proofIdFor(job), proof.candidateOid), "delivered");

    const parked = (await waitForJobPhase(store, started.taskId, "needs_human")) as unknown as Job;
    assert.ok(String(parked.reason).startsWith(`${ERROR_CODES.promoteStale}: `), `reason was ${String(parked.reason)}`);

    const after = refOid(project.dir, MAIN);
    assert.equal(after, before, "the CAS refusal leaves the ref untouched");
    assert.deepEqual([before, after], [elsewhere, elsewhere]);
    // The candidate stays reachable only through its retention ref, never the branch.
    assert.equal(refOid(project.dir, `refs/espec/${attemptAt(job, 1).taskId}`), proof.candidateOid);
    assert.notEqual(refOid(project.dir, MAIN), proof.candidateOid);
  });
});

/* -------------------------------------------------------------------------- */
/* (c2) crash window during promotion: the ref moved, the commit did not      */
/* -------------------------------------------------------------------------- */

test("crash window during promotion: the CAS moved the ref; resume re-checks and never promotes a different candidate", async (t) => {
  const project = prepareProject(t, defaultWorkflowConfig());
  const reached = deferred<{ readonly candidateOid: string }>();

  let store = await openStore({ projectDir: project.dir });
  const plan = await seedPlan(store, { planId: "plan-promote-crash" });
  const started = await startJob(store, plan.planId, {
    agents: stageAgent(),
    hooks: {
      async afterPromote(info, signal) {
        reached.resolve(info);
        await new Promise<void>((_, reject) => {
          if (signal.aborted) {
            reject(new Error("closed"));
            return;
          }
          signal.addEventListener("abort", () => reject(new Error("closed")), { once: true });
        });
      },
    },
  });

  const waiting = (await waitForJobPhase(store, started.taskId, "awaiting_spec")) as unknown as Job;
  const red = attemptAt(waiting, 0);
  await sendSpecApproval(store, started.taskId, { taskId: red.taskId, capturedOid: String(red.capturedOid) });
  const job = (await waitForJobPhase(store, started.taskId, "proved")) as unknown as Job;
  const proof = await waitForProof(store, job.jobId);
  assert.equal(refOid(project.dir, MAIN), project.baselineOid);

  assert.equal(await deliverPromote(store, started.taskId, proofIdFor(job), proof.candidateOid), "delivered");

  // The kill lands after `validateAndPromote` resolved and before the `done` +
  // terminal commit: the ref has moved, the phase write has not.
  const atHook = await reached.promise;
  assert.equal(atHook.candidateOid, proof.candidateOid);
  assert.equal(refOid(project.dir, MAIN), proof.candidateOid, "the CAS already moved the branch");
  const live = (await readJob(store, started.taskId)) as unknown as Job;
  assert.equal(live.phase, "proved", "the `done` commit was the one lost");
  const taskBefore = await store.harness.getTask(started.taskId, BACKGROUND_CONTEXT);
  assert.notEqual(taskBefore?.state.status, "terminal", "the job never reached its terminal outcome");

  await store.close();

  store = await openStore({ projectDir: project.dir });
  t.after(async () => {
    await store.close().catch(() => undefined);
  });
  configureWorkflow({ projectDir: project.dir, agents: stageAgent() });
  store.resume();

  // The wake replays: `readSignal` re-delivers the consumed value, `validateAndPromote`
  // re-runs, the CAS refuses because its old value is gone, and `git/promote.ts`
  // classifies the postcondition as PROMOTE_ALREADY rather than moving anything.
  const parked = (await waitForJobPhase(store, started.taskId, "needs_human")) as unknown as Job;
  assert.match(String(parked.reason), /^PROMOTE_ALREADY: /, `reason was ${String(parked.reason)}`);
  assert.ok(!String(parked.reason).includes("\n"), "the reason is one line");

  // The two invariants: the ref holds the candidate and nothing else, and no
  // different candidate is ever promoted.
  assert.equal(refOid(project.dir, MAIN), proof.candidateOid, "never a third value");
  const heads = git(project.dir, ["for-each-ref", "--format=%(objectname)", MAIN]).trim();
  assert.equal(heads, proof.candidateOid);
  assert.deepEqual(await store.getProof(job.jobId), proof, "the proof is intact");
  assert.deepEqual(parked.attempts, job.attempts, "recovery appended no attempt");

  // The job is still live and retryable from there: `/retry green` runs a new
  // GREEN attempt against the same approved spec and reaches a new proof.
  const retried = await dispatchCommand(
    { kind: "retry", stage: "green" },
    { projectDir: project.dir, store, config: defaultWorkflowConfig(), turns: [] },
  );
  assert.match(retried.notice, /^retry delivered /);

  const reproved = (await waitForJobPhase(store, started.taskId, "proved")) as unknown as Job;
  const reproof = await waitForProof(store, reproved.jobId);
  assert.equal(reproof.verdict, "passed");
  assert.notEqual(reproof.proofId, proof.proofId, "the retry wrote a new proof under a new key");
  assert.equal(reproof.specCommitOid, proof.specCommitOid, "the approved spec commit survives");
  assert.equal(refOid(project.dir, MAIN), proof.candidateOid, "a retry moves no branch");
});

/* -------------------------------------------------------------------------- */
/* (d) terminal fault: past restartLimit, terminal, slot-free, in history     */
/* -------------------------------------------------------------------------- */

/**
 * A test-only `espec.job` definition whose only phase never commits: the task
 * stays `running` until a crash, and the harness then counts the restart. It is
 * installed in its own registry, so production never sees it.
 */
const HangingJobTask = defineTask<
  { readonly planId: string; readonly rev: number; readonly baselineOid: string },
  { readonly phase: "hang" },
  null
>({
  name: JOB_TASK_KIND,
  version: 1,
  initial: () => ({ phase: "hang" }),
  phases: {
    hang: async () => new Promise<void>(() => {}),
  },
  abort: (_task, runtime, context) =>
    runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

interface FaultHarness {
  readonly harness: Harness;
  readonly storage: Storage;
}

async function openFaultHarness(projectDir: string, restartLimit: number): Promise<FaultHarness> {
  const storage = await openNodeSqliteStorage(join(projectDir, ".espec", "state.sqlite"));
  const registry = createRegistry();
  registry.install(defineExtension({ name: "espec-robustness", tasks: [HangingJobTask] }));
  const harness = await Harness.open(
    storage,
    { models: createModels(), registry, settings: { restartLimit } },
    BACKGROUND_CONTEXT,
  );
  return { harness, storage };
}

async function waitForTaskStatus(harness: Harness, taskId: number, status: string, timeoutMs = TEST_POLL_TIMEOUT_MS): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const task: TaskRecord<unknown, unknown, unknown> | undefined = await harness.getTask(taskId as never, BACKGROUND_CONTEXT);
    if (task?.state.status === status) return;
    await delay(TEST_POLL_INTERVAL_MS);
  }
  throw new Error(`task ${taskId} never reached ${status}`);
}

test("a job faulted past restartLimit is terminal, frees the slot, and stays in history", async (t) => {
  const project = prepareProject(t);
  mkdirSync(join(project.dir, ".espec"), { recursive: true });

  const crashed = await openFaultHarness(project.dir, 1);
  const root = await crashed.harness.root(BACKGROUND_CONTEXT);
  const taskId = await root.commit(
    (tx) =>
      tx.createTask(
        HangingJobTask,
        { planId: "plan-fault", rev: 3, baselineOid: project.baselineOid },
        { ownership: { kind: "conversation" }, conversationId: root.id, background: true },
      ),
    BACKGROUND_CONTEXT,
  );
  crashed.harness.resume();
  await waitForTaskStatus(crashed.harness, taskId, "running");

  // A crash, not a close: storage disappears under a live invocation, so the
  // durable record still says `running` and the next open counts the restart.
  await crashed.storage.close(BACKGROUND_CONTEXT);

  const reopened = await openFaultHarness(project.dir, 1);
  const counted = await reopened.harness.getTask(taskId, BACKGROUND_CONTEXT);
  assert.equal(counted?.state.status, "pending");
  assert.equal(counted?.restarts, 1, "open counts the crash");

  reopened.harness.resume();
  const settled = await reopened.harness.waitForTask(taskId, BACKGROUND_CONTEXT);
  assert.equal(settled.state.status, "terminal");
  assert.equal(settled.state.outcome.status, "faulted");
  const outcome = settled.state.outcome;
  assert.equal(outcome.status, "faulted");
  assert.match(outcome.error.message, /cut off 1 times without progress/);
  assert.deepEqual(outcome.error.detail, { reason: "restart_limit" });

  // A fault writes no summary document: nothing task-scoped exists for the job.
  const docs = await reopened.storage.scanDocuments(
    { scope: { kind: "task", taskId }, at: "current" },
    100,
    undefined,
    BACKGROUND_CONTEXT,
  );
  assert.deepEqual(docs.items, [], "a terminal fault writes no Job summary document");
  await reopened.storage.close(BACKGROUND_CONTEXT);

  const store = await openStore({ projectDir: project.dir });
  t.after(async () => {
    await store.close().catch(() => undefined);
  });
  assert.equal(await store.harness.snapshot(JobDoc, taskId, BACKGROUND_CONTEXT), undefined);

  const history = await store.listHistory();
  assert.equal(history.length, 1);
  const row = history[0] as JobHistoryRow;
  assert.equal(row.jobId, String(taskId));
  assert.equal(row.status, "faulted");
  assert.equal(row.planId, "plan-fault");
  assert.equal(row.rev, 3);
  assert.equal(row.baselineOid, project.baselineOid);
  assert.equal(typeof row.endedAt, "number");
  assert.equal(row.proof, undefined, "a faulted job has no proof");
  assert.deepEqual(await store.listJobRows(), [], "a faulted job is never a live row");
  assert.equal(await store.currentJob(), undefined);

  // The raw task record agrees, and it is still an `espec.job` record.
  const raw = await store.storage.scanTasks({ kind: JOB_TASK_KIND }, 100, undefined, BACKGROUND_CONTEXT);
  assert.equal(raw.items.length, 1);
  const record = raw.items[0];
  assert.equal(record?.id, taskId);
  assert.equal(record?.kind, JOB_TASK_KIND);
  assert.equal(record?.state.status, "terminal");
  assert.equal(record?.state.outcome.status, "faulted");

  // The slot is free: a following `/start` is not SLOT_BUSY.
  const plan = await seedPlan(store, { planId: "plan-after-fault" });
  const started = await dispatchCommand(
    { kind: "start", planId: plan.planId },
    {
      projectDir: project.dir,
      store,
      config: defaultWorkflowConfig(),
      turns: [],
      agents: stageAgent(),
    },
  );
  assert.ok(started.started !== undefined, started.notice);
  assert.ok(!started.notice.includes(ERROR_CODES.slotBusy), started.notice);
  await waitForJobPhase(store, started.started.taskId, "awaiting_spec");
  await store.harness.abortTask(started.started.taskId, BACKGROUND_CONTEXT);
  store.resume();
});

/* -------------------------------------------------------------------------- */
/* (e) no dashboard read depends on a retired task doc                        */
/* -------------------------------------------------------------------------- */

test("no dashboard read depends on a retired task doc", async (t) => {
  const { project, store, started, job, proof } = await startProved(t);

  assert.equal(await deliverPromote(store, started.taskId, proofIdFor(job), proof.candidateOid), "delivered");
  const settled = await store.harness.waitForTask(started.taskId, BACKGROUND_CONTEXT);
  assert.equal(settled.state.outcome.status, "completed");

  // The job task's checkpoint retired with the task; the session Proof did not.
  assert.equal(
    await store.harness.snapshot(JobDoc, started.taskId, BACKGROUND_CONTEXT),
    undefined,
    "the task-scoped Job document is gone",
  );
  const stored = await store.getProof(job.jobId);
  assert.ok(stored !== undefined, "the Proof stays readable after the task retires");
  assert.deepEqual(stored, proof);

  assert.deepEqual(await store.listJobRows(), []);
  assert.deepEqual(await store.listJobEntries(), []);
  assert.deepEqual(await store.listJobs(), []);

  const history = await store.listHistory();
  assert.equal(history.length, 1);
  const row = history[0] as JobHistoryRow;
  assert.equal(row.jobId, job.jobId);
  assert.equal(row.status, "completed");
  assert.equal(row.planId, job.planId);
  assert.equal(row.rev, job.rev);
  assert.equal(row.baselineOid, project.baselineOid);
  assert.deepEqual(row.proof, proof);

  // The dashboard renders from the two read paths alone: no live row, one
  // history row, and no access to the retired document.
  const dashboard = new DashboardView({
    initialRows: await store.listJobRows(),
    initialHistory: await store.listHistory(),
  });
  const rendered = dashboard.render(120).join("\n");
  assert.match(rendered, /^jobs$/m);
  assert.match(rendered, /^ {2}\(no jobs\)$/m);
  assert.match(rendered, /^history$/m);
  assert.ok(rendered.includes(`  ${formatHistoryRow(row)}`), rendered);
  assert.match(rendered, /· completed · proof .* passed/);
  assert.equal(dashboard.selectedRow(), undefined, "there is no live row to select");
});
