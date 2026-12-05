/** Package entry point: the domain shapes, the error type, and config loading. */
export { ERROR_CODES, EspecError } from "./domain/errors.ts";
export type { ErrorCode } from "./domain/errors.ts";
export { PHASES, isTerminal, needsHuman } from "./domain/phase.ts";
export type { Phase } from "./domain/phase.ts";
export type { Attempt, Job, Plan, Proof } from "./domain/models.ts";
export { CONFIG_FILE, loadConfig } from "./config.ts";
export type { ChecksConfig, EspecConfig, PromptsConfig } from "./config.ts";
