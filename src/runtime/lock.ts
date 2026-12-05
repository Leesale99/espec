/**
 * One process, one writer, one lock (MVP.md §9): a `proper-lockfile` mkdir lock
 * taken before `Harness.open` and released in `finally`. A second instance on the
 * same project refuses with `ESPEC_RUNNING` instead of opening a second writer.
 */
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

import lockfile from "proper-lockfile";

import { ERROR_CODES, EspecError } from "../domain/errors.ts";
import { ESPEC_DIR } from "./store.ts";

export const LOCK_FILE = "app.lock";

/** MVP.md §9: proper-lockfile defaults, stated explicitly (the library defaults to 10 s). */
export const LOCK_STALE_MS = 30_000;

export interface LockOptions {
  /** Project root that contains `.espec/`; defaults to the process cwd. */
  readonly projectDir?: string;
  /** Staleness window in milliseconds; kept explicit because the lock is a process lock. */
  readonly staleMs?: number;
}

export interface StoreLock {
  /** The held lock directory, `<project>/.espec/app.lock`. */
  readonly path: string;
  release(): Promise<void>;
}

/**
 * Take the writer lock. The lock directory is `.espec/app.lock`; `realpath`
 * stays at its default, so the existing project root is the canonical target.
 */
export async function acquireLock(options: LockOptions = {}): Promise<StoreLock> {
  const projectDir = resolve(options.projectDir ?? process.cwd());
  const dir = join(projectDir, ESPEC_DIR);
  mkdirSync(dir, { recursive: true });
  const lockPath = join(dir, LOCK_FILE);

  let release: () => Promise<void>;
  try {
    release = await lockfile.lock(projectDir, {
      lockfilePath: lockPath,
      stale: options.staleMs ?? LOCK_STALE_MS,
    });
  } catch (error) {
    if (isAlreadyLocked(error)) {
      throw new EspecError(
        ERROR_CODES.running,
        `another espec instance holds the project lock at ${lockPath}`,
        error,
      );
    }
    throw error;
  }

  let released = false;
  return {
    path: lockPath,
    async release() {
      if (released) return;
      released = true;
      await release();
    },
  };
}

function isAlreadyLocked(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ELOCKED";
}
