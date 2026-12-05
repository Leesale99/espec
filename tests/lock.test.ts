import assert from "node:assert/strict";
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { runApp } from "../src/app/app.ts";
import { reportError, runCli } from "../src/cli.ts";
import { EspecError } from "../src/domain/errors.ts";
import { acquireLock, LOCK_FILE } from "../src/runtime/lock.ts";
import { ESPEC_DIR, STATE_FILE } from "../src/runtime/store.ts";
import { outputSink, tempProject, writeConfig } from "./helpers/project.ts";

const isRunning = (error: unknown): boolean => error instanceof EspecError && error.code === "ESPEC_RUNNING";

test("the lock is .espec/app.lock and a second acquisition is ESPEC_RUNNING", async (t) => {
  const dir = tempProject(t);
  const first = await acquireLock({ projectDir: dir });

  try {
    const lockPath = join(dir, ESPEC_DIR, LOCK_FILE);
    assert.equal(first.path, lockPath);
    assert.ok(statSync(lockPath).isDirectory(), "proper-lockfile mkdir lock is a directory");

    await assert.rejects(() => acquireLock({ projectDir: dir }), isRunning);
  } finally {
    await first.release();
  }

  const again = await acquireLock({ projectDir: dir });
  await again.release();
});

test("a second app instance refuses with ESPEC_RUNNING and a non-zero exit", async (t) => {
  const dir = tempProject(t);
  writeConfig(dir);
  const first = await acquireLock({ projectDir: dir });

  try {
    const stderr = outputSink();
    const failure = await runCli([], { projectDir: dir }).then(
      () => undefined,
      (error: unknown) => error,
    );
    assert.ok(failure instanceof EspecError);
    assert.equal(failure.code, "ESPEC_RUNNING");
    assert.equal(reportError(failure, stderr), 1);
    assert.match(stderr.text(), /^espec: ESPEC_RUNNING: .*app\.lock/m);
  } finally {
    await first.release();
  }
});

test("runApp releases the lock after a normal exit", async (t) => {
  const dir = tempProject(t);
  writeConfig(dir);

  await runApp({
    projectDir: dir,
    run: async () => {
      await assert.rejects(() => acquireLock({ projectDir: dir }), isRunning);
    },
  });

  const again = await acquireLock({ projectDir: dir });
  await again.release();
});

test("runApp releases the lock when the runner throws EspecError", async (t) => {
  const dir = tempProject(t);
  writeConfig(dir);
  const failure = new EspecError("CHECK_FAILED", "the fake runner failed");

  await assert.rejects(
    () =>
      runApp({
        projectDir: dir,
        run: async () => {
          throw failure;
        },
      }),
    (error: unknown) => error === failure,
  );

  const again = await acquireLock({ projectDir: dir });
  await again.release();
});

test("runApp releases the lock when the store cannot open", async (t) => {
  const dir = tempProject(t);
  writeConfig(dir);
  // A directory where the SQLite file should be makes open fail after the lock is held.
  mkdirSync(join(dir, ESPEC_DIR, STATE_FILE), { recursive: true });

  await assert.rejects(() => runApp({ projectDir: dir, run: async () => undefined }));

  const again = await acquireLock({ projectDir: dir });
  await again.release();
});
