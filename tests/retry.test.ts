/**
 * Phase 4: `/retry` and `/abort` (MVP.md §2, §6). A retry is one signal on the
 * park's single-use key: the workflow appends an attempt and re-runs the stage,
 * never re-baselines, and never rewrites an earlier attempt. `/abort` only asks
 * the harness; the workflow's abort handler owns the phase and the terminal
 * outcome, and pi-durable aborts the stage children the job owns first.
 *
 * Every command test asserts the same two things: the notice, and that the
 * command itself wrote nothing (no attempt, no phase, no ref).
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";

import { dispatchCommand, parseCommand, type CommandRuntime } from "../src/app/commands.ts";
import type { EspecConfig } from "../src/config.ts";
import type { Attempt, Job } from "../src/domain/models.ts";
import type { Phase } from "../src/domain/phase.ts";
import { openStore, type Store } from "../src/runtime/store/index.ts";
import { proofIdFor, startJob } from "../src/workflow/job/index.ts";
import { promoteRequest, stageRetry } from "../src/workflow/signals.ts";
import {
  TEST_POLL_INTERVAL_MS,
  TEST_POLL_TIMEOUT_MS,
  defaultWorkflowConfig,
  delay,
  fakeAgent,
  git,
  prepareProject,
  readJob,
  readSignalMemo,
  refOid,
  seedPlan,
  sendSpecApproval,
  waitForJobPhase,
  waitForProof,
  writeInStage,
  type GitProject,
} from "./helpers/workflow.ts";
import { tempProject } from "./helpers/project.ts";

const MAIN = "refs/heads/main";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

async function openWorkflow(t: TestContext, config: EspecConfig): Promise<{ project: GitProject; store: Store }> {
  const project = prepareProject(t, config);
  const store = await openStore({ projectDir: project.dir });
  t.after(async () => {
    await store.close().catch(() => undefined);
  });
  return { project, store };
}

function commandRuntime(project: GitProject, store: Store, config = defaultWorkflowConfig()): CommandRuntime {
  return { projectDir: project.dir, store, config, turns: [] };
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

function redFailsOnce(t: TestContext): EspecConfig {
  return defaultWorkflowConfig({ checks: { red: [failsOnce(t)], prove: [PASS] } });
}

function proveFailsOnce(t: TestContext): EspecConfig {
  return defaultWorkflowConfig({ checks: { red: [PASS], prove: [failsOnce(t)] } });
}

/** One check argv that exits 0 on its first run and 1 on every later run. */
function passesOnce(t: TestContext): string[] {
  const flag = join(tempProject(t), "already-passed");
  return [
    process.execPath,
    "-e",
    [
      'const fs = require("node:fs");',
      `const flag = ${JSON.stringify(flag)};`,
      'const runs = fs.existsSync(flag) ? Number(fs.readFileSync(flag, "utf8")) : 0;',
      'fs.writeFileSync(flag, String(runs + 1));',
      "process.exit(runs === 0 ? 0 : 1);",
    ].join(" "),
  ];
}

/** RED passes its checks once, then fails them; PROVE fails its first attempt. */
function redSuperseded(t: TestContext): EspecConfig {
  return defaultWorkflowConfig({ checks: { red: [passesOnce(t)], prove: [failsOnce(t)] } });
}

function redAlwaysFails(): EspecConfig {
  return defaultWorkflowConfig({ checks: { red: [FAIL], prove: [PASS] } });
}

/** The stage agent both stages share; records every call for dir assertions. */
function stageAgent() {
  return fakeAgent((request) => {
    if (request.role === "red") {
      writeInStage(request, "spec/new-spec.md", "a new spec\n");
      return "RED wrote the spec";
    }
    writeInStage(request, "src/impl.ts", "export const impl = 1;\n");
    return "GREEN implemented it";
  });
}

