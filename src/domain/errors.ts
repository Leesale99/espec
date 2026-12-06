/**
 * The complete error-code vocabulary (MVP.md §5). Codes are free strings; detail
 * rides in `message`. There is one error type and no per-code behaviour.
 */
export const ERROR_CODES = {
  running: "ESPEC_RUNNING",
  slotBusy: "SLOT_BUSY",
  configInvalid: "CONFIG_INVALID",
  captureFailed: "CAPTURE_FAILED",
  checkFailed: "CHECK_FAILED",
  specMismatch: "SPEC_MISMATCH",
  promoteStale: "PROMOTE_STALE",
  promoteAlready: "PROMOTE_ALREADY",
  notFound: "NOT_FOUND",
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

/** The only error type in the host. The CLI prints it and exits non-zero. */
export class EspecError extends Error {
  readonly code: string;

  constructor(code: string, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "EspecError";
    this.code = code;
  }
}

const CODE_PREFIX = "ESPEC_";

/**
 * The one formatting helper every surface (CLI, dashboard, logs) prints: one
 * `ESPEC_<CODE>: message` line. The prefix is applied exactly once, so the codes
 * that already carry it (`ESPEC_RUNNING`) and the ones that do not
 * (`CONFIG_INVALID`) both read the same way. A non-`EspecError` has no code, so
 * its message stands alone.
 */
export function formatEspecError(error: unknown): string {
  if (error instanceof EspecError) {
    return `${CODE_PREFIX}${bareCode(error.code)}: ${error.message}`;
  }
  if (error instanceof Error) return error.message;
  return String(error);
}

/** `ESPEC_RUNNING` → `RUNNING`, `CONFIG_INVALID` → `CONFIG_INVALID`: prefix once. */
function bareCode(code: string): string {
  return code.startsWith(CODE_PREFIX) ? code.slice(CODE_PREFIX.length) : code;
}
