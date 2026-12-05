import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";

import { runApp } from "../src/app/app.ts";
import { runCli } from "../src/cli.ts";
import { EspecError } from "../src/domain/errors.ts";
import { acquireLock } from "../src/runtime/lock.ts";
import { ESPEC_DIR, STATE_FILE, openStore, openStoreReadOnly, type JobRow } from "../src/runtime/store.ts";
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
  assert.match(stderr.text(), /espec: unknown command/);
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
