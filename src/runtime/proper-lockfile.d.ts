/**
 * Minimal local declaration for `proper-lockfile` (no bundled types and
 * `@types/proper-lockfile` is not a dependency). Only the promise API used by
 * `lock.ts` is declared.
 */
declare module "proper-lockfile" {
  export interface LockOptions {
    /** Milliseconds after which an unrefreshed lock is considered stale. */
    stale?: number;
    /** Milliseconds between mtime refreshes; defaults to `stale / 2`. */
    update?: number;
    /** retry options, or a retry count; defaults to 0. */
    retries?: number | object;
    /** Resolve symlinks with realpath; defaults to true, which requires `file` to exist. */
    realpath?: boolean;
    /** Custom lockfile (lock directory) path instead of `${file}.lock`. */
    lockfilePath?: string;
    /** Called when the lock is compromised; defaults to throwing. */
    onCompromised?: (error: Error) => void;
  }

  export interface UnlockOptions {
    realpath?: boolean;
    lockfilePath?: string;
  }

  /** Acquire the lock and resolve with its release function. */
  export function lock(file: string, options?: LockOptions): Promise<() => Promise<void>>;
  export function unlock(file: string, options?: UnlockOptions): Promise<void>;

  const lockfile: {
    lock: typeof lock;
    unlock: typeof unlock;
  };

  export default lockfile;
}
