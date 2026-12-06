import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";

import { runApp } from "../src/app/app.ts";
import { main, runCli } from "../src/cli.ts";
import { EspecError } from "../src/domain/errors.ts";
import { acquireLock } from "../src/runtime/lock.ts";
import {
  ESPEC_DIR,
  JobDoc,
  PlanDoc,
  ProofDoc,
  STATE_FILE,
  openStore,
  openStoreReadOnly,
  type JobRow,
} from "../src/runtime/store/index.ts";
import { seedFakeJob, type SeededFakeJob } from "./helpers/fakeJob.ts";
import { outputSink, tempProject, writeConfig } from "./helpers/project.ts";

test("status --json reads beside the live writer and exits 0", async (t) => {
  const dir = tempProject(t);
  const lock = await acquireLock({ projectDir: dir });
  const writer = await openStore({ projectDir: dir });

  try {
    const seeded = await seedFakeJob(writer, {
      phase: "awaiting_spec",
      attempts: [
        { taskId: "job-1-red-1", stage: "red", dir: ".espec/work/job-1/red-1" },
        { taskId: "job-1-red-2", stage: "red", dir: ".espec/work/job-1/red-2", note: "second try" },
      ],
    });

    const stdout = outputSink();
    const code = await runCli(["status", "--json"], { projectDir: dir, stdout });

    assert.equal(code, 0);
    const parsed: unknown = JSON.parse(stdout.text());
    assert.ok(Array.isArray(parsed), "status --json prints a JSON array");
    assert.equal(parsed.length, 1);

    const job = parsed[0] as { jobId: string; phase: string; attempts: unknown[] };
    assert.equal(job.jobId, seeded.job.jobId);
    assert.equal(job.phase, "awaiting_spec");
    assert.equal(job.attempts.length, 2);

    // The writer is still usable after the read-only viewer closes.
    assert.equal((await writer.listJobRows()).length, 1);
  } finally {
    await writer.close();
    await lock.release();
  }
});

test("status text prints one row per job", async (t) => {
  const dir = tempProject(t);
  const store = await openStore({ projectDir: dir });

  try {
    await seedFakeJob(store, { jobId: "job-7", phase: "green", attempts: [] });

    const stdout = outputSink();
    const code = await runCli(["status"], { projectDir: dir, stdout });

    assert.equal(code, 0);
    assert.equal(stdout.text(), "job-7 · green · 0\n");
  } finally {
    await store.close();
  }
});

test("status --json with no store is NOT_FOUND and creates nothing", async (t) => {
  const dir = tempProject(t);
  const stdout = outputSink();

  await assert.rejects(
    () => runCli(["status", "--json"], { projectDir: dir, stdout }),
    (error: unknown) => error instanceof EspecError && error.code === "NOT_FOUND",
  );

  assert.equal(existsSync(join(dir, ESPEC_DIR)), false, "status must not create .espec/");
  assert.equal(existsSync(join(dir, ESPEC_DIR, STATE_FILE)), false);
  assert.equal(stdout.text(), "");
});

test("status rejects arguments after the optional --json", async (t) => {
  const dir = tempProject(t);
  const stderr = outputSink();

  assert.equal(await runCli(["status", "--xml"], { projectDir: dir, stderr }), 1);
  assert.equal(await runCli(["status", "--json", "extra"], { projectDir: dir, stderr }), 1);
  assert.match(stderr.text(), /espec: unknown argument/);
});

