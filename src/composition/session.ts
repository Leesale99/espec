/**
 * The session directory — one exclusive lock and one SQLite storage, opened together and closed in reverse order.
 *
 * What: `openSession(dir)` creates the directory, takes an exclusive `proper-lockfile` lock on it, and opens
 * `<dir>/session.sqlite` through pi-durable's Node SQLite storage. A directory already driven by another process is
 * refused with `SessionLockedError`. `close()` releases the lock.
 * Why: engine state *is* the journal (design §8), so a session is one storage file under one lock, forever — there is no
 * second application database beside it and no second writer. The lock is the process boundary: two drivers on one
 * SQLite file would interleave commits the engine assumes are serialized, so the second opener fails instead of trying.
 * The lock is taken with `realpath: false` because the directory path is the session's identity, not whatever a host's
 * `/var` → `/private/var` symlink resolves it to, and the closure order is the open order reversed: the Harness closes
 * the storage, then `close()` frees the directory for the next process.
 * Depends on: node's `fs`/`path`, `proper-lockfile`, and pi-durable's SQLite storage entry point. Consumers:
 * `composition/main.ts` (the first and last step of the open order) and the composition suite's reopen cases.
 */
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Storage } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import lockfile from "proper-lockfile";
import { SessionLockedError } from "./errors.ts";

/** One open session directory: its storage, and how to free it again. */
export type Session = {
	/** The absolute session directory. */
	readonly dir: string;
	/** The one SQLite storage file in it. */
	readonly storage: Storage;
	/** Release the exclusive lock. The Harness that owns the storage closes it first (the open order reversed). */
	close(): Promise<void>;
};

/** Take the exclusive lock on `dir`, mapping the contention answer to the typed refusal. */
async function lockDirectory(dir: string): Promise<() => Promise<void>> {
	try {
		return await lockfile.lock(dir, { realpath: false });
	} catch (error) {
		if ((error as { code?: unknown }).code === "ELOCKED") throw new SessionLockedError(dir);
		throw error;
	}
}

/**
 * Open the one session under `dir`: lock, then storage. A storage that fails to open releases the lock again, so a
 * failed open leaves nothing behind for the next process to refuse.
 */
export async function openSession(dir: string): Promise<Session> {
	const directory = resolve(dir);
	mkdirSync(directory, { recursive: true });
	const release = await lockDirectory(directory);
	let storage: Storage;
	try {
		storage = await openNodeSqliteStorage(join(directory, "session.sqlite"));
	} catch (error) {
		await release().catch(() => undefined);
		throw error;
	}
	let closed = false;
	return {
		dir: directory,
		storage,
		async close(): Promise<void> {
			if (closed) return;
			closed = true;
			await release();
		},
	};
}
