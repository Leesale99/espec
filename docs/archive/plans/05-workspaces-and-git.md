# Plan 05 — Workspaces, isolation, and trusted Git capture

> **Status:** Accepted, including Plan 03 amendment A05-1 and Plan 06 amendment A05-2
> **Session:** 05 — Workspaces, isolation, and Git capture
> **Accepted foundations:** [`01-mvp-and-domain.md`](01-mvp-and-domain.md), including A02-1; [`02-durable-state-and-tasks.md`](02-durable-state-and-tasks.md), including A03-1; [`03-agents-main-and-context.md`](03-agents-main-and-context.md); and [`04-sandbox-runtime.md`](04-sandbox-runtime.md)
> **Prior handoff:** [`../handoffs/04-to-05.md`](../handoffs/04-to-05.md)
> **Next:** [Handoff to session 06](../handoffs/05-to-06.md)
> **Accepted amendment:** A05-1 adds host-mediated `workspace_status` and `workspace_diff` to RED/GREEN worker profiles without adding standalone Git; A05-2 adds sequential post-capture validation materializations for hook execution without changing mount, access, or capture contracts
> **Verified provider contract consumed:** SBX **0.55.0**, `@earendil-works/pi-env` **1.7.0**, and accepted Plan 04
> **Local Git checked:** **2.56.1**, using disposable temporary repositories
> **Scope rule:** This plan implements only `same_repo_sparse`. `separate_package` remains recognized and rejected with `SPEC_LAYOUT_UNSUPPORTED`. It defines physical workspaces, mount-plan assembly, host Git capture, and workspace retention. It does not implement hooks, claims/check verdicts, RED/GREEN business workflows, merge/candidate construction, proof execution/persistence, promotion, transport, or TUI behavior.

## 1. Decisions and preserved architecture

### 1.1 Decisions preserved

- The MVP remains serial: at most one non-terminal FeatureJob per project, no waiting-job collection, and no automatic queueing. Workspace allocation and capacity checks never become an admission scheduler.
- Main remains one durable project conversation. Planning remains an independent durable ownerless conversation per planning effort. Neither owns a FeatureJob or writes root-owned application state.
- The ownerless jobs conversation owns the background FeatureJob root. Only the root workflow and its accepted dead-root recovery path write domain state. Workspace records are infrastructure/evidence records, not another job status store.
- Every retry receives a fresh `AttemptId`, attempt number, and Pi `TaskId`. A RED retry also receives a fresh RED worker task. Every job workspace/capture operation carries the full accepted attempt/task fence plus exact worker, brief, workspace, and operation identities.
- Accepted `ExecutionBinding`, host-stage bindings, `WorkspaceProvider`, `WorkspaceMountPlan`, `SandboxSpec`, `ExecutionPolicySnapshot`, `ExecutionEnvResolver`, `SandboxManager`, `BridgeManager`, `ScopedExecutionEnv`, operation envelopes, and retention/export contracts are consumed unchanged.
- No model, brief, artifact, or tool argument supplies a host path, Git administration path, mount target, sparse rule, ref, object directory, or sandbox identity. Those values are selected by trusted host planners.
- Main/Planning abort/reset and TUI disconnect do not stop jobs or authorize workspace cleanup. Ordinary terminal handling stops sandboxes and preserves workspaces, capture objects/refs, logs, artifacts, and audit history.
- There is no host execution fallback, direct main-checkout fallback, weaker mount fallback, or silent layout downgrade.

### 1.2 Session 05 decisions

1. **Only `same_repo_sparse` is implemented.** Separate-package fixtures parse structurally and then fail before any workspace or sandbox effect. No code converts one layout into the other.
2. **All agent-visible views are assembled from exact immutable Git commits/trees.** Main, Planning, and coordination views are sanitized materializations, not the main checkout. Untracked/ignored host files and unrelated repositories are never copied.
3. **No overlapping mount targets are used in version 1.** RED writing uses a non-overlapping `/source` read-only view and `/spec` assigned-writer view. Thus version 1 does not depend on nested read-only-parent/writable-child behavior in SBX 0.55.0.
4. **Main receives an immutable sanitized read-only view.** Each Planning effort receives the same read confidentiality plus independent scratch. Refresh creates a new materialization, mount plan, policy, and sandbox assignment; it never rewrites a mounted view in place.
5. **RED coordination and its one RED worker have distinct sandboxes and plans.** Coordination is read-only outside scratch. The worker receives a separate sparse worktree containing only its sealed brief's assigned specification paths. Unassigned spec siblings and implementation are not writable through an ancestor mount.
6. **Every GREEN worker receives a fresh sparse host worktree and separate sandbox.** Protected specifications, gate/mutant content, credentials, `.git` administration, and other workers' worktrees are physically absent. GREEN coordination has a separate sanitized implementation read view and scratch.
7. **The trusted `.git` pointer is removed before a sparse worktree is mounted.** Capture uses recorded trusted common/admin/work-tree paths and never resolves administration through a worktree `.git` file. Recreation of `.git` is an attack/validation failure, not a Git invitation.
8. **Host capture uses a dedicated capture index and `commit-tree`, not the worker index, `git commit`, `HEAD`, or a worker-declared SHA.** A full baseline tree is edited only with validated actual changes. Protected baseline entries and deletions are preserved deliberately. An immutable per-capture retention ref prevents garbage collection; no target or branch ref is moved.
9. **Capture freezes writes by closing effect admission, draining/closing the bridge, and stopping the exact microVM.** A model's assertion that it stopped writing is insufficient. Post-capture filesystem identity must still match the frozen scan before the result can be accepted.
10. **Sparse rules are validated, not destructively reapplied over unexamined changes.** A recreated protected path is inventoried, rejected, and retained. Running `sparse-checkout reapply` first could delete the very unclaimed work that recovery must preserve and is forbidden.
11. **GREEN does not receive standalone Git.** Accepted additive Plan 03 amendment A05-1 supplies narrow host-mediated `workspace_status` and `workspace_diff` tools to RED/GREEN workers. No tool accepts an arbitrary revision, host path, Git option, or other workspace identity.
12. **Integration inputs are fresh, exact, read-only materializations with an empty output area.** Integration remains host-only, networkless, credentialless, and cannot update the target. Merge/candidate construction is deliberately left to Session 09.
13. **PROVE uses a fresh standalone shallow copy of the exact candidate.** Its detached `HEAD` is the candidate OID, its tree includes the approved specification, and its object database contains only that commit and its tree/blob closure. The exact commit retains its parent headers, but parent objects and reachable parent history are absent; there are no unrelated refs, remotes, alternates, host pointers, or reusable GREEN state. The copy is writable for project checks, but host mutation detection does not trust its mutable `.git`.
14. **Workspace export is snapshot- and deletion-preserving.** Unclaimed or externally changed content blocks destructive cleanup until a complete current export exists. Capture rejection never cleans the workspace to make the problem disappear.

### 1.3 Rejected alternatives

- Direct-mounting the main checkout, SBX clone mode, read-only protected mounts, `.gitignore`, or file permissions as confidentiality mechanisms.
- A writable `/spec` ancestor, nested writable child beneath a read-only spec mount, or any other unproven overlapping-target layout.
- Giving GREEN a Git repository/bundle containing protected objects or relying on an unresolvable `.git` pointer as the sole Git-history defense.
- Blindly running `git add -A`, trusting ignore rules, trusting the worktree index/HEAD, committing through `git commit`, or moving a branch during capture.
- Deleting recreated protected paths before inventory, discarding failed-capture changes, or treating ignored files as nonexistent.
- Reusing a GREEN worktree for integration/PROVE, copying unrelated Git history into PROVE, or trusting the PROVE copy's post-run Git status.
- Automatic workspace recreation after loss/mismatch, automatic removal after terminal work, or cleanup before complete current export.

## 2. Local Git evidence and remaining provider gates

Disposable repositories on local Git 2.56.1 established the mechanics used below:

- After removing a linked worktree's `.git` pointer, explicit `--git-dir=<trusted-admin> --work-tree=<trusted-worktree>` commands still supported a separate `GIT_INDEX_FILE`, `read-tree`, path-limited staging, `write-tree`, and `commit-tree`.
- An independent filesystem walk observed a recreated protected directory before capture. The captured commit retained the baseline's protected blob while the validated implementation changes formed the captured delta.
- A standalone repository fetched at depth one and detached at an exact candidate reported that candidate as `HEAD`, a one-commit `rev-list`, and clean initial status. Its parent object was absent; it had no remote or object alternates. Removing fetched administrative leftovers and verifying the complete object set are mandatory assembly steps, not assumptions.

These were focused mechanics probes, not completion of the acceptance suite. Phase 05.4 must test the full no-filter/index/commit/ref crash protocol on temporary repositories, and Phase 05.6 must test standalone-copy assembly and mutation detection.

No nested-mount behavior is inferred from research or these Git probes. Version 1 avoids overlapping targets. A separate disposable SBX 0.55.0 canary probe established that the first/primary workspace must be read-write and is mounted at its unchanged host path; a custom primary target and a read-only primary were both rejected. With an empty primary bootstrap directory and additional fixed mounts, the probe verified RED `/source:ro` + assigned `/spec:rw`, absent unassigned spec siblings and `.git`, and two isolated GREEN `/workspace:rw` writers with no clone-source mount. The disposable built-in `shell` kit was only a mount probe, not production toolchain acceptance.

The complete real SBX suites remain mandatory for symlink attacks, `rg -uuu`/`find`, guessed parent/source paths, full role matrices, and no-host-fallback behavior. A future overlapping-mount proposal requires its own provider evidence and a new reviewed mount-plan version.

## 3. Architecture and trusted ownership