test("close/reopen resumes the job task and redraws from its checkpoint", async (t) => {
  const dir = tempProject(t);
  writeConfig(dir);

  let seeded: SeededFakeJob | undefined;
  await runApp({
    projectDir: dir,
    run: async (session) => {
      seeded = await seedFakeJob(session.store, { phase: "awaiting_spec" });
    },
  });
  const original = seeded;
  assert.ok(original !== undefined, "the first run seeded the fake job");

  let rows: JobRow[] = [];
  await runApp({
    projectDir: dir,
    run: async (session) => {
      // The writer path calls resume; the fake task has no installed definition,
      // so it stays pending and non-terminal, and its checkpoint doc survives.
      rows = await session.store.listJobRows();
      const task = await session.store.harness.getTask(original.taskId, BACKGROUND_CONTEXT);
      assert.ok(task !== undefined, "the job task survives close/reopen");
      assert.notEqual(task.state.status, "terminal");
    },
  });

  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0]?.job, original.job);

  // A read-only viewer sees the same checkpoint beside no writer.
  const reader = await openStoreReadOnly({ projectDir: dir });
  try {
    assert.deepEqual((await reader.listJobRows())[0]?.job, original.job);
  } finally {
    await reader.close();
  }
});

test("cli help, version, and job-id validation happen before opening a store", async (t) => {
  const dir = tempProject(t);

  const globalHelp = outputSink();
  assert.equal(await runCli(["--help"], { projectDir: dir, stdout: globalHelp }), 0);
  assert.match(globalHelp.text(), /usage:/);
  assert.match(globalHelp.text(), /espec status \[--json\]/);

  const statusHelp = outputSink();
  assert.equal(await runCli(["status", "--help"], { projectDir: dir, stdout: statusHelp }), 0);
  assert.equal(statusHelp.text(), "usage: espec status [--json]\n");

  const exportHelp = outputSink();
  assert.equal(await runCli(["export", "--help"], { projectDir: dir, stdout: exportHelp }), 0);
  assert.equal(exportHelp.text(), "usage: espec export <job>\n", "--help is never a job id");

  const versionOut = outputSink();
  assert.equal(await runCli(["--version"], { projectDir: dir, stdout: versionOut }), 0);
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
  assert.equal(versionOut.text().trim(), pkg.version);

  const unknown = outputSink();
  assert.equal(await runCli(["log", "--json"], { projectDir: dir, stderr: unknown }), 1);
  assert.match(unknown.text(), /espec: unknown argument "--json"/);

  const invalid = outputSink();
  assert.equal(await runCli(["export", "not a job"], { projectDir: dir, stderr: invalid }), 1);
  assert.match(invalid.text(), /espec: invalid job id "not a job"/);

  const extra = outputSink();
  assert.equal(await runCli(["log", "job-1", "extra"], { projectDir: dir, stderr: extra }), 1);
  assert.match(extra.text(), /espec: unknown argument "extra"/);
});

test("main never rejects: a CLI failure becomes an exit code", async (t) => {
  const dir = tempProject(t);
  const stderr = outputSink();
  assert.equal(await main(["log", "job-missing"], { projectDir: dir, stderr }), 1);
  assert.match(stderr.text(), /^espec: ESPEC_NOT_FOUND: /m);
});

