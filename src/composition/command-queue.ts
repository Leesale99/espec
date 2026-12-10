/**
 * The command queue: one verb at a time, in scheduling order, with the abort pair allowed to jump the pending ones.
 * Serializing commands is what keeps each verb's read-then-commit one decision (R-7.8).
 */

/** One queued command: its caller's resolvers and the work itself. */
type Job = {
	readonly run: () => Promise<unknown>;
	readonly resolve: (value: unknown) => void;
	readonly reject: (error: unknown) => void;
};

/**
 * The command queue: one command runs at a time, in scheduling order.
 *
 * A `jump` is only a different insertion point — at the head — so it still waits for whatever is executing and runs
 * before the commands a client already queued.
 */
export function commandQueue(): {
	/** Append a command: it runs after every command already queued. */
	enqueue<T>(run: () => Promise<T>): Promise<T>;
	/** Put a command at the head: it waits for the in-flight command, then runs before everything still queued. */
	jump<T>(run: () => Promise<T>): Promise<T>;
} {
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