```text
immutable ConfigSnapshot + exact owner/binding/brief + accepted active fence
                              │
                              ▼
                  SameRepoSparseWorkspaceProvider
             PathPolicy → ProtectedLayout → WorkspaceSpec
                              │
              trusted host paths + physical materializations
                              │
                              ▼
                digest-bound WorkspaceMountPlan
                              │
                    accepted SandboxManager
                              │
                    SBX / Bridge / ScopedExecutionEnv

Worker task finalization
   → WorkspaceCaptureCoordinator
   → accepted effect fence + BridgeManager + SandboxManager.stop
   → FrozenWorkspaceInventory
   → TrustedGitCapture (dedicated index, tree, commit, retention ref)
   → CaptureResult → Session 06/07 host claim/spec validation

Trusted host stages
   → IntegrationWorkspaceFactory (fresh exact inputs; Session 09 consumes)
   → ProveWorkspaceFactory (fresh standalone exact-candidate copy)

WorkspaceRetentionService
   → Plan 04 RetentionItem / ExportManifest / ArtifactExportSink
   → stop, export, separately authenticated sandbox and host-workspace removal
```

| Module | Sole responsibility | May not do |
|---|---|---|
| `RepoPathPolicy` | Normalize and compare repository-relative paths and concrete scopes | Accept globs, arbitrary host paths, or model-selected mount targets |
| `ProtectedLayoutResolver` | Bind protected/gate/credential rules to an exact config and baseline tree | Infer that `:ro` hides content or silently downgrade unsupported content |
| `WorkspaceProvider` | Validate exact owner/brief/fence and return a canonical physical mount plan | Call SBX directly, write domain state, or expose host paths to agents |
| `WorkspaceFactory` | Materialize sanitized trees, sparse worktrees, scratch, integration inputs, and PROVE copies | Use the mutable main checkout or untrusted `.git` pointers |
| `WorkspaceCaptureCoordinator` | Admit/freeze/scan/capture/reconcile one exact workspace capture | Accept worker prose as a commit/spec identity or publish across attempts |
| `TrustedGitAdmin` | Execute bounded argv Git operations with fixed admin/work-tree/object paths | Honor ambient Git config, hooks, alternates, credentials, or target updates |
| `WorkspaceInspectionService` | Produce bounded host-mediated status/diff for the current worker | Provide standalone Git or read protected/out-of-scope content |
| `WorkspaceRetentionService` | Register, export, recover, and remove physical workspace state under Plan 04 preconditions | Delete capture refs/audit history or treat export as proof |

Workspace/capture failures return accepted redacted `Failure`/infrastructure errors to the owning task. They do not directly transition the root, release the project slot, admit a retry, or produce a claim/proof.

## 4. Versioned contracts

All records use accepted strict JSON/canonical-digest rules, branded IDs, camelCase properties, lower-snake-case enums, and unknown-field rejection. Host paths and Git administration records are trusted-host-only. Agent-visible errors and notices contain IDs/digests and safe repository-relative paths only.

### 4.1 Paths and protected layout

```ts
declare const repoPathBrand: unique symbol;
type RepoPath = string & { readonly [repoPathBrand]: "RepoPath" };

type ProtectedPathClass =
  | "specification"       // Config protectedPaths authorized for RED/PROVE.
  | "gate_internal"       // fullProve code/config/mutants; must also be in protectedPaths.
  | "credential";         // Never materialized into an agent view.

interface ProtectedLayout {
  schemaVersion: 1;
  projectId: ProjectId;
  configSnapshot: ConfigSnapshotRef;
  layout: "same_repo_sparse";
  baseline: { commit: GitOid; tree: GitOid };
  protectedPaths: RepoPath[];       // Canonical config paths; nonempty, concrete.
  gateInternalPaths: RepoPath[];    // Repository-resident fullProve/gate/mutant paths.
  credentialPaths: RepoPath[];      // Fixed sensitive matches present in the baseline.
  baselineProtectedTreeDigest: Sha256;
  digest: Sha256;
}
```

`protectedPaths` is the complete same-repo confidentiality declaration for specifications, proof/gate internals, and mutants. Every repository-resident `fullProve` executable, working directory, gate configuration, and later mutant input must be contained by one of these paths. Phase 05.1 updates the serial fixture to protect both `spec` and `hooks`; a project that leaves gate internals outside its protected declaration fails `PROTECTED_LAYOUT_INCOMPLETE` rather than exposing them to GREEN.

The path policy also recognizes `.git` at any worktree root as administration, never source. Conventional credential paths (`.env`, `.env.*`, `.ssh`, `.aws`, `.config`, `.docker`, and `.gnupg` path components) are denied to sanitized views. If an exact PROVE candidate contains such tracked content, exact-tree assembly cannot silently omit it: supported-policy validation fails `SENSITIVE_TRACKED_PATH_UNSUPPORTED` before PROVE. Operators must keep real credentials out of Git; untracked host credentials are never materialized. Arbitrary secret content cannot be identified by filename, so the reviewed immutable baseline remains a required trust input rather than a claim of secret scanning.

```ts
type WorkspaceKind =
  | "main_view"
  | "planning_view"
  | "red_coordination"
  | "red_spec_writer"
  | "green_coordination"
  | "green_worker"
  | "scout_view"
  | "integration_input"
  | "prove_copy";

type WorkspaceAssemblyInput =
  | { kind: "approved_spec"; spec: SpecRevisionRef; captureResultDigest: Sha256 }
  | { kind: "worker_capture"; ordinal: number; captureResultDigest: Sha256;
      commit: GitOid; tree: GitOid }
  | { kind: "candidate"; candidate: CandidateRef }
  | { kind: "gate_artifact"; artifact: ArtifactRef };

interface WorkspaceSpec {
  schemaVersion: 1;
  projectId: ProjectId;
  workspaceId: WorkspaceId;
  kind: WorkspaceKind;
  owner: ExecutionOwner;
  bindingKind: ExecutionBinding["kind"] | HostStageExecutionBinding["kind"];
  configSnapshot: ConfigSnapshotRef;
  protectedLayoutDigest: Sha256;
  baseline: { commit: GitOid; tree: GitOid };
  briefDigest?: Sha256;             // Required for RED worker and every specialist.
  assignedScopeDigest?: Sha256;     // Sealed RED or trusted GREEN writer assignment.
  writeScope: RepoPath[];           // Empty except RED/GREEN writer; trusted assignment.
  parentWorkspaceDigest?: Sha256;   // Scout attenuation only.
  sourceSnapshotDigest?: Sha256;    // Exact Scout/input materialization when applicable.
  assemblyInputs: WorkspaceAssemblyInput[]; // Empty except exact host-stage assemblies.
  captureLimitsDigest: Sha256;
  createdAt: IsoDateTime;
  digest: Sha256;
}
```

For GREEN, `baseline` is the exact job target baseline and `writeScope` is the trusted worker assignment derived independently of model prose. For RED, it is the exact trusted RED base selected by Session 07; Session 05 does not choose rework/baseline policy. `assignedScopeDigest` binds the sealed RED assignment and the trusted GREEN worker assignment used by capture. A Scout spec must prove that its read set is a subset of its caller's read set and has an empty `writeScope`. Integration inputs include the approved spec and ordered worker captures; PROVE inputs include the exact candidate, approved spec, and every external gate artifact. `baseline` still names the integration target baseline or PROVE candidate's target base as appropriate, while `assemblyInputs` supplies the complete host-stage identity list.

### 4.2 Physical workspace record

```ts
type WorkspaceLifecycle =
  | "preparing"
  | "ready"
  | "active"
  | "freezing"
  | "frozen"
  | "capture_failed"
  | "exported"
  | "quarantined"
  | "removing"
  | "removed";

interface TrustedGitWorktreeAdmin {
  commonGitDir: string;       // Fixed from trusted ProjectGitRegistration.
  worktreeAdminDir: string;   // Fixed under commonGitDir/worktrees at setup.
  worktreePath: string;       // Fixed trusted host path.
  baselineHead: GitOid;       // Detached setup HEAD; capture never advances it.
  sparseRulesDigest: Sha256;
}

interface WorkspaceMaterialization {
  materializationId: string;
  kind: "sanitized_tree" | "sparse_worktree" | "scratch" |
        "integration_input" | "standalone_candidate";
  hostPath: string;
  source: { commit: GitOid; tree: GitOid } | { kind: "empty" };
  filesystemManifestDigest: Sha256;
  admin?: TrustedGitWorktreeAdmin;
}

interface WorkspaceObservation {
  retentionRevision: number;
  filesystemManifestDigest: Sha256;
  observedAt: IsoDateTime;
  stateDigest: Sha256;        // Canonical observation excluding volatile timestamp.
}

interface WorkspaceRecord {
  schemaVersion: 1;
  spec: WorkspaceSpec;
  lifecycle: WorkspaceLifecycle;
  materializations: WorkspaceMaterialization[];
  activeSandboxId?: SandboxId;
  expectedProviderId?: string;
  expectedAssignmentRevision?: number;
  observation: WorkspaceObservation;
  activeCaptureOperationId?: OperationId;
  captureOperationIds: OperationId[];
  pendingExportIds: string[];
  unknownOperationIds: OperationId[];
  lastFailure?: Failure;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}
```

`WorkspaceRecord` contains no domain state, Pi outcome, job queue, reservation, worker claim, or proof verdict. `retentionRevision` is the corresponding Plan 04 sandbox retention revision for writable bindings. It increments on every admitted write/exec and on reactivation after a freeze. `observation` is a host inventory, not live domain state.

All host paths derive from a service-owned state root outside the project checkout and every agent-readable parent:

```text
<stateRoot>/projects/<projectTag>/workspaces/<workspaceId>/<materializationId>/
<stateRoot>/projects/<projectTag>/capture-indexes/<operationId>.index
<stateRoot>/projects/<projectTag>/export-staging/<operationId>/
```

