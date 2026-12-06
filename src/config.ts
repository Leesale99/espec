/**
 * One `espec.json`, loosely validated (MVP.md §4): types are checked,
 * unknown keys are ignored, and no defaults are invented beyond the documented
 * shape. `checks.green` is deliberately absent — it is post-MVP.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { ERROR_CODES, EspecError } from "./domain/errors.ts";

export const CONFIG_FILE = "espec.json";

export interface PromptsConfig {
  red: string;
  green: string;
  plan: string;
}

export interface ChecksConfig {
  red: string[][];
  prove: string[][];
}

/** Optional deadlines in milliseconds; each must be a positive integer. */
export interface TimeoutsConfig {
  /** One `checks.red` / `checks.prove` argv may run this long before it is killed. */
  checks?: number;
  /** One agent turn may run this long before the stage fails. */
  agent?: number;
}

export interface EspecConfig {
  version: 1;
  specPaths: string[];
  branch: string;
  model: string;
  prompts: PromptsConfig;
  checks: ChecksConfig;
  timeouts?: TimeoutsConfig;
}

/**
 * The code defaults for the optional `timeouts` config (ten minutes per check,
 * thirty minutes per agent turn). Callers resolve `config.timeouts?.… ?? DEFAULT`
 * so the deadline is always explicit at the call site.
 */
export const CHECK_TIMEOUT_MS = 600_000;
export const AGENT_TIMEOUT_MS = 1_800_000;

/**
 * Read and validate the config file. The default lookup is `espec.json` in the
 * current working directory.
 */
export function loadConfig(configPath: string = resolve(CONFIG_FILE)): EspecConfig {
  let text: string;
  try {
    text = readFileSync(configPath, "utf8");
  } catch (error) {
    throw configError(`cannot read ${configPath}: ${describeError(error)}`, error);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw configError(`${configPath} is not valid JSON: ${describeError(error)}`, error);
  }

  return validateConfig(parsed);
}

function validateConfig(value: unknown): EspecConfig {
  const root = objectAt(value, "config");

  if (root.version !== 1) {
    fail("version", "1", root.version);
  }

  const prompts = objectAt(root.prompts, "prompts");
  const checks = objectAt(root.checks, "checks");
  const timeouts = timeoutsAt(root.timeouts, "timeouts");

  return {
    version: 1,
    specPaths: stringArrayAt(root.specPaths, "specPaths"),
    branch: branchAt(root.branch, "branch"),
    model: stringAt(root.model, "model"),
    prompts: {
      red: stringAt(prompts.red, "prompts.red"),
      green: stringAt(prompts.green, "prompts.green"),
      plan: stringAt(prompts.plan, "prompts.plan"),
    },
    checks: {
      red: argvListAt(checks.red, "checks.red"),
      prove: argvListAt(checks.prove, "checks.prove"),
    },
    // Omitted when absent so a config without deadlines keeps its exact shape.
    ...(timeouts === undefined ? {} : { timeouts }),
  };
}

function configError(message: string, cause?: unknown): EspecError {
  return new EspecError(ERROR_CODES.configInvalid, message, cause);
}

function fail(at: string, expected: string, value: unknown): never {
  throw configError(`"${at}" must be ${expected}, got ${describeValue(value)}`);
}

function objectAt(value: unknown, at: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail(at, "an object", value);
  }
  return value as Record<string, unknown>;
}

function stringAt(value: unknown, at: string): string {
  if (typeof value !== "string" || value.length === 0) {
    fail(at, "a non-empty string", value);
  }
  return value;
}

function stringArrayAt(value: unknown, at: string): string[] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every((entry): entry is string => typeof entry === "string" && entry.length > 0)
  ) {
    fail(at, "a non-empty array of non-empty strings", value);
  }
  return value;
}

function argvListAt(value: unknown, at: string): string[][] {
  if (!Array.isArray(value)) {
    fail(at, "an array of argv arrays", value);
  }
  return value.map((entry, index) => stringArrayAt(entry, `${at}[${index}]`));
}

/**
 * A ref-bearing name: whitespace, control characters and a leading `-` are
 * rejected here so a bad `branch` is `CONFIG_INVALID` up front instead of a
 * confusing `CAPTURE_FAILED` / `PROMOTE_STALE` from a later child process.
 */
function branchAt(value: unknown, at: string): string {
  const branch = stringAt(value, at);
  if (branch.startsWith("-") || /[\s\u0000-\u001f\u007f]/.test(branch)) {
    throw configError(
      `"${at}" must be a branch name without whitespace, control characters, or a leading "-", got ${JSON.stringify(branch)}`,
    );
  }
  return branch;
}

/** `timeouts` is optional; when present every listed key is a positive integer. */
function timeoutsAt(value: unknown, at: string): TimeoutsConfig | undefined {
  if (value === undefined) return undefined;
  const record = objectAt(value, at);
  const timeouts: TimeoutsConfig = {};
  if (record.checks !== undefined) {
    timeouts.checks = timeoutAt(record.checks, `${at}.checks`);
  }
  if (record.agent !== undefined) {
    timeouts.agent = timeoutAt(record.agent, `${at}.agent`);
  }
  return timeouts;
}

function timeoutAt(value: unknown, at: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw configError(`"${at}" must be a positive integer (milliseconds), got ${describeValue(value)}`);
  }
  return value;
}

function describeValue(value: unknown): string {
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  if (Array.isArray(value)) return "an array";
  if (typeof value === "object") return "an object";
  if (typeof value === "string") return JSON.stringify(value);
  return String(value);
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
