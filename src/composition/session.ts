/**
 * Session open: one directory, one exclusive lock, one durable SQLite storage.
 *
 * Why: the engine writes a storage from one process at a time, so ownership must be a lock taken before
 * storage opens and released only after it closes. Keeping that lifecycle here means every caller (tests
 * today, the CLI later) gets the same fail-loud refusal instead of re-deriving lock paths and close order.
 *
 * The lock is `proper-lockfile` on the session directory itself (`<dir>.lock`), 30 s stale, no retries: a
 * second owner throws immediately. The database is the real 1.8.0 Node SQLite storage. Directory durability
 * is the environment's job — `NodeExecutionEnv` implements the required `FileSystem.flushDir`, and SQLite
 * itself provides the crash-safe commit boundary — so this file flushes nothing by hand.
 *
 * Depends on: `node:fs`, `proper-lockfile`, and pi-durable's SQLite storage. Consumers: `main.ts` and tests;
 * nothing outside `src/composition/` may import storage.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { lock as acquireLock } from "proper-lockfile";
import type { Storage } from "@earendil-works/pi-durable";

/** The database file inside a session directory. */
export const SESSION_DB_FILE = "session.sqlite";

/** The storage API's context parameter, named once so this module imports no Chord type. */
type Context = Parameters<Storage["close"]>[0];

/** Refused because another process owns this session directory. */
export class SessionLockedError extends Error {
  readonly code = "ESPEC_RUNNING";
  readonly sessionDir: string;

  constructor(sessionDir: string, options?: ErrorOptions) {
    super(`Session ${sessionDir} is already owned by another process`, options);
    this.name = "SessionLockedError";
    this.sessionDir = sessionDir;
  }
}

/** An open session: the locked directory and the storage every Harness opens over. */
export type SessionHandle = {
  readonly dir: string;
  readonly dbPath: string;
  readonly storage: Storage;
  /** Close storage, then release the lock. Idempotent; safe after a Harness already closed the storage. */
  close(context: Context): Promise<void>;
};

/**
 * Take ownership of a session directory and open its storage. Throws `SessionLockedError` when another
 * process holds the lock; if storage itself fails to open, the lock is released before the error escapes.
 */
export async function openSession(dir: string): Promise<SessionHandle> {
  await mkdir(dir, { recursive: true });
  let release: (() => Promise<void>) | undefined;
  try {
    release = await acquireLock(dir, { stale: 30_000, retries: 0 });
  } catch (error) {
    throw new SessionLockedError(dir, { cause: error });
  }

  let released = false;
  const releaseLock = async (): Promise<void> => {
    if (released) return;
    released = true;
    await release?.();
  };

  const dbPath = join(dir, SESSION_DB_FILE);
  let storage: Storage;
  try {
    storage = await openNodeSqliteStorage(dbPath);
  } catch (error) {
    await releaseLock();
    throw error;
  }

  return {
    dir,
    dbPath,
    storage,
    async close(context: Context): Promise<void> {
      try {
        await storage.close(context);
      } finally {
        await releaseLock();
      }
    },
  };
}