Directories are created with trusted ownership, no symlinks, and no-follow/canonical-parent checks. `ProjectGitRegistration` resolves the canonical repository and common Git directory once from the trusted project configuration before any worker exists. Worker files cannot change that registration.

### 4.3 Capture request, fence, and result

```ts
interface CaptureLimits {
  schemaVersion: 1;
  maxFiles: number;
  maxChangedFiles: number;
  maxFileBytes: number;
  maxTotalChangedBytes: number;
  maxSymlinkTargetBytes: number;
  maxManifestBytes: number;
  digest: Sha256;
}

interface CaptureRequest {
  schemaVersion: 1;
  projectId: ProjectId;
  jobId: FeatureJobId;
  kind: "red_spec" | "green_worker";
  attempt: StageAttemptRef;
  workerId: WorkerId;
  workerTaskId: TaskId;
  briefDigest: Sha256;
  assignedScopeDigest: Sha256;
  configSnapshot: ConfigSnapshotRef;
  workspaceId: WorkspaceId;
  workspaceSpecDigest: Sha256;
  mountPlanDigest: Sha256;
  policyDigest: Sha256;
  baseline: { commit: GitOid; tree: GitOid };
  captureSequence: number;       // Starts at 1 for this exact workspace.
  expectedRetentionRevision: number;
  expectedAssignmentRevision: number;
  expectedProviderId: string;
  freezeOperationId: OperationId;
  operationId: OperationId;
  captureLimitsDigest: Sha256;
  retentionRef: string;          // Trusted derived refs/espec/captures/... name.
  createdAt: IsoDateTime;        // Fixed normalized Git author/committer time.
  requestFingerprint: Sha256;
}
```

The request fingerprint covers every field except itself. Reuse with different content returns `OPERATION_ID_CONFLICT`. Capture is single-flight per workspace: a second concurrent request returns `CAPTURE_IN_PROGRESS` and is not queued. A definite validation failure closes that capture sequence. A deliberate correction/re-scan after reactivation uses the next `captureSequence`, new operation/freeze IDs, and current retention/assignment revisions while retaining the same exact attempt/worker fence; it is not an automatic business retry.

```ts
interface CaptureFence {
  schemaVersion: 1;
  jobId: FeatureJobId;
  attempt: StageAttemptRef;
  workerId: WorkerId;
  workerTaskId: TaskId;
  briefDigest: Sha256;
  assignedScopeDigest: Sha256;
  configSnapshot: ConfigSnapshotRef;
  mountPlanDigest: Sha256;
  policyDigest: Sha256;
  baseline: { commit: GitOid; tree: GitOid };
  workspaceId: WorkspaceId;
  workspaceSpecDigest: Sha256;
  captureSequence: number;
  freezeOperationId: OperationId;
  operationId: OperationId;
  requestFingerprint: Sha256;
}

type CaptureChangeKind = "add" | "modify" | "delete" | "type_change";

interface CaptureChange {
  path: RepoPath;
  kind: CaptureChangeKind;
  old?: { mode: "100644" | "100755" | "120000"; blob: GitOid; digest: Sha256 };
  new?: { mode: "100644" | "100755" | "120000"; blob: GitOid; digest: Sha256 };
}

interface ProtectedValidationEvidence {
  schemaVersion: 1;
  protectedLayoutDigest: Sha256;
  baselineProtectedTreeDigest: Sha256;
  capturedProtectedTreeDigest: Sha256;
  allowedProtectedChangePaths: RepoPath[]; // RED assigned scope only; empty for GREEN.
  physicalProtectedRecreations: [];        // Success requires the actual empty array.
  unauthorizedPaths: [];                   // Success requires the actual empty array.
  frozenManifest: ArtifactRef;
  frozenManifestDigest: Sha256;
  postCaptureManifestDigest: Sha256;       // Must equal frozenManifestDigest.
  digest: Sha256;
}

interface CaptureResult {
  schemaVersion: 1;
  fence: CaptureFence;
  outcome: "captured";
  commit: GitOid;
  tree: GitOid;
  parents: [GitOid];               // Exactly the immutable workspace baseline.
  retentionRef: string;
  changes: CaptureChange[];
  deletedPaths: RepoPath[];
  changeManifest: ArtifactRef;
  protectedValidation: ProtectedValidationEvidence;
  specRevision?: SpecRevisionRef;  // RED only; constructed by trusted host code.
  capturedAt: IsoDateTime;
  digest: Sha256;
}
```

A `CaptureResult` is host-only evidence. For RED, trusted code constructs:

- `layout = "same_repo_sparse"`;
- `revision = CaptureResult.commit`;
- `tree = CaptureResult.tree` (the complete captured repository tree);
- `digest = SHA-256` of the canonical protected-path projection of that tree, including sorted paths, absence markers, modes, and blob digests.

Worker `spec_change_draft`, `worker_claim_draft`, prose, diff names, and guessed SHAs never populate these fields. Session 06 invokes `author_red`; Session 07 owns human/RED sequencing; Session 06/07 consumes the exact `CaptureResult.fence` when constructing the accepted host-written `WorkerClaimEnvelope.capturedCommit`.

### 4.4 Workspace operations

Stage-owned setup/freeze/capture effects use accepted `OperationRecord(kind = "sandbox")`; Main/Planning/operator effects use accepted `InfrastructureOperationRecord(kind = "sandbox")`. No second operation envelope is introduced. Immutable `WorkspaceOperationDetail` complements Plan 04's detail record:

```ts
type WorkspaceOperationAction =
  | { kind: "setup"; workspaceSpecDigest: Sha256 }
  | { kind: "refresh"; previousWorkspaceSpecDigest: Sha256; newWorkspaceSpecDigest: Sha256 }
  | { kind: "freeze"; workspaceSpecDigest: Sha256; expectedRetentionRevision: number }
  | { kind: "capture"; requestFingerprint: Sha256; expectedIndexDigest: Sha256;
      expectedTree: GitOid; expectedCommit: GitOid }
  | { kind: "export"; workspaceSpecDigest: Sha256; exportManifestDigest: Sha256; retentionRevision: number }
  | { kind: "remove_host_workspace"; workspaceSpecDigest: Sha256; exportManifestDigest: Sha256; retentionRevision: number };

interface WorkspaceOperationDetail {
  schemaVersion: 1;
  operationId: OperationId;
  workspaceId: WorkspaceId;
  action: WorkspaceOperationAction;
  ownerFenceDigest: Sha256;
  createdAt: IsoDateTime;
}
```

The capture request reserves its stable operation ID before freeze. After frozen validation, the capture operation record and immutable detail persist the complete request, expected index/tree, and expected commit before the first Git object/ref mutation. Freeze has its own stable operation because accepted `SandboxManager.stop` requires one. Setup/refresh/export/removal reconcile actual postconditions rather than rerunning commands blindly.

## 5. Path, filesystem, and Git trust policy

### 5.1 One repository-path normalization

The same `RepoPathPolicy` is used for protected paths, sparse-rule generation, writer scopes, capture validation, status/diff, and future informational resource claims. It rejects:

- empty/root paths, absolute paths, `.`/`..`, repeated separators, trailing separators as a distinct identity, and platform drive/URI forms;
- NUL, newline, control characters, colon, backslash, and glob/program characters (`*`, `?`, `[`, `]`, `{`, `}`) in configured concrete paths;
- invalid UTF-8, non-NFC input, leading/trailing component whitespace, trailing dots, and case-fold/NFC collisions within any sibling set supported by the host;
- exact duplicates, redundant ancestor/descendant protected rules, overlapping RED write scopes, and ambiguous file-versus-directory rules;
- hiding the repository root, unrestricted negated globs, or a writer scope outside the role's permitted top-level class.

A protected path denotes either the exact baseline blob or the complete baseline tree below that path. Nested protected content is handled by prefix-aware tree projection. RED assignments may select concrete descendants of `specification` paths. GREEN scopes must not intersect any protected/credential path. Every comparison uses bytewise canonical path ordering after validation; there is no locale-dependent comparison.

### 5.2 Filesystem types, links, and ambiguity

Every materialization and frozen capture inventory is a no-follow walk from a trusted directory descriptor. It compares device/inode identity for the root and detects replacement/deletion. Supported source entries are directories, regular files with Git modes `100644`/`100755`, and symlinks with mode `120000`.

- Gitlinks/submodules, sockets, FIFOs, devices, and unknown types fail `WORKSPACE_FILE_TYPE_UNSUPPORTED`.
- Symlinks must be relative, within the maximum target length, and lexically contained in the visible source scope. Their resolved target may not enter protected, credential, `.git`, scratch, another mount, or an absent/outside path. Existing parents are resolved no-follow; dangling/escaping links fail setup/capture.
- A file-to-directory, directory-to-file, or symlink replacement is a `type_change` only after full validation. It must not silently hide sibling changes.
- Unexpected multiple hardlinks to changed/untracked content fail `WORKSPACE_HARDLINK_UNSUPPORTED`; capture never assumes two directory entries are independent.
- File size, changed-file count, total changed bytes, symlink target size, and manifest size are bounded by `CaptureLimits`. Overflow fails before hashing/committing the oversized content and preserves it for export.
- Case/Unicode collisions and host filesystem normalization mismatches quarantine setup rather than selecting one alias.

The VM remains the primary runtime boundary. A worker may create an escaping symlink during execution, but no protected host content is mounted to reach through it. Host inventory/capture never follows it, and validation failure preserves the evidence.

### 5.3 Trusted Git administration

`TrustedGitAdmin`:

