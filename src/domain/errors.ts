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
