/**
 * Run the configured checks (MVP.md §4): argv arrays only, no shell, env
 * inherited in full, `cwd` = the stage dir, one log file per check with combined
 * stdout+stderr, exit codes recorded, nothing parsed.
 *
 * All checks run in order and every exit code is recorded — stopping at the first
 * failure is `checks.prove` policy (operations/prove.ts), not this module. The
 * optional `stopOnFailure` exists for that caller; the default is run-all.
 *
 * No workflow, operations, app or git imports (MVP.md §11).
 */
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import { constants as osConstants } from "node:os";
import { join } from "node:path";

export interface CheckResult {
  /** The argv that was spawned, copied so the caller's arrays stay untouched. */
  argv: string[];
  /** Process exit code; see `SPAWN_FAILURE_EXIT` for spawn/signal failures. */
  exitCode: number;
  /** `check-<i>.log` under the caller's log dir. */
  logPath: string;
}

export interface RunChecksOptions {
  /** Stop after the first non-zero exit (`checks.prove` semantics); default run-all. */
  readonly stopOnFailure?: boolean;
}

/**
 * Exit code recorded when no ordinary exit code exists. `127` is the shell's
 * "command not found" convention, so a spawn error (ENOENT, EACCES, empty argv)
 * lands on the same non-zero value an operator already expects; a process killed
 * by a signal is recorded as `128 + signal number` when the number is known.
 */
const SPAWN_FAILURE_EXIT = 127;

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
    const exitCode = await runOne(dir, argv, logPath);
    results.push({ argv: [...argv], exitCode, logPath });
    if (opts.stopOnFailure === true && exitCode !== 0) break;
  }
  return results;
}

interface Outcome {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly error: Error | undefined;
}

async function runOne(dir: string, argv: readonly string[], logPath: string): Promise<number> {
  const log = createWriteStream(logPath, { flags: "w" });

  const executable = argv[0];
  if (executable === undefined) {
    log.write("[espec] empty argv: nothing to spawn\n");
    await closeLog(log);
    return SPAWN_FAILURE_EXIT;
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

  const outcome = await new Promise<Outcome>((resolve) => {
    child.once("error", (error: Error) => {
      resolve({ code: null, signal: null, error });
    });
    child.once("close", (code: number | null, signal: NodeJS.Signals | null) => {
      resolve({ code, signal, error: undefined });
    });
  });

  if (outcome.error !== undefined) {
    log.write(`[espec] spawn failed: ${outcome.error.message}\n`);
  } else if (outcome.signal !== null) {
    log.write(`[espec] terminated by signal ${outcome.signal}\n`);
  }
  await closeLog(log);

  return exitCodeFor(outcome);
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

function closeLog(log: ReturnType<typeof createWriteStream>): Promise<void> {
  return new Promise((resolve) => {
    log.end(resolve);
  });
}
