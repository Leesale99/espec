/**
 * The composition-root fixture: open the real machine over a temporary session and read what it committed.
 *
 * What: `openMachine()` builds a temporary directory, a clock, a job backend, and a scripted faux model, calls
 * `openEspec`, and returns the machine plus a `dispose()` that closes it and removes the directory. The readers below
 * (`rootEntries`, `gateDecisions`, `planDocOf`, `jobDocOf`, `tasksOfKind`, `prompts`) are the committed-state assertions
 * every Phase-7 suite shares.
 * Why: the composition suites must drive the same host entry point a real host does — lock, SQLite, registry, Harness,
 * root, controller — and none of that belongs copy-pasted into three files. The fixture deliberately enables no
 * scheduling: opening the machine does not resume, and the cases that need a running job drive a verb or (where a case
 * bypasses deliberately) `harness.resume()` themselves.
 * Depends on: `src/composition` (openEspec, the live settings holder), the state barrel, and the clock/faux/backend
 * helpers. Consumers: `tests/composition.test.ts`, `tests/spec-gate-freeze.test.ts`, and the `run_tests` extension.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import type { Entry, Harness } from "@earendil-works/pi-durable";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openEspec, type LiveSettings, type Machine } from "../../src/composition/index.ts";
import {
	GateDecision,
	JobDoc,
	PlanDoc,
	type JobBackend,
	type JobDocValue,
	type PlanDocValue,
} from "../../src/state/index.ts";
import { testBackend, type TestBackend } from "./backend.ts";
import { createClock, type Clock } from "./clock.ts";
import { FAUX_MODEL, fauxModel, type FauxModel } from "./faux.ts";

/** The plan id every composition case admits unless it passes its own. */
export const MACHINE_PLAN_ID = "cache-2026";

/** One open machine and what a case needs to assert against it. */
export type OpenMachine = {
	machine: Machine;
	clock: Clock;
	backend: JobBackend;
	faux: FauxModel;
	dir: string;
	dispose(): Promise<void>;
};

/** What a case may bring to the fixture; everything omitted is built fresh. */
export type OpenMachineOptions = {
	dir?: string;
	backend?: JobBackend;
	settings?: LiveSettings;
	steps?: FauxResponseStep[];
};

/** Open the real machine over a fresh (or given) session directory. */
export async function openMachine(options: OpenMachineOptions = {}): Promise<OpenMachine> {
	const dir = options.dir ?? mkdtempSync(join(tmpdir(), "espec-machine-"));
	const clock = createClock(Date.UTC(2026, 11, 9, 9));
	const owned = options.backend === undefined ? testBackend() : undefined;
	const backend = options.backend ?? (owned as TestBackend);
	const faux = fauxModel(options.steps ?? []);
	const machine = await openEspec({
		dir,
		models: faux.models,
		context: BACKGROUND_CONTEXT,
		agent: { model: FAUX_MODEL },
		backend,
		...(options.settings === undefined ? {} : { settings: options.settings }),
		now: clock.now,
	});
	return {
		machine,
		clock,
		backend,
		faux,
		dir,
		async dispose() {
			await machine.close().catch(() => undefined);
			rmSync(dir, { recursive: true, force: true });
			owned?.dispose();
		},
	};
}

/** The root conversation's committed entries, oldest first. */
export async function rootEntries(harness: Harness): Promise<readonly Entry[]> {
	const root = await harness.root(BACKGROUND_CONTEXT);
	const page = await root.entries({ order: "ascending" }, 500, undefined, BACKGROUND_CONTEXT);
	return page.items;
}

/** The root's committed `GateDecision` payloads, in commit order. */
export async function gateDecisions(harness: Harness) {
	return (await rootEntries(harness)).filter((entry) => GateDecision.is(entry)).map((entry) => entry.data);
}

/** One plan document as committed. */
export function planDocOf(
	harness: Harness,
	planId: string = MACHINE_PLAN_ID,
): Promise<Readonly<PlanDocValue> | undefined> {
	return harness.snapshot(PlanDoc, planId, BACKGROUND_CONTEXT);
}

/** One job document as committed. */
export function jobDocOf(
	harness: Harness,
	planId: string = MACHINE_PLAN_ID,
): Promise<Readonly<JobDocValue> | undefined> {
	return harness.snapshot(JobDoc, planId, BACKGROUND_CONTEXT);
}

/** Every task of one kind, read in a commit because the Harness exposes no scan. */
export async function tasksOfKind(harness: Harness, kind: string) {
	const root = await harness.root(BACKGROUND_CONTEXT);
	return root.commit((tx) => tx.scanTasks({ kind }, 50), BACKGROUND_CONTEXT);
}

/** Every prompt a conversation received, oldest first. */
export async function prompts(harness: Harness, conversationId: number): Promise<string[]> {
	const conversation = await harness.conversation(conversationId as never, BACKGROUND_CONTEXT);
	if (conversation === undefined) return [];
	const page = await conversation.entries({ order: "ascending" }, 200, undefined, BACKGROUND_CONTEXT);
	const texts: string[] = [];
	for (const entry of page.items) {
		const message = entry.model?.[0];
		if (message?.role !== "user") continue;
		texts.push(
			typeof message.content === "string"
				? message.content
				: message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""),
		);
	}
	return texts;
}

/** A bounded wait for a durable fact a case must observe before releasing a blocked effect (a 5s diagnostic ceiling). */
export async function until(what: string, probe: () => Promise<boolean>): Promise<void> {
	const deadline = Date.now() + 5_000;
	for (;;) {
		if (await probe()) return;
		if (Date.now() >= deadline) throw new Error(`timed out waiting for ${what}`);
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}
