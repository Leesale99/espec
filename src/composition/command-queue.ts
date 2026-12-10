/**
 * The command queue: one verb at a time, in scheduling order, with aborts allowed to jump the pending ones.
 *
 * What: `commandQueue()` returns `enqueue` (append) and `jump` (put at the head). One command runs while everything
 * else waits; a jump only changes the insertion point, so it still waits for whatever is executing and then runs
 * before the commands a client already queued.
 * Why: every gate verb validates *outside* its commit, so two verbs interleaving validation with another's commit
 * could both deliver against a park neither saw; serializing commands is what keeps each verb's read-then-commit one
 * decision. The abort pair alone may overtake pending verbs — ending a job is time-sensitive — while remaining
 * ordered behind the in-flight command whose effect must settle first (R-7.8).
 * Depends on: nothing but promises. Consumers: `composition/controller.ts` and the composition suite.
 */

/** One queued command: its caller's resolvers and the work itself. */
type Job = {
	readonly run: () => Promise<unknown>;
	readonly resolve: (value: unknown) => void;
	readonly reject: (error: unknown) => void;
};

/** One entry of the command queue: the head runs while everything else waits. */
export type CommandQueue = {
	/** Append a command: it runs after every command already queued. */
	enqueue<T>(run: () => Promise<T>): Promise<T>;
	/** Put a command at the head: it waits for the in-flight command, then runs before everything still queued. */
	jump<T>(run: () => Promise<T>): Promise<T>;
};

/**
 * The command queue: one command runs at a time, in scheduling order.
 *
 * A `jump` is only a different insertion point — at the head — so it still waits for whatever is executing (the queue
 * pumps only when idle) and runs before the commands a client already queued. That is exactly the abort pair's rule:
 * aborts jump the queue, wait for the in-flight command, then wait for the job tree's terminal receipt.
 */
export function commandQueue(): CommandQueue {
	const queue: Job[] = [];
	let active = false;

	const pump = (): void => {
		if (active) return;
		const next = queue.shift();
		if (next === undefined) return;
		active = true;
		Promise.resolve()
			.then(next.run)
			.then(next.resolve, next.reject)
			.finally(() => {
				active = false;
				pump();
			});
	};

	const schedule = <T>(run: () => Promise<T>, atHead: boolean): Promise<T> =>
		new Promise<T>((resolve, reject) => {
			const job: Job = { run, resolve: resolve as (value: unknown) => void, reject };
			if (atHead) queue.unshift(job);
			else queue.push(job);
			pump();
		});

	return {
		enqueue: (run) => schedule(run, false),
		jump: (run) => schedule(run, true),
	};
}
