# Session 05 — Workspaces, isolation, and Git capture

**Status:** Complete — plan accepted
**Planning output:** `docs/planning/plans/05-workspaces-and-git.md` (accepted, including A05-1)
**Prior handoff:** `docs/planning/handoffs/04-to-05.md`
**Next handoff:** `docs/planning/handoffs/05-to-06.md`
**Read first:** Sessions 01–04 outputs, especially accepted Plan 04 mount/resolver/retention contracts; `docs/research/04-workspace-isolation-and-proof.md` §§1–4, 9–10; relevant `02-docker-sbx.md` workspace findings.

## Goal

Define physical filesystem views for Main, RED, GREEN workers, and PROVE, plus trusted host Git capture. Isolation must come from absent content and VM boundaries, not prompts, `:ro`, permissions, or `.gitignore`.

## Decisions to make

- MVP spec layout: same-repo sparse worktrees, separate protected package/repository, or both; migration/interchange contract.
- Exact workspace/mount matrix per role and stage, including whether Main receives a sanitized snapshot/worktree rather than the main checkout.
- Worker worktree lifecycle, baseline/target/spec revisions, concurrent writer boundaries, and host-only Git authority.
- Host capture protocol: freeze writes, reapply sparse rules, enumerate changes, validate claims/protected paths/symlinks, commit deterministically, and reconcile after crashes.
- Whether GREEN gets a host-mediated `workspace_diff`/`workspace_status` tool; defer sanitized standalone Git unless necessary.
- RED implementation read-only versus snapshot view and who captures spec commits.
- Fresh PROVE workspace mechanism (host worktree/copy versus mountless bundle) and Git-dependent test support.
- Workspace retention/export/removal, externally modified worktrees, and recovered unclaimed changes.

## Required design outputs

- Versioned `WorkspaceSpec`, `WorkspaceRecord`, `CaptureRequest`, `CaptureResult`, and `ProtectedLayout` contracts.
- Path/glob normalization and containment rules shared with resource claims; rejection of ambiguous/absolute/traversal paths.
- Sequence diagrams for setup, agent writes, host capture, failed validation, retry, and cleanup.
- Explicit Git command strategy using trusted admin/work-tree paths and deterministic commit metadata; do not trust a mutable `.git` pointer.
- Approved-spec propagation requirements for same-repo candidates, without designing integration internals here.
- Attack/test matrix: direct guesses, `rg -uuu`, `find`, `.git` pointer/history, parent/source mounts, symlink escape, recreated protected paths, untracked/ignored secrets, and capture deletion preservation.

## Implementation phases to plan

1. Workspace spec/path validation and host fixture repositories for both selected layouts.
2. Main/RED view assembly and read/write boundary tests.
3. GREEN sparse/sanitized worktree setup with spec/Git-history leakage tests.
4. Host capture, protected/claimed-path enforcement, deterministic idempotent commits, and crash reconciliation.
5. Worker diff/status tool (if approved) and concurrent worker isolation tests.
6. Fresh PROVE workspace assembly and source-mutation detection.
7. Export-first cleanup and retention tests.

## Explicitly defer

Worker claim verdicts, merge/candidate construction, full proof checks, and ref promotion. Sessions 06 and 09 consume immutable capture results and workspace interfaces.
