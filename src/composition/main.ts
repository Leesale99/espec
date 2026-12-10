/**
 * `openEspec` — the host entry point: lock, storage, registry, Harness, root, reconciliation, controller, in that
 * order. The order is load-bearing: a parked job's definitions and contexts must exist before scheduling resumes.
 */
import { Harness, type AgentChange, type HarnessOptions, type Report } from "@earendil-works/pi-durable";
import type { ReconciliationEventData } from "../state/index.ts";
import type { JobBackend } from "../state/index.ts";
import { createController, type Controller } from "./controller.ts";
import { sandboxEnv } from "./environment.ts";
import { reconcile, type ReconcileContext } from "./reconcile.ts";
import { createEspecRegistry } from "./registry.ts";
import { openSession } from "./session.ts";
import { createLiveSettings, type LiveSettings } from "./settings.ts";

/** The chord context a machine is opened and driven under: the engine's cancellation scope and telemetry span. */
export type EspecContext = ReconcileContext;

/** What a host supplies to open a machine. */
export type OpenEspecOptions = {
	/** The session directory; `<dir>/session.sqlite` is the one storage file and `<dir>` is the one locked path. */
	dir: string;
	/** The model catalog the engine calls, or a function returning the current one (pi-durable reads it at each use). */
	models: HarnessOptions["models"];
	/** The context the session opens and every verb commits under; the host owns its cancellation and telemetry. */
	context: EspecContext;
	/**
	 * The root conversation's agent selections — most importantly `model` — that every task-owned phase conversation
	 * inherits when it is created; with no model, phase runs fail `no_model`.
	 */
	agent?: AgentChange;
	/** The host-injected job backend: only the host knows the repository, worktrees root, and base. */
	backend: JobBackend;
	/** The live settings holder; absent, the machine creates an empty one and exposes it as `machine.settings`. */
	settings?: LiveSettings;
	/** The engine clock; default `Date.now`. The controller stamps its payloads on the same function. */
	now?: () => number;
	/** Who the verbs speak for in signal payloads; default `"host"`. */
	actor?: string;
	/** Host-owned telemetry, passed through to `Harness.open`; default none. */
	telemetry?: HarnessOptions["telemetry"];
	/** Receives the engine's content-free failure reports; default none. */
	onEngineReport?: (report: Report) => void;
	/** Called once for each divergence the reconciliation passes record (at open and after each abort). */
	onReport?: (event: ReconciliationEventData) => void;
};

/** The open machine a host drives: the verbs, the live settings, the host handle, and the one shutdown. */
export type Machine = Controller & {
	/** The live settings holder whose getter the engine reads; `update()` tunes a running session. */
	readonly settings: LiveSettings;
	/** The open Harness: for host-side reads, watches, and projections (Phase 8). Clients use the verbs. */
	readonly harness: Harness;
	/** Close the Harness (which closes storage) and release the session lock, in that order. Idempotent. */
	close(): Promise<void>;
};

/**
 * Open the machine. Nothing here resumes scheduling — the first verb that needs the engine enables it — and a failure
 * after the lock releases it again, so a half-open session never blocks the next process.
 */
export async function openEspec(options: OpenEspecOptions): Promise<Machine> {
	const now = options.now ?? Date.now;
	const session = await openSession(options.dir);
	let harness: Harness | undefined;
	try {
		const registry = createEspecRegistry(options.backend);
		const settings = options.settings ?? createLiveSettings();
		harness = await Harness.open(
			session.storage,
			{
				models: options.models,
				registry: registry.registry,
				settings: () => settings.current,
				env: sandboxEnv(options.backend),
				now,
				...(options.telemetry === undefined ? {} : { telemetry: options.telemetry }),
				...(options.onEngineReport === undefined ? {} : { onReport: options.onEngineReport }),
			},
			options.context,
		);
		const open = harness;
		// The root conversation exists before any scan reads its entries; creating it runs no workflow code. Its agent is
		// the session's default: a phase conversation copies its owner task's agent when it is created.
		const root = await open.root(options.context, options.agent === undefined ? {} : { agent: options.agent });
		await registry.reinstall(open, options.context);
		const pass = () =>
			reconcile(open, options.backend, {
				context: options.context,
				now,
				...(options.onReport === undefined ? {} : { onReport: options.onReport }),
			});
		// The open pass: a crash before this process could observe a landed effect is the window it is the backstop for.
		await pass();
		const controller = createController({
			harness: open,
			root,
			backend: options.backend,
			registry,
			context: options.context,
			now,
			...(options.actor === undefined ? {} : { actor: options.actor }),
			...(options.onReport === undefined ? {} : { onReport: options.onReport }),
		});
		let closed = false;
		return {
			...controller,
			settings,
			harness: open,
			async close(): Promise<void> {
				if (closed) return;
				closed = true;
				try {
					await open.close(options.context);
				} finally {
					await session.close();
				}
			},
		};
	} catch (error) {
		// Reverse open order even on a failed open: the storage the Harness never took over is closed here, then the lock.
		if (harness !== undefined) await harness.close(options.context).catch(() => undefined);
		else await session.storage.close(options.context).catch(() => undefined);
		await session.close().catch(() => undefined);
		throw error;
	}
}