function deferred(): { readonly promise: Promise<void>; resolve(): void } {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** One commit object on top of `parent` without touching the index or work tree. */
function commitOn(dir: string, parent: string, message: string): string {
  const tree = git(dir, ["rev-parse", `${parent}^{tree}`]).trim();
  return git(dir, ["commit-tree", tree, "-p", parent, "-m", message]).trim();
}

/** Wait until the checkpoint holds at least `count` attempts (and, optionally, `phase`). */
async function waitForAttempts(
  store: Store,
  taskId: number,
  count: number,
  phase?: Phase,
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
  throw new Error(`job ${taskId} never reached ${count} attempts${phase === undefined ? "" : ` in ${phase}`}: ${JSON.stringify(last)}`);
}

function deliverPromote(store: Store, taskId: number, proofId: string, candidateOid: string): Promise<string> {
  return store.harness.signal(taskId, promoteRequest, proofId, { candidateOid }, BACKGROUND_CONTEXT);
}

/** Wait until the checkpoint's one-line reason matches, without changing phase. */
async function waitForReason(store: Store, taskId: number, pattern: RegExp, timeoutMs = TEST_POLL_TIMEOUT_MS): Promise<Job> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    const job = (await readJob(store, taskId)) as unknown as Job;
    last = job;
    if (typeof job.reason === "string" && pattern.test(job.reason)) return job;
    await delay(TEST_POLL_INTERVAL_MS);
  }
  throw new Error(`job ${taskId} never reported ${String(pattern)}: ${JSON.stringify(last)}`);
}

async function approved(t: TestContext, config: EspecConfig, planId: string) {
  const { project, store } = await openWorkflow(t, config);
  const plan = await seedPlan(store, { planId });
  const agents = stageAgent();
  const started = await startJob(store, plan.planId, { agents });
  const waiting = (await waitForJobPhase(store, started.taskId, "awaiting_spec")) as unknown as Job;
  const red = waiting.attempts[0] as Attempt;
  await sendSpecApproval(store, started.taskId, { taskId: red.taskId, capturedOid: String(red.capturedOid) });
  return { project, store, agents, started, red };
}

/* -------------------------------------------------------------------------- */
/* `/retry red`                                                               */
/* -------------------------------------------------------------------------- */

test("/retry red re-runs RED in a new attempt and directory after checks.red fails", async (t) => {
  const { project, store } = await openWorkflow(t, redFailsOnce(t));
  const plan = await seedPlan(store, { planId: "plan-retry-red" });
  const agents = stageAgent();
  const started = await startJob(store, plan.planId, { agents });

  const parked = (await waitForJobPhase(store, started.taskId, "needs_human")) as unknown as Job;
  assert.match(String(parked.reason), /checks\.red failed/);
  assert.equal(parked.attempts.length, 1);
  const first = parked.attempts[0] as Attempt;
  assert.equal(first.dir, `.espec/work/${parked.jobId}/red-1`);
  const firstSnapshot: Attempt = { ...first };

  const retried = await dispatchCommand(
    { kind: "retry", stage: "red", note: "tighten the spec" },
    commandRuntime(project, store),
  );
  assert.equal(retried.notice, `retry delivered for ${parked.jobId} attempt ${first.taskId}`);

  const waiting = (await waitForJobPhase(store, started.taskId, "awaiting_spec")) as unknown as Job;
  assert.deepEqual(
    waiting.attempts.map((attempt) => attempt.stage),
    ["red", "red"],
    "a RED retry appends one RED attempt",
  );
  assert.deepEqual(waiting.attempts[0], firstSnapshot, "the failed attempt is untouched");
  const second = waiting.attempts[1] as Attempt;
  assert.notEqual(second.taskId, first.taskId, "a retry is a new attempt, hence a new signal key");
  assert.equal(second.dir, `.espec/work/${waiting.jobId}/red-2`, "the RED dir ordinal counts RED attempts");
  assert.equal(typeof second.capturedOid, "string", "the retried RED captured its spec");
  assert.equal(refOid(project.dir, `refs/espec/${second.taskId}`), second.capturedOid);

  assert.equal(waiting.note, "tighten the spec", "job.note records the operator's reason");
  assert.equal(waiting.reason, undefined, "the re-run clears the old reason");
  assert.equal(waiting.baselineOid, project.baselineOid, "a retry never re-baselines");
  assert.equal(refOid(project.dir, MAIN), project.baselineOid, "a retry moves no branch");

  assert.deepEqual(
    agents.calls.map((call) => call.role),
    ["red", "red"],
    "the retry is one more RED turn, not a GREEN one",
  );
  assert.equal(agents.calls[1]?.cwd, join(project.dir, ".espec", "work", waiting.jobId, "red-2"));
});

