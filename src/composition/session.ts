/**
 * The session directory — one exclusive lock and one SQLite storage. The lock is the process boundary: two drivers on
 * one SQLite file would interleave commits the engine assumes are serialized, so the second opener fails.
 */
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Storage } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import lockfile from "proper-lockfile";
import { SessionLockedError } from "./errors.ts";

/** Take the exclusive lock on `dir` (`realpath: false`: the path is the session's identity), mapping `ELOCKED` to the
 * typed refusal. */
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
export async function openSession(dir: string): Promise<{
	/** The absolute session directory. */
	readonly dir: string;
	/** The one SQLite storage file in it. */
	readonly storage: Storage;
	/** Release the exclusive lock. The Harness that owns the storage closes it first (the open order reversed). */
	close(): Promise<void>;
}> {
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
