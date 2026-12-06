/**
 * The export bundle (MVP.md §8, §9): render the stored `Proof` as `proof.json`
 * and copy the check logs. The bundle is derived output — nothing reads it back,
 * and an unknown job (or a job without a proof) is `NOT_FOUND`.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";

import { reportError, runCli } from "../src/cli.ts";
import { EspecError } from "../src/domain/errors.ts";
import type { Proof } from "../src/domain/models.ts";
import { exportProofBundle } from "../src/export.ts";
import { ESPEC_DIR, ProofDoc, openStore, type Store } from "../src/runtime/store/index.ts";
import { outputSink, tempProject } from "./helpers/project.ts";
import { prepareProject } from "./helpers/workflow.ts";

const SRC_DIR = fileURLToPath(new URL("../src/", import.meta.url));

/** Seed a `Proof` into the session doc family; tests are the only fixture writer. */
async function seedProof(store: Store, proof: Proof): Promise<void> {
  const root = await store.harness.root(BACKGROUND_CONTEXT);
  await root.commit(async (tx) => {
    const draft = await tx.doc(ProofDoc, proof.jobId, proof.jobId);
    assign(draft, proof);
  }, BACKGROUND_CONTEXT);
}

function assign(target: object, value: object): void {
  const record = target as Record<string, unknown>;
  for (const [key, entry] of Object.entries(value)) record[key] = entry;
}

async function openWriter(t: TestContext, dir: string): Promise<Store> {
  const store = await openStore({ projectDir: dir });
  t.after(async () => {
    await store.close().catch(() => undefined);
  });
  return store;
}

function writeLog(dir: string, name: string, content: string): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, content);
  return path;
}

function sampleProof(jobId: string, logPaths: readonly string[]): Proof {
  return {
    proofId: `proof-${jobId}`,
    jobId,
    specCommitOid: "a".repeat(40),
    candidateOid: "b".repeat(40),
    baselineOid: "c".repeat(40),
    checks: logPaths.map((logPath, index) => ({
      argv: ["node", "-e", `process.exit(${index})`],
      exitCode: index,
      logPath,
    })),
    verdict: "passed",
  };
}

test("export writes proof.json and copies every check log in argv order", async (t) => {
  const project = prepareProject(t);
  const store = await openWriter(t, project.dir);
  const logsDir = join(project.dir, ".espec", "logs", "job-1");
  const first = writeLog(logsDir, "check-1.log", "first check\n");
  const second = writeLog(logsDir, "check-2.log", "second check\n");
  const proof = sampleProof("job-1", [first, second]);
  await seedProof(store, proof);

  const bundle = await exportProofBundle(store, "job-1");

  assert.equal(bundle.dir, join(project.dir, ESPEC_DIR, "export", "job-1"));
  assert.deepEqual(bundle.proof, proof);

  const rendered: unknown = JSON.parse(readFileSync(join(bundle.dir, "proof.json"), "utf8"));
  assert.deepEqual(rendered, proof);

  assert.deepEqual(bundle.logs, [
    join(bundle.dir, "logs", "check-1.log"),
    join(bundle.dir, "logs", "check-2.log"),
  ]);
  assert.equal(readFileSync(join(bundle.dir, "logs", "check-1.log"), "utf8"), "first check\n");
  assert.equal(readFileSync(join(bundle.dir, "logs", "check-2.log"), "utf8"), "second check\n");
});

test("a missing log is skipped without failing the export", async (t) => {
  const project = prepareProject(t);
  const store = await openWriter(t, project.dir);
  const first = writeLog(join(project.dir, ".espec", "logs", "job-2"), "check-1.log", "only log\n");
  const missing = join(project.dir, ".espec", "logs", "job-2", "check-2.log");
  const proof = sampleProof("job-2", [first, missing]);
  await seedProof(store, proof);

  const bundle = await exportProofBundle(store, "job-2");

  assert.deepEqual(bundle.logs, [join(bundle.dir, "logs", "check-1.log")]);
  assert.equal(readFileSync(join(bundle.dir, "logs", "check-1.log"), "utf8"), "only log\n");
  assert.equal(existsSync(join(bundle.dir, "logs", "check-2.log")), false);
  // The rendered proof still lists every check, readable or not.
  const rendered = JSON.parse(readFileSync(join(bundle.dir, "proof.json"), "utf8")) as Proof;
  assert.equal(rendered.checks.length, 2);
});

test("an unknown job (or a job without a proof) is NOT_FOUND", async (t) => {
  const dir = tempProject(t);
  const store = await openWriter(t, dir);

  await assert.rejects(
    () => exportProofBundle(store, "job-missing"),
    (error: unknown) =>
      error instanceof EspecError &&
      error.code === "NOT_FOUND" &&
      /job-missing/.test(error.message),
  );
});

