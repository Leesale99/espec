/**
 * The two durable waits a suite needs: a task parked sleeping at a phase, and a task terminal.
 *
 * Why: a test must observe the engine, never sleep on it — but observation alone can hang a suite on a
 * regression, or report "not yet" where it should report why. So both waits attach their observation first,
 * poll on short `setTimeout` sleeps inside this helper only (**production code never polls**: the engine
 * watches and waits durably), and fail after a bounded ~5s with a diagnostic dump of `harness.inspect` and the
 * last graph/record seen, instead of hanging CI. Neither wait delivers a signal: attach `parkedIn` before
 * calling the verb or signal that should park the task, then await it.
 *
 * Node states come from `dist/harness/task-graph.d.ts`: the live graph carries `pending`, `running`, `waiting`
 * (`on`, `policy`), `sleeping` (`phase`, `until?`, `signals?`), and `completing`; a terminal task leaves the
 * live graph, so `settled` reads the committed record (`state.status === "terminal"`, outcome `completed` |
 * `failed` | `aborted` | `orphaned`).
 *
 * Depends on pi-durable's root types and the Harness's own observations. Used by: the phase suites from
 * Phase 2 on, and any test that asserts a park or a settlement.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type {
	Harness,
	SettledTask,
	TaskGraph,
	TaskGraphNode,
	TaskGraphState,
	TaskId,
	WatchEnd,
} from "@earendil-works/pi-durable";

/** How long a wait may stay unsatisfied before it fails with a dump; a suite's states are transient. */
const WAIT_TIMEOUT_MS = 5_000;

/** How long a poll sleeps between graph/record reads; short enough to be invisible, long enough to yield. */
const POLL_MS = 5;

/** A live task node whose checkpoint is a durable sleep (the `phase` it parks at, plus `until`/`signals`). */
export type SleepingNode = TaskGraphNode & {
	readonly state: Extract<TaskGraphState, { readonly status: "sleeping" }>;
};

/**
 * Resolve once task `taskId` is sleeping at `phase` (and, when `key` is given, also on that signal key): the state a
 * gate park is observed in.
 *
 * `phase` is the sleeping checkpoint's phase — the phase the task resumes at, which a gate park stores as the
 * phase it is parked in. `key` narrows the wait to one address, which a test needs when a task can return to the same
 * phase on a new entry (a re-opened gate) and the old sleep must not satisfy the wait. The graph observation is attached
 * before this returns, so calling it and then triggering the transition (a signal, a verb) cannot miss a durable sleep —
 * a parked task stays parked until something wakes it. On timeout the error names the awaited state and carries
 * `harness.inspect` plus the last graph seen; an observation that ends or fails early (the session closed) fails at once
 * instead of waiting out the bound.
 */
export async function parkedIn(
	harness: Harness,
	taskId: TaskId,
	phase: string,
	key?: string,
): Promise<SleepingNode> {
	let latest: TaskGraph | undefined;
	let ended: WatchEnd | undefined;
	const observation = await harness.observeTaskGraph(
		{
			advance(call) {
				if (call.kind === "value") latest = call.value;
			},
			end(end) {
				ended = end;
			},
		},
		BACKGROUND_CONTEXT,
	);
	try {
		// An advance could have landed before the assignment; a value it delivered is newer than the baseline.
		if (latest === undefined) latest = observation.value;
		return await waitFor(
			`task ${String(taskId)} to sleep at phase "${phase}"`,
			() => {
				if (ended !== undefined) {
					throw new Error(
						`the task graph observation ended (${ended.kind === "failed" ? "failed: session closed" : ended.kind}) before task ${String(taskId)} slept at phase "${phase}"`,
					);
				}
				const node = latest?.tasks[String(taskId)];
				if (node === undefined || node.state.status !== "sleeping" || node.state.phase !== phase) return undefined;
				if (key !== undefined && node.state.signals?.some((listed) => listed.key === key) !== true) return undefined;
				return node as SleepingNode;
			},
			() => inspectDump(harness, [`last task graph: ${print(latest ?? { tasks: {} })}`]),
		);
	} finally {
		observation.detach();
	}
}

/**
 * Resolve with the terminal record of task `taskId`, once its durable state is `terminal`.
 *
 * Terminal tasks leave the live graph, so the wait reads the committed record instead: `completing` still has
 * owned work draining and is not a settlement. The returned record carries the outcome (`completed` with the
 * task's result, or `failed`/`aborted`/`orphaned`), which is what a suite asserts on. Same bounded-timeout
 * discipline as `parkedIn`: the dump names the last record seen and `harness.inspect`.
 */
export async function settled(harness: Harness, taskId: TaskId): Promise<SettledTask<unknown>> {
	let last: unknown;
	return await waitFor(
		`task ${String(taskId)} to settle (its record reaching state "terminal")`,
		async () => {
			const record = await harness.getTask(taskId, BACKGROUND_CONTEXT);
			last = record;
			if (record === undefined || record.state.status !== "terminal") return undefined;
			return record as SettledTask<unknown>;
		},
		() => inspectDump(harness, [`last task record: ${print(last)}`]),
	);
}

/** Poll `probe` until it yields a value; time out after `WAIT_TIMEOUT_MS` with `dump`'s diagnostics. */
async function waitFor<T>(
	what: string,
	probe: () => T | undefined | Promise<T | undefined>,
	dump: () => Promise<string>,
): Promise<T> {
	const deadline = Date.now() + WAIT_TIMEOUT_MS;
	for (;;) {
		const found = await probe();
		if (found !== undefined) return found;
		if (Date.now() >= deadline) {
			throw new Error(`timed out after ${WAIT_TIMEOUT_MS}ms waiting for ${what}\n${await dump()}`);
		}
		await new Promise((resolve) => setTimeout(resolve, POLL_MS));
	}
}

/** The engine's own answer for "what is live": a session that has closed cannot be inspected, so say that. */
async function inspectDump(harness: Harness, context: readonly string[]): Promise<string> {
	const lines = [...context];
	try {
		const inspection = await harness.inspect(BACKGROUND_CONTEXT);
		lines.push(
			`harness.inspect: ${print({
				scheduling: inspection.scheduling,
				tasks: inspection.tasks.map((task) => ({ id: task.record.id, kind: task.record.kind, state: task.state })),
				submissions: inspection.submissions.map((submission) => ({
					id: submission.id,
					type: submission.type,
					status: submission.status,
				})),
			})}`,
		);
	} catch (error) {
		lines.push(`harness.inspect unavailable: ${error instanceof Error ? error.message : String(error)}`);
	}
	return lines.join("\n");
}

/** JSON for a diagnostic dump; a value that will not serialize degrades to its string form, never to a throw. */
function print(value: unknown): string {
	try {
		return JSON.stringify(value, (_key, inner) => (typeof inner === "bigint" ? String(inner) : inner)) ?? String(value);
	} catch {
		return String(value);
	}
}
