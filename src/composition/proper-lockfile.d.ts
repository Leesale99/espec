/**
 * Ambient types for `proper-lockfile` 4.1.2, which ships none.
 *
 * What: the two members this zone uses — `lock` resolving to a release function, and its options.
 * Why: the dependency is pinned and untyped, and a session lock must be readable as code rather than as a dynamic
 * import; a local declaration keeps the one call site typed without a `createRequire` (guard-forbidden) or a cast.
 * Depends on: nothing. Consumers: `src/composition/session.ts` only.
 */
declare module "proper-lockfile" {
	export type LockOptions = {
		/** Do not resolve the target through symlinks; the session directory is the lock's identity. */
		readonly realpath?: boolean;
		/** Milliseconds after which a lock is considered stale. */
		readonly stale?: number;
		/** Milliseconds between acquisition attempts; `0` fails at once with `ELOCKED`. */
		readonly retries?: number;
	};

	/** A held lock: call the release function once to free it. */
	export type Release = () => Promise<void>;

	export function lock(file: string, options?: LockOptions): Promise<Release>;
}