/* -------------------------------------------------------------------------- */
/* `/retry green`                                                             */
/* -------------------------------------------------------------------------- */

test("/retry green appends a GREEN attempt, a new dir, and a new proof id", async (t) => {
  const { project, store, started, red } = await approved(t, proveFailsOnce(t), "plan-retry-green");

  const parked = (await waitForJobPhase(store, started.taskId, "needs_human")) as unknown as Job;
  assert.match(String(parked.reason), /checks\.prove failed/);
  const firstProof = await waitForProof(store, parked.jobId);
  assert.equal(firstProof.verdict, "failed");
  assert.equal(firstProof.proofId, `${parked.jobId}-green-1`);
  const firstGreen = parked.attempts.filter((attempt) => attempt.stage === "green").at(-1) as Attempt;
  assert.equal(firstGreen.dir, `.espec/work/${parked.jobId}/green-1`);

  const retried = await dispatchCommand({ kind: "retry", stage: "green" }, commandRuntime(project, store));
  assert.equal(retried.notice, `retry delivered for ${parked.jobId} attempt ${firstGreen.taskId}`);

  const proved = (await waitForJobPhase(store, started.taskId, "proved")) as unknown as Job;
  assert.deepEqual(
    proved.attempts.map((attempt) => attempt.stage),
    ["red", "green", "green"],
    "only a GREEN attempt was appended",
  );
  const secondGreen = proved.attempts[2] as Attempt;
  assert.notEqual(secondGreen.taskId, firstGreen.taskId);
  assert.equal(secondGreen.dir, `.espec/work/${proved.jobId}/green-2`, "a new GREEN dir, not a reused one");
  assert.notEqual(secondGreen.capturedOid, firstGreen.capturedOid, "a new capture, so a new candidate");

  const proof = await store.getProof(proved.jobId);
  assert.ok(proof !== undefined);
  assert.equal(proof.verdict, "passed");
  assert.equal(proof.proofId, `${proved.jobId}-green-2`, "proofIdFor() counts GREEN attempts");
  assert.notEqual(proof.proofId, firstProof.proofId, "the retry's proof id differs from the failed one");
  assert.equal(proofIdFor(proved), proof.proofId);
  assert.equal(proof.specCommitOid, red.capturedOid, "the approved spec commit is reused, never re-derived");
  assert.equal(proof.candidateOid, secondGreen.capturedOid);

  // The failed proof's key is not the key the workflow waits on: a promote
  // request under it is stored, but no wake is armed, so the phase is unchanged.
  assert.equal(
    await deliverPromote(store, started.taskId, firstProof.proofId, firstProof.candidateOid),
    "delivered",
  );
  assert.notEqual(
    await readSignalMemo(store, started.taskId, promoteRequest.name, firstProof.proofId),
    undefined,
    "the stray signal is stored on the task",
  );
  const stillProved = (await readJob(store, started.taskId)) as unknown as Job;
  assert.equal(stillProved.phase, "proved", "the old proof's key cannot wake the new promote sleep");
  assert.equal(refOid(project.dir, MAIN), project.baselineOid);

  // The new proof's key spends the wake: the job completes on the retried candidate.
  assert.equal(await deliverPromote(store, started.taskId, proof.proofId, proof.candidateOid), "delivered");
  const settled = await store.harness.waitForTask(started.taskId, BACKGROUND_CONTEXT);
  assert.equal(settled.state.status, "terminal");
  assert.equal(settled.state.outcome.status, "completed");
  assert.equal(refOid(project.dir, MAIN), proof.candidateOid, "the branch holds the retried candidate");
});

