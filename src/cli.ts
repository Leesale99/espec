/**
 * CLI entry point and exit codes (MVP.md §5, §11). Phase 0 only boots: load the
 * config and exit 0. Commands are added by later phases.
 */
import { pathToFileURL } from "node:url";

import { loadConfig } from "./config.ts";
import { EspecError } from "./domain/errors.ts";

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  if (argv.length === 0) {
    loadConfig();
    return 0;
  }

  process.stderr.write(`espec: unknown command "${argv[0]}"\n`);
  return 1;
}

function reportError(error: unknown): number {
  if (error instanceof EspecError) {
    process.stderr.write(`espec: ${error.code}: ${error.message}\n`);
  } else if (error instanceof Error) {
    process.stderr.write(`espec: ${error.message}\n`);
  } else {
    process.stderr.write(`espec: ${String(error)}\n`);
  }
  return 1;
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && import.meta.url === pathToFileURL(entry).href;
}

if (isDirectRun()) {
  try {
    process.exitCode = main();
  } catch (error) {
    process.exitCode = reportError(error);
  }
}
