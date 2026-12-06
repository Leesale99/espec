/**
 * Phase 4: promote end to end (MVP.md §2, §6, §8). Three layers, one vocabulary:
 * `git/promote.ts` is the atomic CAS, `operations/promote.ts` validates a request
 * against the persisted `Proof`, and `workflow/job.ts` owns the sleep, the phase
 * and the terminal transition. `/promote` only delivers the signal.
 */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";

import type { EspecConfig } from "../src/config.ts";
import { dispatchCommand, parseCommand } from "../src/app/commands.ts";
import { ERROR_CODES, EspecError } from "../src/domain/errors.ts";
import type { Attempt, Job, Proof } from "../src/domain/models.ts";
import { promote } from "../src/git/promote.ts";
import { validateAndPromote, type PromotionRequest } from "../src/operations/promote.ts";
import { openStore, type Store } from "../src/runtime/store/index.ts";
import { proofIdFor, startJob } from "../src/workflow/job/index.ts";
import { promoteRequest } from "../src/workflow/signals.ts";
import { tempProject } from "./helpers/project.ts";
import {
  defaultWorkflowConfig,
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

const MAIN = "refs/heads/main";

/** One commit object on top of `parent` without touching the index or work tree. */
function commitOn(dir: string, parent: string, message: string): string {
  const tree = git(dir, ["rev-parse", `${parent}^{tree}`]).trim();
  return git(dir, ["commit-tree", tree, "-p", parent, "-m", message]).trim();
}

function isEspecError(code: string): (error: unknown) => true {
  return (error: unknown) => {
    assert.ok(error instanceof EspecError, `expected EspecError, got ${String(error)}`);
    assert.equal(error.code, code);
    return true;
  };
}

/* -------------------------------------------------------------------------- */
/* git/promote.ts: one CAS, then classify                                     */
/* -------------------------------------------------------------------------- */

test("git/promote.ts CAS moves refs/heads/main baseline → candidate exactly once", async (t) => {
  const project = prepareProject(t);
  const candidate = commitOn(project.dir, project.baselineOid, "candidate");
  assert.equal(refOid(project.dir, MAIN), project.baselineOid);

  await promote("main", candidate, project.baselineOid, { repo: project.dir });
  assert.equal(refOid(project.dir, MAIN), candidate);

  // The old value is gone, so the same call can only report the postcondition.
  await assert.rejects(
    () => promote("main", candidate, project.baselineOid, { repo: project.dir }),
    isEspecError(ERROR_CODES.promoteAlready),
  );
  assert.equal(refOid(project.dir, MAIN), candidate);
});

test("git/promote.ts reports PROMOTE_STALE carrying git's own text when the branch moved", async (t) => {
  const project = prepareProject(t);
  const candidate = commitOn(project.dir, project.baselineOid, "candidate");
  const elsewhere = commitOn(project.dir, project.baselineOid, "a concurrent move");
  git(project.dir, ["update-ref", MAIN, elsewhere]);

  await assert.rejects(
    () => promote("main", candidate, project.baselineOid, { repo: project.dir }),
    (error: unknown) => {
      assert.ok(error instanceof EspecError);
      assert.equal(error.code, ERROR_CODES.promoteStale);
      // Git's refusal text, passed through verbatim: the CAS is what failed.
      assert.match(error.message, /cannot lock ref/);
      assert.match(error.message, /refs\/heads\/main/);
      assert.ok(!error.message.includes("\n"), "the message stays one line");
      return true;
    },
  );
  assert.equal(refOid(project.dir, MAIN), elsewhere, "the ref the CAS refused is untouched");
});

/** Commit a README change, then put the worktree/index back on `parent`. */
function candidateChangingReadme(dir: string, parent: string, content: string): string {
  writeFileSync(join(dir, "README.md"), content);
  git(dir, ["add", "README.md"]);
  git(dir, ["commit", "-q", "-m", "candidate"]);
  const candidate = git(dir, ["rev-parse", "HEAD"]).trim();
  // Only the object needs to survive: the worktree starts the test at the baseline.
  git(dir, ["reset", "-q", "--hard", parent]);
  return candidate;
}

test("git/promote.ts syncs a clean checked-out worktree onto the candidate", async (t) => {
  const project = prepareProject(t);
  const candidate = candidateChangingReadme(project.dir, project.baselineOid, "# promoted candidate\n");
  assert.equal(readFileSync(join(project.dir, "README.md"), "utf8"), "# workflow fixture\n");

  await promote("main", candidate, project.baselineOid, { repo: project.dir });

  assert.equal(refOid(project.dir, MAIN), candidate);
  assert.equal(readFileSync(join(project.dir, "README.md"), "utf8"), "# promoted candidate\n");
  assert.equal(
    git(project.dir, ["status", "--porcelain", "--untracked-files=no"]).trim(),
    "",
    "ref, index and worktree agree after promotion",
  );
  assert.equal(git(project.dir, ["symbolic-ref", "--quiet", "HEAD"]).trim(), MAIN);
});

test("git/promote.ts leaves untracked files alone when syncing the worktree", async (t) => {
  const project = prepareProject(t);
  const candidate = candidateChangingReadme(project.dir, project.baselineOid, "# promoted candidate\n");
  writeFileSync(join(project.dir, "scratch.txt"), "operator scratch\n");

  await promote("main", candidate, project.baselineOid, { repo: project.dir });

  assert.equal(refOid(project.dir, MAIN), candidate);
  assert.equal(readFileSync(join(project.dir, "scratch.txt"), "utf8"), "operator scratch\n");
  assert.equal(readFileSync(join(project.dir, "README.md"), "utf8"), "# promoted candidate\n");
});

test("git/promote.ts moves the ref but leaves a detached worktree untouched", async (t) => {
  const project = prepareProject(t);
  const candidate = candidateChangingReadme(project.dir, project.baselineOid, "# promoted candidate\n");
  git(project.dir, ["checkout", "-q", "--detach", project.baselineOid]);

  await promote("main", candidate, project.baselineOid, { repo: project.dir });

  assert.equal(refOid(project.dir, MAIN), candidate, "the ref move is the promotion");
  assert.equal(readFileSync(join(project.dir, "README.md"), "utf8"), "# workflow fixture\n");
  assert.throws(() => git(project.dir, ["symbolic-ref", "--quiet", "HEAD"]));
});

test("git/promote.ts moves the ref but leaves a dirty checked-out worktree untouched", async (t) => {
  const project = prepareProject(t);
  const candidate = candidateChangingReadme(project.dir, project.baselineOid, "# promoted candidate\n");
  writeFileSync(join(project.dir, "README.md"), "# local edit\n");

  await promote("main", candidate, project.baselineOid, { repo: project.dir });

  assert.equal(refOid(project.dir, MAIN), candidate, "the ref move is the promotion");
  assert.equal(readFileSync(join(project.dir, "README.md"), "utf8"), "# local edit\n");
  assert.match(git(project.dir, ["status", "--porcelain"]), /^MM README\.md$/m);
});

test("git/promote.ts reports a git spawn failure as 'git could not be executed'", async (t) => {
  const missing = join(tempProject(t), "missing-repo");

  await assert.rejects(
    () => promote("main", "a".repeat(40), "b".repeat(40), { repo: missing }),
    (error: unknown) => {
      assert.ok(error instanceof EspecError);
      assert.equal(error.code, ERROR_CODES.promoteStale);
      assert.match(error.message, /git could not be executed/);
      assert.ok(!error.message.includes("\n"), "the message stays one line");
      return true;
    },
  );
});

/* -------------------------------------------------------------------------- */
/* operations/promote.ts: validate, then promote the proof's candidate       */
/* -------------------------------------------------------------------------- */

function passedProof(project: GitProject, candidateOid: string): Proof {
  return {
    proofId: "job-1-green-1",
    jobId: "job-1",
    specCommitOid: "spec-commit-oid",
    candidateOid,
    baselineOid: project.baselineOid,
    checks: [],
    verdict: "passed",
  };
}

test("validateAndPromote rejects every mismatch before touching Git", async (t) => {
  const project = prepareProject(t);
  const candidate = commitOn(project.dir, project.baselineOid, "candidate");
  const other = commitOn(project.dir, project.baselineOid, "another candidate");
  const proof = passedProof(project, candidate);

  const cases: { readonly name: string; readonly proof: Proof | undefined; readonly request: PromotionRequest; readonly code: string; readonly names: readonly string[] }[] = [
    { name: "no proof", proof: undefined, request: { proofId: proof.proofId, candidateOid: candidate }, code: ERROR_CODES.notFound, names: [] },
    {
      name: "failed verdict",
      proof: { ...proof, verdict: "failed" },
      request: { proofId: proof.proofId, candidateOid: candidate },
      code: ERROR_CODES.promoteStale,
      names: [proof.proofId, "failed"],
    },
    {
      name: "stale proofId",
      proof,
      request: { proofId: "job-1-green-2", candidateOid: candidate },
      code: ERROR_CODES.promoteStale,
      names: [proof.proofId, "job-1-green-2"],
    },
    {
      name: "candidate mismatch",
      proof,
      request: { proofId: proof.proofId, candidateOid: other },
      code: ERROR_CODES.promoteStale,
      names: [candidate, other],
    },
  ];

  for (const entry of cases) {
    await assert.rejects(
      () => validateAndPromote({ proof: entry.proof, request: entry.request, branch: "main", repo: project.dir }),
      (error: unknown) => {
        assert.ok(error instanceof EspecError, `${entry.name}: expected EspecError`);
        assert.equal(error.code, entry.code, entry.name);
        for (const name of entry.names) {
          assert.ok(error.message.includes(name), `${entry.name}: message names ${name}: ${error.message}`);
        }
        return true;
      },
    );
    assert.equal(refOid(project.dir, MAIN), project.baselineOid, `${entry.name}: the ref never moved`);
  }

  // The matching request promotes the proof's candidate and returns it.
  const promoted = await validateAndPromote({
    proof,
    request: { proofId: proof.proofId, candidateOid: candidate },
    branch: "main",
    repo: project.dir,
  });
  assert.deepEqual(promoted, { promoted: candidate });
  assert.equal(refOid(project.dir, MAIN), candidate);
});

/* -------------------------------------------------------------------------- */
/* Workflow fixture: a job driven to `proved`                                 */
/* -------------------------------------------------------------------------- */

interface ProvedFixture {
  readonly project: GitProject;
  readonly store: Store;
  readonly started: Awaited<ReturnType<typeof startJob>>;
  readonly job: Job;
  readonly proof: Proof;
}

async function openWorkflow(t: TestContext, config: EspecConfig): Promise<{ project: GitProject; store: Store }> {
  const project = prepareProject(t, config);
  const store = await openStore({ projectDir: project.dir });
  t.after(async () => {
    await store.close().catch(() => undefined);
  });
  return { project, store };
}

function greenCandidate(job: Job): string {
  const green = job.attempts.filter((attempt) => attempt.stage === "green").at(-1);
  assert.ok(green?.capturedOid !== undefined, "expected a captured GREEN attempt");
  return green.capturedOid;
}

/** RED spec → `/approve` → GREEN → capture → PROVE, leaving the job at `proved`. */
async function startProved(t: TestContext, config: EspecConfig = defaultWorkflowConfig()): Promise<ProvedFixture> {
  const { project, store } = await openWorkflow(t, config);
  const plan = await seedPlan(store, { planId: "plan-1" });
  const agents = fakeAgent((request) => {
    if (request.role === "red") {
      writeInStage(request, "spec/new-spec.md", "new spec\n");
      return "RED wrote the spec";
    }
    writeInStage(request, "src/impl.ts", "export const impl = 1;\n");
    return "GREEN implemented it";
  });

  const started = await startJob(store, plan.planId, { agents });
  const waiting = (await waitForJobPhase(store, started.taskId, "awaiting_spec")) as unknown as Job;
  const red = waiting.attempts.find((attempt) => attempt.stage === "red") as Attempt;
  await sendSpecApproval(store, started.taskId, { taskId: red.taskId, capturedOid: String(red.capturedOid) });

  const job = (await waitForJobPhase(store, started.taskId, "proved")) as unknown as Job;
  const proof = await waitForProof(store, job.jobId);
  assert.equal(proof.verdict, "passed");
  return { project, store, started, job, proof };
}

function deliverPromote(
  store: Store,
  taskId: number,
  proofId: string,
  candidateOid: string,
): Promise<string> {
  return store.harness.signal(
    taskId,
    promoteRequest,
    proofId,
    { candidateOid },
    BACKGROUND_CONTEXT,
  );
}

/* -------------------------------------------------------------------------- */
/* End to end: proved → signal → done                                        */
/* -------------------------------------------------------------------------- */

test("a promote signal on a proved job moves the branch to the candidate and ends the job completed", async (t) => {
  const { project, store, started, job, proof } = await startProved(t);

  const proofId = proofIdFor(job);
  assert.equal(proofId, proof.proofId, "the workflow's doc key and the command's key agree");
  assert.equal(refOid(project.dir, MAIN), project.baselineOid);

  assert.equal(await deliverPromote(store, started.taskId, proofId, proof.candidateOid), "delivered");

  const settled = await store.harness.waitForTask(started.taskId, BACKGROUND_CONTEXT);
  assert.equal(settled.state.status, "terminal");
  assert.equal(settled.state.outcome.status, "completed", "promotion completes the job, never aborts it");

  assert.equal(refOid(project.dir, MAIN), proof.candidateOid, "the branch holds the proven candidate");
  assert.deepEqual(await store.getProof(job.jobId), proof, "the Proof session record survives termination");

  // `done` and the terminal transition share one commit, so the task-scoped
  // `Job` checkpoint retires with the task: the durable evidence of `done` is the
  // completed outcome plus the ref move, and the key being closed (single-use).
  assert.equal(await store.currentJob(), undefined, "the terminal commit retired the job checkpoint");
});

test("the promote key is single-use: a second signal is closed and the ref does not move again", async (t) => {
  const { project, store, started, job, proof } = await startProved(t);
  const proofId = proofIdFor(job);
  const third = commitOn(project.dir, project.baselineOid, "a third value");

  assert.equal(await deliverPromote(store, started.taskId, proofId, proof.candidateOid), "delivered");
  await store.harness.waitForTask(started.taskId, BACKGROUND_CONTEXT);
  assert.equal(refOid(project.dir, MAIN), proof.candidateOid);

  assert.equal(
    await deliverPromote(store, started.taskId, proofId, proof.candidateOid),
    "closed",
    "the task ended, so the key admits nothing more",
  );
  assert.equal(await deliverPromote(store, started.taskId, proofId, third), "closed");
  assert.equal(refOid(project.dir, MAIN), proof.candidateOid, "the ref still holds the candidate only");
});

test("pre-authorization: a promote signal delivered during proving is kept and wakes the promote sleep", async (t) => {
  const config = defaultWorkflowConfig({
    checks: {
      red: [[process.execPath, "-e", "process.exit(0)"]],
      prove: [[process.execPath, "-e", "setTimeout(() => {}, 500)"]],
    },
  });
  const { project, store } = await openWorkflow(t, config);
  const plan = await seedPlan(store, { planId: "plan-early" });
  const agents = fakeAgent((request) => {
    if (request.role === "red") {
      writeInStage(request, "spec/new-spec.md", "new spec\n");
      return "RED wrote the spec";
    }
    writeInStage(request, "src/impl.ts", "export const impl = 1;\n");
    return "GREEN implemented it";
  });

  const started = await startJob(store, plan.planId, { agents });
  const waiting = (await waitForJobPhase(store, started.taskId, "awaiting_spec")) as unknown as Job;
  const red = waiting.attempts.find((attempt) => attempt.stage === "red") as Attempt;
  await sendSpecApproval(store, started.taskId, { taskId: red.taskId, capturedOid: String(red.capturedOid) });

  const proving = (await waitForJobPhase(store, started.taskId, "proving")) as unknown as Job;
  assert.equal(await store.getProof(proving.jobId), undefined, "the request arrives before the Proof exists");

  const proofId = proofIdFor(proving);
  const candidate = greenCandidate(proving);
  assert.equal(await deliverPromote(store, started.taskId, proofId, candidate), "delivered");

  const settled = await store.harness.waitForTask(started.taskId, BACKGROUND_CONTEXT);
  assert.equal(settled.state.status, "terminal");
  assert.equal(settled.state.outcome.status, "completed");

  const proof = await store.getProof(proving.jobId);
  assert.ok(proof !== undefined);
  assert.equal(proof.proofId, proofId, "the early request named the proof PROVE then wrote");
  assert.equal(refOid(project.dir, MAIN), proof.candidateOid);
});

/* -------------------------------------------------------------------------- */
/* Refusals park needs_human and never move the ref                          */
/* -------------------------------------------------------------------------- */

test("a branch already at the candidate is PROMOTE_ALREADY: needs_human, ref keeps the candidate", async (t) => {
  const { project, store, started, job, proof } = await startProved(t);

  // The crash window: the CAS moved the ref, the phase write never landed.
  git(project.dir, ["update-ref", MAIN, proof.candidateOid]);

  assert.equal(await deliverPromote(store, started.taskId, proofIdFor(job), proof.candidateOid), "delivered");

  const needsHuman = (await waitForJobPhase(store, started.taskId, "needs_human")) as unknown as Job;
  assert.match(String(needsHuman.reason), /^PROMOTE_ALREADY: /);
  assert.ok(!String(needsHuman.reason).includes("\n"), "the reason is one line");
  assert.equal(refOid(project.dir, MAIN), proof.candidateOid, "never a third value");

  const task = await store.harness.getTask(started.taskId, BACKGROUND_CONTEXT);
  assert.notEqual(task?.state.status, "terminal", "a refused promotion does not end the job");
});

test("a mismatched candidateOid payload is PROMOTE_STALE: needs_human, ref stays baseline", async (t) => {
  const { project, store, started, job, proof } = await startProved(t);
  const request = commitOn(project.dir, project.baselineOid, "a candidate nobody proved");

  assert.equal(await deliverPromote(store, started.taskId, proofIdFor(job), request), "delivered");

  const needsHuman = (await waitForJobPhase(store, started.taskId, "needs_human")) as unknown as Job;
  assert.match(String(needsHuman.reason), /^PROMOTE_STALE: /);
  assert.ok(String(needsHuman.reason).includes(proof.candidateOid), "the reason names the proven candidate");
  assert.ok(String(needsHuman.reason).includes(request), "the reason names the requested candidate");
  assert.ok(!String(needsHuman.reason).includes("\n"), "the reason is one line");
  assert.equal(refOid(project.dir, MAIN), project.baselineOid, "the ref never moved");

  // The refused job keeps its proof: nothing was rewritten by the refusal.
  assert.deepEqual(await store.getProof(job.jobId), proof);
});

test("a refused promotion's key stays single-use while the job is live, and a retry gets a fresh one", async (t) => {
  const { project, store, started, job, proof } = await startProved(t);
  const proofId = proofIdFor(job);
  const request = commitOn(project.dir, project.baselineOid, "a candidate nobody proved");

  assert.equal(await deliverPromote(store, started.taskId, proofId, request), "delivered");
  const parked = (await waitForJobPhase(store, started.taskId, "needs_human")) as unknown as Job;
  assert.match(String(parked.reason), /^PROMOTE_STALE: /);
  assert.equal(refOid(project.dir, MAIN), project.baselineOid);

  // The wake consumed the key while the task stayed live: the key is spent, so
  // even the proof's own candidate cannot wake the park a second time.
  assert.equal(await deliverPromote(store, started.taskId, proofId, proof.candidateOid), "duplicate");
  assert.deepEqual(
    await readSignalMemo(store, started.taskId, promoteRequest.name, proofId),
    { candidateOid: request },
    "the spent key still holds the first, refused request",
  );
  const still = (await readJob(store, started.taskId)) as unknown as Job;
  assert.equal(still.phase, "needs_human", "no second wake: the phase is unchanged");
  assert.equal(refOid(project.dir, MAIN), project.baselineOid, "no second wake, so no promotion");

  // The park lists the retry key instead, which is fresh: `/retry green` runs a
  // new GREEN attempt and a new PROVE, hence a new proofId and a new key.
  const retried = await dispatchCommand(
    { kind: "retry", stage: "green" },
    { projectDir: project.dir, store, config: defaultWorkflowConfig(), turns: [] },
  );
  assert.match(retried.notice, /^retry delivered /);

  const reproved = (await waitForJobPhase(store, started.taskId, "proved")) as unknown as Job;
  const reproof = await waitForProof(store, reproved.jobId);
  assert.equal(reproof.verdict, "passed");
  assert.notEqual(reproof.proofId, proofId, "the retry's proof id is a new key");
  assert.equal(reproof.proofId, proofIdFor(reproved));
  assert.notEqual(reproof.candidateOid, proof.candidateOid, "a new capture, so a new candidate");
  assert.equal(reproof.specCommitOid, proof.specCommitOid, "the approved spec commit is reused");
  assert.equal(refOid(project.dir, MAIN), project.baselineOid, "PROVE moves no branch");

  // And the fresh key promotes the retried candidate.
  assert.equal(await deliverPromote(store, started.taskId, reproof.proofId, reproof.candidateOid), "delivered");
  const settled = await store.harness.waitForTask(started.taskId, BACKGROUND_CONTEXT);
  assert.equal(settled.state.outcome.status, "completed");
  assert.equal(refOid(project.dir, MAIN), reproof.candidateOid);
});

test("a stale proofId key holds nothing, so the promote sleep keeps waiting", async (t) => {
  const { project, store, started, job, proof } = await startProved(t);

  // The signal is delivered under a key the workflow never waits on: it stays
  // unconsumed and the job keeps sleeping on its own proof key.
  assert.equal(
    await deliverPromote(store, started.taskId, `${proofIdFor(job)}-stale`, proof.candidateOid),
    "delivered",
  );

  const checkpoint = (await waitForJobPhase(store, started.taskId, "proved")) as unknown as Job;
  assert.equal(checkpoint.phase, "proved");
  assert.equal(refOid(project.dir, MAIN), project.baselineOid);
  assert.equal(await store.harness.getTask(started.taskId, BACKGROUND_CONTEXT).then((task) => task?.state.status), "sleeping");
});

/* -------------------------------------------------------------------------- */
/* `/promote`: a signal-only host command                                     */
/* -------------------------------------------------------------------------- */

test("/promote parses at most one candidate and delivers the signal instead of promoting", async (t) => {
  assert.deepEqual(parseCommand("/promote"), { kind: "promote" });
  assert.deepEqual(parseCommand("/promote  abc123"), { kind: "promote", candidateOid: "abc123" });
  assert.deepEqual(parseCommand("/promote one two"), {
    kind: "invalid",
    message: "usage: /promote [candidateOid]",
  });

  const { project, store, started, job, proof } = await startProved(t);
  const result = await dispatchCommand(
    { kind: "promote" },
    { projectDir: project.dir, store, config: defaultWorkflowConfig(), turns: [] },
  );

  assert.equal(result.notice, `promote delivered for ${job.jobId} proof ${proof.proofId}`);
  // The command wrote nothing itself: the default candidate comes from the Proof.
  await store.harness.waitForTask(started.taskId, BACKGROUND_CONTEXT);
  assert.equal(refOid(project.dir, MAIN), proof.candidateOid);
});

test("/promote names the phase or the missing job instead of promoting", async (t) => {
  const { project, store } = await openWorkflow(t, defaultWorkflowConfig());
  const plan = await seedPlan(store, { planId: "plan-gate" });
  const commandRuntime = { projectDir: project.dir, store, config: defaultWorkflowConfig(), turns: [] };

  assert.equal(
    (await dispatchCommand({ kind: "promote" }, commandRuntime)).notice,
    "no live job to promote",
  );

  const agents = fakeAgent((request) => {
    writeInStage(request, "spec/new-spec.md", "new spec\n");
    return "RED";
  });
  const started = await startJob(store, plan.planId, { agents });
  await waitForJobPhase(store, started.taskId, "awaiting_spec");

  assert.equal(
    (await dispatchCommand({ kind: "promote" }, commandRuntime)).notice,
    `job ${started.jobId} is awaiting_spec; /promote waits for a proved candidate`,
  );
  assert.equal(refOid(project.dir, MAIN), project.baselineOid);
});
