#!/usr/bin/env node
/**
 * CLI entry point and exit codes (MVP.md §5, §9, §11). No arguments boots the
 * app, `espec status [--json]` takes a read-only snapshot beside the writer,
 * `espec export <job>` renders the proof bundle read-only beside the writer,
 * and `espec log <job>` prints one job's stored proof and check logs.
 * `reportError` prints typed and untyped failures alike as one `espec: ...` line
 * with a non-zero exit. `--help` and `--version` are handled before any store is
 * opened, and every job id is checked before it reaches the store.
 */
import { readFileSync, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import { formatJobRow } from "./app/views/dashboard.ts";
import { ERROR_CODES, EspecError, formatEspecError } from "./domain/errors.ts";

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

export interface LogCommandOptions extends CliOptions {
  readonly jobId: string;
}

const GLOBAL_USAGE = `usage:
  espec                         open the app
  espec status [--json]         print the live jobs
  espec export <job>            write one job's proof bundle
  espec log <job>               print one job's proof and check logs
  espec --help                  show this help
  espec --version               show the version
`;

const STATUS_USAGE = "espec status [--json]";
const EXPORT_USAGE = "espec export <job>";
const LOG_USAGE = "espec log <job>";

/** Job ids are the identifiers this CLI writes/reads: no paths, flags, or spaces. */
const JOB_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

/**
 * The library entry point never rejects: a failure is printed with `reportError`
 * and returned as the exit code, so callers can treat it exactly like the direct
 * `bin` run.
 */
export async function main(argv: readonly string[] = process.argv.slice(2), options: CliOptions = {}): Promise<number> {
  try {
    return await runCli(argv, options);
  } catch (error) {
    return reportError(error, options.stderr ?? process.stderr);
  }
}

export async function runCli(argv: readonly string[], options: CliOptions = {}): Promise<number> {
  const [command, ...rest] = argv;
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;

  if (command === undefined) {
    // Load the store (and SQLite) only when the app actually opens it.
    const { runApp } = await import("./app/app.ts");
    await runApp({ projectDir: options.projectDir });
    return 0;
  }

  if (isHelp(command)) {
    if (rest.length > 0) return unknownArgument(rest[0] ?? "", stderr);
    stdout.write(GLOBAL_USAGE);
    return 0;
  }

  if (isVersion(command)) {
    if (rest.length > 0) return unknownArgument(rest[0] ?? "", stderr);
    stdout.write(`${packageVersion()}\n`);
    return 0;
  }

  if (command === "status") {
    if (rest.some(isHelp)) {
      stdout.write(`usage: ${STATUS_USAGE}\n`);
      return 0;
    }
    let json = false;
    for (const argument of rest) {
      if (argument === "--json" && !json) {
        json = true;
        continue;
      }
      return unknownArgument(argument, stderr);
    }
    await statusCommand({ ...options, json });
    return 0;
  }

  if (command === "export" || command === "log") {
    const usage = command === "export" ? EXPORT_USAGE : LOG_USAGE;
    if (rest.some(isHelp)) {
      stdout.write(`usage: ${usage}\n`);
      return 0;
    }

    const [jobId, ...extra] = rest;
    if (jobId === undefined) return usageError(usage, stderr);
    if (jobId.startsWith("-")) return unknownArgument(jobId, stderr);
    if (extra.length > 0) return unknownArgument(extra[0] ?? "", stderr);
    if (!JOB_ID.test(jobId)) return invalidJobId(jobId, stderr);

    if (command === "export") {
      await exportCommand({ ...options, jobId });
    } else {
      await logCommand({ ...options, jobId });
    }
    return 0;
  }

  return command.startsWith("-") ? unknownArgument(command, stderr) : unknownCommand(command, stderr);
}

/** Open the store read-only, take one snapshot at open, print it, and close. */
export async function statusCommand(options: StatusOptions = {}): Promise<void> {
  const { openStoreReadOnly } = await import("./runtime/store/index.ts");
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
  const { openStoreReadOnly } = await import("./runtime/store/index.ts");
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

/**
 * Open the store read-only and print one job from the live checkpoint, the
 * terminal task record, and the session `Proof`. A job whose `Job` document has
 * retired is still readable here; only the fields that outlive it are shown.
 */
export async function logCommand(options: LogCommandOptions): Promise<void> {
  const { openStoreReadOnly } = await import("./runtime/store/index.ts");
  const store = await openStoreReadOnly({ projectDir: options.projectDir });
  const stdout = options.stdout ?? process.stdout;

  try {
    const jobId = options.jobId;
    const proof = await store.getProof(jobId);
    const history = (await store.listHistory()).find((row) => row.jobId === jobId);
    const live = (await store.listJobRows()).find((row) => row.job.jobId === jobId);

    if (proof === undefined && history === undefined && live === undefined) {
      throw new EspecError(ERROR_CODES.notFound, `no job "${jobId}"`);
    }

    const status = history?.status ?? live?.job.phase ?? "unknown";
    const planId = history?.planId ?? live?.job.planId;
    const rev = history?.rev ?? live?.job.rev;
    const baselineOid = history?.baselineOid ?? live?.job.baselineOid;

    stdout.write(`job ${jobId}\n`);
    stdout.write(`status ${status}\n`);
    if (planId !== undefined && rev !== undefined) stdout.write(`plan ${planId} rev ${rev}\n`);
    if (baselineOid !== undefined && baselineOid.length > 0) stdout.write(`baseline ${baselineOid}\n`);
    if (proof === undefined) {
      stdout.write("proof: none\n");
      return;
    }

    stdout.write(`proof ${proof.proofId} ${proof.verdict}\n`);
    stdout.write(`candidate ${proof.candidateOid}\n`);
    stdout.write(`spec ${proof.specCommitOid}\n`);

    // Read-only diff between the proof's commits. A pruned object or a proof
    // without a real range degrades to one marker line instead of failing
    // `espec log` (MVP.md §9).
    const { changedPaths } = await import("./git/materialize.ts");
    if (proof.baselineOid.length > 0 && proof.candidateOid.length > 0) {
      try {
        const changed = await changedPaths(proof.baselineOid, proof.candidateOid, {
          repo: store.projectDir,
        });
        stdout.write(`changed ${changed.length}\n`);
        for (const path of changed) stdout.write(`  ${path}\n`);
      } catch {
        stdout.write("changed unavailable\n");
      }
    } else {
      stdout.write("changed unavailable\n");
    }

    for (const [index, check] of proof.checks.entries()) {
      stdout.write(`check ${index + 1} exit ${check.exitCode}: ${check.argv.join(" ")}\n`);
      let log: string;
      try {
        log = await readFile(check.logPath, "utf8");
      } catch {
        stdout.write(`log ${check.logPath} (missing)\n`);
        continue;
      }
      stdout.write(`log ${check.logPath}\n`);
      const body = log.endsWith("\n") ? log.slice(0, -1) : log;
      for (const line of body.split(/\r?\n/).slice(-40)) stdout.write(`  ${line}\n`);
    }
  } finally {
    await store.close();
  }
}

function isHelp(value: string): boolean {
  return value === "--help" || value === "-h";
}

function isVersion(value: string): boolean {
  return value === "--version" || value === "-v";
}

function packageVersion(): string {
  try {
    const parsed: unknown = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    if (typeof parsed === "object" && parsed !== null && "version" in parsed) {
      const version = (parsed as { version?: unknown }).version;
      if (typeof version === "string") return version;
    }
  } catch {
    // A source checkout without package metadata still has a usable CLI.
  }
  return "0.0.0";
}

function unknownCommand(name: string, stderr: Output = process.stderr): number {
  stderr.write(`espec: unknown command "${name}"\n`);
  return 1;
}

function unknownArgument(name: string, stderr: Output = process.stderr): number {
  stderr.write(`espec: unknown argument "${name}"\n`);
  return 1;
}

function invalidJobId(value: string, stderr: Output = process.stderr): number {
  stderr.write(`espec: invalid job id "${value}"; expected a simple identifier\n`);
  return 1;
}

function usageError(usage: string, stderr: Output = process.stderr): number {
  stderr.write(`espec: usage: ${usage}\n`);
  return 1;
}

export function reportError(error: unknown, stderr: Output = process.stderr): number {
  stderr.write(`espec: ${formatEspecError(error)}\n`);
  if (isSqliteFailure(error)) {
    stderr.write("espec: hint: project state is the SQLite file .espec/state.sqlite\n");
  }
  return 1;
}

function isSqliteFailure(error: unknown): boolean {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code ?? "")
      : "";
  if (/^SQLITE_/i.test(code)) return true;
  return /sqlite|database is locked|state\.sqlite|node:sqlite/i.test(formatEspecError(error));
}

/**
 * True when Node loaded this file as the entry point. A `bin` shim execs the
 * installed path, which is a symlink into the working tree, while Node reports
 * `import.meta.url` as the resolved real path — so compare resolved paths, not
 * the raw argv string, or the CLI installs into a shim that does nothing.
 */
function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return import.meta.url === pathToFileURL(entry).href;
  }
}

if (isDirectRun()) {
  process.exitCode = await main();
}
