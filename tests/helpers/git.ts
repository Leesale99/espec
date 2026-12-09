/**
 * A real git repository fixture and the read-only probes a suite needs around one.
 *
 * What: `createGitFixture({ files?, links? })` creates one temporary repository with one base commit carrying the
 * caller's content (and optionally symlinks), exposes its base SHA and a `git()` runner, and lets the suite choose where
 * the backend's worktrees live.
 * Why: the RED and PROVE suites must prove the branch and the three worktrees exist at the job's base commit, that the
 * workspace boundary is real, that a symlink in the base content cannot redirect a write, and that the union view
 * reflects both worktrees' uncommitted changes; a mocked filesystem would prove none of them. The fixture realpaths its
 * temp root so git's registered worktree paths match lexically on macOS (`/var/folders/…` is `/private/var/folders/…`
 * once resolved), and it runs git with the backend's sanitized environment so a developer's `GIT_DIR`/`GIT_WORK_TREE`
 * cannot leak into the fixture. The backend, not this helper, creates the `spec`/`src`/`union` worktrees — the prove
 * suite writes through the phase tools and reads the merged union. Nothing in `src/` imports it.
 * Depends on node's `child_process`, `fs`, `os`, `path`, and `composition/backend-git.ts`'s `gitEnvironment` (the one
 * definition of which ambient variables git may see). Used by: `tests/red-slice.test.ts` (and later phase suites).
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gitEnvironment } from "../../src/composition/backend-git.ts";

/** One temporary repository: its paths, its base commit, a git runner, and cleanup. */
export type GitFixture = {
	/** The temporary directory holding both the repository and the backend's worktrees. */
	root: string;
	repository: string;
	/** Where the host backend should put its worktrees (outside the repository, so `git status` stays clean). */
	worktrees: string;
	/** The commit the fixture created; the job's base when the backend does not override it. */
	base: string;
	/** Run git in `cwd` and return trimmed stdout. */
	git(cwd: string, args: readonly string[]): string;
	/** Remove the whole fixture. */
	cleanup(): void;
};

/** How a fixture may differ from the plain one: base content files and symlinks planted in the base commit. */
export type GitFixtureOptions = {
	/** Repository-relative files written as base content before the commit, so a check can read committed state. */
	files?: Record<string, string>;
	/**
	 * Symlinks committed as base repository content: repository-relative link path → target relative to the fixture
	 * root (deliberately outside the repository, so a write through the link would leave the worktree).
	 */
	links?: Record<string, string>;
};

/** Create a repository with one commit on its initial branch, plus an empty worktrees directory. */
export function createGitFixture(options: GitFixtureOptions = {}): GitFixture {
	// The mkdtemp path may itself contain a symlink (`/var` → `/private/var`); resolve it before git registers any path.
	const root = realpathSync(mkdtempSync(join(tmpdir(), "espec-git-")));
	const repository = join(root, "repository");
	const worktrees = join(root, "worktrees");
	mkdirSync(repository, { recursive: true });
	mkdirSync(worktrees, { recursive: true });
	const git = (cwd: string, args: readonly string[]): string =>
		execFileSync("git", args, { cwd, encoding: "utf8", env: gitEnvironment() }).trim();
	git(repository, ["init"]);
	git(repository, ["config", "user.email", "tests@example.invalid"]);
	git(repository, ["config", "user.name", "espec tests"]);
	writeFileSync(join(repository, "README.md"), "fixture\n", "utf8");
	for (const [path, content] of Object.entries(options.files ?? {})) {
		const filePath = join(repository, path);
		mkdirSync(dirname(filePath), { recursive: true });
		writeFileSync(filePath, content, "utf8");
	}
	for (const [link, target] of Object.entries(options.links ?? {})) {
		const linkPath = join(repository, link);
		mkdirSync(dirname(linkPath), { recursive: true });
		symlinkSync(join(root, target), linkPath);
	}
	git(repository, ["add", "-A"]);
	git(repository, ["commit", "-m", "fixture base"]);
	const base = git(repository, ["rev-parse", "HEAD"]);
	return { root, repository, worktrees, base, git, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
