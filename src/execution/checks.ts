/**
 * Run the configured checks (MVP.md §4): argv arrays only, no shell, env
 * inherited in full, `cwd` = the stage dir, one log file per check with combined
 * stdout+stderr, exit codes recorded, nothing parsed.
 *
 * All checks run in order and every exit code is recorded — stopping at the first
 * failure is `checks.prove` policy (operations/prove.ts), not this module. The
 * optional `stopOnFailure` exists for that caller; the default is run-all.
 *
 * A check is never allowed to run forever: `timeoutMs` kills it (SIGTERM, then
 * SIGKILL after a short grace) and `signal` kills it on abort. Either way the
 * check still resolves — as a FAILED result carrying a one-line `reason` — and
 * the child is never left running. The same holds when its log cannot be written:
 * an unwritable log is a failed check, not an uncaught stream error.
 *
 * No workflow, operations, app or git imports (MVP.md §11).
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, type WriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import { constants as osConstants } from "node:os";
import { join } from "node:path";

/** The default per-check deadline lives with the config defaults; re-exported for callers. */
export { CHECK_TIMEOUT_MS } from "../config.ts";

export interface CheckResult {
  /** The argv that was spawned, copied so the caller's arrays stay untouched. */
  argv: string[];
  /** Process exit code; see `SPAWN_FAILURE_EXIT` for spawn/signal failures. */
  exitCode: number;
  /** `check-<i>.log` under the caller's log dir. */
  logPath: string;
  /**
   * One line, only set when the host — not the check — decided the outcome: a
   * timeout, an abort, an unwritable log, or a spawn failure. A non-zero
   * `exitCode` accompanies every reason.
   */
  reason?: string;
}

export interface RunChecksOptions {
  /** Stop after the first non-zero exit (`checks.prove` semantics); default run-all. */
  readonly stopOnFailure?: boolean;
  /** Deadline per check in milliseconds; `undefined` keeps the historical no-deadline behaviour. */
  readonly timeoutMs?: number;
  /** Aborting kills the running check and starts no further ones. */
  readonly signal?: AbortSignal;
}

/**
 * Exit code recorded when no ordinary exit code exists. `127` is the shell's
 * "command not found" convention, so a spawn error (ENOENT, EACCES, empty argv)
 * lands on the same non-zero value an operator already expects; a process killed
 * by a signal is recorded as `128 + signal number` when the number is known.
 */
const SPAWN_FAILURE_EXIT = 127;

/** A host-stopped check (timeout, abort, log failure) never reports success; 124 is `timeout(1)`'s code. */
const STOPPED_EXIT = 124;

/** Grace between the polite SIGTERM and the enforced SIGKILL. */
const KILL_GRACE_MS = 5_000;

/**
 * Spawn each argv in `dir`, writing combined output to `check-<i>.log` under
 * `logDir` (index starting at 1, argv order). Never throws for a failing check.
 */
export async function runChecks(
  dir: string,
  argvs: readonly (readonly string[])[],
  logDir: string,
  opts: RunChecksOptions = {},
): Promise<CheckResult[]> {
  await mkdir(logDir, { recursive: true });

  const results: CheckResult[] = [];
  for (const [index, argv] of argvs.entries()) {
    const logPath = join(logDir, `check-${index + 1}.log`);
    const { exitCode, reason } = await runOne(dir, argv, logPath, opts);
    results.push(
      reason === undefined
        ? { argv: [...argv], exitCode, logPath }
        : { argv: [...argv], exitCode, logPath, reason },
    );
    // An abort ends the run; nothing after it would be allowed to spawn.
    if (opts.signal?.aborted === true) break;
    if (opts.stopOnFailure === true && exitCode !== 0) break;
  }
  return results;
}

interface Outcome {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly error: Error | undefined;
}

/** The child's own outcome plus the host's stop reason, if the host stopped it. */
interface SettledOutcome extends Outcome {
  readonly stopReason: string | undefined;
}