test("a retry never re-resolves refs/heads/<branch>: the new candidate descends from the original baseline", async (t) => {
  const { project, store, started, red } = await approved(t, proveFailsOnce(t), "plan-retry-baseline");
  await waitForJobPhase(store, started.taskId, "needs_human");

  // An out-of-band move of the branch while the job waits for its operator.
  const moved = commitOn(project.dir, project.baselineOid, "an out-of-band move");
  git(project.dir, ["update-ref", MAIN, moved]);
  assert.equal(refOid(project.dir, MAIN), moved);

  const retried = await dispatchCommand({ kind: "retry", stage: "green" }, commandRuntime(project, store));
  assert.match(retried.notice, /^retry delivered /);

  const proved = (await waitForJobPhase(store, started.taskId, "proved")) as unknown as Job;
  const green = proved.attempts.filter((attempt) => attempt.stage === "green").at(-1) as Attempt;
  assert.ok(green.capturedOid !== undefined);
  assert.equal(
    git(project.dir, ["rev-parse", `${green.capturedOid}^`]).trim(),
    project.baselineOid,
    "the retried candidate's parent is the immutable baseline, not the moved branch",
  );
  assert.equal(proved.baselineOid, project.baselineOid, "the job input is unchanged");
  const proof = await store.getProof(proved.jobId);
  assert.equal(proof?.baselineOid, project.baselineOid);
  assert.equal(proof?.specCommitOid, red.capturedOid);
  assert.equal(refOid(project.dir, MAIN), moved, "a retry writes no branch");
});

test("two retries in a row use two different attempt keys and both re-run RED", async (t) => {
  const { project, store } = await openWorkflow(t, redAlwaysFails());
  const plan = await seedPlan(store, { planId: "plan-retry-twice" });
  const agents = stageAgent();
  const started = await startJob(store, plan.planId, { agents });
  const runtime = commandRuntime(project, store);

  const first = (await waitForJobPhase(store, started.taskId, "needs_human")) as unknown as Job;
  const firstAttempt = first.attempts[0] as Attempt;
  assert.equal(
    (await dispatchCommand({ kind: "retry", stage: "red", note: "first retry reason" }, runtime)).notice,
    `retry delivered for ${first.jobId} attempt ${firstAttempt.taskId}`,
  );

  const second = await waitForAttempts(store, started.taskId, 2, "needs_human");
  assert.equal(second.note, "first retry reason", "a retry note is kept while the attempt runs");
  const secondAttempt = second.attempts[1] as Attempt;
  assert.notEqual(secondAttempt.taskId, firstAttempt.taskId, "the second park waits on a new key");
  assert.equal(secondAttempt.dir, `.espec/work/${second.jobId}/red-2`);

  // The first park's key is spent: delivering it again is a duplicate, not a wake.
  assert.equal(
    await store.harness.signal(started.taskId, stageRetry, firstAttempt.taskId, { stage: "red" }, BACKGROUND_CONTEXT),
    "duplicate",
  );

  assert.equal(
    (await dispatchCommand({ kind: "retry", stage: "red" }, runtime)).notice,
    `retry delivered for ${second.jobId} attempt ${secondAttempt.taskId}`,
  );

  const third = await waitForAttempts(store, started.taskId, 3, "needs_human");
  assert.equal(third.note, undefined, "a retry without --note clears the stale note");
  assert.equal(third.attempts.length, 3, "attempts are add-only");
  assert.deepEqual(
    third.attempts.map((attempt) => attempt.dir),
    [
      `.espec/work/${third.jobId}/red-1`,
      `.espec/work/${third.jobId}/red-2`,
      `.espec/work/${third.jobId}/red-3`,
    ],
  );
  assert.deepEqual(
    agents.calls.map((call) => call.role),
    ["red", "red", "red"],
  );
});

/* -------------------------------------------------------------------------- */
/* Command-side refusals                                                      */
/* -------------------------------------------------------------------------- */

