/**
 * Verify that the approved spec bytes are what the PROVE dir actually holds
 * (MVP.md §7, §8 step 4). Git mechanics only: no workflow, operations, or app
 * imports (dependency rule 2).
 *
 * The approved commit is the authority. Every blob it lists under `specPaths`
 * must exist on disk with the same blob OID, every file on disk under those
 * paths must be listed by it, and neither side may hold anything the other
 * lacks. PROVE runs this after `checks.prove` (MVP.md §8), so candidate code
 * that rewrites or deletes a spec mid-run still fails the verdict.
 *
 * Paths are hashed with `--no-filters`: the check compares bytes on disk against
 * blob bytes, so a candidate-supplied `.gitattributes` or ambient eol config
 * cannot normalize a mutated spec back to a matching OID. Ambient `GIT_*` vars
 * are stripped (`env.ts`) and everything is async so the writer lock's `update`
 * heartbeat stays alive (MVP.md §9).
 */
import { spawn } from "node:child_process";
import { lstat, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

import { ERROR_CODES, EspecError } from "../domain/errors.ts";
import { cleanGitEnv } from "./env.ts";

export interface VerifySpecsOptions {
  /** Repository holding the approved commit; defaults to the process cwd. */
  readonly repo?: string;
}

/** How many offending paths the one-line message names before summarizing. */
const MAX_REPORTED = 5;

/** Depth cap: a pathological tree is a mismatch, never an unbounded walk. */
const MAX_WALK_DEPTH = 64;

/** Full hexadecimal object id: SHA-1 (40) or SHA-256 (64). */
const OID_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

/**
 * Compare the spec content of `dir` with commit `specCommitOid` under every entry
 * of `specPaths`; any difference throws `SPEC_MISMATCH`.
 */
export async function verifySpecs(
  dir: string,
  specCommitOid: string,
  specPaths: readonly string[],
  opts: VerifySpecsOptions = {},
): Promise<void> {
  const repo = resolve(opts.repo ?? process.cwd());
  const root = resolve(dir);
  // `ls-tree` takes the commit as a positional and cannot put `--` before it, so
  // validate: the operand can then never be parsed as an option.
  assertOid(specCommitOid, "spec commit");

  const committed = await committedBlobs(repo, specCommitOid, specPaths);
  const onDisk = await diskFiles(root, specPaths);

  // path → one-word reason; a Map keeps the report one line per path and sorted.
  const mismatches = new Map<string, string>();

  for (const [path, oid] of committed.oids) {
    if (!onDisk.files.has(path)) {
      mismatches.set(path, "removed");
      continue;
    }
    if ((await hashObject(repo, inside(root, path))) !== oid) {
      mismatches.set(path, "modified");
    }
  }
  for (const path of committed.others) {
    mismatches.set(path, "unverifiable");
  }
  const committedPaths = new Set([...committed.oids.keys(), ...committed.others]);
  for (const path of onDisk.files) {
    if (!committedPaths.has(path)) {
      mismatches.set(path, "added");
    }
  }
  // Walk problems win: a symlink is a mismatch even when the same name also
  // appears in (or is missing from) the commit.
  for (const [path, reason] of onDisk.problems) {
    mismatches.set(path, reason);
  }

  if (mismatches.size === 0) return;
  throw new EspecError(ERROR_CODES.specMismatch, describeMismatch(root, specCommitOid, mismatches));
}

interface CommittedSpecs {
  /** Blob path → blob OID, as recorded under `specPaths` in the commit. */
  readonly oids: Map<string, string>;
  /** Committed entries that are not blobs (gitlinks); they cannot be hashed. */
  readonly others: string[];
}

/** List every entry the commit records under `specPaths`. */
async function committedBlobs(
  repo: string,
  specCommitOid: string,
  specPaths: readonly string[],
): Promise<CommittedSpecs> {
  const oids = new Map<string, string>();
  const others: string[] = [];

  for (const specPath of specPaths) {
    const path = normalizePrefix(specPath);
    const out = await runGit(
      ["ls-tree", "-r", "--full-tree", "-z", specCommitOid, "--", path.length === 0 ? "." : path],
      { cwd: repo },
    );
    for (const entry of out.split("\0")) {
      if (entry.length === 0) continue;
      const tab = entry.indexOf("\t");
      if (tab < 0) continue;
      const [mode, type, oid] = entry.slice(0, tab).split(" ");
      const entryPath = entry.slice(tab + 1);
      if (mode === undefined || type === undefined || oid === undefined) continue;
      if (type === "blob") oids.set(entryPath, oid);
      else others.push(entryPath);
    }
  }

  return { oids, others };
}

/** Walk the on-disk spec paths and return every file path relative to `root`. */
async function diskFiles(root: string, specPaths: readonly string[]): Promise<DiskSpecs> {
  const files = new Set<string>();
  const problems = new Map<string, string>();
  for (const specPath of specPaths) {
    const path = normalizePrefix(specPath);
    // A fresh visited set per top-level path: overlapping `specPaths` re-walk the
    // same directory legitimately and must not be mistaken for a cycle.
    await walk(inside(root, path), path, { files, problems, visited: new Set() }, 0);
  }
  return { files, problems };
}

interface DiskSpecs {
  /** Every regular file on disk under `specPaths`, relative to the PROVE dir. */
  readonly files: Set<string>;
  /** Path → reason the walk refused it (symlink, cycle, depth cap). */
  readonly problems: Map<string, string>;
}

interface WalkState {
  readonly files: Set<string>;
  readonly problems: Map<string, string>;
  /** Real paths of directories already walked, so a cycle cannot recurse. */
  readonly visited: Set<string>;
}

async function walk(full: string, path: string, state: WalkState, depth: number): Promise<void> {
  if (depth > MAX_WALK_DEPTH) {
    state.problems.set(path, "spec path is nested too deeply to verify:");
    return;
  }

  // `lstat`, never `stat`: a symlink under a spec path must be reported, not
  // followed. Following one would let `git hash-object` hash the target and hide
  // a redirect outside the PROVE dir.
  const info = await lstat(full).catch(() => undefined);
  if (info === undefined) return;
  if (info.isSymbolicLink()) {
    state.problems.set(path, "spec path is a symlink:");
    return;
  }
  if (!info.isDirectory()) {
    state.files.add(path);
    return;
  }

  const real = await realpath(full).catch(() => undefined);
  if (real !== undefined) {
    if (state.visited.has(real)) {
      state.problems.set(path, "spec path is a symlink cycle:");
      return;
    }
    state.visited.add(real);
  }

  for (const entry of await readdir(full, { withFileTypes: true })) {
    await walk(
      join(full, entry.name),
      path.length === 0 ? entry.name : `${path}/${entry.name}`,
      state,
      depth + 1,
    );
  }
}

/** Blob OID of the bytes on disk, with no clean filters applied. */
async function hashObject(repo: string, file: string): Promise<string> {
  return (await runGit(["hash-object", "--no-filters", "--", file], { cwd: repo })).trim();
}

/** Config path trimmed the way `materialize` trims it; `.` and `""` mean the whole dir. */
function normalizePrefix(prefix: string): string {
  const trimmed = prefix.replace(/^\.\/+/, "").replace(/\/+$/, "");
  return trimmed === "." ? "" : trimmed;
}

/** Refuse a spec path that escapes the PROVE dir, as `materialize` does. */
function inside(root: string, path: string): string {
  const full = resolve(root, path);
  const rel = relative(root, full);
  if (rel !== "" && (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))) {
    throw new EspecError(ERROR_CODES.specMismatch, `spec path ${JSON.stringify(path)} escapes ${root}`);
  }
  return full;
}