1. Loads only the trusted `ProjectGitRegistration`; never reads a worker `.git` file to locate Git administration.
2. Uses absolute recorded common/admin/work-tree/index paths, argv arrays, bounded output/time, `GIT_TERMINAL_PROMPT=0`, `GIT_OPTIONAL_LOCKS=0`, a minimal scrubbed environment, no host SSH/config/credential inheritance, and an empty trusted hooks path.
3. Clears ambient `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_OBJECT_DIRECTORY`, `GIT_ALTERNATE_OBJECT_DIRECTORIES`, `GIT_CONFIG*`, `GIT_SSH*`, and proxy variables before installing explicit per-command values.
4. Rejects unsafe local includes, hook/filter command configuration, object alternates, replace/graft mechanisms, and unexpected repository format/extensions before worktree setup. Git replacement/graft state is not allowed to alter source identity.
5. Uses raw blob bytes for capture (`hash-object --no-filters`) and never executes project hooks, filters, merge drivers, or shell fragments. Setup records actual materialized bytes so benign Git EOL representation cannot turn every unchanged file into a phantom capture change.
6. Never invokes target update, branch switch, push, fetch from a worker, GC/prune, clean, reset, or worktree repair/removal except the separately authenticated exact operations defined below.

The main repository may advance independently. Detached worktree HEAD and capture parents remain the recorded baseline; no operation derives identity from a branch name at capture time.

## 6. Exact physical workspace and mount plans

### 6.1 Digest and ordering rules

Mount targets are fixed by binding kind and never by a brief. Targets are unique and non-overlapping. To satisfy verified SBX 0.55.0 primary-mount rules, every environment plan begins with an empty private bootstrap mount whose trusted `hostPath` and `target` are identical and which is read-write at the provider layer. Its target is outside every project/source target and is never a cwd. It contains no baseline, protected content, Git metadata, credentials, or another owner's files. For command-executing RED/GREEN/host-stage bindings it is secondary scratch with `R,W` and no `X`; for Main, Planning, GREEN coordination, and Scouts it has no access rule and the scoped environment default-denies it. No model-facing tool names it, and project/spec confidentiality and write boundaries never depend on it.

The bootstrap is `mounts[0]` and `sourceKind = "scratch"`; all remaining mounts are ordered by bytewise target. Access rules are ordered by decreasing prefix length then bytewise prefix, and longest-prefix access matching applies. A narrower access rule cannot widen a physically read-only project/source mount or expose an absent sibling. `SandboxManager` passes this exact order to SBX, so bootstrap is the provider primary and every fixed role path below is an additional mount.

`WorkspaceSpec.digest` binds exact owner, binding, baseline/tree, protected layout, source/snapshot identities, scope, brief, and limits. `WorkspaceMountPlan.digest` additionally binds ordered physical host paths, mount IDs/modes/targets, access, `workspaceId`, `sandboxId`, binding, assigned scope, and canonical cwd. `SandboxSpec.mountPlanDigest` and `ExecutionPolicySnapshot` then bind the accepted runtime exactly as in Plan 04. Any changed source/baseline/spec/gate input produces a new workspace assembly identity and mount/policy digest.

### 6.2 Binding matrix

`R` = read, `W` = write, `X` = execution below the prefix. Read-only is a write boundary only; confidentiality comes from what the host materialization contains. Every non-`none` row also includes the bootstrap mount defined in §6.1; the table lists the additional role mounts and does not repeat bootstrap access.

| Binding | Physical mounts and exact targets | Access | `canonicalCwd` |
|---|---|---|---|
| `main` | Sanitized nonprotected tree at `/project` (`sanitized_view:ro`) | `/project: R`; no W/X | `/project` |
| `planning` | Same sanitized-tree policy at `/project:ro`; effort-owned empty `/scratch` | `/project: R`; `/scratch: R,W`; no X | `/project` |
| `red_coordination` | Sanitized full source/spec tree at `/source:ro`; attempt-owned `/scratch` | `/source: R,X`; `/scratch: R,W,X` | `/source` |
| `red_worker` | Same full source/spec read view at `/source:ro`; assigned-only sparse spec worktree at `/spec`; worker `/scratch` | `/source: R,X` only; `/spec: R,W,X`; `/scratch: R,W,X` | `/source` |
| `green_coordination` | Sanitized implementation-only tree at `/source:ro`; attempt-owned `/scratch` | `/source: R`; `/scratch: R,W`; no X | `/source` |
| `green_worker` | That worker's implementation-only sparse worktree at `/workspace`; worker `/scratch` | `/workspace: R,W,X`; `/scratch: R,W,X` | `/workspace` |
| `scout` | Immutable read-only subset/snapshot at the caller's logical `/project`, `/source`, or `/workspace` target | R only; no W/X anywhere | That read root |
| Researcher `none` | No `WorkspaceSpec`, mount plan, sandbox, project cwd, or project artifact namespace | None | None |
| Host `integration` | Fresh exact input materializations under `/inputs/...:ro`; empty `/output` | Inputs R only; `/output: R,W,X` | `/output` |
| Host `prove` | Fresh standalone candidate copy at `/prove`; exact external gate inputs, if any, at `/gate:ro`; empty `/artifacts` and `/scratch` | `/prove: R,W,X`; `/gate: R,X`; `/artifacts: R,W`; `/scratch: R,W,X` | `/prove` |

Additional rules:

- Main has no Planning scratch or job mount. Planning scratch is never shared with Main, another Planning effort, a Scout, or a job.
- A05-2: after RED or GREEN worker capture, trusted code may assemble **one** fresh `red_coordination` or `green_worker` validation materialization from that exact capture for hook execution. It reuses the accepted mount/access shapes, receives a new `WorkspaceId`/`SandboxId`/mount/policy identity, records the same exact attempt/worker/brief fence, and is admitted only after the pre-capture environment is drained. It is not a new capture, worker, or retry; mutation of its expected source invalidates the hook invocation.
- RED `/source` contains the baseline specification for reading, while `/spec` is the only current writable specification view. The worker brief names exact `/spec/...` paths derived from the sealed repository scope. `/spec` physically contains no unassigned siblings.
- GREEN coordination/worker source excludes every protected/gate/mutant/credential path, untracked/ignored host content, `.git`, and harness state. Scratch is not a capture source and never contains baseline/protected material.
- A GREEN worker Scout never mounts the worker's live writable worktree. Delegation creates an immutable attenuated snapshot with a new digest/sandbox. Coordination/Planning Scouts may share a read-only sandbox only when Plan 04's exact read-boundary equality check passes; otherwise allocation gets a separate read-only sandbox or an immediate capacity error.
- Integration/PROVE are not conversation bindings. Promotion has no workspace provider entry point.

### 6.3 Sanitized Main/Planning/coordination materialization

`GitTreeMaterializer` reads the exact immutable tree through the trusted common Git directory and writes a new host directory without extracting an untrusted archive:

1. Enumerate `ls-tree -rz` recursively with strict records; reject invalid modes, duplicate/colliding paths, and gitlinks.
2. Select the role's projection: nonprotected for Main/Planning/GREEN, full source/spec but noncredential for RED, exact immutable inputs for host stages.
3. Read blobs with bounded `cat-file --batch`; write regular files and validated symlinks using no-follow descriptor-relative operations. Preserve only Git executable mode. Never consult worktree ignore files or copy untracked host files.
4. Record a canonical filesystem manifest containing every selected path, type/mode, byte length, and content digest. Compare a second no-follow read-back to that manifest before mounting.
5. Mark the host materialization immutable by convention/lifecycle and expose it only through a read-only mount. Host permissions are not relied on as the sandbox boundary.

Main/Planning refresh is an authenticated trusted operation with a newly resolved immutable baseline. It creates a new `WorkspaceId`, materialization, `SandboxId`, mount plan, policy, and assignment while retaining the same Main/Planning conversation identity. Only after the new assignment is fully verified does the trusted binding planner atomically select it for subsequent resolutions. Host reopen, Main reset, Planning reset, and TUI reconnect never trigger refresh or silently replace the current view.

### 6.4 Sparse RED/GREEN writer assembly

For each writer, `SparseWorktreeFactory` performs one stable setup operation:

1. Persist the `WorkspaceSpec`, operation envelope/detail, deterministic worktree/admin paths, baseline, and expected sparse projection.
2. Run trusted `git worktree add --detach <worktreePath> <baselineCommit>` with the fixed common repository and no branch creation. Reconcile an uncertain add through trusted worktree/admin records, never a worker pointer.
3. Before any mount, compile non-cone sparse patterns from the exact scope, apply them using explicit trusted admin/work-tree paths, and materialize the detached baseline. RED positive selection includes only assigned spec paths; GREEN selection excludes all protected/credential paths.
4. Read back the sparse patterns and trusted admin HEAD/index metadata. Their digests and baseline must equal the prepared values. Do not trust a sparse file reached through a worktree pointer.
5. Walk the complete physical tree and require exact equality with the expected projection. If sparse pattern semantics include an unassigned sibling or omit an assigned path, fail `SPARSE_PROJECTION_MISMATCH`; do not mount a broader fallback.
6. Remove the trusted worktree `.git` pointer as a setup postcondition, verify the root contains no `.git` entry, and rescan. The recorded admin remains usable only on the host.
7. Create the empty bootstrap and ordinary scratch separately, register current workspace/bootstrap/scratch retention items, commit the exact filesystem manifest and setup operation, and only then return the mount plan to `SandboxManager.prepare`.

On setup crash, recovery compares worktree registration, detached HEAD, admin path, sparse digest, pointer state, and physical manifest to determine the first unmet postcondition. A conflicting path/admin/manifest quarantines the workspace. There is no delete-and-recreate recovery and no use of a partially assembled writable view.

## 7. Trusted host Git capture

### 7.1 Admission and deterministic freeze

