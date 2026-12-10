/**
 * The seeded-store upgrade drill (R-10.6): a session written under one task definition opens under the next and keeps
 * driving with its parked checkpoint converted.
 *
 * What: `tests/upgrade.test.ts` seeds a real SQLite session with two tasks of a test-only stand-in kind at `version` 1,
 * parked exactly as v1 parks them (a signal-keyed sleep), closes it, reopens the same file with the bumped definition
 * (`version` 2 and a real `migrate` that renames the phase, carries the old marker, and adds a field), and delivers the
 * signals. The drill asserts the parked records still read v1 before the wake (migration runs at reservation, not at
 * open), that the migration observed `fromVersion` 1, that the converted checkpoint routes to v2's phase, that both
 * records end at the bumped version, and that the store's own schema version is the installed one — so a silent
 * rollback of the engine's store schema fails the drill instead of migrating an older file quietly.
 * Why: "a store written under a bumped definition" is a release property, and the only honest way to prove it is a file
 * written by an earlier process. The stand-in task keeps the drill about the engine's migration contract (the repo's own
 * tasks all carry identity migrations, Z7); the shape is the one a future `espec.*` bump will use.
 * Depends on: pi-durable's task DSL and SQLite storage entry points, `tests/helpers/harness.ts` (open/close over one
 * file), `clock.ts`, and `faux.ts`. Consumers: `pnpm test` (Phase 10).
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
	createRegistry,
	defineExtension,
	defineTask,
	type JsonValue,
	type Registry,
	type TaskId,
} from "@earendil-works/pi-durable";
import { CURRENT_SQLITE_SCHEMA_VERSION } from "@earendil-works/pi-durable/storage/sqlite";
import { openNodeSqliteDatabase } from "@earendil-works/pi-durable/storage/sqlite/node";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { StartRequest } from "../src/state/index.ts";
import { createClock } from "./helpers/clock.ts";
import { fauxModel } from "./helpers/faux.ts";
import { openSqlite } from "./helpers/harness.ts";

const START = Date.UTC(2026, 11, 9, 9);
/** The deterministic kind both versions register under: the identity a stored record resumes by. */
const KIND = "espec.drill.upgrade";

/** The task's input: the signal key it parks on, and the label its result carries. */
type DrillInput = { key: string; label: string };

/** v1's checkpoint: parked, with the marker a migration has to carry forward. */
type V1State = { phase: "parked"; marker: string };

/** v2's checkpoint: the phase the migration routes to, plus what the conversion computed. */
type V2State = { phase: "resumed"; marker: string; migratedFrom: number; budget: number };

