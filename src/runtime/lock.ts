/**
 * One process, one writer, one lock (MVP.md §9): a `proper-lockfile` mkdir lock
 * taken before `Harness.open` and released in `finally`. A second instance on the
 * same project refuses with `ESPEC_RUNNING` instead of opening a second writer.
 *
 * The locked directory is canonicalized (`realpathSync`) before the lock path is
 * built. `proper-lockfile` canonicalizes the directory it locks but uses
 * `lockfilePath` verbatim, so `'/alias/proj'` and `'/real/proj'` would otherwise
 * create two different lock directories and both would acquire.
 */
import { mkdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";

import lockfile from "proper-lockfile";

import { ERROR_CODES, EspecError } from "../domain/errors.ts";
import { ESPEC_DIR } from "./store/index.ts";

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
 * Take the writer lock. The lock directory is `.espec/app.lock` under the
 * canonical project root; the release function becomes a no-op only after a
 * successful release.
 */
export async function acquireLock(options: LockOptions = {}): Promise<StoreLock> {
  const projectDir = canonicalProjectDir(options.projectDir ?? process.cwd());
  const dir = join(projectDir, ESPEC_DIR);
  mkdirSync(dir, { recursive: true });
  const lockPath = join(dir, LOCK_FILE);

  let release: () => Promise<void>;
  try {
    release = await lockfile.lock(projectDir, {
      lockfilePath: lockPath,
      stale: options.staleMs ?? LOCK_STALE_MS,
      // The library's default throws a raw Error from its refresh timer. Throwing
      // the typed one keeps the crash report the same shape as every other refusal.
      onCompromised: (error: Error) => {
        throw new EspecError(
          ERROR_CODES.running,
          `the project lock at ${lockPath} was lost: ${error.message}; another espec instance may have taken it over`,
          error,
        );
      },
    });
  } catch (error) {
    throw lockError(error, lockPath);
  }

  let released = false;
  return {
    path: lockPath,
    async release() {
      if (released) return;
      // Set the flag only after the release succeeded: a failed release must stay
      // retryable, and the failure reaches the caller (which owns a nested finally).
      await release();
      released = true;
    },
  };
}

/** Resolve the project root through `realpath` so an alias cannot take a second lock. */
function canonicalProjectDir(dir: string): string {
  const absolute = resolve(dir);
  try {
    return realpathSync(absolute);
  } catch (error) {
    throw new EspecError(
      ERROR_CODES.notFound,
      `cannot open the project directory ${absolute}: ${error instanceof Error ? error.message : String(error)}`,
      error,
    );
  }
}

/**
 * Map a `proper-lockfile` failure onto the host's one error type: `ELOCKED` is
 * another writer (`ESPEC_RUNNING`), an unusable lock path is `NOT_FOUND`, and
 * anything else keeps the lock path and the library's reason in the message.
 */
function lockError(error: unknown, lockPath: string): EspecError {
  if (error instanceof EspecError) return error;
  const code =
    typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  const detail = error instanceof Error ? error.message : String(error);

  if (code === "ELOCKED") {
    return new EspecError(
      ERROR_CODES.running,
      `another espec instance holds the project lock at ${lockPath}`,
      error,
    );
  }
  if (code === "ENOENT" || code === "ENOTDIR" || code === "EACCES" || code === "EPERM") {
    return new EspecError(
      ERROR_CODES.notFound,
      `cannot take the project lock at ${lockPath}: ${detail}`,
      error,
    );
  }
  return new EspecError(
    ERROR_CODES.running,
    `cannot take the project lock at ${lockPath}: ${detail}`,
    error,
  );
}