```text
worker finalization request
  → root activeAttempt + worker task + brief + workspace + policy all match
  → reserve the capture request/operation identity; persist the freeze operation
  → close new effect admissions for this exact assignment
  → drain admitted calls; close BridgeLease; reconcile orphan sessions
  → SandboxManager.stop(freezeOperationId, exact provider/assignment/retention)
  → provider stopped + zero sessions + no live bridge
  → frozen no-follow filesystem inventory
  → validate and persist capture operation + expected index/tree/commit
```

If drainage is uncertain, accepted Plan 04 requires microVM stop before capture. If stop/identity is uncertain, capture remains `prepared`/`unknown` and does not scan mutable content as frozen. Freeze failure preserves the workspace and does not execute the worker on the host.

Reactivation after a completed validation failure is an explicit same-attempt trusted operation. It rechecks the active fence/policy/provider, starts the same exact sandbox, increments retention revision, and admits writes only after the assignment is active. Session 07 decides whether any correction is allowed; capture code does not implement automatic rework.

### 7.2 Frozen inventory and validation

The capture coordinator performs two independent reads before object mutation:

1. **Trusted Git projection:** enumerate the baseline tree and expected sparse/scope projection using the fixed common/admin paths. Verify sparse rules and detached baseline HEAD. Do not reapply them over the workspace.
2. **Physical projection:** walk every entry, including ignored and untracked files, empty directories, deletions, recreated protected paths, and `.git` entries. Compare it with the expected baseline materialization manifest.

Construct the complete change list without `git status` or ignore filtering. A successful capture requires:

- no `.git` entry, protected/credential recreation, special file, escaping/dangling symlink, unexpected hardlink, path collision, root replacement, or over-limit content;
- every add/modify/delete/type change lies inside the exact trusted write/capture scope;
- GREEN has no protected delta and no non-workspace change; RED has no non-spec delta and no protected delta outside its assigned scope;
- ignored files receive exactly the same validation as other files; they are never silently omitted merely because `.gitignore` matches;
- the frozen root and files remain unchanged throughout hashing and at the final post-capture scan.

Failure stores a bounded redacted failure plus the frozen manifest artifact and preserves every byte. It does not delete protected recreations, reset the worktree, stage a partial subset, create an accepted commit/result, or authorize a claim/spec submission.

### 7.3 Dedicated-index tree construction

A capture index lives at the trusted operation-specific path and never shares the worker's mutable index. Its prepared baseline and expected final index digest are durable. Capture performs:

```text
GIT_DIR=<trustedCommonGitDir>
GIT_WORK_TREE=<trustedWorktreePath>
GIT_INDEX_FILE=<trustedOperationCaptureIndex>

git read-tree <baselineCommit>
for each validated change in canonical order:
  raw regular/symlink bytes → git hash-object -w --no-filters --stdin
  apply exact add/update/delete records → git update-index --index-info -z
git write-tree
```

The update script explicitly removes conflicting file/directory entries before additions and records deletions. It is derived from validated `CaptureChange[]`, not from pathspec expansion or worker input. Unchanged entries, including protected baseline blobs, come from `read-tree`; deleted in-scope entries are removed; no excluded protected deletion can be synthesized by sparse absence.

After each uncertain index step, recovery reads the actual index entries/object IDs and compares them with the durable expected before/after state:

- desired after-state present → adopt it;
- exact expected before-state present → perform that step once;
- malformed, locked by a live process, or conflicting third-party state → `CAPTURE_INDEX_CONFLICT`, retain everything, and require recovery.

A stale lock is never deleted merely because it looks old. Index/tree object writes are content-addressed, but postcondition inspection still precedes every replay. `write-tree` output must equal the independently expected final tree projection; a mismatch invalidates capture.

### 7.4 Deterministic commit and immutable retention ref

The durable `CommitTemplate` contains tree, one baseline parent, fixed name/email (`espec harness`, `espec@localhost`), `CaptureRequest.createdAt` normalized to UTC for both timestamps, and a bounded canonical message containing project/job/attempt/worker/capture sequence/operation/request digest. Trusted `GitCommitEncoder` serializes the exact commit bytes and computes `expectedCommit` before calling Git. `git hash-object -t commit --stdin` without `-w` independently checks that OID calculation.

Only then run:

```text
git commit-tree <expectedTree> -p <baselineCommit>
```

with the exact normalized metadata/message. The returned OID must equal `expectedCommit`. After an uncertain commit call, `cat-file` verifies object type and byte-equivalent headers/content; an existing exact object is adopted, a proven-absent object may be created once, and a different object at that identity is an invariant failure.

Next create the trusted per-capture ref:

```text
refs/espec/captures/<projectTag>/<workspaceId>/<captureSequence>
```

using `git update-ref <retentionRef> <expectedCommit> <zeroOid>` so creation succeeds only if absent. This ref is not a target, branch, candidate, approval, or claim. Recovery inspects it before any repeat: exact expected commit means success; absence permits the original create only when all prior postconditions hold; any other value is `CAPTURE_REF_CONFLICT` and is never overwritten. A capture whose later validation fails remains retained as unaccepted diagnostic evidence.

Finally rescan the physical tree. If it differs from the frozen manifest, the capture cannot be accepted even though its commit/ref remain retained. Only an unchanged post-scan permits the atomic capture-result/operation `committed` record.

No command writes the worktree HEAD, current branch, target ref, or worker index. `CaptureResult.parents` is exactly `[baselineCommit]`, and both tree and parent are read back from the expected commit.

### 7.5 Capture crash and late-result reconciliation

| Crash/result window | Required reconciliation |
|---|---|
| Before freeze operation commit | No writer freeze is assumed. Same request/fence replays preparation; no Git mutation occurs. |
| After effect admission closes, before bridge close/stop | Re-read lease/session/provider state; continue the same freeze operation. Never scan until stopped. |
| During/after VM stop before freeze receipt | Inspect exact provider ID, assignment, state, sessions, and retention revision; adopt stopped postcondition or reconcile accepted stop. |
| After freeze before capture-operation preparation | Revalidate the unchanged frozen inventory, then persist the same capture request and expected index/tree/commit before object mutation. No partially computed Git state is assumed. |
| During frozen inventory/hash | Discard only derived in-memory progress. Rescan unchanged frozen files; preserve source. Any changed file becomes external-modification failure. |
| During capture-index initialization/update | Compare actual trusted index with expected before/after entries; never blind-repeat an update or delete an uncertain lock. |
| During blob/tree object write | Verify expected object ID/type/content and index digest; adopt exact existing objects. |
| After tree write before commit | Recompute expected commit from durable template and verify tree; no ref/HEAD has moved. |
| During/after `commit-tree` | Adopt byte-exact expected object or create only if proven absent. Never use a worker SHA or current HEAD. |
| During retention-ref create | Require absent→expected or existing exact expected; never overwrite another value. |
| After capture, before result/operation commit | Rebuild the identical result from durable fence, manifests, changes, expected commit/tree/ref; verify final source manifest and commit the receipt once. |
| Same operation replay after receipt | Return the original result after fingerprint/fence/digest validation; no Git command executes. |
| Late old-attempt completion | Reconcile/retain only the old operation and capture ref. Root active-fence mismatch prevents a current `SpecRevisionRef` submission, claim, candidate input, or domain transition. |
| Fresh RED/GREEN retry | New attempt/task/worker/workspace/sandbox/capture identities and new baseline assignment as selected by trusted workflow. No old mount plan or capture receipt is reused as current evidence. |

A failed validation is a definite failed operation, not an unknown effect. A new capture sequence may inspect corrected content only after deliberate reactivation/freeze. Neither path deletes unaccepted work.

## 8. Host-mediated worker status and diff

### 8.1 Accepted Plan 03 amendment A05-1

Add `workspace_status` and `workspace_diff` to the exact RED-worker and GREEN-worker tool/model-tool arrays. This is an additive read-only tool-profile refinement only; it does not change the role catalog, delegation limits, `ExecutionBinding` union, mount contracts, or host capability boundary. The role-profile digests change when Phase 05.5 lands and therefore produce new execution policy snapshots for new assignments.

No other role receives these tools, and no worker receives `git`, Git plumbing, arbitrary exec-backed Git wrappers, ref/object selection, or another workspace's status.

### 8.2 Tool behavior

The trusted adapter selects the workspace from the exact current owner/worker/brief/policy fence. Inputs contain only an optional already-normalized in-scope `RepoPath` and a bounded output limit; an omitted path means the assigned scope. Host paths, revisions, refs, object IDs, `--` arguments, and workspace/sandbox IDs are not accepted.

- `workspace_status` returns bounded add/modify/delete/type-change entries, including ignored/untracked files, relative to the exact workspace baseline materialization.
- `workspace_diff` returns a bounded text diff for regular files, explicit deletion/new-file markers, and symlink target changes. Binary/oversize content receives a digest/size marker rather than raw bytes.
- GREEN output never contains protected paths/content or `.git` data. RED output is limited to its authorized assigned spec scope.
- Each read takes start/end lightweight manifests. If they differ, it returns `WORKSPACE_CHANGED_DURING_READ` without a partial diff; it does not stop the worker or blindly repeat a mutation. A later deliberate read may retry within budget.
- Read failure is infrastructure/tool failure, never a check verdict. Tool output is evidence for the model, not a captured revision or claim.

## 9. Fresh integration inputs and PROVE assembly

### 9.1 Integration input/output boundary

Session 09 owns merge/candidate construction. Session 05 supplies only a fresh host-only workspace whose `WorkspaceSpec` binds the exact target baseline, approved `SpecRevisionRef`, ordered accepted worker `CaptureResult` digests/commits, config, gate input identities needed by that stage, and integration attempt fence.