/** v1: one phase that parks on its input key and carries a marker only v1 writes. */
const DrillV1 = defineTask<DrillInput, V1State, string>({
	name: KIND,
	version: 1,
	initial: () => ({ phase: "parked", marker: "v1-parked" }),
	phases: {
		parked: (task, runtime, context) =>
			runtime.commit(
				() => ({
					status: "sleeping",
					checkpoint: { phase: "parked", marker: "v1-parked" },
					signals: [StartRequest.key(task.input.key)],
				}),
				context,
			),
	},
	abort: (_task, runtime, context) =>
		runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

/**
 * v2: the same kind at the bumped version, with a real migration and a phase v1 never had.
 *
 * The `migrate` body is the drill's subject: it renames the phase, carries the stored marker forward, records the
 * version it converted from, and adds a field v1's checkpoint never held — a bare cast would lose all four facts.
 */
const DrillV2 = defineTask<DrillInput, V2State, string>({
	name: KIND,
	version: 2,
	initial: () => ({ phase: "resumed", marker: "v2-fresh", migratedFrom: 2, budget: 1 }),
	migrate: (input: JsonValue, checkpoint: JsonValue, fromVersion: number) => {
		const stored = checkpoint as V1State;
		return {
			input: input as DrillInput,
			checkpoint: { phase: "resumed" as const, marker: `${stored.marker}->v2`, migratedFrom: fromVersion, budget: 3 },
		};
	},
	phases: {
		resumed: (task, runtime, context) =>
			runtime.commit(
				() => ({
					status: "terminal",
					outcome: {
						status: "completed",
						result: `${task.input.label}:${task.state.checkpoint.marker}:from${task.state.checkpoint.migratedFrom}:budget${task.state.checkpoint.budget}`,
					},
				}),
				context,
			),
	},
	abort: (_task, runtime, context) =>
		runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

/** A registry installing exactly one definition of the stand-in kind. */
function registryWith(definition: typeof DrillV1 | typeof DrillV2): Registry {
	const registry = createRegistry();
	registry.install(defineExtension({ name: "espec-drill", tasks: [definition] }));
	return registry;
}

/** Wait until the task is durably sleeping (the seeded state the drill reopens). */
async function sleeping(harness: Awaited<ReturnType<typeof openSqlite>>["harness"], id: TaskId): Promise<void> {
	const deadline = Date.now() + 5_000;
	for (;;) {
		const record = await harness.getTask(id, BACKGROUND_CONTEXT);
		if (record?.state.status === "sleeping") return;
		if (Date.now() >= deadline) throw new Error(`task ${String(id)} never parked; last state ${String(record?.state.status)}`);
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}

/** The store's persisted schema version, read through a second read-only connection after the harness closed. */
async function schemaVersion(dir: string): Promise<number> {
	const database = await openNodeSqliteDatabase(join(dir, "session.sqlite"), { mode: "read-only" });
	try {
		const row = await database.get<{ version: number }>("SELECT version FROM durable_schema WHERE singleton = 1");
		assert.ok(row !== undefined, "the store carries its durable_schema row");
		return row.version;
	} finally {
		await database.close();
	}
}

test("R-10.6: a store seeded under v1 reopens under v2, migrates its parked checkpoints, and keeps driving", async () => {
	const dir = mkdtempSync(join(tmpdir(), "espec-upgrade-"));
	const clock = createClock(START);
	const keys = { a: `${KIND}:a`, b: `${KIND}:b` };
	try {
		// Seed: a v1 session with two tasks parked exactly as v1 parks them, then close the process's hold on the file.
		const seeded = await openSqlite(dir, {
			registry: registryWith(DrillV1),
			now: clock.now,
			models: fauxModel([]).models,
		});
		const root = await seeded.harness.root(BACKGROUND_CONTEXT);
		const created = await root.commit(
			async (tx) => [
				await tx.createTask(DrillV1, { key: keys.a, label: "a" }, { ownership: { kind: "conversation" } }),
				await tx.createTask(DrillV1, { key: keys.b, label: "b" }, { ownership: { kind: "conversation" } }),
			],
			BACKGROUND_CONTEXT,
		);
		await sleeping(seeded.harness, created[0] as TaskId);
		await sleeping(seeded.harness, created[1] as TaskId);
		assert.equal((await seeded.harness.getTask(created[0] as TaskId, BACKGROUND_CONTEXT))?.version, 1);
		await seeded.close();
		assert.equal(
			await schemaVersion(dir),
			CURRENT_SQLITE_SCHEMA_VERSION,
			"the seeded store carries the installed schema version, so a silent rollback of the store fails here",
		);

		// Reopen the same file under the bumped definition: the records stay v1 until reservation.
		const reopened = await openSqlite(dir, {
			registry: registryWith(DrillV2),
			now: clock.now,
			models: fauxModel([]).models,
		});
		for (const id of created as TaskId[]) {
			const before = await reopened.harness.getTask(id, BACKGROUND_CONTEXT);
			assert.equal(before?.version, 1, "a parked record is not migrated by opening the session");
			assert.equal(
				(before?.state as { checkpoint?: { phase?: string } } | undefined)?.checkpoint?.phase,
				"parked",
				"its checkpoint is still the v1 shape",
			);
		}

		// Driving continues: each signal reserves the task, which migrates it, then runs v2's phase.
		assert.equal(
			await reopened.harness.signal(created[0] as TaskId, StartRequest, keys.a, { by: "drill", at: 0 }, BACKGROUND_CONTEXT),
			"delivered",
		);
		assert.equal(
			await reopened.harness.signal(created[1] as TaskId, StartRequest, keys.b, { by: "drill", at: 0 }, BACKGROUND_CONTEXT),
			"delivered",
		);
		const [a, b] = await Promise.all([
			reopened.harness.waitForTask(created[0] as TaskId, BACKGROUND_CONTEXT),
			reopened.harness.waitForTask(created[1] as TaskId, BACKGROUND_CONTEXT),
		]);

		// Both records end at the bumped version, carrying the migrated checkpoint's facts.
		for (const [record, expected] of [
			[a, "a:v1-parked->v2:from1:budget3"],
			[b, "b:v1-parked->v2:from1:budget3"],
		] as const) {
			assert.equal(record.version, 2, "the record reports the definition version it was migrated to");
			assert.equal(record.state.outcome.status, "completed");
			assert.equal(
				record.state.outcome.status === "completed" ? record.state.outcome.result : undefined,
				expected,
				"the v2 phase ran the converted checkpoint, not a bare cast",
			);
		}
		await reopened.close();
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