async function runOne(
  dir: string,
  argv: readonly string[],
  logPath: string,
  opts: RunChecksOptions,
): Promise<{ exitCode: number; reason?: string }> {
  const log = createWriteStream(logPath, { flags: "w" });

  // The stream's errors are asynchronous (ENOSPC, EACCES, EISDIR). Without this
  // listener they would be uncaught and crash the process; with it, an unwritable
  // log is a failed check and the running child is stopped.
  let logError: Error | undefined;
  let stopForLogError: ((reason: string) => void) | undefined;
  log.on("error", (error: Error) => {
    logError ??= error;
    stopForLogError?.(logWriteReason(logPath, error));
  });

  const executable = argv[0];
  if (executable === undefined) {
    const reason = "failed to spawn: empty argv";
    writeNote(log, `[espec] ${reason}`);
    await closeLog(log);
    return {
      exitCode: SPAWN_FAILURE_EXIT,
      reason: oneLine(logError === undefined ? reason : logWriteReason(logPath, logError)),
    };
  }

  if (opts.signal?.aborted === true) {
    const reason = abortedReason(argv);
    writeNote(log, `[espec] ${reason}`);
    await closeLog(log);
    return { exitCode: STOPPED_EXIT, reason: oneLine(reason) };
  }

  const child = spawn(executable, argv.slice(1), {
    cwd: dir,
    // Env inherited in full (MVP.md §4): no `env` key, no allowlist.
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
  });

  // Combined stdout+stderr in one file, in the order the streams deliver them.
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });

  const outcome = await new Promise<SettledOutcome>((resolve) => {
    let settled = false;
    let stopReason: string | undefined;
    let deadline: NodeJS.Timeout | undefined;
    let killTimer: NodeJS.Timeout | undefined;

    const settle = (result: Outcome) => {
      if (settled) return;
      settled = true;
      stopForLogError = undefined;
      if (deadline !== undefined) clearTimeout(deadline);
      if (killTimer !== undefined) clearTimeout(killTimer);
      opts.signal?.removeEventListener("abort", onAbort);
      child.stdout.unpipe(log);
      child.stderr.unpipe(log);
      resolve({ ...result, stopReason });
    };

    const stop = (reason: string) => {
      if (settled || stopReason !== undefined) return;
      stopReason = reason;
      signalChild(child, "SIGTERM");
      killTimer = setTimeout(() => signalChild(child, "SIGKILL"), KILL_GRACE_MS);
      killTimer.unref();
    };
    stopForLogError = stop;

    const onAbort = () => stop(abortedReason(argv));

    if (opts.timeoutMs !== undefined) {
      deadline = setTimeout(
        () => stop(`checks timed out after ${String(opts.timeoutMs)}ms: ${argv.join(" ")}`),
        opts.timeoutMs,
      );
      deadline.unref();
    }
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    child.once("error", (error: Error) => settle({ code: null, signal: null, error }));
    child.once("close", (code: number | null, signal: NodeJS.Signals | null) =>
      settle({ code, signal, error: undefined }),
    );
  });

  // Written before the log closes, so an operator reads why the check ended.
  if (outcome.error !== undefined) {
    writeNote(log, `[espec] failed to spawn: ${outcome.error.message}`);
  } else if (outcome.stopReason !== undefined) {
    writeNote(log, `[espec] ${outcome.stopReason}`);
  } else if (outcome.signal !== null) {
    writeNote(log, `[espec] terminated by signal ${outcome.signal}`);
  }
  await closeLog(log);

  const reason =
    logError === undefined
      ? (outcome.stopReason ?? spawnReason(outcome, argv))
      : logWriteReason(logPath, logError);
  if (reason === undefined) return { exitCode: exitCodeFor(outcome) };
  // A reason means the host decided the outcome: never report it as passed.
  const exitCode = exitCodeFor(outcome);
  return { exitCode: exitCode === 0 ? STOPPED_EXIT : exitCode, reason: oneLine(reason) };
}

/** `CheckResult.reason` is one line even when the argv inside it is not. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** A check that never started is a failed check with the spawn error in its reason. */
function spawnReason(outcome: Outcome, argv: readonly string[]): string | undefined {
  if (outcome.error === undefined) return undefined;
  return `failed to spawn: ${argv.join(" ")}: ${outcome.error.message}`;
}

function abortedReason(argv: readonly string[]): string {
  return `checks aborted: ${argv.join(" ")}`;
}

function logWriteReason(logPath: string, error: Error): string {
  return `checks log write failed: ${logPath}: ${error.message}`;
}

/** Send `signal` to a child that is still running; a gone child is not an error. */
function signalChild(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    child.kill(signal);
  } catch {
    // Already reaped: nothing left to kill.
  }
}

function writeNote(log: WriteStream, text: string): void {
  if (log.destroyed || !log.writable) return;
  log.write(`${text}\n`);
}

function exitCodeFor(outcome: Outcome): number {
  if (outcome.error !== undefined) return SPAWN_FAILURE_EXIT;
  if (typeof outcome.code === "number") return outcome.code;
  if (outcome.signal !== null) {
    const number = (osConstants.signals as Record<string, number>)[outcome.signal];
    if (typeof number === "number") return 128 + number;
  }
  return SPAWN_FAILURE_EXIT;
}

/** Close the stream exactly once; an errored or destroyed stream resolves at once. */
function closeLog(log: WriteStream): Promise<void> {
  if (log.destroyed) return Promise.resolve();
  return new Promise((resolve) => {
    log.once("close", () => resolve());
    // `end()` on a stream that failed may never reach "finish"; "error" still resolves.
    log.once("error", () => resolve());
    log.end();
  });
}
