/**
 * The first-park wait: `commitPlan` returns only once the admitted job is sleeping at its first gate.
 *
 * What: `awaitFirstPark(harness, jobTaskId, phase, context)` observes the task graph and resolves when the job's node
 * is `sleeping` at `phase`, failing after a bounded diagnostic wait. `commitPlan` uses it after admission so the next
 * human verb observes the park the acceptance describes (`JobDoc.phase = "plan-gate"`) instead of racing it.
 * Why: admission commits the task and the job sleeps only when the scheduler first runs its handler; without this wait
 * a fast caller's `start` can read the crash-recovery edge (`WrongGateError` actual `pending`) on the normal path. The
 * wait is observation, not polling: the graph observer delivers each committed revision, and the timeout exists only
 * to turn a job that never parks into a named failure rather than a hung verb.
 * Depends on: pi-durable's `Harness.observeTaskGraph` and the job `TaskId`. Consumers: `composition/controller.ts`.
 */
import type { Harness, TaskGraph, TaskId } from "@earendil-works/pi-durable";
import type { ReconcileContext } from "./reconcile.ts";

/** How long admission waits for its own first park before failing with the graph it last saw. */
const FIRST_PARK_TIMEOUT_MS = 5_000;

/** Whether a graph already shows the job sleeping at `phase`. */
function parked(graph: TaskGraph, taskId: TaskId, phase: string): boolean {
	const node = graph.tasks[String(taskId)];
	return node?.state.status === "sleeping" && node.state.phase === phase;
}

/**
 * Resolve when `taskId` is sleeping at `phase`.
 *
 * The observation attaches first and checks its baseline value, so a park that landed between the admission commit and
 * the attach is not missed. On timeout the error names the awaited state and the last graph the observer saw.
 */
export async function awaitFirstPark(
	harness: Harness,
	taskId: TaskId,
	phase: string,
	context: ReconcileContext,
): Promise<void> {
	let resolveReached: () => void = () => {};
	let rejectReached: (error: unknown) => void = () => {};
	const reached = new Promise<void>((resolve, reject) => {
		resolveReached = resolve;
		rejectReached = reject;
	});
	let latest: TaskGraph | undefined;
	const observation = await harness.observeTaskGraph(
		{
			advance(call) {
				if (call.kind !== "value") return;
				latest = call.value;
				if (parked(call.value, taskId, phase)) resolveReached();
			},
			end(end) {
				rejectReached(
					new Error(
						`task ${String(taskId)}: the task graph observation ended (${end.kind}) before it slept at "${phase}"`,
					),
				);
			},
		},
		context,
	);
	latest = observation.value;
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		if (parked(observation.value, taskId, phase)) return;
		await Promise.race([
			reached,
			new Promise<never>((_resolve, reject) => {
				timer = setTimeout(() => {
					const node = latest?.tasks[String(taskId)];
					reject(
						new Error(
							`task ${String(taskId)} did not sleep at "${phase}" within ${FIRST_PARK_TIMEOUT_MS}ms; last state: ${JSON.stringify(node?.state ?? null)}`,
						),
					);
				}, FIRST_PARK_TIMEOUT_MS);
			}),
		]);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
		observation.detach();
	}
}