test("/retry refuses a job that is not parked and delivers no signal", async (t) => {
  const { project, store } = await openWorkflow(t, defaultWorkflowConfig());
  const plan = await seedPlan(store, { planId: "plan-refuse-red" });
  const release = deferred();
  const agents = fakeAgent(async (request) => {
    if (request.role === "red") {
      await release.promise;
      writeInStage(request, "spec/new-spec.md", "a new spec\n");
      return "RED wrote the spec";
    }
    return "GREEN implemented it";
  });
  const started = await startJob(store, plan.planId, { agents });
  const running = await waitForAttempts(store, started.taskId, 1, "red");
  try {
    const refused = await dispatchCommand({ kind: "retry", stage: "red" }, commandRuntime(project, store));
    assert.equal(
      refused.notice,
      `job ${running.jobId} is red; /retry waits for a needs_human job; recovery: wait for the phase to change, or /abort`,
    );
    const unchanged = (await readJob(store, started.taskId)) as unknown as Job;
    assert.equal(unchanged.phase, "red", "a refusal writes no phase");
  } finally {
    release.resolve();
  }

  const waiting = (await waitForJobPhase(store, started.taskId, "awaiting_spec")) as unknown as Job;
  assert.equal(waiting.attempts.length, 1, "a refused retry appends no attempt");
});

test("/retry during proving names the phase and keeps the job on its own loop", async (t) => {
  const config = defaultWorkflowConfig({
    checks: { red: [PASS], prove: [[process.execPath, "-e", "setTimeout(() => {}, 500)"]] },
  });
  const { project, store, started } = await approved(t, config, "plan-refuse-proving");

  const proving = (await waitForJobPhase(store, started.taskId, "proving")) as unknown as Job;
  const refused = await dispatchCommand({ kind: "retry", stage: "red" }, commandRuntime(project, store, config));
  assert.equal(
    refused.notice,
    `job ${proving.jobId} is proving; /retry waits for a needs_human job; recovery: wait for the phase to change, or /abort`,
  );

  const proved = (await waitForJobPhase(store, started.taskId, "proved")) as unknown as Job;
  assert.equal(proved.attempts.length, 2, "the refused retry never became an attempt");
  assert.equal(proved.phase, "proved");
});

test("/retry green refuses a job with no GREEN attempt", async (t) => {
  const { project, store } = await openWorkflow(t, redAlwaysFails());
  const plan = await seedPlan(store, { planId: "plan-refuse-green" });
  const started = await startJob(store, plan.planId, { agents: stageAgent() });

  const parked = (await waitForJobPhase(store, started.taskId, "needs_human")) as unknown as Job;
  assert.deepEqual(
    parked.attempts.map((attempt) => attempt.stage),
    ["red"],
  );

  const refused = await dispatchCommand({ kind: "retry", stage: "green" }, commandRuntime(project, store));
  assert.equal(
    refused.notice,
    `job ${parked.jobId} has no GREEN attempt to retry; recovery: /retry red or /retry green, or /abort`,
  );

  // A refusal delivers no signal: the park's key has no durable memo, so the
  // job cannot have been woken, and the checkpoint is untouched.
  const onlyAttempt = parked.attempts[0] as Attempt;
  assert.equal(
    await readSignalMemo(store, started.taskId, stageRetry.name, onlyAttempt.taskId),
    undefined,
    "the refusal spent no retry key",
  );
  const unchanged = (await readJob(store, started.taskId)) as unknown as Job;
  assert.equal(unchanged.phase, "needs_human");
  assert.equal(unchanged.attempts.length, 1, "the refusal delivered no signal");
});

