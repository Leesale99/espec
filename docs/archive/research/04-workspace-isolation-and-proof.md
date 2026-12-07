# Workspace isolation, integration, and proof identity

> **Archived — v1-era material.** This document describes the pre-v2 tree that was removed and no longer exists. It is superseded by [`AGENTS.md`](../../../AGENTS.md) (the architecture contract) and [`docs/DESIGN_RECORD.md`](../../DESIGN_RECORD.md) (the v2 design record). Keep it for history only; do not use it as a contract or as an API reference.

This is the part of the design where a plausible-looking setup can silently violate the core invariant: **GREEN must not be able to read protected specifications or proof-harness internals**, and **PROVE must verify the exact candidate revision**. Docker Sandboxes' workspace modes and Git's own metadata make this subtle.

Sources:

- [Docker Sandboxes isolation layers](https://docs.docker.com/ai/sandboxes/security/isolation/)
- [Docker Sandboxes Git workflows](https://docs.docker.com/ai/sandboxes/workflows/git/)
- [Docker Sandboxes security model](https://docs.docker.com/ai/sandboxes/security/)
- Local Git 2.56.1 (`git worktree`, `git sparse-checkout`, `git merge-tree`, `git bundle`, `git commit-tree`)
- [`../MVP.md` §1 (trust model), §2 (the loop), §7 (workspaces and capture), §8 (PROVE)](../MVP.md)

## 1. The problem

Specifications normally live in the same repository as implementation. The design requires:

- RED can author specs and see implementation.
- GREEN can modify implementation but **cannot read specs** or gate internals.
- PROVE can read specs and the exact candidate.
- Main can inspect the project read-only, without secrets/protected artifacts.

Docker Sandboxes provide a strong VM boundary, but the workspace mode determines what crosses it:

| Mechanism | Stops writes? | Hides content? |
|---|---|---|
| `:ro` mount | Yes | **No** — readable |
| Clone mode `--clone` | Yes (host repo is RO) | **No** — host repo mounted at `/run/sandbox/source`, including untracked/ignored files |
| Direct mount | No | **No** — includes `.git` if the root is a checkout |
| Host worktree mount | No (for that worktree) | **Only if the worktree lacks the content**; the agent has no Git access |
| Mountless sandbox | N/A | **Yes**, unless you copy content in |

**Consequence:** hiding specs is a workspace **assembly** problem, not a mount-permission problem. The harness must construct a filesystem view that does not contain the protected content and does not contain Git metadata that can retrieve it.

Also remember: inside the VM the agent has `sudo`, so file permissions inside a mounted tree are not a boundary. Only absence (or the VM boundary) is.

## 2. Authority model

| Actor | Trust | May read specs? | May write implementation? | Git authority |
|---|---|---|---|---|
| Host harness / SandboxManager | Trusted | Yes | Yes (host-side Git) | Sole Git writer |
| Main conversation | Untrusted model, sandboxed | Only if explicitly allowed | No | No |
| RED stage | Untrusted model, sandboxed | Yes (needs to author) | No (implementation RO) | Spec repo only, or host-captured |
| GREEN orchestrator/workers | Untrusted model, sandboxed | **No** | Yes (isolated worktrees) | **No** (recommended) |
| Integration service | Trusted host code | Yes | Yes (host Git) | Sole merge/candidate writer |
| PROVE gate | Trusted host orchestration; project test code runs in a sandbox | Yes | It should not modify the candidate; build artifacts only | Candidate read-only/clone |
| Human | Trusted | Yes | Yes | Approvals |

The implementation agent must never be the authority on correctness. Keep Git commits, admission, and proof records in trusted host code.

## 3. Workspace strategies

### A. Same-repo host worktree with sparse checkout (recommended MVP)

Use a **host `git worktree`** per worker, created from the baseline commit, with a sparse checkout that excludes protected paths. Mount only that worktree directory into the sandbox.

Why this works:

- The sandbox sees only the worktree files. Protected paths are absent.
- The worktree's `.git` is a **file** pointing at the main repository's `.git/worktrees/...` on the host. Because only the worktree directory is mounted, Git inside the sandbox cannot resolve that path. Docker's docs confirm: a mounted host worktree gives the agent **no Git access**.
- The host can still run `git -C <worktree>` normally, because the host has the full repository.
- The agent cannot retrieve history from `.git` because it is not mounted.

**Verified locally (Git 2.56.1):** in a linked host worktree with `git sparse-checkout` excluding `spec/`, the `spec/` directory was absent from the worktree; `git add -A` staged only the implementation change; the resulting commit tree **still contained** `spec/rules.feature`. Git's skip-worktree bits prevent `add -A` from deleting the excluded path. The worktree's `.git` was a pointer file to the host repo's `.git/worktrees/...`, which is outside the mounted directory. This is the key mechanic that makes same-repo hiding practical.

Required safeguards:

1. Create the worktree with sparse checkout already applied, before mounting.
2. Re-apply sparse checkout after any agent writes, before host capture, so a recreated protected path disappears.
3. Capture with `git add -A` **and** verify every changed path against the stage's resource claims and the protected-path list. If the agent touched a protected path, fail the stage; do not commit it.
4. Do not let host Git discover the repository through the untrusted worktree's `.git` file. Record the worktree's admin directory and use an explicit `GIT_DIR`/`GIT_WORK_TREE` (or `git --git-dir=<admin> --work-tree=<path>`) so a modified/deleted `.git` pointer cannot redirect or break host capture.
5. Ensure no symlink in the worktree points to a protected path or outside the worktree. Docker says symlinks pointing outside the workspace scope are not followed, but do not rely on that as the only check.
6. The host capture must not expose `.git` to the sandbox; do not mount the parent repo, the main checkout, or the `.git/worktrees` directory.
7. Test with `rg`, `find`, `git`, and direct path guesses inside GREEN.

Limitations:

- The agent has no `git status/diff`. Provide a host-side read-only `workspace_diff` tool if needed, or accept that workers use file tools.
- A determined agent can create a `spec/` directory and write files; host capture must reject/ignore them.
- If the project has build scripts that require Git, they will fail in GREEN. Decide whether to provide a sanitized local repo instead.

### B. Separate protected spec repository/package (strongest practical boundary)

Keep specs in a separate Git repo or package outside the implementation repo. Then:

- GREEN gets a plain host worktree of the implementation repo; no sparse checkout needed.
- RED gets the spec worktree RW + implementation worktree RO.
- PROVE gets the candidate worktree + spec worktree/package RO.
- No sparse-checkout edge cases; no risk of protected paths reappearing.

This is the cleanest architecture and the recommended target for real projects. It requires the project to treat specs as a separately versioned artifact. The harness can support both modes via a project config flag:

```ts
type SpecLayout =
  | { kind: "same-repo"; protectedPaths: string[] }
  | { kind: "separate-package"; specRepo: string; specPath: string };
```

### C. Mountless + bundle/archive (maximum isolation)

Assemble a sanitized snapshot on the host (`git archive` or a filtered copy), copy it into a mountless sandbox (`sbx cp` / bundle), and let the agent work there. Host collects patches or a bundle.

- Strongest: no host mount at all; no `.git` pointer; no spec content.
- More moving parts: copy/bundle lifecycle, file ownership, patch extraction, conflict handling.
- Useful for untrusted workers, remote-like execution, or when host mount semantics are unacceptable.

### D. What not to do

| Setup | Why it fails |
|---|---|
| Direct-mount the main checkout into GREEN | `.git` exposes all history, hooks, branches, and specs; agent can read everything. |
| Clone mode for GREEN | Host repo is mounted RO at `/run/sandbox/source`; all files, including specs and `.env`, are readable. |
| `:ro` spec directory inside a writable GREEN workspace | `:ro` blocks writes, not reads. |
| Hide specs with file permissions | Agent has `sudo` inside the VM. |
| Rely on `.gitignore` | It affects Git tooling, not filesystem access. |
| Mount the whole home/project “read-only” for Main | Read-only ≠ confidential; `.env`, SSH keys, specs are readable. |

## 4. Host-side Git capture

With host worktrees, the host is the only Git writer. This is a feature: worker commits are created by trusted code after validating the changed paths.

### Baseline

- Record `baselineSha` in the FeaturePlan/job input.
- Create each worker worktree from `baselineSha` (`git worktree add --detach <path> <baselineSha>`), then apply sparse checkout.
- Mount `<path>` into the worker sandbox.
- Optionally record the worktree path, branch name, and expected mount identity in the job doc.

### Capture

1. Stop the worker's writes (task phase ends or worker reports claim).
2. Re-apply sparse checkout; remove any recreated protected paths.
3. Use explicit Git dir/work tree (do not trust the worktree's `.git` file): `GIT_DIR=<admin> GIT_WORK_TREE=<worktree> git status --porcelain=v2 -z` to list changes.
4. Validate changed paths against the worker's declared claims and the protected list.
5. `git add -A` (skip-worktree preserves protected files).
6. Commit with a deterministic identity and timestamps:

```bash
GIT_AUTHOR_NAME="espec harness" GIT_AUTHOR_EMAIL="espec@localhost" \
GIT_COMMITTER_NAME="espec harness" GIT_COMMITTER_EMAIL="espec@localhost" \
GIT_AUTHOR_DATE="<operation ISO date>" GIT_COMMITTER_DATE="<operation ISO date>" \
GIT_DIR=<admin> GIT_WORK_TREE=<worktree> git commit -m "worker: <job>/<worker> <claimId>"
```

Why deterministic dates: if the process crashes after the commit but before recording it, a retry with the same tree/parent/message/dates produces the **same SHA**, so the operation is idempotent. Record the operation ID and expected SHA in a durable doc **before** the external commit, then reconcile on retry.

7. Read `git rev-parse HEAD^{tree}` and record `{ commitSha, treeSha, parentSha, changedPaths }` in the claim/stage doc.
8. Reject a claim whose changed paths are outside its claims, touch protected paths, or include generated files that should be ignored.

### Worker Git ergonomics

If workers need Git, use a **sanitized standalone repository** instead of the host worktree:

- Create a plain directory from a sanitized snapshot (no protected paths, no host `.git`).
- `git init` inside the sandbox or copy a bundle of a sanitized baseline; worker commits there.
- Host extracts patches/bundle and applies them to the real repo; commit SHAs differ, so proof is on the host-created candidate, not the worker SHA.
- This is more complex; only do it if the agent's effectiveness depends on Git.

## 5. Integration lane and candidate identity

Integration is trusted host-side code (no LLM). It combines GREEN revisions into an immutable candidate.

### Serialization

Acquire an exclusive `integration` reservation (see the admission notes). Only one integration build/proof per project at a time unless the project declares independent lanes.

### Candidate construction

In **separate-spec-package** mode, the candidate is an implementation-only commit; the approved spec package is mounted separately for PROVE.

In **same-repo sparse** mode, the candidate must contain the **approved spec revision**, not the baseline's stale spec files. The simplest sequence is:

1. Start the integration branch at the approved spec commit (which is normally a descendant of the baseline), or merge the approved spec commit into the baseline first.
2. Merge the GREEN worker branches, which are based on the baseline and did not touch protected paths.
3. Verify the candidate tree's protected paths match the approved spec tree exactly; fail integration if they differ.

This keeps GREEN from ever seeing the spec while ensuring the candidate that PROVE runs is self-consistent. The proof record still records `specSha`/`specTreeSha` separately; if the candidate embeds the spec, both must match.

Recommended deterministic approach without a working tree:

```bash
# Merge two commits/trees without checking out; prints a tree OID or conflict messages.
git merge-tree --write-tree --messages <target-or-base> <worker1>
# -> tree OID on stdout, conflict messages; nonzero exit on conflict.
# For N workers, merge iteratively (or use a temporary worktree with `git merge --no-ff`).

# Then create a commit with explicit parents and deterministic metadata:
GIT_AUTHOR_DATE=... GIT_COMMITTER_DATE=... \
git commit-tree <tree> -p <base> -p <worker1> -p <worker2> -m "espec candidate <job>/<n>"
```

Or use `git merge --no-ff` in a temporary host worktree if you prefer a normal merge commit; the result is the same kind of immutable commit. `git merge-tree --write-tree` is useful for conflict detection and for avoiding a checkout.

- Record `candidateSha`, `candidateTreeSha`, ordered `parentShas`, `baselineSha`, `specSha`, and the gate config hash.
- Tag it under a non-moving namespace: `refs/espec/candidates/<jobId>/<n>`.
- Never amend, rebase, or rewrite the candidate. A change is a new candidate with a new proof.

### Integration checks

- Conflict detection: fail the integration task with `NeedsHuman` or return to GREEN; do not ask an LLM to resolve conflicts silently.
- Optional fast checks (build/typecheck) before the full gate; they are claims, not proof.
- If the target branch advanced after candidate creation, the candidate is still valid for what it is, but it may no longer fast-forward. Decide: rebuild on the new target and re-prove, or require a human merge. Do not reuse the old proof for a new revision.

## 6. PROVE workspace and gate

PROVE is a deterministic task/gate, not an LLM conversation.

### Workspace options

| Option | Setup | Notes |
|---|---|---|
| Host worktree at candidate | `git worktree add --detach <path> <candidateSha>`; mount RW | Host can check `git status` after; sandbox has no Git. Tests that need Git fail. |
| Mountless clone from bundle | `git bundle create` the candidate; `sbx cp`; `git clone` in sandbox | Git works; no host mount; candidate SHA preserved. Strong. |
| Direct mount of a prepared candidate copy | `git archive`/copy; mount RW | Simple; no Git. |

Recommended: **mountless clone from a bundle** for PROVE if tests need Git; otherwise a fresh host worktree/copy is fine. Either way, the workspace must be **fresh**, not the GREEN workspace.

### Runner contract

- Inputs: candidate SHA, spec SHA/package, gate config (commands, env, timeouts, artifact paths), image digest, network policy.
- Run checks in a fixed order; capture exit code, stdout/stderr, timing, and artifacts.
- After the run, assert the candidate source was not modified:
  - Host worktree: `git status --porcelain` should show only ignored/declared build artifacts.
  - Mountless clone: `git diff --stat` / `git status` in the clone.
  - If tracked source changed, the proof is invalid; rerun from a fresh workspace.
- No network by default; if dependency installation is required, allow only the registry hosts and record that in the environment hash.
- A skipped/timed-out/crashed check is **not** a pass.
- The gate returns a structured verdict; the host writes the proof record.

### Verdict vs outcome

- Gate **ran to a verdict**:
  - `completed` with `result: { status: "proved" | "failed" | "inconclusive" }`.
- Gate **could not run** (sandbox missing, hook crashed, infra):
  - `failed`/`faulted` with `error.detail.kind = "infrastructure"`.
- Never map an infrastructure failure to a test failure or to `proved`.
- A failed proof is a valid gate verdict, not a task fault.

## 7. Proof record

Store a typed session doc family keyed by candidate SHA, plus an immutable entry for the event. Minimum fields:

```ts
type ProofRecord = {
  version: 1;
  projectId: string;
  jobId: string;
  candidate: { commitSha: string; treeSha: string; parents: string[]; baselineSha: string };
  specification: { specSha: string; specTreeSha?: string; packageHash: string };
  gate: { contractVersion: string; configHash: string; commands: CheckSpec[] };
  environment: { imageDigest: string; sbxVersion: string; toolchain: Record<string, string> };
  checks: Array<{
    id: string;
    command: string;
    status: "passed" | "failed" | "error" | "timeout" | "skipped";
    exitCode?: number;
    durationMs: number;
    firstFailure?: string;
    artifactHashes: Record<string, string>;
  }>;
  verdict: "proved" | "failed" | "inconclusive";
  artifacts: { path: string; sha256: string; bytes: number }[];
  startedAt: string;
  endedAt: string;
  runner: { host: string; user: string; harnessVersion: string };
};
```

The host computes artifact hashes and writes the record. A sandbox may return a report, but it does not author the proof. If a proof is signed/attested later, keep the hash chain; do not retrofit signatures into the MVP.

## 8. Promotion policy

- **Fast-forward only.** Promote by compare-and-swap:

```bash
git update-ref refs/heads/<target> <candidateSha> <currentTargetSha>
```

  This requires `currentTargetSha` to be an ancestor of `candidateSha`. Build the candidate with the current target head as a parent (or start from it) so fast-forward is possible. If the target moved after candidate creation, the candidate no longer contains the new head; rebuild on the new target and re-prove. If `currentTargetSha` moved, the update fails; do not force it. A successful update makes the promoted revision byte-for-byte the proved candidate.
- If the project requires a merge commit for promotion, the merge commit has a new SHA; it needs a new proof. Do not claim the old proof covers it.
- If a candidate is rebased, cherry-picked, or merged differently, its identity changes; old proof is invalid for the new revision.
- Record the promotion event as an immutable entry and a job doc update. Only the trusted host service performs it.

## 9. Cleanup and retention

- Export worker commits, candidate refs, logs, and proof artifacts **before** `sbx rm`.
- Clone mode: `git fetch sandbox-<name>` before removal; removal deletes unfetched commits and the remote.
- Host worktrees: remove with `git worktree remove` only after commits/artifacts are recorded; keep the branch/candidate refs.
- Never let `sbx prune` remove harness sandboxes implicitly. Use a project prefix, explicit cleanup operation, and retention policy.
- Proof artifacts live outside the sandbox (host state dir or artifact store) and are content-addressed.

## 10. Isolation test plan

Add these as explicit acceptance tests:

1. GREEN `rg -uuu "spec-marker" /` finds nothing (including hidden files, excluding system paths).
2. GREEN `find / -name '*.feature'` finds no protected spec files.
3. GREEN `git -C . status` fails (no resolvable `.git`).
4. GREEN cannot read `/run/sandbox/source` (not clone mode) or any parent repo path.
5. GREEN cannot resolve the host path in the `.git` pointer file.
6. GREEN cannot use symlinks to escape the worktree.
7. After a worker run, host capture rejects changes under protected paths.
8. Candidate tree contains the protected spec files unchanged; integration does not delete them.
9. PROVE sees the exact candidate SHA/tree and the exact spec SHA.
10. Changing the target branch after proof forces a rebuild/re-proof; promotion fails if the revision differs.

## 11. Open questions

1. Same-repo sparse worktree for MVP, or require a separate spec repo from day one? Recommendation: implement the sparse worktree because it is testable and works, but design the project config to support a separate package as the hardened mode.
2. Do workers need Git? If yes, sanitized standalone repo + bundle extraction; if no, host-side diff tool.
3. Host worktree vs mountless bundle for PROVE? Recommendation: mountless clone for Git-dependent test suites; host worktree for simple ones.
4. How to classify integration conflicts (human vs automatic GREEN rework)? Default human/NeedsHuman.
5. How long to retain candidates, proof artifacts, and sandboxes? Policy per project; never delete before export.
6. Should the proof record be signed/attested (in-toto/SLSA) in MVP? Not required for correctness; useful later for cross-machine trust.
