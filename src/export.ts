/**
 * The `export` bundle (MVP.md §8, §9): render the stored `Proof` as `proof.json`
 * and copy each check log beside it. Derived output only — nothing reads a bundle
 * back, and the source of truth stays the `Proof` session document.
 *
 * The default destination is `<projectDir>/.espec/export/<jobId>`; everything
 * under `.espec/` except `state.sqlite` is disposable and regenerable (§3).
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { Proof } from "./domain/models.ts";
import { ERROR_CODES, EspecError } from "./domain/errors.ts";
import { ESPEC_DIR, type ReadStore } from "./runtime/store.ts";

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
  const proof = await store.getProof(jobId);
  if (proof === undefined) {
    throw new EspecError(ERROR_CODES.notFound, `no proof for job "${jobId}"`);
  }

  const dir = opts.outDir ?? join(store.projectDir, ESPEC_DIR, "export", jobId);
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