test("/retry green refuses a job whose approved spec a RED retry superseded, and spends no key", async (t) => {
  const { project, store, started } = await approved(t, redSuperseded(t), "plan-retry-superseded");
  const runtime = commandRuntime(project, store);

  const failedProof = (await waitForJobPhase(store, started.taskId, "needs_human")) as unknown as Job;
  assert.match(String(failedProof.reason), /checks\.prove failed/);
  assert.equal(failedProof.attempts.at(-1)?.stage, "green", "the proof failed on the last GREEN attempt");

  const redRetry = await dispatchCommand({ kind: "retry", stage: "red" }, runtime);
  assert.match(redRetry.notice, /^retry delivered /);

  // The RED retry fails its own checks, so the last attempt is RED and the job
  // has no approved spec left: the RED transition dropped `specCommitOid`.
  const superseded = await waitForAttempts(store, started.taskId, 3, "needs_human");
  assert.deepEqual(superseded.attempts.map((attempt) => attempt.stage), ["red", "green", "red"]);
  assert.match(String(superseded.reason), /checks\.red failed: /);
  const lastRed = superseded.attempts.at(-1) as Attempt;

  const refused = await dispatchCommand({ kind: "retry", stage: "green" }, runtime);
  assert.equal(
    refused.notice,
    `job ${superseded.jobId} has no approved spec: the RED retry superseded it; /approve again after the new capture; recovery: /retry red or /retry green, or /abort`,
  );

  // A refusal delivers no signal: no phase, no attempt, and the key is untouched.
  assert.equal(
    await readSignalMemo(store, started.taskId, stageRetry.name, lastRed.taskId),
    undefined,
    "the refusal spent no retry key",
  );
  const unchanged = (await readJob(store, started.taskId)) as unknown as Job;
  assert.equal(unchanged.phase, "needs_human");
  assert.equal(unchanged.attempts.length, 3);
  assert.deepEqual(unchanged.attempts.at(-1), lastRed);

  // The same last attempt still retries: refusing client-side never spends the
  // key, which is the whole point of not delivering a signal the workflow rejects.
  const retried = await dispatchCommand({ kind: "retry", stage: "red" }, runtime);
  assert.equal(retried.notice, `retry delivered for ${unchanged.jobId} attempt ${lastRed.taskId}`);
  const after = await waitForAttempts(store, started.taskId, 4, "needs_human");
  assert.deepEqual(after.attempts.map((attempt) => attempt.stage), ["red", "green", "red", "red"]);
  assert.notEqual((after.attempts.at(-1) as Attempt).taskId, lastRed.taskId, "the retry is a new attempt");
});

test("a hand-rolled retry signal is refused by the workflow, not obeyed", async (t) => {
  const { project, store } = await openWorkflow(t, redAlwaysFails());
  const plan = await seedPlan(store, { planId: "plan-retry-handrolled" });
  const started = await startJob(store, plan.planId, { agents: stageAgent() });

  const parked = (await waitForJobPhase(store, started.taskId, "needs_human")) as unknown as Job;
  const attempt = parked.attempts[0] as Attempt;
  assert.equal(
    await store.harness.signal(started.taskId, stageRetry, attempt.taskId, { stage: "green" }, BACKGROUND_CONTEXT),
    "delivered",
  );

  // The command would have refused this (`/retry green` has no GREEN attempt);
  // the workflow refuses it too, so a hand-rolled signal cannot corrupt the loop.
  const rejected = await waitForReason(store, started.taskId, /^retry rejected: /);
  assert.equal(rejected.phase, "needs_human");
  assert.equal(rejected.reason, "retry rejected: no GREEN attempt to retry");
  assert.equal(rejected.attempts.length, 1, "a rejected retry appends no attempt");
  assert.equal(refOid(project.dir, MAIN), project.baselineOid);

  // The decision is spent: the consumed key admits no second wake.
  assert.equal(
    await store.harness.signal(started.taskId, stageRetry, attempt.taskId, { stage: "red" }, BACKGROUND_CONTEXT),
    "duplicate",
  );
  const unchanged = (await readJob(store, started.taskId)) as unknown as Job;
  assert.equal(unchanged.attempts.length, 1);
  assert.equal(unchanged.phase, "needs_human");
});

test("/retry and /abort name a missing job instead of acting", async (t) => {
  const { project, store } = await openWorkflow(t, defaultWorkflowConfig());
  const runtime = commandRuntime(project, store);
  assert.equal((await dispatchCommand({ kind: "retry", stage: "red" }, runtime)).notice, "no live job to retry");
  assert.equal((await dispatchCommand({ kind: "abort" }, runtime)).notice, "no live job to abort");
});

test("/retry and /abort parse their grammar and reject malformed input with a usage line", () => {
  assert.deepEqual(parseCommand("/retry red"), { kind: "retry", stage: "red" });
  assert.deepEqual(parseCommand("/retry   green  "), { kind: "retry", stage: "green" });
  assert.deepEqual(parseCommand("/retry red --note tighten the spec"), {
    kind: "retry",
    stage: "red",
    note: "tighten the spec",
  });
  assert.deepEqual(parseCommand("/abort"), { kind: "abort" });

  const retryUsage = "usage: /retry red|green [--note <text ...>]";
  for (const text of ["/retry", "/retry blue --note x", "/retry red extra", "/retry red --note", "/retry red --note   "]) {
    assert.deepEqual(parseCommand(text), { kind: "invalid", message: retryUsage }, text);
  }
  assert.deepEqual(parseCommand("/abort now"), { kind: "invalid", message: "usage: /abort" });
});