test("an invalid job id is rejected before any path is joined or deleted", async (t) => {
  const project = prepareProject(t);
  const store = await openWriter(t, project.dir);

  const invalid = ["..", "../escape", "a/b", "a\\b", "/tmp/escape", ".hidden", "job 1", "job\nid", "job..1", ""];
  for (const jobId of invalid) {
    await assert.rejects(
      () => exportProofBundle(store, jobId),
      (error: unknown) => {
        assert.ok(error instanceof EspecError, `${JSON.stringify(jobId)}: expected EspecError`);
        assert.equal(error.code, "NOT_FOUND", `${JSON.stringify(jobId)}: code`);
        assert.match(error.message, /invalid job id/, `${JSON.stringify(jobId)}: message`);
        return true;
      },
    );
  }

  assert.equal(existsSync(join(project.dir, ESPEC_DIR, "export")), false, "no bundle dir is created");
  assert.equal(existsSync(join(project.dir, "escape")), false, "no escaped dir is created");
});

test("espec export rejects a traversal job id through the CLI and writes nothing", async (t) => {
  const dir = tempProject(t);
  const writer = await openStore({ projectDir: dir });
  await writer.close();

  const stderr = outputSink();
  // The CLI may refuse the id itself or propagate the bundle check's NOT_FOUND;
  // either way the exit is non-zero and nothing is written.
  const code = await runCli(["export", "../escape"], { projectDir: dir, stderr }).then(
    (exit) => exit,
    (error: unknown) => reportError(error, stderr),
  );

  assert.equal(code, 1);
  assert.match(stderr.text(), /invalid job id/i);
  assert.equal(existsSync(join(dir, ESPEC_DIR, "export")), false);
});

test("exporting twice is idempotent: the bundle is derived, never read back", async (t) => {
  const project = prepareProject(t);
  const store = await openWriter(t, project.dir);
  const log = writeLog(join(project.dir, ".espec", "logs", "job-3"), "check-1.log", "repeatable\n");
  const proof = sampleProof("job-3", [log]);
  await seedProof(store, proof);

  const first = await exportProofBundle(store, "job-3");
  const firstJson = readFileSync(join(first.dir, "proof.json"), "utf8");
  const firstLog = readFileSync(join(first.dir, "logs", "check-1.log"), "utf8");

  const second = await exportProofBundle(store, "job-3");

  assert.equal(second.dir, first.dir);
  assert.equal(readFileSync(join(second.dir, "proof.json"), "utf8"), firstJson);
  assert.equal(readFileSync(join(second.dir, "logs", "check-1.log"), "utf8"), firstLog);
  assert.deepEqual(JSON.parse(firstJson), proof);

  // `getProof` reads exist only in export, the log verb, the promote command,
  // and the store; only the export writer names proof.json.
  const sources = sourcesUnder(SRC_DIR);
  const readers = sources
    .filter(({ source }) => /\bproof\.json\b|\bgetProof\b/.test(source))
    .map(({ file }) => file)
    .sort();
  assert.deepEqual(
    readers,
    [
      join("app", "commands.ts"),
      join("cli.ts"),
      join("export.ts"),
      join("runtime", "store", "open.ts"),
      join("runtime", "store", "types.ts"),
    ].sort(),
  );

  // No other module builds the `.espec/export` destination.
  const bundleDirBuilders = sources
    .filter(({ source }) => source.includes("ESPEC_DIR") && source.includes('"export"'))
    .map(({ file }) => file);
  assert.deepEqual(bundleDirBuilders, [join("export.ts")]);
});

test("espec export <job> opens read-only, prints the bundle dir, and exits 0", async (t) => {
  const project = prepareProject(t);
  const store = await openWriter(t, project.dir);
  const log = writeLog(join(project.dir, ".espec", "logs", "job-cli"), "check-1.log", "cli\n");
  await seedProof(store, sampleProof("job-cli", [log]));

  const stdout = outputSink();
  const code = await runCli(["export", "job-cli"], { projectDir: project.dir, stdout });

  const dir = join(project.dir, ESPEC_DIR, "export", "job-cli");
  assert.equal(code, 0);
  assert.equal(stdout.text(), `exported ${dir}\n`);
  assert.ok(existsSync(join(dir, "proof.json")), "the bundle lands under .espec/export/<job>");
});

test("espec export without a job prints usage and exits 1", async (t) => {
  const dir = tempProject(t);
  const stderr = outputSink();

  assert.equal(await runCli(["export"], { projectDir: dir, stderr }), 1);
  assert.match(stderr.text(), /espec: usage: espec export <job>/);
  assert.equal(await runCli(["export", "a", "b"], { projectDir: dir, stderr: outputSink() }), 1);
});

function sourcesUnder(dir: string): { file: string; source: string }[] {
  const found: { file: string; source: string }[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...sourcesUnder(full));
    } else if (entry.name.endsWith(".ts")) {
      found.push({ file: relative(SRC_DIR, full), source: readFileSync(full, "utf8") });
    }
  }
  return found;
}
