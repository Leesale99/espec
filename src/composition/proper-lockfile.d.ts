/**
 * Minimal ambient typing for `proper-lockfile` 4.x, which ships no declarations.
 *
 * Why: the session lock is the one host dependency that has no types on npm here, and the composition
 * root is the only place that may take it. Only the surface `session.ts` uses is declared, so a future
 * upgrade that changes those calls fails typecheck instead of silently drifting.
 *
 * Depends on: nothing. Consumer: `src/composition/session.ts`.
 */
declare module "proper-lockfile" {
  export type RetryOptions = {
    readonly retries?: number;
    readonly factor?: number;
    readonly minTimeout?: number;
    readonly maxTimeout?: number;
    readonly randomize?: boolean;
  };

  export type LockOptions = {
    /** Milliseconds after which a lock whose owner stopped updating it is considered stale. */
    readonly stale?: number;
    /** Retries after a held lock; 0 fails at once instead of waiting. */
    readonly retries?: number | RetryOptions;
    /** Resolve symbolic links before locking; the default keeps two paths to one directory on one lock. */
    readonly realpath?: boolean;
    /** Called if the lock can no longer be kept; the default throws. */
    readonly onCompromised?: (error: Error) => void;
  };

  export type Release = () => Promise<void>;

  export function lock(file: string, options?: LockOptions): Promise<Release>;
  export function check(file: string, options?: { readonly realpath?: boolean }): Promise<boolean>;
}