For each immutable input, the host creates a full read-only materialization from its exact Git tree at a unique target such as `/inputs/base`, `/inputs/spec`, and `/inputs/workers/<ordinal>`. `/output` begins empty. The mount plan/policy binds all input OIDs and manifests. The trusted host integration implementation may access the fixed common object database through host-only Git code; neither repository administration nor the main checkout/target ref is mounted into the sandbox.

Integration has no LLM, network, credentials, worker writable mount, or target-update capability. Changed baseline/spec/worker input or a fresh integration attempt creates a new `WorkspaceId`, assembly, sandbox, mount plan, and policy. Candidate commit/tree/parent construction and conflict policy remain Session 09.

The host makes the approved same-repo spec revision available as the immutable RED capture commit/tree/object and `SpecRevisionRef`. Later integration must verify that its candidate's protected projection equals the approved spec digest. That requirement is a handoff invariant, not permission to design merging here. GREEN never receives the spec capture commit, ref, object bundle, or materialization.

### 9.2 Standalone exact-candidate PROVE copy

`ProveWorkspaceFactory` performs a fresh setup for every exact candidate/spec/gate/attempt identity:

1. Validate the candidate commit/tree/parents and require the candidate's protected-path projection to equal the approved `SpecRevisionRef.digest`. Validate all gate/mutant inputs against `ProtectedLayout`.
2. Initialize a new host staging repository and fetch only the exact candidate at depth one from the trusted common Git directory using a fixed local-transport argv policy. Detach `HEAD` at that candidate and materialize its complete exact tree, including approved protected content.
3. Remove `FETCH_HEAD`, `ORIG_HEAD`, refs/reflogs, remotes, sample hooks, host-path configuration, and any alternates. Retain detached `HEAD` and `.git/shallow` containing exactly the candidate OID. Set a minimal fixed local config with no include, remote, credential helper, hook, filter, or object-directory indirection.
4. Compute the expected object set as the candidate commit plus every tree/blob reachable from its tree, excluding parent commits. Compare it with `cat-file --batch-all-objects`; any parent, unrelated ref object, or extra object fails `PROVE_OBJECT_CLOSURE_MISMATCH`. Read back `HEAD`, shallow marker, tree, index, and physical manifest and require exact candidate identity.
5. Mount only this disposable copy and exact gate/artifact/scratch paths. It is writable so ordinary project checks can run, but its `.git` has no host authority and cannot mutate the common repository.
6. Before execution, verify the external trusted initial manifest. After execution, compare all tracked source paths and the complete physical source tree against that manifest using trusted candidate objects, not the copy's potentially modified `.git` or `git status`.

Tracked changes, unexpected files outside declared build-output/scratch locations, deleted source, type changes, or candidate/spec/gate mutation invalidate the proof run. The source is not cleaned and rerun as though the first run were valid. Build outputs allowed by Session 06/09 contracts go to `/artifacts` or declared scratch; logs/artifacts receive Plan 04 retention items.

The exact candidate remains `HEAD` for Git-dependent checks, with a one-commit shallow history. Tests requiring full historical parents, other branches, submodules, or network remotes are unsupported and fail explicitly rather than receiving unrelated repository history. Any changed candidate/spec/gate/input identity creates a new PROVE `WorkspaceId`; a PROVE retry uses a fresh copy even for the same candidate. Proof lifecycle, verdicts, and proof-record persistence remain Sessions 06/09.

## 10. Retention, export, recovery, and cleanup

### 10.1 Registration and revision rules

Before a workspace can be mounted, `WorkspaceRetentionService` registers its source worktree/materialization, bootstrap, and scratch as Plan 04 `RetentionItem`s at the current retention revision. Capture adds frozen/change manifests, capture result, commit/tree/ref identity, and capture log requirements. Command logs/spills/artifacts remain Session 06 items under the same manifest.

Every later admitted write/exec or reactivation increments retention revision and invalidates older exports for removal purposes. A capture/export itself registers its new evidence before an old manifest can authorize cleanup. Ordinary terminal handling closes/revokes/stops but does not delete any host workspace, capture ref, Git object, export, log, artifact, or audit record.

### 10.2 Snapshot and deletion-preserving export

A workspace export is a complete current snapshot, not a list of newly created files:

- full canonical path/type/mode/content manifest, including empty-directory metadata where relevant;
- every current content blob, digest- and size-verified through accepted `ArtifactExportSink`;
- explicit `deletedPaths` relative to the baseline and previous export, so restoring the snapshot cannot silently resurrect deleted work;
- accepted capture commits/trees/parents/retention refs and change manifests;
- separate unclaimed/failed-validation/external-change sections that never become accepted commits or claims;
- the exact workspace spec, retention revision, frozen observation, and prior export digest if any.

Each item is staged in a fresh trusted host temporary directory outside every writable mount. Export requires the exact stopped/frozen identity and no active bridge. Partial blobs/items remain pending after interruption; replay verifies existing immutable content by digest and never overwrites a different artifact. The manifest becomes complete only when every item and deletion record is durable and read back.

Unclaimed or externally changed content may be exported as unaccepted retained work, but it cannot be laundered into a capture commit. Host-workspace removal additionally requires deliberate operator confirmation naming the export digest and the presence/count/digest of unaccepted changes. This confirmation does not waive export.

### 10.3 External modification, deletion, and recovery

While a workspace is stopped/frozen, its physical manifest must equal its last accepted observation. Before reactivation, export, capture finalization, or removal, the host rescans it. Any unexpected delta returns `WORKSPACE_EXTERNALLY_MODIFIED`; root/admin replacement or absence returns `WORKSPACE_MISSING`/`WORKSPACE_IDENTITY_MISMATCH`.

During an active worker lease, trusted host code never mutates the worktree. All in-scope deltas found at freeze are treated as unclaimed worker-workspace changes until validated; out-of-scope deltas fail capture. Host filesystem attribution inside an external process that concurrently writes an active mount is not guessed: unexpected sessions, stopped-state deltas, and post-freeze deltas quarantine, and no content is attributed to a model claim without the exact capture fence.

Recovery never silently recreates a missing/mismatched writable view:

1. Stop new resolutions for the affected assignment and preserve durable records.
2. If the exact path remains, freeze and inventory it read-only/no-follow, then export all recoverable claimed and unclaimed content.
3. Reconcile prepared/unknown setup/freeze/capture/export operations by their original postconditions.
4. Require an authenticated repair/new assignment with new `WorkspaceId`/`SandboxId` for subsequent work. The accepted root/operator workflow alone decides any business retry.
5. Keep the old workspace, capture refs, exports, and failure history until their own export/remove preconditions are met.

### 10.4 Separate sandbox and host-workspace removal

Accepted `SandboxManager.remove` destroys only the exact exported provider sandbox and never implicitly deletes host workspaces or Git/audit state. Host-workspace removal is a separate authenticated `remove_host_workspace` operation requiring:

- exact workspace/spec/provider identity, current retention revision, and current complete export manifest;
- no active job/stage/worker/Main/Planning lease, bridge/session, capture, prepared/unknown operation, or pending export;
- a final unchanged frozen manifest and explicit acknowledgement of any unaccepted-content section;
- stopped/removed dependent sandbox as required by the cleanup sequence.

Only then may trusted code unregister/remove the exact worktree/materialization using fixed host paths. Reconcile registered admin/path absence before committing removal. Capture retention refs, exported content, operation history, approvals, proofs, and audit entries are not deleted by this operation. External absence is quarantine, never an implicit cleanup receipt.

## 11. Required sequences

### 11.1 Setup and agent writes

```text
trusted owner/binding/brief
  → validate same_repo_sparse + exact active fence
  → WorkspaceSpec + ProtectedLayout + operation prepared
  → sanitized tree OR sparse worktree + pointer removal + manifest
  → RetentionItems + WorkspaceMountPlan.digest
  → SandboxSpec/ExecutionPolicySnapshot + accepted SandboxManager
  → scoped environment admitted
  → worker writes only physical writable view
  → every effect carries exact attempt/task/worker/operation/policy fence
```

### 11.2 Capture, failed validation, and retry

```text
worker done
  → close admissions → drain/close bridge → stop VM
  → frozen full inventory
  → validation failure?
       ├─ yes: retain manifest/content + failed operation; no accepted commit/claim
       │        optional deliberate reactivate → new retention revision/capture sequence
       └─ no: dedicated index → tree → deterministic commit → retention ref
               → unchanged post-scan → CaptureResult + committed operation
               → host spec/claim finalization only for the same active fence

business retry
  → fresh attempt/task (+ fresh RED worker task)
  → fresh workspace/sandbox/mount policy/capture operations
  → old late capture retained as history only
```

### 11.3 Export and cleanup

```text
terminal/pause/cancel/recovery
  → root drains/fences work
  → close bridge/revoke/stop; preserve everything
  → freeze current revision → export full snapshot + deletions + unclaimed content
  → interrupted export leaves pending items; replay verifies by digest
  → authenticated sandbox remove only after current complete export
  → separately authenticated host-workspace remove with final unchanged scan
  → capture refs/artifacts/audit/history remain
```

## 12. Attack, crash, and retention matrix

Every row also asserts no host fallback, no `separate_package`/sparse downgrade, no unauthorized root/domain transition, and no cleanup of unexported work.

