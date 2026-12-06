/**
 * The `export` bundle (MVP.md §8, §9): render the stored `Proof` as `proof.json`
 * and copy each check log beside it. Derived output only — nothing reads a bundle
 * back, and the source of truth stays the `Proof` session document.
 *
 * The default destination is `<projectDir>/.espec/export/<jobId>`; everything
 * under `.espec/` except `state.sqlite` is disposable and regenerable (§3).
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";

import type { Proof } from "./domain/models.ts";
import { ERROR_CODES, EspecError } from "./domain/errors.ts";
import { ESPEC_DIR, type ReadStore } from "./runtime/store/index.ts";

/** What one export wrote: the bundle dir, the proof rendered, and the copied logs. */
export interface ExportBundle {
  readonly dir: string;
  readonly proof: Proof;
  /** Copied log files in check order; a missing or unreadable source is skipped. */
  readonly logs: string[];
}

/** Test seam: the default destination is the only thing worth overriding. */
export interface ExportOptions {
  readonly outDir?: string;
}

/** A job id is a single path segment: letters, digits, dot, underscore, dash. */
const JOB_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Resolve the bundle directory, refusing any `jobId` that could name a path
 * outside `<projectDir>/.espec/export`. The bundle is rewritten in place with a
 * recursive `rm`, so an unchecked id (`..`, `a/b`, an absolute path) would let
 * the export delete arbitrary trees. Validation lives here rather than in the
 * CLI so the public API is gated exactly like the command (MVP.md §9).
 */
function bundleDir(projectDir: string, jobId: string, outDir: string | undefined): string {
  if (jobId.includes("..") || !JOB_ID_PATTERN.test(jobId)) {
    throw new EspecError(
      ERROR_CODES.notFound,
      `invalid job id ${JSON.stringify(jobId)}: expected letters, digits, dot, underscore or dash`,
    );
  }

  const base = resolve(projectDir, ESPEC_DIR, "export");
  const derived = resolve(base, jobId);
  if (!derived.startsWith(base + sep)) {
    throw new EspecError(ERROR_CODES.notFound, `job id ${JSON.stringify(jobId)} escapes ${base}`);
  }

  return outDir === undefined ? derived : resolve(outDir);
}

/**
 * Read the proof by `jobId`, then write `<out>/proof.json` and
 * `<out>/logs/check-<i>.log` for every readable check log. An unknown job and a
 * job without a proof are both `NOT_FOUND` (MVP.md §5).
 */
export async function exportProofBundle(
  store: ReadStore,
  jobId: string,
  opts: ExportOptions = {},
): Promise<ExportBundle> {
  const dir = bundleDir(store.projectDir, jobId, opts.outDir);

  const proof = await store.getProof(jobId);
  if (proof === undefined) {
    throw new EspecError(ERROR_CODES.notFound, `no proof for job "${jobId}"`);
  }

  const logsDir = join(dir, "logs");

  // Re-export overwrites in place; stale logs from a previous bundle never survive.
  await rm(logsDir, { recursive: true, force: true });
  await mkdir(logsDir, { recursive: true });
  await writeFile(join(dir, "proof.json"), `${JSON.stringify(proof, null, 2)}\n`);

  const logs: string[] = [];
  for (const [index, check] of proof.checks.entries()) {
    const target = join(logsDir, `check-${index + 1}.log`);
    try {
      await writeFile(target, await readFile(check.logPath));
    } catch {
      // A missing or unreadable log never fails the export; it is simply absent.
      continue;
    }
    logs.push(target);
  }

  return { dir, proof, logs };
}