/* -------------------------------------------------------------------------- */
/* `/abort`                                                                   */
/* -------------------------------------------------------------------------- */

test("/abort aborts a live stage child, ends the job aborted, and frees the slot", async (t) => {
  const { project, store } = await openWorkflow(t, defaultWorkflowConfig());
  const plan = await seedPlan(store, { planId: "plan-abort-live" });
  const release = deferred();
  const agents = fakeAgent(async (request) => {
    if (request.role === "red") {
      await release.promise;
      writeInStage(request, "spec/new-spec.md", "a new spec\n");
      return "RED wrote the spec";
    }
    return "GREEN implemented it";
  });
  const started = await startJob(store, plan.planId, { agents });
  const running = await waitForAttempts(store, started.taskId, 1, "red");
  const stageTaskId = Number((running.attempts[0] as Attempt).taskId);

  const aborted = await dispatchCommand({ kind: "abort" }, commandRuntime(project, store));
  assert.equal(aborted.notice, `abort marked for job ${running.jobId}`);
  // Let the aborted agent turn finish; the stage child settles aborted itself.
  release.resolve();

  const settled = await store.harness.waitForTask(started.taskId, BACKGROUND_CONTEXT);
  assert.equal(settled.state.status, "terminal");
  assert.equal(settled.state.outcome.status, "aborted");

  const stage = await store.harness.getTask(stageTaskId as never, BACKGROUND_CONTEXT);
  assert.equal(stage?.state.status, "terminal", "the owned stage child never outlives the job");
  assert.equal(stage?.state.outcome.status, "aborted");

  assert.equal(await store.currentJob(), undefined, "an aborted job is no longer a live entry");
  assert.equal(refOid(project.dir, MAIN), project.baselineOid, "aborting moves no branch");

  // The slot is free: `/start` does not report SLOT_BUSY.
  const again = await dispatchCommand({ kind: "start", planId: plan.planId }, commandRuntime(project, store));
  assert.ok(again.started !== undefined, again.notice);
  assert.ok(!again.notice.includes("SLOT_BUSY"), again.notice);
});

test("/abort from needs_human and from proved both end the job aborted", async (t) => {
  await t.test("from needs_human", async (t) => {
    const { project, store } = await openWorkflow(t, redAlwaysFails());
    const plan = await seedPlan(store, { planId: "plan-abort-parked" });
    const started = await startJob(store, plan.planId, { agents: stageAgent() });
    const parked = (await waitForJobPhase(store, started.taskId, "needs_human")) as unknown as Job;

    const aborted = await dispatchCommand({ kind: "abort" }, commandRuntime(project, store));
    assert.equal(aborted.notice, `abort marked for job ${parked.jobId}`);

    const settled = await store.harness.waitForTask(started.taskId, BACKGROUND_CONTEXT);
    assert.equal(settled.state.status, "terminal");
    assert.equal(settled.state.outcome.status, "aborted");
    assert.equal(await store.currentJob(), undefined);
  });

  await t.test("from proved", async (t) => {
    const { project, store, started } = await approved(t, defaultWorkflowConfig(), "plan-abort-proved");
    const proved = (await waitForJobPhase(store, started.taskId, "proved")) as unknown as Job;

    const aborted = await dispatchCommand({ kind: "abort" }, commandRuntime(project, store));
    assert.equal(aborted.notice, `abort marked for job ${proved.jobId}`);

    const settled = await store.harness.waitForTask(started.taskId, BACKGROUND_CONTEXT);
    assert.equal(settled.state.status, "terminal");
    assert.equal(settled.state.outcome.status, "aborted");
    assert.equal(refOid(project.dir, MAIN), project.baselineOid, "an aborted promotion moves no branch");
    assert.ok((await store.getProof(proved.jobId)) !== undefined, "the Proof session record survives the abort");
  });
});
