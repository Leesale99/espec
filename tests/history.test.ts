/**
 * Job history (MVP.md §3, §9): task-scoped `Job` documents retire at terminal,
 * so settled jobs are rebuilt from their `espec.job` task record plus the session
 * `Proof`. These tests seed real job tasks, settle them through the abort handler,
 * and exercise the store, dashboard, and `espec log` read paths beside a writer.
 */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { TaskId } from "@earendil-works/pi-durable";

import { DashboardView, formatHistoryRow, jobDetailLines } from "../src/app/views/dashboard.ts";
import { reportError, runCli } from "../src/cli.ts";
import { EspecError } from "../src/domain/errors.ts";
import type { Job, Plan, Proof } from "../src/domain/models.ts";
import { acquireLock } from "../src/runtime/lock.ts";
import {
  JobDoc,
  PlanDoc,
  ProofDoc,
  openStore,
  openStoreReadOnly,
  type Store,
} from "../src/runtime/store/index.ts";
import { JobTask } from "../src/workflow/job/index.ts";
import { makeFakeJob, makeFakePlan } from "./helpers/fakeJob.ts";
import { outputSink, tempProject } from "./helpers/project.ts";
import { git, prepareProject } from "./helpers/workflow.ts";

interface SeededJob {
  readonly job: Job;
  readonly plan: Plan;
  readonly taskId: TaskId<null>;
}

interface SeedJobOptions {
  readonly planId?: string;
  readonly rev?: number;
  readonly goal?: string;
  readonly baselineOid?: string;
}

/**
 * Create a real `espec.job` task with its task-scoped `Job` checkpoint, keyed by
 * the generated task id exactly as `workflow/job.ts` does. The task stays pending
 * until `settleJob()` aborts it, so no RED phase ever runs.
 */
async function seedJob(store: Store, options: SeedJobOptions = {}): Promise<SeededJob> {
  const plan = makeFakePlan(options);
  const baselineOid = options.baselineOid ?? "0".repeat(40);
  const root = await store.harness.root(BACKGROUND_CONTEXT);

  return root.commit(async (tx) => {
    const planDraft = await tx.doc(PlanDoc, plan.planId, plan.planId);
    assignJson(planDraft, plan);

    const taskId = await tx.createTask(
      JobTask,
      { planId: plan.planId, rev: plan.rev, baselineOid },
      {
        ownership: { kind: "conversation" },
        conversationId: root.id,
        background: true,
      },
    );

    const job: Job = {
      jobId: String(taskId),
      planId: plan.planId,
      rev: plan.rev,
      baselineOid,
      phase: "red",
      attempts: [],
    };
    const jobDraft = await tx.doc(JobDoc, taskId);
    assignJson(jobDraft, job);
    return { job, plan, taskId: taskId as TaskId<null> };
  }, BACKGROUND_CONTEXT);
}

/** Seed a session `Proof` into the family keyed by `jobId`; only fixtures write proofs. */
async function seedProof(store: Store, proof: Proof): Promise<void> {
  const root = await store.harness.root(BACKGROUND_CONTEXT);
  await root.commit(async (tx) => {
    const draft = await tx.doc(ProofDoc, proof.jobId, proof.jobId);
    assignJson(draft, proof);
  }, BACKGROUND_CONTEXT);
}

/** Abort the job task and wait for the terminal receipt; its `Job` doc then retires. */
async function settleJob(store: Store, taskId: TaskId<null>): Promise<void> {
  await store.harness.abortTask(taskId, BACKGROUND_CONTEXT);
  store.resume();
  const settled = await store.harness.waitForTask(taskId, BACKGROUND_CONTEXT);
  assert.equal(settled.state.status, "terminal");
  store.resume();
}

function makeProof(jobId: string, overrides: Partial<Proof> = {}): Proof {
  return {
    proofId: `proof-${jobId}`,
    jobId,
    specCommitOid: "a".repeat(40),
    candidateOid: "b".repeat(40),
    baselineOid: "c".repeat(40),
    checks: [],
    verdict: "passed",
    ...overrides,
  };
}

function assignJson(target: object, value: object): void {
  const record = target as Record<string, unknown>;
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined) record[key] = entry;
  }
}

