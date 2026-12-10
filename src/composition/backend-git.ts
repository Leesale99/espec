/**
 * The host job backend — git worktrees and a path-scoped environment — the only file in the tree that invokes git.
 *
 * What: `createHostBackend({ repository, worktrees?, base? })` implements the `JobBackend` port for `host`. `prepareJob`
 * creates the feature branch and three detached worktrees at one base (`spec`, `src`, `union`) idempotently, and
 * recomputes the union view as `base ∘ /spec ∘ /src` so PROVE verifies exactly what the landing will produce; `envFor`
 * scopes a `NodeExecutionEnv` to the reference's directory (T0, D13), resolving symlinks; `land` applies the two diffs
 * in that same order then merges into the target, refusing a moved target; `verify` classifies read-only; `close`
 * removes a worktree.
 * Why: D23 gives one backend per job every external effect except checks, so the workflow never sees git and the
 * sandbox tiers stay drop-ins. Keeping every `git` invocation here is what the guard asserts. Worktrees are detached
 * because git refuses two on one branch, and the overlay is recomputed so reattach stays honest.
 * Depends on: node `child_process`/`fs`/`path`, pi-durable's env types, the state barrel, and `jobBranch`.
 * Consumers: composition (Phase 7) and the RED/PROVE/PROMOTE suites.
 */
