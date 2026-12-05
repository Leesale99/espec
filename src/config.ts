/**
 * One flat `espec.json`, loosely validated (MVP.md §4): types are checked,
 * unknown keys are ignored, and no defaults are invented beyond the documented
 * shape. `checks.green` is deliberately absent — it is post-MVP.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { ERROR_CODES, EspecError } from "./domain/errors.ts";

export const CONFIG_FILE = "espec.json";

export interface PromptsConfig {
  red: string;
  redVerify: string;
  green: string;
  plan: string;
}

export interface ChecksConfig {
  red: string[][];
  prove: string[][];
}

export interface EspecConfig {
  version: 1;
  specPaths: string[];
  branch: string;
  model: string;
  prompts: PromptsConfig;
  checks: ChecksConfig;
}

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

  return {
    version: 1,
    specPaths: stringArrayAt(root.specPaths, "specPaths"),
    branch: stringAt(root.branch, "branch"),
    model: stringAt(root.model, "model"),
    prompts: {
      red: stringAt(prompts.red, "prompts.red"),
      redVerify: stringAt(prompts.redVerify, "prompts.redVerify"),
      green: stringAt(prompts.green, "prompts.green"),
      plan: stringAt(prompts.plan, "prompts.plan"),
    },
    checks: {
      red: argvListAt(checks.red, "checks.red"),
      prove: argvListAt(checks.prove, "checks.prove"),
    },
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