test("a terminal job with a retired JobDoc appears in history, not in live entries", async (t) => {
  const dir = tempProject(t);
  const writer = await openStore({ projectDir: dir });
  t.after(async () => {
    await writer.close().catch(() => undefined);
  });

  const seeded = await seedJob(writer, {
    planId: "plan-history",
    rev: 4,
    goal: "a settled job",
    baselineOid: "d".repeat(40),
  });
  await settleJob(writer, seeded.taskId);

  assert.equal(
    await writer.harness.snapshot(JobDoc, seeded.taskId, BACKGROUND_CONTEXT),
    undefined,
    "the task-scoped Job checkpoint retires with the task",
  );

  const history = await writer.listHistory();
  assert.equal(history.length, 1);
  const row = history[0];
  assert.ok(row !== undefined);
  assert.equal(row.jobId, String(seeded.taskId));
  assert.equal(row.status, "aborted");
  assert.equal(row.planId, "plan-history");
  assert.equal(row.rev, 4);
  assert.equal(row.baselineOid, "d".repeat(40));
  assert.equal(typeof row.endedAt, "number");
  assert.equal(row.proof, undefined, "an aborted job has no proof");

  // History is a separate read path: the live list still holds only checkpoint-backed jobs.
  assert.deepEqual(await writer.listJobEntries(), []);
  assert.deepEqual(await writer.listJobRows(), []);
  assert.deepEqual(await writer.listJobs(), []);

  // A read-only viewer rebuilds the same rows from the task record alone.
  const reader = await openStoreReadOnly({ projectDir: dir });
  try {
    assert.deepEqual(await reader.listHistory(), history);
  } finally {
    await reader.close();
  }
});

test("live rows and history carry the session Proof, which survives terminal retirement", async (t) => {
  const dir = tempProject(t);
  const writer = await openStore({ projectDir: dir });
  t.after(async () => {
    await writer.close().catch(() => undefined);
  });

  const seeded = await seedJob(writer, { planId: "plan-proof", rev: 2 });
  const proof = makeProof(seeded.job.jobId);
  await seedProof(writer, proof);

  const liveRows = await writer.listJobRows();
  assert.equal(liveRows.length, 1);
  assert.deepEqual(liveRows[0]?.proof, proof, "a live row carries its session proof");
  assert.deepEqual(await writer.getProof(seeded.job.jobId), proof);

  await settleJob(writer, seeded.taskId);

  // The proof lives in the session scope, so terminal retirement never takes it.
  assert.deepEqual(await writer.getProof(seeded.job.jobId), proof);
  const row = (await writer.listHistory()).find((each) => each.jobId === seeded.job.jobId);
  assert.ok(row !== undefined, "the settled job is in history");
  assert.deepEqual(row.proof, proof);
  assert.equal(row.status, "aborted");
});

test("the dashboard renders history rows and the detail pane shows an attached proof", () => {
  const job = makeFakeJob({ jobId: "job-live", planId: "plan-1", rev: 1 });
  const plan = makeFakePlan({ planId: "plan-1", rev: 1 });
  const proof = makeProof("job-live");

  assert.equal(
    formatHistoryRow({ jobId: "job-done", status: "completed", proof }),
    "job-done · completed · proof proof-job-live passed",
  );
  assert.equal(formatHistoryRow({ jobId: "job-gone", status: "aborted" }), "job-gone · aborted");

  const first = { jobId: "job-done", status: "completed", proof } as const;
  const dashboard = new DashboardView({ initialHistory: [first] });
  assert.deepEqual(dashboard.getHistory(), [first]);
  const rendered = dashboard.render(120).join("\n");
  assert.match(rendered, /^history$/m);
  assert.match(rendered, /job-done · completed · proof proof-job-live passed/);

  const second = { jobId: "job-failed", status: "failed" } as const;
  dashboard.setHistory([second]);
  assert.deepEqual(dashboard.getHistory(), [second]);
  assert.match(dashboard.render(120).join("\n"), /job-failed · failed/);

  assert.match(jobDetailLines({ job, plan, proof }).join("\n"), /proof: proof-job-live passed/);
  assert.match(jobDetailLines({ job, plan }).join("\n"), /proof: none/);
});

test("espec log rejects an unknown job with NOT_FOUND and a non-zero exit", async (t) => {
  const dir = tempProject(t);
  const writer = await openStore({ projectDir: dir });
  await writer.close();

  const stderr = outputSink();
  const failure = await runCli(["log", "job-missing"], { projectDir: dir, stderr }).then(
    () => undefined,
    (error: unknown) => error,
  );

  assert.ok(failure instanceof EspecError);
  assert.equal(failure.code, "NOT_FOUND");
  assert.equal(reportError(failure, stderr), 1);
  assert.match(stderr.text(), /^espec: ESPEC_NOT_FOUND: .*job-missing/m);
});