| Attack/failure | Required assertion |
|---|---|
| `rg -uuu`, `find`, direct protected guesses | Main/GREEN find no protected/spec/gate/mutant marker in mounted or guessed guest paths. RED sees only authorized source/spec. |
| Absolute/traversal/URI/backslash paths | Rejected by shared path policy and scoped env; no alternate host path is constructed. |
| Parent/source mounts, bootstrap guesses, and `/run/sandbox/source` | No main checkout, repository parent, host state parent/siblings, other project, or clone-mode source mount exists. The one empty bootstrap mount reveals no sibling paths/content. |
| Worktree `.git` pointer/history | Pointer is absent before mount; `git status` cannot discover host history. Host capture still uses explicit admin paths. |
| `.git` directory/file recreation or redirection | Frozen inventory rejects and retains it; capture never resolves it. |
| Sparse-checkout manipulation | Worker cannot reach host sparse admin. Host validates exact sparse digest/projection and fails on mismatch. |
| Alternate object directories/environment Git config | Scrubbed explicit host environment; no alternates/replacements/grafts/credential helpers; sandbox has no host object DB. |
| Host admin path tampering | Fixed registration plus no-follow identity checks; conflict quarantines, never redirects capture to another repo/ref. |
| Protected directory recreation | Detected before any sparse reapply/staging; capture fails and all recreated content remains for export. |
| Nested protected paths/file-to-directory changes | Prefix-aware projection detects every entry/type change; no sibling disappears unnoticed. |
| Symlink escape/recreated symlink | Runtime has no protected target to reach; host no-follow validation rejects absolute/escaping/dangling links. |
| Hardlink/special-file cases | Changed/untracked hardlinks and all special types fail closed; no device/FIFO/socket capture. |
| Untracked/ignored canaries and secrets | Host baseline views exclude host untracked/ignored files; worker-created ignored/untracked files appear in inventory/status/capture validation. |
| Case/Unicode ambiguity | Non-NFC/case-fold collisions and host normalization mismatches fail before mount/capture. |
| Oversize/many-file capture | Limits fail before accepted commit; complete content remains pending export. |
| RED orchestration shell write | `/source` is RO and only scratch is writable; no writable `/spec` mount exists in coordination. |
| RED worker unassigned spec/implementation write | Source is RO; `/spec` physically contains only assigned scope; capture also rejects any out-of-scope delta. |
| Second/replacement RED writer in one attempt | Owner/fence/admission rejects it; A03-1 bound remains exactly one worker. |
| Two concurrent GREEN writers | Distinct host worktrees, sandboxes, provider/env IDs, manifests, and captures; canary writes never cross. |
| Scout reuses worker environment | Rejected structurally. Scout receives only a new read-only attenuated snapshot or exact shared coordination read view. |
| Capture during active writes | Cannot enter frozen scan until admission closes, bridge drains/closes, and exact VM is stopped. |
| External modification/deletion while frozen/stopped | Manifest/root mismatch quarantines; no accepted result/recreation/removal. |
| Unclaimed deletion | Explicit deletion appears in capture or unaccepted export manifest; restore/export cannot resurrect it silently. |
| Failed validation | No accepted result/claim/spec; full workspace and any diagnostic capture object/ref retained. |
| Export interruption | Verified completed items replay by digest; incomplete manifest/items remain pending; removal refused. |
| Cleanup before complete export | `EXPORT_REQUIRED`; ordinary stop remains non-destructive. |
| Capture index/tree/commit/ref/result crashes | Section 7.5 postconditions produce exactly one accepted deterministic result or a preserved recovery state, never a blind repeat. |
| Late worker/capture after fresh attempt | Old operation may reconcile as history; active fence prevents current spec/claim/candidate use. |
| PROVE source/gate mutation | Trusted before/after manifests invalidate proof; mutable copy `.git` is not trusted. |
| Missing/mismatched workspace or sandbox | Quarantine + salvage/export + explicit new identity; never silent recreation or host execution. |

## 13. Implementation phases

### Phase 05.1 — Workspace contracts, path policy, and same-repo fixtures

**Objective:** Implement strict specs/layout/path validation and host fixture repositories without creating sandboxes.

**Dependencies:** Accepted Plans 01–05; Phase 01.1 contract tooling and Phase 04.2 operation/record helpers.

**Modules/files:**

- `packages/workspace/src/{contracts,repo-paths,protected-layout,workspace-spec,digests}.ts`.
- `packages/workspace/src/git/{registration,environment,tree-reader}.ts`.
- `packages/workspace/test/{paths,layouts,contracts}.test.ts`.
- `fixtures/workspace/{same-repo-sparse,separate-package}/` and serial fixture protected-path update.

**Ordered steps:**

1. Implement all §4 schemas, canonical vectors, owner/fence compatibility, and strict `same_repo_sparse` policy validation.
2. Implement path normalization, collision/overlap detection, protected tree projection, gate-path completeness, and fixed credential classification.
3. Implement trusted project Git registration and scrubbed argv/environment helpers with fake Git ports.
4. Build real temporary Git fixtures with `spec` and nested protected content, `hooks`/mutant canaries, two implementation areas, tracked modes/symlinks, untracked/ignored secrets, `.git` file pointers, type replacements, case/Unicode cases, and large files.
5. Recognize the separate-package fixture and prove rejection occurs before any filesystem/Git/SBX mutation.
6. Update fixture config to protect `spec` and `hooks`; document that later gate/mutant inputs must remain under protected paths.

**Acceptance:** Every invalid/ambiguous path and unsupported layout fails with a stable code; protected projections include nested content and exact modes/digests; fixture untracked secrets never enter an immutable tree projection; no host path comes from a brief/tool.

**Fixtures/docs:** Contract examples/digest vectors, attack fixture builder, protected-layout operator guide.

**Explicit non-goals:** Real mounts, separate-package execution, capture, candidate/proof logic.

**Handoff:** Tested path/layout/spec contracts and real temporary repositories for materialization.

### Phase 05.2 — Main/Planning sanitized views and refresh boundaries

**Objective:** Assemble immutable sanitized read views and independent Planning scratch with replay-safe refresh.

**Dependencies:** Phase 05.1 and accepted Plan 04 mount/sandbox fakes.

**Modules/files:**

- `packages/workspace/src/{tree-materializer,filesystem-manifest,main-planning-provider,refresh}.ts`.
- `packages/workspace/test/{sanitized-views,refresh,reopen}.test.ts`.

**Ordered steps:**

1. Implement no-follow immutable tree materialization, link/type validation, and manifest read-back.
2. Implement the SBX primary bootstrap plus Main/Planning physical plans, persistent conversation-independent assignments, and scratch ownership.
3. Implement explicit refresh with new IDs/digests/assignments and old-view retention.
4. Inject setup/refresh crashes and host path replacement; reconcile without in-place rewrites.
5. Run real SBX create/inspect and read/search/list tests, including primary-mount constraints, `rg -uuu`, `find`, symlink following, and guessed alternate/bootstrap paths.

**Acceptance:** Main and Planning cannot read protected/credential/untracked canaries or each other's scratch; Main reset and host reopen retain the exact view; refresh changes mount/policy digests and never mutates an existing mount; no job lifecycle is affected.

**Fixtures/docs:** Sanitized-view canaries, refresh/recovery runbook, real SBX 0.55 evidence.

**Explicit non-goals:** Main/Planning conversation behavior, plan approval/start, writable project views.

**Handoff:** Reusable immutable materializer and Main/Planning `WorkspaceProvider` paths.

### Phase 05.3 — RED/GREEN/Scout physical plans and concurrent isolation

**Objective:** Implement non-overlapping RED writer separation, GREEN sparse worktrees, and Scout attenuation with real leakage tests.

**Dependencies:** Phases 05.1–05.2 and Phase 04.4 resolver/bridge.

**Modules/files:**

- `packages/workspace/src/{sparse-rules,sparse-worktree-factory,worker-provider,scout-provider}.ts`.
- `packages/workspace/test/{sparse-setup,red-boundary,green-isolation,scout}.test.ts`.
- `packages/workspace/test/conformance/sbx-0.55-workspaces.test.ts`.

**Ordered steps:**

1. Implement sparse-rule compilation/application, exact physical projection checks, admin registration, pointer removal, bootstrap/scratch setup, and setup reconciliation.
2. Implement RED coordination/worker plans and sealed assigned-scope digest validation with no overlapping targets.
3. Implement GREEN coordination and fresh per-worker plans/sandboxes; compose two concurrent writers.
4. Implement Scout immutable snapshots/subset proofs and worker-sandbox prohibition.
5. Exercise every filesystem/Git attack row through real `ExecutionEnv` calls and shell-capable roles.

**Acceptance:** RED coordination cannot write source/spec; one RED worker writes only assigned `/spec` paths and sees no unassigned writable sibling. Two GREEN workers modify disjoint physical worktrees concurrently and cannot read protected/gate/credential/history/other-worker canaries. Scouts cannot write/exec/broaden. No nested mounts or host fallback are used.

**Fixtures/docs:** RED/GREEN/Scout mount-plan vectors, real SBX attack evidence, sparse edge-case corpus.

**Explicit non-goals:** Worker assignment/orchestration policy, capture/claim/proof, overlapping mounts, standalone GREEN Git.

**Handoff:** Verified writable workspaces and frozen-inventory inputs for capture.

### Phase 05.4 — Trusted host capture and complete crash reconciliation

**Objective:** Implement freeze, full inventory, scope/protected validation, deterministic commits/refs, and restart-safe results on real temporary Git repositories.

**Dependencies:** Phase 05.3; accepted Plan 02 effect operations and Plan 04 stop/bridge reconciliation.

**Modules/files:**

- `packages/workspace/src/capture/{coordinator,freeze,inventory,validate,index,commit-template,reconcile}.ts`.
- `packages/workspace/src/git/{object-writer,commit-tree,retention-refs}.ts`.
- `packages/workspace/test/capture/{validation,determinism,crashes,late-effects}.test.ts`.
- Real temporary-host-Git conformance suite with injected operation boundaries.

**Ordered steps:**

