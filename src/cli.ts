/**
 * CLI entry point and exit codes (MVP.md §5, §9, §11). Phase 1: no arguments
 * boots the app, `espec status [--json]` takes a read-only snapshot beside the
 * writer, and anything else stays an unknown command. `espec export <job>`
 * renders the proof bundle read-only beside the writer. `reportError` prints
 * typed and untyped failures alike as `espec: ...` with a non-zero exit.
 */
import { pathToFileURL } from "node:url";

import { formatJobRow } from "./app/views/dashboard.ts";
import { EspecError } from "./domain/errors.ts";

/** Minimal writer so tests can capture output without touching the process streams. */
export interface Output {
  write(text: string): unknown;
}

export interface CliOptions {
  /** Project root containing `espec.json` and `.espec/`; defaults to the process cwd. */
  readonly projectDir?: string;
  readonly stdout?: Output;
  readonly stderr?: Output;
}

export interface StatusOptions extends CliOptions {
  readonly json?: boolean;
}

export interface ExportCommandOptions extends CliOptions {
  readonly jobId: string;
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  return runCli(argv);
}

export async function runCli(argv: readonly string[], options: CliOptions = {}): Promise<number> {
  const [command, ...rest] = argv;

  if (command === undefined) {
    // Load the store (and SQLite) only when the app actually opens it.
    const { runApp } = await import("./app/app.ts");
    await runApp({ projectDir: options.projectDir });
    return 0;
  }

  if (command === "status") {
    if (rest.length === 0) {
      await statusCommand({ ...options });
      return 0;
    }
    if (rest.length === 1 && rest[0] === "--json") {
      await statusCommand({ ...options, json: true });
      return 0;
    }
    return unknownCommand(argv.join(" "), options.stderr);
  }

  if (command === "export") {
    const jobId = rest[0];
    if (rest.length === 1 && jobId !== undefined) {
      await exportCommand({ ...options, jobId });
      return 0;
    }
    return usageError("espec export <job>", options.stderr);
  }

  return unknownCommand(command, options.stderr);
}

/** Open the store read-only, take one snapshot at open, print it, and close. */
export async function statusCommand(options: StatusOptions = {}): Promise<void> {
  const { openStoreReadOnly } = await import("./runtime/store.ts");
  const store = await openStoreReadOnly({ projectDir: options.projectDir });
  const stdout = options.stdout ?? process.stdout;

  try {
    const jobs = await store.listJobs();
    if (options.json === true) {
      stdout.write(`${JSON.stringify(jobs, null, 2)}\n`);
    } else {
      for (const job of jobs) stdout.write(`${formatJobRow(job)}\n`);
    }
  } finally {
    await store.close();
  }
}

/** Open the store read-only, write one proof bundle, print its dir, and close. */
export async function exportCommand(options: ExportCommandOptions): Promise<void> {
  const { openStoreReadOnly } = await import("./runtime/store.ts");
  const { exportProofBundle } = await import("./export.ts");
  const store = await openStoreReadOnly({ projectDir: options.projectDir });
  const stdout = options.stdout ?? process.stdout;

  try {
    const bundle = await exportProofBundle(store, options.jobId);
    stdout.write(`exported ${bundle.dir}\n`);
  } finally {
    await store.close();
  }
}

function unknownCommand(name: string, stderr: Output = process.stderr): number {
  stderr.write(`espec: unknown command "${name}"\n`);
  return 1;
}

function usageError(usage: string, stderr: Output = process.stderr): number {
  stderr.write(`espec: usage: ${usage}\n`);
  return 1;
}

export function reportError(error: unknown, stderr: Output = process.stderr): number {
  if (error instanceof EspecError) {
    stderr.write(`espec: ${error.code}: ${error.message}\n`);
  } else if (error instanceof Error) {
    stderr.write(`espec: ${error.message}\n`);
  } else {
    stderr.write(`espec: ${String(error)}\n`);
  }
  return 1;
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && import.meta.url === pathToFileURL(entry).href;
}

if (isDirectRun()) {
  try {
    process.exitCode = await main();
  } catch (error) {
    process.exitCode = reportError(error);
  }
}