test("espec log prints a settled job's proof and check logs beside a live writer", async (t) => {
  const project = prepareProject(t);
  const lock = await acquireLock({ projectDir: project.dir });
  const writer = await openStore({ projectDir: project.dir });
  t.after(async () => {
    await writer.close().catch(() => undefined);
    await lock.release();
  });

  // A candidate commit so `espec log` has a real baseline→candidate range. Only
  // the candidate file is committed: capture skips `.espec` and host scaffolding.
  writeFileSync(join(project.dir, "candidate.txt"), "changed\n");
  git(project.dir, ["add", "candidate.txt"]);
  git(project.dir, ["commit", "-m", "candidate"]);
  const candidateOid = git(project.dir, ["rev-parse", "HEAD"]).trim();

  const seeded = await seedJob(writer, {
    planId: "plan-log",
    rev: 3,
    baselineOid: project.baselineOid,
  });
  const logsDir = join(project.dir, ".espec", "logs", seeded.job.jobId);
  mkdirSync(logsDir, { recursive: true });
  const logPath = join(logsDir, "check-1.log");
  writeFileSync(logPath, "first check\nsecond line\n");
  const missingLog = join(logsDir, "check-2.log");
  const proof = makeProof(seeded.job.jobId, {
    specCommitOid: project.baselineOid,
    candidateOid,
    baselineOid: project.baselineOid,
    checks: [
      { argv: ["node", "-e", "process.exit(0)"], exitCode: 0, logPath },
      { argv: ["node", "-e", "process.exit(1)"], exitCode: 1, logPath: missingLog },
    ],
  });
  await seedProof(writer, proof);
  await settleJob(writer, seeded.taskId);

  const stdout = outputSink();
  const code = await runCli(["log", seeded.job.jobId], { projectDir: project.dir, stdout });

  assert.equal(code, 0);
  const text = stdout.text();
  assert.match(text, new RegExp(`^job ${seeded.job.jobId}$`, "m"));
  assert.match(text, /^status aborted$/m);
  assert.match(text, /^plan plan-log rev 3$/m);
  assert.match(text, new RegExp(`^baseline ${project.baselineOid}$`, "m"));
  assert.match(text, new RegExp(`^proof ${proof.proofId} passed$`, "m"));
  assert.match(text, new RegExp(`^candidate ${candidateOid}$`, "m"));
  assert.match(text, new RegExp(`^spec ${project.baselineOid}$`, "m"));
  assert.match(text, /^changed 1$/m);
  assert.match(text, /^  candidate\.txt$/m);
  assert.ok(
    text.indexOf(`spec ${project.baselineOid}\n`) < text.indexOf("changed 1\n"),
    "the changed block follows candidate/spec",
  );
  assert.ok(
    text.indexOf("changed 1\n") < text.indexOf("check 1 exit 0:"),
    "the changed block precedes the check lines",
  );
  assert.match(text, /^check 1 exit 0: node -e process\.exit\(0\)$/m);
  assert.ok(text.includes(`log ${logPath}\n`));
  assert.match(text, /^  first check$/m);
  assert.match(text, /^  second line$/m);
  assert.match(text, /^check 2 exit 1: node -e process\.exit\(1\)$/m);
  assert.ok(text.includes(`log ${missingLog} (missing)\n`));
});

test("espec log without exactly one job prints usage and exits 1", async (t) => {
  const dir = tempProject(t);
  const stderr = outputSink();

  assert.equal(await runCli(["log"], { projectDir: dir, stderr }), 1);
  assert.match(stderr.text(), /espec: usage: espec log <job>/);
  assert.equal(await runCli(["log", "a", "b"], { projectDir: dir, stderr: outputSink() }), 1);
});

test("listHistory follows the storage cursor beyond one page", async (t) => {
  const dir = tempProject(t);
  const writer = await openStore({ projectDir: dir });
  try {
    /** One more than the store's internal `scanTasks` page size. */
    const total = 105;
    const settled: string[] = [];
    for (let index = 0; index < total; index++) {
      const suffix = String(index).padStart(3, "0");
      const seeded = await seedJob(writer, { planId: `plan-page-${suffix}`, rev: index + 1 });
      await settleJob(writer, seeded.taskId);
      settled.push(seeded.job.jobId);
    }

    const history = await writer.listHistory();
    assert.equal(history.length, total, "every settled job on both pages is returned");
    assert.deepEqual(
      history.map((row) => row.jobId),
      settled,
      "ascending task-id order survives the page boundary",
    );
    assert.deepEqual(
      history.map((row) => row.planId),
      Array.from({ length: total }, (_unused, index) => `plan-page-${String(index).padStart(3, "0")}`),
    );
    assert.ok(history.every((row) => row.status === "aborted"));
  } finally {
    await writer.close();
  }
});