/** Verify a full object id before handing it to a Git subcommand. */
function assertOid(oid: string, label: string): void {
  if (!OID_PATTERN.test(oid)) {
    throw new EspecError(
      ERROR_CODES.specMismatch,
      `${label} is not a full object id: ${JSON.stringify(oid)}`,
    );
  }
}

/** One line, sorted, at most `MAX_REPORTED` paths plus a counted remainder. */
function describeMismatch(
  root: string,
  specCommitOid: string,
  mismatches: ReadonlyMap<string, string>,
): string {
  const paths = [...mismatches.keys()].sort();
  const shown = paths
    .slice(0, MAX_REPORTED)
    .map((path) => `${mismatches.get(path) ?? "changed"} ${JSON.stringify(path)}`);
  const rest = paths.length - shown.length;
  const count = `${paths.length} ${paths.length === 1 ? "path" : "paths"}`;
  const remaining = rest > 0 ? ` and ${rest} more` : "";
  return `specs ${specCommitOid.slice(0, 12)} differ from ${root} (${count}): ${shown.join(", ")}${remaining}`;
}

interface GitRunOptions {
  readonly cwd: string;
}

/** Run one git command asynchronously, returning stdout; a non-zero exit is SPEC_MISMATCH. */
function runGit(args: readonly string[], opts: GitRunOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", [...args], {
      cwd: opts.cwd,
      env: cleanGitEnv(),
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.once("error", (error: Error) => {
      reject(
        new EspecError(ERROR_CODES.specMismatch, `cannot run git ${args[0] ?? ""}: ${error.message}`, error),
      );
    });
    child.once("close", (code: number | null, signal: NodeJS.Signals | null) => {
      if (code === 0) {
        resolve(stdout);
        return;
      }
      const detail = stderr.trim().length > 0 ? stderr.trim() : `exit ${String(code)}`;
      reject(
        new EspecError(
          ERROR_CODES.specMismatch,
          `git ${args.join(" ")} failed in ${opts.cwd}${signal === null ? "" : ` (signal ${signal})`}: ${detail}`,
        ),
      );
    });
  });
}