1. Implement exact admission, stable freeze/capture operations, bridge/effect drainage, VM stop, and reactivation revisions.
2. Implement no-follow full inventory, baseline comparison, ignored/untracked/deletion/type detection, protected/scope/link/type/limit validation, and manifest artifacts.
3. Implement dedicated-index updates, expected index/tree/commit encoding, object verification, create-only retention refs, and final unchanged scans.
4. Implement `SpecRevisionRef` construction and exact capture-fence outputs for later host claim envelopes.
5. Inject crashes before/during every §7.5 boundary and reconcile after process restart; then run the same cases against real Git.
6. Exercise external modifications, failed validation/correction sequences, late old-attempt completion, and fresh RED/GREEN retries.

**Acceptance:** Captured commit/tree/parents and spec digest are deterministic and byte-verified; protected baseline content survives GREEN captures, deletions are represented, worker SHAs/prose have no authority, every crash reconciles without blind index/commit/ref repetition, and no late capture crosses a fresh fence. Real temporary-repository tests pass before the serial fixture can use capture.

**Fixtures/docs:** Capture request/result vectors, Git command traces with safe paths redacted, crash matrix/runbook.

**Explicit non-goals:** `author_red`, claim verdicts, integration merging, target/candidate refs, domain transitions.

**Handoff:** Immutable accepted capture results and retained unaccepted changes for Sessions 06–07.

### Phase 05.5 — Host-mediated status/diff and concurrent worker ergonomics

**Objective:** Implement accepted A05-1 read tools without standalone Git and prove read consistency under concurrent writes.

**Dependencies:** Phases 05.3–05.4 and accepted Plan 03 tool adapters.

**Modules/files:**

- `packages/workspace/src/inspection/{status,diff,snapshot-read}.ts`.
- `packages/workspace/src/tools/{workspace-status,workspace-diff}.ts`.
- `packages/workspace/test/{inspection,role-profiles,concurrent-readers}.test.ts`.

**Ordered steps:**

1. Implement bounded baseline-relative status/diff, deletion/binary/symlink markers, output redaction, and path scoping.
2. Add the exact RED/GREEN worker tool entries and regenerate role/profile/policy digest fixtures under A05-1.
3. Implement start/end manifest consistency and `WORKSPACE_CHANGED_DURING_READ` behavior.
4. Run two active workers plus Scouts and hostile path/revision/other-workspace requests.

**Acceptance:** Workers can inspect only their assigned actual changes, ignored/untracked/deleted files are visible, changing reads never return partial authority, and no protected/Git/Host data or other workspace is exposed. No standalone Git capability appears in resolved tools.

**Fixtures/docs:** Tool schemas/output examples, updated role matrix/profile digest vectors.

**Explicit non-goals:** Arbitrary diffs/refs, in-sandbox Git, claim acceptance, automatic retries/rework.

**Handoff:** Narrow worker inspection tools for Session 07 orchestration.

### Phase 05.6 — Fresh integration inputs and standalone PROVE copies

**Objective:** Implement exact host-stage input plans and isolated exact-candidate copies with source-mutation detection.

**Dependencies:** Phases 05.1–05.4 and accepted host-stage resolver bindings.

**Modules/files:**

- `packages/workspace/src/{integration-input-factory,prove-workspace-factory,prove-object-closure,source-mutation-detector}.ts`.
- `packages/workspace/test/{integration-inputs,prove-assembly,prove-mutation}.test.ts`.
- Real Git/SBX host-stage conformance fixtures.

**Ordered steps:**

1. Implement integration input identity binding, read-only materializations, empty output, and no-network/no-credential policy.
2. Implement depth-one exact-candidate staging, detached HEAD/shallow marker, config/ref/remote/reflog/hook cleanup, and object-closure equality.
3. Verify candidate protected projection equals the approved spec digest before mounting.
4. Implement trusted before/after source/gate manifests, allowed output paths, and mutation invalidation without trusting copy Git state.
5. Test Git-dependent checks, changed input identities, fresh retries, parent/history absence, source deletion/type changes, and artifact retention.

**Acceptance:** `HEAD` and tree equal the exact candidate, approved specs are present, parent objects/unrelated refs/remotes/alternates are absent, Git-dependent checks work in the supported shallow model, any source/spec/gate mutation invalidates the run, and no GREEN workspace is reused.

**Fixtures/docs:** Integration/PROVE mount-plan and object-set vectors, standalone-copy limitations and mutation runbook.

**Explicit non-goals:** Merge/candidate construction, hook/check verdicts, proof persistence, promotion/CAS.

**Handoff:** Fresh trusted host-stage environments for Sessions 06/09.

### Phase 05.7 — Export-first cleanup and external-change recovery

**Objective:** Complete workspace retention/export/removal and recovery without loss of claimed or unclaimed work.

**Dependencies:** Phases 05.1–05.6, Phase 04.6 lifecycle, and strict fake Session 06 `ArtifactExportSink`.

**Modules/files:**

- `packages/workspace/src/retention/{items,snapshot-export,deletions,recovery,remove}.ts`.
- `packages/workspace/test/{export,recovery,remove,serial-retention}.test.ts`.
- Export manifests, interruption fixtures, and operator recovery documentation.

**Ordered steps:**

1. Register workspace/capture/scratch requirements and retention revisions before activation and after every later effect.
2. Implement full snapshot/deletion/unaccepted-content export with digest-verified replay and interrupted-item reconciliation.
3. Implement external modification/deletion quarantine, read-only salvage, and explicit new-identity repair.
4. Implement separate authenticated sandbox/host-workspace removal preconditions and exact postcondition reconciliation.
5. Compose Main, independent Planning, RED coordination + one worker, GREEN coordination + two workers, Scout, integration, and PROVE retention in the serial infrastructure fixture.
6. Inject capture/export/remove crashes, late writes, failed validation, unclaimed deletions, and cleanup-before-export across restart.

**Acceptance:** No terminal/reset/disconnect path deletes work; every unclaimed change/deletion/log/capture requirement survives until complete current export; removal cannot occur with pending/unknown items or a changed final manifest; host capture refs/artifacts/audit remain after physical cleanup; no recovery silently recreates or falls back.

**Fixtures/docs:** Export/deletion vectors, salvage and authenticated removal runbook, serial retention acceptance evidence.

**Explicit non-goals:** Artifact/check schema ownership, automatic retention deletion, audit erasure, operator transport/TUI.

**Handoff:** Complete workspace lifecycle for Session 06 artifact/hook integration and Session 12 end-to-end verification.

## 14. Traceability and completion boundary

### 14.1 Planning invariants

| Invariant | Session 05 enforcement |
|---|---|
| Serial MVP | No workspace scheduler, queue, reservation, cross-job sharing, or automatic admission. |
| Independent Main/Planning | Immutable sanitized views, independent scratch/lifetimes/refresh, no job ownership or reset side effects. |
| Root-owned domain state | Infrastructure/evidence records only; capture never writes application state or releases the slot. |
| Fresh attempt/task/worker fencing | Exact owner/brief/workspace/operation/capture identities; fresh retry workspaces; late results historical only. |
| Accepted SBX/`ExecutionEnv` contracts | Digest-bound mount plans feed Plan 04; no direct provider bypass or new agent environment kind. |
| `same_repo_sparse` only | Separate package fails explicitly; no silent alternate layout. |
| Protected content absent from GREEN | Sanitized/sparse physical projections, no `.git`, alternate mounts, live Scout worker views, or spec capture bundle. |
| RED coordination/worker split | Non-overlapping RO source and assigned-only writer mounts in separate sandboxes. |
| Concurrent GREEN isolation | Fresh worktree/sandbox per exact worker task with two-writer real conformance. |
| Trusted deterministic Git capture | Fixed admin paths, frozen inventory, dedicated index, expected tree/commit/ref, no target/HEAD update. |
| Crash reconciliation | Stable operation identities and actual postconditions at every setup/freeze/index/object/commit/ref/result/export boundary. |
| Preservation/no host fallback | Failed validation and external changes remain retained; export precedes removal; every provider failure fails closed. |

### 14.2 Explicit later-session owners

- **Session 06:** `author_red`, `claim_green`, `full_prove`, check/verdict/claim internals, artifact store/log export implementation, and hook execution.
- **Session 07:** Human/RED collaboration, actual worker assignments, GREEN orchestration, claim handoff, correction/rework policy.
- **Session 08:** Post-MVP concurrent FeatureJobs, reservations, and admission; unchanged here.
- **Session 09:** Merge/candidate construction, complete proof persistence, fast-forward-only promotion, and candidate protected-tree verification implementation.
- **Sessions 10–11:** Authenticated transport, operator workflows, and TUI rendering.
- **Session 12:** Final real-fixture certification and dependency-ordered delivery plan.

### 14.3 Completion check

This accepted plan supplies:

- Strict versioned workspace/layout/capture contracts and one path policy shared by mounts, scopes, capture, inspection, and future claims.
- Exact non-overlapping physical mount matrices for every accepted environment binding, no plan for Researcher `none`, and digest-linked refresh/retry behavior.
- Physically absent protected content for Main/GREEN, separate RED coordination and one assigned RED writer, attenuated Scouts, and two isolated concurrent GREEN writers.
- A deterministic host-only capture protocol that freezes the VM, inventories ignored/untracked/deleted/recreated content, rejects unsafe changes without deleting them, uses fixed Git administration and a dedicated index, and reconciles every object/index/commit/ref/result crash.
- Fresh host-only integration inputs and a standalone exact-candidate PROVE copy with no unrelated Git authority and trusted mutation detection.
- Export-first snapshot/deletion retention, external-change salvage, separate sandbox/host cleanup, and seven independently testable phases with fake and real Git/SBX gates.

Approval of this plan does not approve hook/claim semantics, RED/GREEN workflows, merge/proof/promotion internals, concurrent FeatureJobs, transport, or TUI behavior, and does not change the accepted serial/root-owned/human-controlled MVP architecture.