import { execFile as execFileCallback } from "node:child_process";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { cp, mkdir, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { err, FileError, type ExecutionEnv } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import {
	jobBranch,
	JobLandingRefused,
	type JobBackend,
	type JobExecutionEnv,
	type JobLandInput,
	type JobLandResult,
	type JobPrepareInput,
	type JobVerifyInput,
	type JobVerifyResult,
	type JobWorkspace,
	type SandboxRef,
} from "../state/index.ts";

const execFile = promisify(execFileCallback);

/** What the host backend needs: where the repository is, where worktrees go, and an optional base commit. */
export type HostBackendOptions = {
	/** The repository checkout whose HEAD (or `base`) the job starts from. */
	repository: string;
	/** Root for the job's worktrees; default is `<repository>/.espec/worktrees`. */
	worktrees?: string;
	/** The commit every worktree is detached at; default is the repository's `HEAD`. */
	base?: string;
};

/**
 * The one shape a planId may have here: a kebab-case path and ref segment.
 *
 * Phase 7's `commitPlan` is the admission validator (the seed's shape); this check is defense in depth, because a planId
 * becomes `<worktrees>/<planId>` and `refs/heads/<branch>` in this file, and `../` or a ref-hostile character would
 * escape the worktrees root before git could refuse the branch.
 */
const SAFE_PLAN_ID = /^[a-z0-9][a-z0-9-]*$/;

/** A planId the host backend refuses: it is not a safe path or ref segment. */
export class InvalidPlanId extends Error {
	readonly planId: string;

	constructor(planId: string) {
		super(`planId ${JSON.stringify(planId)} is not a kebab-case path/ref segment`);
		this.name = "InvalidPlanId";
		this.planId = planId;
	}
}

/** The planId after checking its shape; every entry point that joins it into a path or a ref calls this first. */
function checkedPlanId(planId: string): string {
	if (!SAFE_PLAN_ID.test(planId)) throw new InvalidPlanId(planId);
	return planId;
}

/**
 * The environment every git invocation runs with: the host's, minus any `GIT_*` variable.
 *
 * `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_OBJECT_DIRECTORY` and their siblings override the repository a
 * command operates on, so an inherited one would silently point the backend at another checkout. A developer's shell
 * config (or a git hook's environment) must never decide where a job's worktrees live, so nothing ambient may reach
 * git. Exported for the test fixture, which runs git with the same rule.
 */
export function gitEnvironment(): NodeJS.ProcessEnv {
	const environment: NodeJS.ProcessEnv = {};
	for (const [name, value] of Object.entries(process.env)) {
		if (value !== undefined && !name.startsWith("GIT_")) environment[name] = value;
	}
	return environment;
}

/** Run git in `cwd` and return its trimmed stdout; a failure names the command and git's stderr. */
async function git(cwd: string, args: readonly string[]): Promise<string> {
	try {
		const { stdout } = await execFile("git", args, {
			cwd,
			maxBuffer: 16 * 1024 * 1024,
			env: gitEnvironment(),
		});
		return stdout.trim();
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${message}`);
	}
}

/**
 * The base commit of a job: explicitly chosen, or the repository's HEAD at preparation.
 *
 * A rerun reattaches against this value and fails closed if HEAD moved. Phase 7's `commitPlan` freezes the resolved SHA
 * into the job input at admission, so a rerun reattaches against the admitted base instead of whatever HEAD is then.
 */
async function resolveBase(repository: string, base: string | undefined): Promise<string> {
	return base ?? (await git(repository, ["rev-parse", "HEAD"]));
}

/** The path each worktree of one job occupies. */
function worktreePaths(root: string): { spec: string; src: string; union: string } {
	return { spec: join(root, "spec"), src: join(root, "src"), union: join(root, "union") };
}

/** One working-tree change of a phase worktree, as the union overlay replays it: a path, or a rename's two paths. */
type WorktreeChange = { status: string; from?: string; to: string };

/**
 * Every way a phase worktree differs from the job's base commit: tracked modifications/deletions (including renames)
 * from `git diff --name-status`, plus untracked files from `git ls-files --others`.
 *
 * `-z` is load-bearing: it keeps paths NUL-separated, so whitespace and newlines in a filename cannot be confused with
 * the record separator. Ignored files are excluded (`--exclude-standard`), because a build artifact is not a change the
 * phase declared — copying `node_modules` into the union view would defeat the point.
 */
async function worktreeChanges(worktree: string, base: string): Promise<WorktreeChange[]> {
	const changes: WorktreeChange[] = [];
	const tokens = (await git(worktree, ["diff", "--name-status", "-z", base])).split("\0");
	let index = 0;
	while (index < tokens.length) {
		const status = tokens[index];
		index += 1;
		if (status === undefined || status.length === 0) continue;
		if (status.startsWith("R") || status.startsWith("C")) {
			const from = tokens[index];
			const to = tokens[index + 1];
			index += 2;
			if (from !== undefined && from.length > 0 && to !== undefined && to.length > 0) {
				changes.push({ status, from, to });
			}
			continue;
		}
		const path = tokens[index];
		index += 1;
		if (path !== undefined && path.length > 0) changes.push({ status, to: path });
	}
	const untracked = (await git(worktree, ["ls-files", "--others", "--exclude-standard", "-z"])).split("\0");
	for (const path of untracked) {
		if (path.length > 0) changes.push({ status: "??", to: path });
	}
	return changes;
}

/** Whether `ancestor` is reachable from `descendant`; exit 1 is the ordinary "no", every other failure is a probe error. */
async function isAncestor(cwd: string, ancestor: string, descendant: string): Promise<boolean> {
	try {
		await execFile("git", ["merge-base", "--is-ancestor", ancestor, descendant], {
			cwd,
			maxBuffer: 16 * 1024 * 1024,
			env: gitEnvironment(),
		});
		return true;
	} catch (error) {
		if ((error as { code?: number }).code === 1) return false;
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(`git merge-base --is-ancestor ${ancestor} ${descendant} failed in ${cwd}: ${message}`);
	}
}

/** The working-tree path a `SandboxRef` names; another kind is a contract violation the host cannot land. */
function worktreePath(ref: SandboxRef): string {
	if (ref.kind !== "worktree") {
		throw new Error(`the host backend lands only host worktrees, not a ${ref.kind} reference`);
	}
	return ref.path;
}

/** Remove a worktree the backend owns, whether git still registers it or a previous crash left only the directory. */
async function removeWorktree(repository: string, path: string): Promise<void> {
	const registered = await registeredWorktrees(repository);
	if (registered.has(resolve(path))) await git(repository, ["worktree", "remove", "--force", path]);
	await rm(path, { recursive: true, force: true });
}

/** Reset the union checkout to the base commit so the overlay is recomputed, never accumulated. */
async function resetUnion(union: string, base: string): Promise<void> {
	await git(union, ["reset", "--hard", base]);
	// `-x` too: a previous check's ignored build output is not part of `base ∘ /spec ∘ /src` and must not survive a retry.
	await git(union, ["clean", "-fdxq"]);
}

/** Apply one worktree's changes to the union checkout: deletions remove, everything else copies the working-tree file. */
async function overlayWorktree(union: string, source: string, base: string): Promise<void> {
	for (const change of await worktreeChanges(source, base)) {
		if (change.from !== undefined && change.status.startsWith("R")) {
			await rm(join(union, change.from), { recursive: true, force: true });
		}
		const destination = join(union, change.to);
		if (change.status.startsWith("D")) {
			await rm(destination, { recursive: true, force: true });
			continue;
		}
		const origin = join(source, change.to);
		if (!existsSync(origin)) continue;
		await mkdir(dirname(destination), { recursive: true });
		// Remove first so a file replacing a base directory (or a symlink) cannot make `cp` fail on the type mismatch.
		await rm(destination, { recursive: true, force: true });
		await cp(origin, destination, { recursive: true, force: true });
	}
}

/** The paths git currently has registered as worktrees of this repository. */
async function registeredWorktrees(repository: string): Promise<Set<string>> {
	const listing = await git(repository, ["worktree", "list", "--porcelain"]);
	return new Set(
		listing
			.split("\n")
			.filter((line) => line.startsWith("worktree "))
			.map((line) => resolve(line.slice("worktree ".length))),
	);
}

/** Whether `path` is `root` or below it; the containment test on an already absolute, symlink-resolved path. */
function contains(root: string, path: string): boolean {
	return path === root || path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

/** The absolute path a tool named relative to `root`. */
function absolute(root: string, path: string): string {
	return resolve(isAbsolute(path) ? path : join(root, path));
}

/** `path` resolved through every existing symlink, or `undefined` when it cannot be resolved safely (a dangling link). */
function resolvedPath(root: string, path: string): string | undefined {
	let current = absolute(root, path);
	const missing: string[] = [];
	for (;;) {
		try {
			return resolve(realpathSync(current), ...missing);
		} catch {
			// Anything that exists but does not resolve (a dangling link, an unreadable path, a non-directory ancestor)
			// is refused rather than treated as absent; only a genuinely missing component is walked up past.
			let existing: boolean;
			try {
				existing = lstatSync(current, { throwIfNoEntry: false }) !== undefined;
			} catch {
				return undefined;
			}
			if (existing) return undefined;
			const parent = dirname(current);
			if (parent === current) return undefined;
			missing.unshift(basename(current));
			current = parent;
		}
	}
}

/** Whether a write to `path` stays inside `root` once symlinks are resolved: the real T0 test (D13). */
function writableWithin(root: string, path: string): boolean {
	const resolved = resolvedPath(root, path);
	return resolved !== undefined && contains(root, resolved);
}

/** A path write the scope refuses, as the env's own typed failure, never a throw. */
function denied(path: string, root: string): Promise<ReturnType<typeof err<never, FileError>>> {
	return Promise.resolve(err(new FileError("permission_denied", `write outside ${root} is not permitted`, path)));
}

/**
 * Confine an environment's path mutations to `root` (T0, D13): reads stay free, every create/change/remove is checked
 * (after symlink resolution) and fails `permission_denied` outside the scope. A real sandbox replaces this wrapper.
 * `exec` is scoped by cwd, not path: the capture command is human-committed plan content (the plan author's trust).
 */
function scopedEnv(base: ExecutionEnv, root: string): ExecutionEnv {
	const overrides: Partial<ExecutionEnv> = {
		writeFile: (path, content, context) =>
			writableWithin(root, path) ? base.writeFile(absolute(root, path), content, context) : denied(path, root),
		appendFile: (path, content, context) =>
			writableWithin(root, path) ? base.appendFile(absolute(root, path), content, context) : denied(path, root),
		truncateFile: (path, size, context) =>
			writableWithin(root, path) ? base.truncateFile(absolute(root, path), size, context) : denied(path, root),
		flushFile: (path, context) =>
			writableWithin(root, path) ? base.flushFile(absolute(root, path), context) : denied(path, root),
		flushDir: (path, context) =>
			writableWithin(root, path) ? base.flushDir(absolute(root, path), context) : denied(path, root),
		renameFile: (sourcePath, destinationPath, context) =>
			writableWithin(root, sourcePath) && writableWithin(root, destinationPath)
				? base.renameFile(absolute(root, sourcePath), absolute(root, destinationPath), context)
				: denied(destinationPath, root),
		createDir: (path, options, context) =>
			writableWithin(root, path) ? base.createDir(absolute(root, path), options, context) : denied(path, root),
		remove: (path, options, context) =>
			writableWithin(root, path) ? base.remove(absolute(root, path), options, context) : denied(path, root),
	};
	return new Proxy(base, {
		get(target, property, receiver) {
			if (typeof property === "string" && property in overrides) {
				return overrides[property as keyof ExecutionEnv];
			}
			const value = Reflect.get(target, property, receiver) as unknown;
			return typeof value === "function" ? value.bind(target) : value;
		},
		set(target, property, value, receiver) {
			return Reflect.set(target, property, value, receiver);
		},
	}) as ExecutionEnv;
}

/** One host backend instance, keyed by its options. */
class HostBackend implements JobBackend {
	readonly name = "host";
	readonly #repository: string;
	readonly #worktrees: string;
	readonly #base: string | undefined;

	constructor(options: HostBackendOptions) {
		this.#repository = resolve(options.repository);
		this.#worktrees = resolve(options.worktrees ?? join(this.#repository, ".espec", "worktrees"));
		this.#base = options.base;
	}

	async prepareJob(input: JobPrepareInput): Promise<JobWorkspace> {
		const repository = this.#repository;
		// The planId is a path segment and a ref segment; refuse a shape that could escape either before it is joined.
		const planId = checkedPlanId(input.planId);
		const base = await resolveBase(repository, this.#base);
		const branch = jobBranch(planId);
		const root = join(this.#worktrees, planId);
		const paths = worktreePaths(root);
		await mkdir(root, { recursive: true });

		// The feature branch is deterministic; an existing one must still point at the job's base, or this is a
		// different job wearing the same planId and we fail closed instead of landing someone else's work.
		const existingBranch = await git(repository, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])
			.then((tip) => tip)
			.catch(() => undefined);
		if (existingBranch === undefined) await git(repository, ["branch", branch, base]);
		else if (existingBranch !== base) {
			throw new Error(
				`job ${planId}: branch ${branch} is at ${existingBranch}, expected its base ${base}; refusing to reattach`,
			);
		}

		const registered = await registeredWorktrees(repository);
		for (const path of [paths.spec, paths.src, paths.union]) {
			if (existsSync(path)) {
				if (!registered.has(path)) {
					throw new Error(`job ${planId}: ${path} exists but is not a worktree of ${repository}`);
				}
				const tip = await git(path, ["rev-parse", "HEAD"]);
				if (tip !== base) {
					throw new Error(
						`job ${planId}: worktree ${path} is at ${tip}, expected its base ${base}; refusing to reattach`,
					);
				}
				continue;
			}
			await git(repository, ["worktree", "add", "--detach", path, base]);
		}

		// The union view is `base ∘ /spec ∘ /src`, recomputed on every call (D23): the landing will apply the same two
		// worktree diffs in the same order, so PROVE verifies exactly the tree PROMOTE produces.
		await resetUnion(paths.union, base);
		await overlayWorktree(paths.union, paths.spec, base);
		await overlayWorktree(paths.union, paths.src, base);

		return {
			planId,
			branch,
			base,
			spec: { kind: "worktree", path: paths.spec },
			src: { kind: "worktree", path: paths.src },
			union: { kind: "union", path: paths.union, worktrees: [paths.spec, paths.src] },
		};
	}

	/**
	 * The reference's environment, with the scope root resolved through symlinks.
	 *
	 * Realpathing the root keeps the lexical containment test honest on hosts whose temp or checkout paths are themselves
	 * links (`/var` → `/private/var` on macOS), and it is what makes `writableWithin()` compare resolved paths.
	 */
	envFor(ref: SandboxRef): JobExecutionEnv | undefined {
		if (ref.kind === "sandbox") return undefined;
		if (!existsSync(ref.path)) return undefined;
		const root = realpathSync(resolve(ref.path));
		return scopedEnv(new NodeExecutionEnv({ cwd: root }), root);
	}

	/**
	 * Apply RED's `/spec` diff then GREEN's `/src` diff to the feature branch, then merge it into the target (R-6.11):
	 * the union view's order, so the merged tree is exactly what PROVE verified. The branch advances through a
	 * short-lived worktree (it is checked out nowhere else); an empty overlay commits nothing, so a resume after a crash
	 * between the branch commit and the merge is idempotent, and `--no-ff` records exactly one merge commit.
	 * R-6.2: a moved target or a checkout not on the declared target is refused before any write, never force-merged.
	 */
	async land(input: JobLandInput): Promise<JobLandResult> {
		const planId = checkedPlanId(input.planId);
		const repository = this.#repository;
		const { branch, target } = input;
		const preEffectTip = await this.#readCommit(repository, target, planId, target);
		const head = await git(repository, ["symbolic-ref", "--short", "-q", "HEAD"]).catch(() => "");
		if (head !== target) {
			throw new JobLandingRefused(
				planId,
				target,
				`the repository checkout is on ${JSON.stringify(head)}, not the declared target ${target}`,
			);
		}
		const branchTip = await this.#readCommit(repository, branch, planId, branch);
		if (!(await isAncestor(repository, preEffectTip, branchTip))) {
			throw new JobLandingRefused(
				planId,
				target,
				`the target moved to ${preEffectTip}, which does not contain the job's base ${branchTip}`,
			);
		}
		const specPath = worktreePath(input.spec);
		const srcPath = worktreePath(input.src);
		const base = await git(specPath, ["rev-parse", "HEAD"]);
		const landing = join(this.#worktrees, planId, "landing");
		await removeWorktree(repository, landing);
		await git(repository, ["worktree", "add", landing, branch]);
		try {
			await git(landing, ["reset", "--hard", branchTip]);
			await git(landing, ["clean", "-fdxq"]);
			await overlayWorktree(landing, specPath, base);
			await overlayWorktree(landing, srcPath, base);
			await git(landing, ["add", "-A"]);
			const staged = await git(landing, ["status", "--porcelain"]);
			if (staged.length > 0) await git(landing, ["commit", "-m", `espec: land ${planId}`]); // no-op overlay: keep the branch tip
		} finally {
			// Best effort: a failed cleanup must not hide the overlay's own error, and the next run removes a leftover.
			await removeWorktree(repository, landing).catch(() => undefined);
		}
		try {
			await git(repository, ["merge", "--no-ff", "--no-edit", branch]);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throw new JobLandingRefused(planId, target, `the merge of ${branch} into ${target} was not clean: ${message}`);
		}
		const tip = await git(repository, ["rev-parse", "HEAD"]);
		return { branch, target, tip, preEffectTip };
	}

	/**
	 * Read-only verification (R-6.5): with a receipt tip, `consistent` when the target is or descends from it and
	 * `target-diverged` otherwise; without one, `landed-unreceipted` when the source tip is reachable from the target
	 * and `unknown` when it is not. A probe failure is `unknown`, never a guess; nothing here writes.
	 */
	async verify(input: JobVerifyInput): Promise<JobVerifyResult> {
		const repository = this.#repository;
		checkedPlanId(input.planId);
		try {
			const targetHead = await git(repository, ["rev-parse", "--verify", `${input.target}^{commit}`]);
			const sourceTip = await git(repository, ["rev-parse", "--verify", `${input.branch}^{commit}`]);
			if (input.receiptTip !== undefined) {
				const consistent =
					input.receiptTip === targetHead || (await isAncestor(repository, input.receiptTip, targetHead));
				return {
					kind: consistent ? "consistent" : "target-diverged",
					targetHead,
					receiptTip: input.receiptTip,
					sourceTip,
				};
			}
			const landed = sourceTip === targetHead || (await isAncestor(repository, sourceTip, targetHead));
			return { kind: landed ? "landed-unreceipted" : "unknown", targetHead, sourceTip };
		} catch {
			return { kind: "unknown" };
		}
	}
	/** Resolve one branch or commit to its sha, or refuse the landing with the port's typed error. */
	async #readCommit(repository: string, ref: string, planId: string, target: string): Promise<string> {
		try {
			return await git(repository, ["rev-parse", "--verify", `${ref}^{commit}`]);
		} catch {
			throw new JobLandingRefused(planId, target, `cannot resolve ${ref}`);
		}
	}

	async close(ref: SandboxRef): Promise<void> {
		if (ref.kind === "sandbox") return;
		const registered = await registeredWorktrees(this.#repository);
		const path = resolve(ref.path);
		if (!registered.has(path)) return;
		await git(this.#repository, ["worktree", "remove", "--force", path]);
	}
}

/** Build the host backend (D23): the only `JobBackend` implementation the MVP ships. */
export function createHostBackend(options: HostBackendOptions): JobBackend {
	return new HostBackend(options);
}