test("malformed stored documents fail as STATE_INVALID naming the field", async (t) => {
  await t.test("Job attempts", async (t) => {
    const dir = tempProject(t);
    const writer = await openStore({ projectDir: dir });
    t.after(async () => {
      await writer.close().catch(() => undefined);
    });
    const seeded = await seedFakeJob(writer, { phase: "awaiting_spec" });
    const root = await writer.harness.root(BACKGROUND_CONTEXT);
    await root.commit(async (tx) => {
      const draft = await tx.doc(JobDoc, seeded.taskId);
      draft.attempts = null;
    }, BACKGROUND_CONTEXT);

    await assert.rejects(
      () => writer.listJobEntries(),
      (error: unknown) =>
        error instanceof EspecError &&
        error.code === "STATE_INVALID" &&
        /Job .*attempts/.test(error.message) &&
        /an array/.test(error.message),
    );
  });

  await t.test("Plan rev", async (t) => {
    const dir = tempProject(t);
    const writer = await openStore({ projectDir: dir });
    t.after(async () => {
      await writer.close().catch(() => undefined);
    });
    const seeded = await seedFakeJob(writer, { planId: "plan-invalid" });
    const root = await writer.harness.root(BACKGROUND_CONTEXT);
    await root.commit(async (tx) => {
      const draft = await tx.doc(PlanDoc, seeded.plan.planId, seeded.plan.planId);
      draft.rev = "not a number";
    }, BACKGROUND_CONTEXT);

    await assert.rejects(
      () => writer.getPlan("plan-invalid"),
      (error: unknown) =>
        error instanceof EspecError && error.code === "STATE_INVALID" && /Plan plan-invalid.*rev/.test(error.message),
    );
  });

  await t.test("Proof verdict", async (t) => {
    const dir = tempProject(t);
    const writer = await openStore({ projectDir: dir });
    t.after(async () => {
      await writer.close().catch(() => undefined);
    });
    const seeded = await seedFakeJob(writer);
    const root = await writer.harness.root(BACKGROUND_CONTEXT);
    await root.commit(async (tx) => {
      const draft = await tx.doc(ProofDoc, seeded.job.jobId, seeded.job.jobId);
      draft.verdict = "maybe";
    }, BACKGROUND_CONTEXT);

    await assert.rejects(
      () => writer.getProof(seeded.job.jobId),
      (error: unknown) =>
        error instanceof EspecError &&
        error.code === "STATE_INVALID" &&
        /Proof .*verdict/.test(error.message) &&
        /passed.*failed/.test(error.message),
    );
  });
});

/* -------------------------------------------------------------------------- */
/* Pagination: the store's 100-record scans must follow the cursor            */
/* -------------------------------------------------------------------------- */

/** One more than the store's internal `scanTasks`/`scanDocuments` page size. */
const OVER_ONE_PAGE = 105;

test("listJobEntries follows the storage cursor beyond one page", async (t) => {
  const dir = tempProject(t);
  const store = await openStore({ projectDir: dir });
  try {
    for (let index = 0; index < OVER_ONE_PAGE; index++) {
      const suffix = String(index).padStart(3, "0");
      await seedFakeJob(store, { jobId: `job-${suffix}`, planId: `plan-${suffix}` });
    }

    const rows = await store.listJobEntries();
    assert.equal(rows.length, OVER_ONE_PAGE, "every job on both pages is returned");
    assert.deepEqual(
      rows.map((row) => row.job.jobId),
      Array.from({ length: OVER_ONE_PAGE }, (_unused, index) => `job-${String(index).padStart(3, "0")}`),
      "ascending task-id order survives the page boundary",
    );
    assert.equal(rows.at(-1)?.plan?.planId, "plan-104", "the last page's plan is attached too");
    assert.deepEqual(
      await store.listJobRows(),
      rows.map(({ taskId: _taskId, status: _status, ...row }) => row),
    );
  } finally {
    await store.close();
  }
});

test("listPlans follows the storage cursor beyond one page and stays sorted", async (t) => {
  const dir = tempProject(t);
  const store = await openStore({ projectDir: dir });
  try {
    const root = await store.harness.root(BACKGROUND_CONTEXT);
    const base = Date.parse("2024-01-01T00:00:00.000Z");
    await root.commit(async (tx) => {
      for (let index = 0; index < OVER_ONE_PAGE; index++) {
        const planId = `plan-${String(index).padStart(3, "0")}`;
        const draft = await tx.doc(PlanDoc, planId, planId);
        draft.planId = planId;
        draft.rev = 1;
        draft.goal = `goal ${String(index)}`;
        draft.body = "body";
        draft.createdAt = new Date(base + index * 1_000).toISOString();
      }
    }, BACKGROUND_CONTEXT);

    const plans = await store.listPlans();
    assert.equal(plans.length, OVER_ONE_PAGE, "every plan on both pages is returned");
    assert.deepEqual(
      plans.map((plan) => plan.planId),
      Array.from({ length: OVER_ONE_PAGE }, (_unused, index) => `plan-${String(index).padStart(3, "0")}`),
      "createdAt order survives the page boundary",
    );
    assert.equal((await store.latestPlan())?.planId, "plan-104");
  } finally {
    await store.close();
  }
});
