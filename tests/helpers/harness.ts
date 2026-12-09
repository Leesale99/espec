/**
 * Open a Harness a test can drive and close it again: one intent, two storages.
 *
 * Why: every suite above this one needs the same three lines — open over memory or SQLite, resume scheduling,
 * and close on the background context — and each of those lines is a place to forget the 1.8.0 call shape.
 * `openMemory` proves the engine alone; `openSqlite` proves the durable path a locked session will use.
 * `now` and `env` pass straight into `HarnessOptions`, so a suite plugs in `createClock()` and its own
 * environment without a second wiring path. Depends on pi-durable's root and storage entry points, pi-ai's
 * `Models`, and `tests/helpers/faux.ts` for the default models. Used by: every suite that drives the engine,
 * starting with `tests/smoke.test.ts`.
 */
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import type { Models } from "@earendil-works/pi-ai";
import {
	Harness,
	MemoryStorage,
	type EnvTarget,
	type Registry,
	type Storage,
} from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { join } from "node:path";
import { fauxModel } from "./faux.ts";

/** What a test supplies to open a Harness; `models` defaults to an empty faux script. */
export type HarnessSetup = {
	readonly registry: Registry;
	/** The environment builder, called by the engine at each use; omit for a session without one. */
	readonly env?: (target: EnvTarget, context: Context) => ExecutionEnv | undefined | Promise<ExecutionEnv | undefined>;
	/** The engine clock (epoch ms), so a test clock can stamp receipts; omit for `Date.now`. */
	readonly now?: () => number;
	/** The model catalog; omit for `fauxModel([])`, which answers nothing until a suite scripts it. */
	readonly models?: Models | (() => Models);
};

/** An open Harness and the only way a suite should close it. */
export type OpenHarness = {
	readonly harness: Harness;
	close(): Promise<void>;
};

/** Open a Harness over `new MemoryStorage()`: the engine alone, nothing persisted. */
export async function openMemory(setup: HarnessSetup): Promise<OpenHarness> {
	return open(new MemoryStorage(), setup);
}

/** Open a Harness over `<dir>/session.sqlite`; `dir` is a temporary directory the caller owns and removes. */
export async function openSqlite(dir: string, setup: HarnessSetup): Promise<OpenHarness> {
	// Imported here, not at module scope: a memory-only suite never loads the experimental SQLite binding.
	const { openNodeSqliteStorage } = await import("@earendil-works/pi-durable/storage/sqlite/node");
	return open(await openNodeSqliteStorage(join(dir, "session.sqlite")), setup);
}

async function open(storage: Storage, setup: HarnessSetup): Promise<OpenHarness> {
	const harness = await Harness.open(
		storage,
		{
			registry: setup.registry,
			models: setup.models ?? fauxModel([]).models,
			env: setup.env,
			now: setup.now,
		},
		BACKGROUND_CONTEXT,
	);
	harness.resume();
	return { harness, close: () => harness.close(BACKGROUND_CONTEXT) };
}
