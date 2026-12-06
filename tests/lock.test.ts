import assert from "node:assert/strict";
import { mkdirSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { runApp } from "../src/app/app.ts";
import { reportError, runCli } from "../src/cli.ts";
import { EspecError } from "../src/domain/errors.ts";
import { acquireLock, LOCK_FILE } from "../src/runtime/lock.ts";
import { ESPEC_DIR, STATE_FILE } from "../src/runtime/store/index.ts";
import { outputSink, tempProject, writeConfig } from "./helpers/project.ts";

const isRunning = (error: unknown): boolean => error instanceof EspecError && error.code === "ESPEC_RUNNING";

test("the lock is .espec/app.lock and a second acquisition is ESPEC_RUNNING", async (t) => {
  const dir = tempProject(t);
  const first = await acquireLock({ projectDir: dir });

  try {
    // The lock path is built from the canonical project root, never an alias.
    const lockPath = join(realpathSync(dir), ESPEC_DIR, LOCK_FILE);
    assert.equal(first.path, lockPath);
    assert.ok(statSync(lockPath).isDirectory(), "proper-lockfile mkdir lock is a directory");

    await assert.rejects(() => acquireLock({ projectDir: dir }), isRunning);
  } finally {
    await first.release();
  }

  const again = await acquireLock({ projectDir: dir });
  await again.release();
});

test("an aliased project path takes the same lock as its realpath", async (t) => {
  const base = tempProject(t);
  const real = join(base, "real");
  mkdirSync(real);
  const alias = join(base, "alias");
  symlinkSync(real, alias);

  const first = await acquireLock({ projectDir: alias });
  try {
    assert.equal(first.path, join(realpathSync(real), ESPEC_DIR, LOCK_FILE));
    await assert.rejects(
      () => acquireLock({ projectDir: real }),
      isRunning,
      "the real path sees the lock the aliased path took",
    );
  } finally {
    await first.release();
  }
});

test("a stale lock directory left by a dead holder is taken over", async (t) => {
  const dir = tempProject(t);
  const lockPath = join(realpathSync(dir), ESPEC_DIR, LOCK_FILE);
  // Simulate a crashed writer: the mkdir lock is there, but its heartbeat stopped
  // long ago. `staleMs` is a real option, so this needs no 30-second wait.
  mkdirSync(lockPath, { recursive: true });
  const longAgo = new Date(Date.now() - 60_000);
  utimesSync(lockPath, longAgo, longAgo);

  const lock = await acquireLock({ projectDir: dir, staleMs: 200 });
  try {
    assert.equal(lock.path, lockPath, "the stale lock is replaced by a live one");
    assert.ok(statSync(lockPath).isDirectory());
    await assert.rejects(
      () => acquireLock({ projectDir: dir, staleMs: 200 }),
      isRunning,
      "the fresh lock still refuses a second writer",
    );
  } finally {
    await lock.release();
  }
});

test("a failed release does not mark the lock released", async (t) => {
  const dir = tempProject(t);
  const lock = await acquireLock({ projectDir: dir });
  // A non-empty lock directory makes rmdir fail, so the release rejects.
  writeFileSync(join(lock.path, "keep"), "x");

  await assert.rejects(() => lock.release());
  // The flag stayed unset: the second call tries again instead of pretending success.
  await assert.rejects(() => lock.release());

  rmSync(lock.path, { recursive: true, force: true });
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
    // The CLI may render with `formatEspecError`, so only the code and path are asserted.
    assert.match(stderr.text(), /ESPEC_RUNNING: .*app\.lock/m);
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
