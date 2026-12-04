# Plan 06 — Project hooks, checks, and artifacts

> **Status:** Accepted, including Plan 04/05 amendment A04-1/A05-2
> **Session:** 06 — Project hooks, checks, and artifacts
> **Accepted foundations:** [`01-mvp-and-domain.md`](01-mvp-and-domain.md), including A02-1; [`02-durable-state-and-tasks.md`](02-durable-state-and-tasks.md), including A03-1; [`03-agents-main-and-context.md`](03-agents-main-and-context.md), including A05-1; [`04-sandbox-runtime.md`](04-sandbox-runtime.md); and [`05-workspaces-and-git.md`](05-workspaces-and-git.md)
> **Prior handoff:** [`../handoffs/05-to-06.md`](../handoffs/05-to-06.md)
> **Accepted amendment:** A04-1/A05-2 adds sequential post-capture RED/GREEN validation materializations for hook execution; it does not change accepted mount, access, or capture contracts
> **Next:** [Handoff to session 07](../handoffs/06-to-07.md)
> **Verified execution/workspace contracts consumed:** SBX **0.55.0**, `@earendil-works/pi-env` **1.7.0**, local Git **2.56.1**, and accepted Plans 04–05
> **Scope rule:** This plan defines project-hook protocols, trusted check execution, evidence normalization, artifact retention, and replay recovery. It does not implement RED/GREEN orchestration, human approval, candidate construction, final proof persistence/lifecycle, promotion, transport, or TUI behavior.

## 1. Decisions, rationale, and preserved architecture

### 1.1 Decisions preserved

- The MVP remains serial: one non-terminal FeatureJob per project, no start queue, and parallel writers only inside GREEN. Hook capacity is an immediate infrastructure error, never another scheduler or admission mechanism.
- The root workflow alone writes `FeatureJobApplicationSnapshot` and domain transitions. Hooks, check adapters, workers, artifact writers, and hook runners produce evidence only. None can set `red_approval_pending`, `green_active`, `proved`, `needs_human`, or any other domain state.
- Every retry has a fresh `AttemptId`, attempt number, Pi `TaskId`, and attempt-scoped operations. RED retry also has a fresh RED worker task. Every invocation, check run, artifact, and result binds the exact attempt/task plus worker/brief/result identities where applicable.
- Accepted SBX/`ExecutionEnv`, scoped mount/policy, host-only PROVE binding, `WorkspaceSpec`/`WorkspaceMountPlan`, `CaptureRequest`/`CaptureResult`, and retention/export contracts remain mandatory. There is no host shell, `NodeExecutionEnv`, main-checkout, weaker-mount, or silent layout fallback.
- RED and PROVE receive only authorized protected inputs. GREEN receives no protected specification, gate/mutant content, credential, unrelated Git identity, raw RED/PROVE diagnostic, or other worker's namespace.
- Trusted host capture alone supplies `SpecRevisionRef` and `WorkerClaimEnvelope.capturedCommit`. Worker prose, a guessed OID, a hook report, and an artifact name are never source identity.
- RED approval and promotion remain separate authenticated exact-subject human decisions. No hook request or response contains an approval capability, and no hook output constructs an `ApprovalDecision` or promotion record.
- Ordinary terminal handling stops rather than deletes. Every request, report, log, spill, artifact, and diagnostic participates in the current Plan 04/05 retention revision and complete export before removal.

### 1.2 Session 06 decisions

1. **Use a two-phase executable contract.** A configured `HookRef` runs once as a manifest-producing planner inside its accepted scoped environment. It emits no verdict. Trusted host code validates its manifest, executes each declared check directly through `ScopedExecutionEnv`, collects a strict per-check observation, recomputes artifact identities, and constructs the authoritative normalized result.
2. **Use argv JSON, not shell or MCP.** Hooks and checks are argument vectors with host-selected cwd/environment. Version 1 has no shell program strings, MCP dependency, dynamic tool discovery, arbitrary host/environment inheritance, or model-selected command/cwd. Project code still runs inside the sandbox and remains untrusted.
3. **Require machine observations for authoritative checks.** Exit status alone is insufficient: an empty suite, setup failure, and assertion failure are different. Every required check must write exactly one valid `CheckObservation`; a required pass also requires nonzero executed tests/check units and no skipped units.
4. **Run `author_red` against a post-capture exact RED view, `claim_green` against each post-capture exact worker view, and `full_prove` against the accepted fresh PROVE copy.** Hook execution never reuses a mutable pre-capture coordination view as evidence.
5. **Make `claim_green` nonsecret project code.** Its executable and working directory must be outside protected/gate-internal paths because it executes in a GREEN validation view. `author_red` and `full_prove` remain protected. A project that hides `claim_green` from GREEN is unsupported and fails before execution rather than receiving a privileged bypass.
6. **Treat all hook and check processes as non-idempotent unless a definite completion is already durable.** Stable identities make records replayable; they do not make an arbitrary process safe to repeat. An uncertain spawn/exit/output/artifact outcome is reconciled by postcondition and is never blind-repeated.
7. **Use one content-addressed host artifact store with separate ownership metadata and explicit grants.** Store keys are derived, not capabilities. Artifact reads reauthorize the `ArtifactId` and audience on every call. Raw diagnostics default to host/stage-only visibility; GREEN receives host-constructed safe outcomes, not raw hook text.
8. **Normalize assertion, contract, timeout, cancellation, and infrastructure outcomes separately.** A failed assertion can be a meaningful RED/GATE result. Invalid hook JSON, missing/malformed evidence, timeout, skip, flaky behavior, source mutation, and infrastructure failure cannot become success.
9. **Keep authoritative aggregation in the host.** `RedEvidence`, accepted `WorkerClaim`/`WorkerClaimEnvelope`, `GreenHandoff`, `GateReport`, and `ProofRecord` are host-constructed. A hook response has no `approved`, `proved`, `claimId`, `candidate`, `proof`, `domainState`, or `promote` field.

### 1.3 Accepted amendment A04-1/A05-2 — sequential post-capture validation materialization

The accepted workspace shapes are sufficient, but hook validation needs an exact captured source rather than a stale pre-capture coordination view. This plan therefore makes the following lifetime clarification without changing any accepted contract shape or access rule:

- After RED capture and drainage of the old coordination handle, the RED stage may assemble a new `red_coordination` workspace from the exact `CaptureResult.commit/tree`. It uses the accepted full source/spec read-only mount plus scratch, a new `WorkspaceId`/`SandboxId`/mount/policy identity, and the same exact RED attempt fence. The old workspace is stopped and retained.
- After GREEN worker capture, trusted finalization may assemble a new `green_worker` validation workspace from that worker's exact capture, excluding protected content exactly as in Plan 05. It has a new workspace/sandbox/mount/policy identity but the same worker/task/brief/result fence. It is not a new worker, capture, business retry, or replacement writer.
- At most one active environment exists for an owner/binding at once. The pre-capture environment is drained before its validation successor is admitted. Hook validation source is expected to remain unchanged; any mutation invalidates the invocation rather than being folded into the capture.
- Plan 05's standalone `prove_copy` remains unchanged and fresh for every PROVE attempt. No integration, candidate, or additional host-stage binding is introduced.

This is a sequential validation-materialization rule, not authority to reuse an old capture for a fresh attempt. If this clarification had not been accepted with Plan 06, the hook placement requirement would be unsatisfied and implementation would have to stop rather than execute hooks in a stale or host environment.

### 1.4 Rejected alternatives

- **A hook returns `proved`/`approved` and the host copies it:** rejected; reports are untrusted evidence and cannot establish authority.
- **The hook privately runs all checks and merely reports their results:** rejected for authoritative checks; the host must execute the exact manifest and reconcile process/report/artifact postconditions itself.
- **Exit-code-only checks:** rejected for required evidence because zero can hide an empty/filtered suite and nonzero can mean setup or infrastructure failure.
- **A general Node plugin loaded into the host process:** rejected; it would execute untrusted project code on the host and bypass SBX policy.
- **Shell command strings, MCP servers, or arbitrary project-supplied environment:** rejected; fixed argv and policy-bound environments are narrower and reproducible.
- **Running `claim_green` with protected content and filtering its output afterward:** rejected; confidentiality must come from absent inputs and structured output boundaries, not a promise to redact arbitrary text.
- **Treating an idempotency key as proof that an arbitrary hook is idempotent:** rejected; uncertain effects require postcondition reconciliation.
- **Automatic check retry until pass:** rejected; retries are bounded and recorded, and any flaky required check blocks success.
- **Artifact store key or digest as read authority:** rejected; immutable bytes and role/task grants are separate concerns.
- **Deleting partial output or cleaning a mutated PROVE copy before retry:** rejected; evidence is retained and a valid retry requires the accepted fresh-attempt path.

## 2. Architecture and authority boundary

```text
immutable ConfigSnapshot + exact attempt/worker + trusted CaptureResult
                              │
                              ▼
                  Trusted HookRequestBuilder
             resolved HookRef + package/source/policy digests
                              │
                    OperationRecord(kind=hook)
                              │
                              ▼
                 HookRunner over ScopedExecutionEnv
                 fixed argv/cwd/env + one JSON stdin
                              │
                    strict HookResponse (plan)
                     CheckManifest + declarations
                              │
                              ▼
               Trusted CheckExecutor (manifest order)
             one fenced operation per check run, no shell
                              │
             CheckObservation + process completion + artifacts
                              │
                              ▼
           Host Normalizer / source-mutation reverification
          ┌───────────────────┼────────────────────┐
          ▼                   ▼                    ▼
      RedEvidence        WorkerClaim +          GateReport
                          GreenHandoff               │
                                                      ▼
                                             host-only ProofRecord
                                                      evidence

ArtifactExportSink ◄── requests/reports/logs/spills/check artifacts
RetentionItems / ExportManifest ◄── every publication at current revision
Root workflow ◄── validated stage evidence only; no direct hook writes
```

| Component | Sole responsibility | May not do |
|---|---|---|
| `HookRequestBuilder` | Load exact capture/config/workspace/policy and construct strict requests | Accept worker-declared source/policy identities or expose host paths |
| `HookRunner` | Journal and execute one manifest-producing hook through the scoped environment | Infer success from output, rerun an unknown process, or write domain state |
| `CheckExecutor` | Execute validated checks sequentially with stable per-run operations and bounded output | Run a shell, widen env/network/cwd, or treat exit 0 alone as a pass |
| `ArtifactStore` | Verify/publish immutable bytes/manifests and enforce ownership/grants | Accept arbitrary host paths/URLs/store keys or make partial content readable |
| `ArtifactRetentionCoordinator` | Register request/log/spill/artifact requirements and reconcile export | Treat export as proof or permit removal with pending items |
| `AuthorRedNormalizer` | Classify intended failure, controls, regression, and sabotage evidence | Capture a spec, approve it, or start GREEN |
| `ClaimGreenNormalizer` | Validate one exact worker capture/draft/checks and build host claim evidence | Supply `capturedCommit`, create a candidate/proof, or decide rework |
| `FullProveNormalizer` | Revalidate exact inputs/source and compute `GateReport`/`ProofRecord` evidence | Approve/promote, reuse a claim as proof, or ignore mutation/infrastructure failure |
| Root/stage adapters (Sessions 07/09) | Consume validated results under the active fence | Let raw hook output bypass host normalization |

The configured hook command and every check command run only through Plan 04's scoped/fenced environment. Production hook/artifact packages do not import or construct a host execution environment.

## 3. Versioned wire protocol and common identities

### 3.1 JSON grammar and compatibility

All wire and persisted contracts use Plan 01 canonical JSON, branded IDs, camelCase properties, lower-snake-case enums, and integer versions. The wire reader enforces:

- exactly one UTF-8 JSON document, with no BOM, Markdown fence, progress prefix, trailing whitespace-independent second value, or trailing prose;
- duplicate-key rejection at every depth, strict unknown-field rejection, maximum depth 32, maximum 256 keys per object, safe integers only, and no non-finite numbers/coercions;
- hook stdout at most 1 MiB before decoding; `CheckObservation` at most 64 KiB; inline strings/collections bounded by the schemas below;
- `protocolVersion: 1` and `HookRef.contractVersion: 1` exactly. Unknown versions/kinds fail closed. Version 1 has no forward-compatible ignored fields;
- response `requestDigest`, hook identity, invocation identity, and package/source identity must equal the request. A response for another source is diagnostic evidence only;
- canonicalization/digest test vectors cover every request, response, manifest, observation, and host record. Digests exclude the digest field being computed.

Raw stdout/stderr and malformed bytes are retained as bounded host/stage-only artifacts when available. Validation errors use stable codes and property paths, never echo suspected protected/secret values.

```ts
type HookName = "author_red" | "claim_green" | "full_prove";
type HookInvocationId = Brand<string, "HookInvocationId">; // hin_<ulid>
type CheckRunId = Brand<string, "CheckRunId">;             // chr_<ulid>

interface ResolvedHookIdentity {
  schemaVersion: 1;
  name: HookName;
  contractVersion: 1;
  configSnapshot: ConfigSnapshotRef;
  packageDigest: Sha256; // Exact executable/package projection in the exact source.
  hookPolicyDigest: Sha256;
}

interface HookSourceIdentity {
  schemaVersion: 1;
  workspaceId: WorkspaceId;
  workspaceSpecDigest: Sha256;
  mountPlanDigest: Sha256;
  policyDigest: Sha256;
  sandboxSpecHash: Sha256;
  commit: GitOid;
  tree: GitOid;
  sourceManifestDigest: Sha256;
  identityDigest: Sha256; // Canonical hash of all preceding fields except itself.
}

interface HookRequestCommon {
  schemaVersion: 1;
  protocolVersion: 1;
  name: HookName;
  invocationId: HookInvocationId;
  operationId: OperationId;
  requestDigest: Sha256; // Complete canonical request excluding this field.
  projectId: ProjectId;
  jobId: FeatureJobId;
  attempt: StageAttemptRef;
  hook: ResolvedHookIdentity;
  source: HookSourceIdentity;
  approvedPlan: PlanRevisionRef;
  deadlineAt: IsoDateTime;
}

interface ArtifactDeclaration {
  schemaVersion: 1;
  path: RepoPath;             // Below the invocation's fixed output root only.
  required: boolean;
  mediaType: string;
  maxBytes: number;
}

interface HookResponseCommon {
  schemaVersion: 1;
  protocolVersion: 1;
  name: HookName;
  invocationId: HookInvocationId;
  requestDigest: Sha256;
  sourceIdentityDigest: Sha256; // Must equal request.source.identityDigest.
  manifest: CheckManifest;
  artifacts: ArtifactDeclaration[]; // Planner-level outputs, not ArtifactRefs.
}
```

`deadlineAt` and all policy limits are trusted inputs, not budget-increasing suggestions. Requests contain IDs/digests and environment-relative logical roots only. They never contain host paths, provider names, resolved credentials, raw secret configuration, mutable refs, another workspace identity, or a writable root snapshot.

The host resolves `packageDigest` from the exact source tree, not from a hook assertion. For `author_red`/`full_prove`, the package projection is inside `ProtectedLayout.gateInternalPaths`. For `claim_green`, the complete executable/working-directory package must be outside every protected/credential path and present in the GREEN projection. The fixture places it at `tools/claim-green.mjs`; `hooks/` remains protected for RED/PROVE gate internals.

### 3.2 Requests and responses

```ts
interface CaptureEvidenceRef {
  schemaVersion: 1;
  captureDigest: Sha256;
  captureFenceDigest: Sha256;
  commit: GitOid;
  tree: GitOid;
  changeManifest: ArtifactRef;
  protectedValidationDigest: Sha256;
}

interface AuthorRedRequest extends HookRequestCommon {
  name: "author_red";
  attempt: StageAttemptRef & { stage: StageRef & { kind: "red" } };
  baseline: { commit: GitOid; tree: GitOid };
  spec: SpecRevisionRef;
  capture: CaptureEvidenceRef;
  workerDraft?: ChildResultRef; // Supplementary RED evidence only.
}

interface ClaimGreenRequest extends HookRequestCommon {
  name: "claim_green";
  attempt: StageAttemptRef & { stage: StageRef & { kind: "green" } };
  worker: {
    workerId: WorkerId;
    workerTaskId: TaskId;
    ordinal: number;
    briefDigest: Sha256;
    resultDigest: Sha256;
    assignedScopeDigest: Sha256;
  };
  capture: CaptureEvidenceRef;
  workerDraft: ChildResultRef;
}

interface ApprovalRef {
  schemaVersion: 1;
  decisionId: DecisionId;
  digest: Sha256; // Canonical ApprovalDecision digest computed by trusted host code.
}

interface FullProveRequest extends HookRequestCommon {
  name: "full_prove";
  attempt: StageAttemptRef & { stage: StageRef & { kind: "prove" } };
  candidate: CandidateRef;
  spec: SpecRevisionRef;
  specApproval: ApprovalRef;
  protectedLayoutDigest: Sha256;
  gateInputs: ArtifactRef[]; // Explicitly host-authorized gate artifacts only.
}

type HookRequest = AuthorRedRequest | ClaimGreenRequest | FullProveRequest;

interface AuthorRedResponse extends HookResponseCommon {
  name: "author_red";
  red: {
    sabotage:
      | { requirement: "required" }
      | { requirement: "not_applicable"; rationale: string };
  };
}

interface ClaimGreenResponse extends HookResponseCommon {
  name: "claim_green";
}

interface FullProveResponse extends HookResponseCommon {
  name: "full_prove";
}

type HookResponse = AuthorRedResponse | ClaimGreenResponse | FullProveResponse;
```

`claim_green` deliberately has no `SpecRevisionRef`, protected-layout projection, approval decision, RED artifact, gate package, other-worker entry, or full candidate. Its config identity is only a digest. `full_prove` receives an exact host-validated approval reference but cannot create or modify it.

### 3.3 Fixed execution adapter

For each planner hook, trusted code resolves the accepted `HookRef` into argv, an environment-internal cwd, and an immutable environment. For each check, it resolves `CheckSpec.command` similarly. Version 1 rules are:

- argv is nonempty and bounded to 64 arguments/16 KiB. argv[0] is a bare executable or normalized `./` relative path; absolute paths, `..`, NUL/newline, and known shell interpreters (`sh`, `bash`, `dash`, `zsh`, `fish`, `ksh`, `cmd`, `powershell`) are rejected;
- no `sh -c`, shell program string, command substitution, MCP launch, dynamic extension/tool loading, or host path is accepted. Arguments such as test names remain literal argv entries;
- planner cwd comes only from validated `HookRef.workingDirectory` within the exact hook package/source. Check cwd uses §4.1 logical roots and must have accepted execute permission;
- the guest baseline is the accepted SBX/image environment only. No host environment is inherited. The host installs fixed identity variables (`ESPEC_PROTOCOL_VERSION`, `ESPEC_INVOCATION_ID`, `ESPEC_CHECK_ID`, `ESPEC_RUN_INDEX`, `ESPEC_SOURCE_IDENTITY_DIGEST`, `ESPEC_OUTPUT_DIR`, and `ESPEC_CHECK_REPORT`) and trusted nonsecret locale/CI values;
- manifest `env` entries are allowed only when their names appear in the immutable `hookPolicyDigest` allowlist. Secret/credential/proxy/Git-control names, `PATH`, `HOME`, `LD_*`, `NODE_OPTIONS`, shell startup variables, and resolved credential names are forbidden. Values are bounded nonsecret strings and cannot redirect output outside the authorized roots;
- network and credentials remain the accepted stage policy: RED for `author_red`, GREEN for `claim_green`, and PROVE for `full_prove`. A manifest cannot widen either;
- planners/checks have hard timeouts, bounded cumulative output, spill retention, process-group cleanup, and the Plan 04 stop-microVM path whenever drainage is uncertain.

## 4. Check manifest, observation, execution, and normalized outcomes

### 4.1 `CheckSpec` and `CheckManifest`

```ts
type CheckKind =
  | "behavior" | "unit" | "integration" | "contract" | "e2e"
  | "architecture" | "static" | "mutation" | "property"
  | "performance" | "security" | "regression" | "control";

type CheckPurpose =
  | "intended_failure" // author_red only.
  | "control"          // author_red only; existing environment/control must pass.
  | "regression"       // author_red/full_prove.
  | "sabotage"         // RED expects the sabotaged check to fail; PROVE's detector expects pass.
  | "handoff"          // claim_green only.
  | "proof";           // full_prove only.

type CheckCwd = {
  schemaVersion: 1;
  root: "workspace" | "gate" | "scratch";
  path: RepoPath; // "." or a concrete descendant; never absolute/traversal.
};

interface ExpectedAssertion {
  schemaVersion: 1;
  assertionId: string;       // Stable project-defined ID, not a free-form regex.
  reasonCode?: string;       // Optional exact UPPER_SNAKE_CASE project reason.
}

interface CheckRetryPolicy {
  schemaVersion: 1;
  maxRuns: 1 | 2 | 3;
  retryOn: "inconclusive"[]; // At most one literal entry; no timeout/unknown retry.
}

interface CheckSpec {
  schemaVersion: 1;
  checkId: string; // ^[a-z0-9][a-z0-9._-]{0,127}$; unique in this manifest.
  kind: CheckKind;
  purpose: CheckPurpose;
  command: [string, ...string[]];
  cwd: CheckCwd;
  env: Record<string, string>;
  timeoutMs: number;
  required: boolean;
  failFast: boolean;
  retry: CheckRetryPolicy;
  expectation:
    | { kind: "pass" }
    | { kind: "fail"; expected: ExpectedAssertion };
  report: RepoPath;          // Required CheckObservation below the fixed output root.
  artifacts: ArtifactDeclaration[];
}

interface CheckManifest {
  schemaVersion: 1;
  hook: HookName;
  checks: CheckSpec[];       // Exact deterministic execution order.
  maxTotalDurationMs: number;
  digest: Sha256;            // Canonical content excluding digest.
}
```

Validation enforces at most 128 checks, 64 artifacts per check/planner, 64 MiB total declared required bytes, per-check/deadline bounds, unique IDs/report paths/artifact paths, and no overlapping output declarations. `scratch` is executable only where Plan 05 grants it; `gate` is valid only for `full_prove`; `workspace` maps to `/source`, `/workspace`, or `/prove` by binding. Artifact/report paths are confined to the invocation output area, never collected from source or an arbitrary path.

Purpose/expectation compatibility is strict:

- `author_red`: at least one required `intended_failure` with `expectation.kind = "fail"`, and at least one required `control` with `expectation.kind = "pass"`. `regression` expects pass; `sabotage` expects fail with an expected assertion. An empty/minimum-violating manifest is rejected without executing checks.
- `claim_green`: every check has purpose `handoff` and expects pass; at least one is required.
- `full_prove`: every check has purpose `proof`, `regression`, or `sabotage`; at least one required `proof` check has kind `behavior`, `integration`, `contract`, `e2e`, or `property`. Ordinary behavior checks expect pass. A mutation/sabotage adapter still reports `passed` when it successfully detects the declared faults; a surviving required mutant is therefore a failed check, not a changed exit convention. A syntactically valid but empty/minimum-violating manifest executes no checks and normalizes to `inconclusive`/`EMPTY_MANIFEST`.
- Optional checks cannot satisfy any required minimum. Duplicate IDs, contradictory purpose/expectation, excessive retries, and undeclared artifacts invalidate the complete hook response before any check executes.

Checks execute sequentially in manifest order. This avoids an internal scheduler and prevents concurrent checks from contaminating one writable validation copy. Separate GREEN workers may still validate concurrently under their accepted worker tasks.

### 4.2 `CheckObservation`

Each check adapter writes its observation to the exact `ESPEC_CHECK_REPORT` path. stdout/stderr remain logs; the observation is not scraped from them.

```ts
interface CheckObservation {
  schemaVersion: 1;
  invocationId: HookInvocationId;
  checkRunId: CheckRunId;
  checkId: string;
  runIndex: number;
  sourceIdentityDigest: Sha256;
  outcome: "passed" | "failed" | "inconclusive" | "skipped";
  counts: {
    discovered: number;
    executed: number;
    skipped: number;
  };
  failure?: {
    kind: "assertion" | "setup" | "fixture" | "tool" | "contract";
    assertionId?: string; // Required for assertion; must match RED expectation.
    reasonCode?: string;
    detailsArtifact?: RepoPath; // Must be declared; raw content is stage-scoped.
  };
  startedAt: IsoDateTime;
  endedAt: IsoDateTime;
}
```

For a valid observation:

- all identities match the admitted run and exact source; timestamps fall within the process completion envelope;
- `discovered >= executed >= 0`, `discovered >= skipped >= 0`, and counts are safe integers;
- `passed` requires process exit 0, `executed > 0`, and `skipped = 0` for a required check;
- `failed` requires nonzero exit and `failure.kind = "assertion"`; setup/fixture/tool/contract failures normalize to `inconclusive`, not assertion failure;
- an assertion failure supplies `assertionId`; RED additionally requires exact `assertionId` and optional `reasonCode` equality. Actual values/messages are artifacts, not trusted inline identity;
- `skipped` requires exit 0 and `counts.skipped > 0`; `inconclusive` may have exit 0 or nonzero but can never satisfy a required check. `passed` with nonzero exit, `failed` with exit 0, wrong IDs/source, missing required observation, duplicate JSON values, and contradictory counts are `malformed`, never passed.

The observation is still project evidence, not a proof signature. Its authority comes from the host's exact execution, identity checks, source immutability, and normalized evidence requirements.

### 4.3 `CheckResult` and execution records

```ts
type CheckOutcome =
  | "passed" | "failed" | "inconclusive" | "skipped"
  | "timeout" | "missing" | "malformed"
  | "infrastructure_failure" | "cancelled";

interface ProcessEvidence {
  schemaVersion: 1;
  operationId: OperationId;
  bridgeSession?: number;
  executionDigest?: Sha256;
  state: "exited" | "timed_out" | "aborted" | "unknown" | "not_run";
  exitCode?: number;
  signal?: string;
  startedAt?: IsoDateTime;
  endedAt?: IsoDateTime;
  stdout: ArtifactRef[];
  stderr: ArtifactRef[];
  spills: ArtifactRef[];
}

interface CheckResult {
  schemaVersion: 1;
  invocationId: HookInvocationId;
  checkRunId: CheckRunId;
  checkId: string;
  runIndex: number;
  checkSpecDigest: Sha256;
  required: boolean;
  outcome: CheckOutcome;
  verdict?: CheckVerdict; // Check-level outcomes only; absent for infrastructure/cancellation.
  flaky: boolean;
  process: ProcessEvidence;
  observation?: ArtifactRef;
  observationDigest?: Sha256;
  artifacts: ArtifactRef[];
  artifactManifest?: ArtifactRef;
  failure?: Failure; // Safe host-constructed reason; no raw project text.
  digest: Sha256;
}
```

`not_run` entries caused by a declared fail-fast decision use `outcome = "skipped"` and a safe `FAIL_FAST_SKIPPED` reason. They do not masquerade as executed passes. `passed`/`failed`/`skipped` map to the same `CheckVerdict`; check-level `inconclusive`/`timeout`/`missing`/`malformed` map to `verdict = "inconclusive"`; infrastructure failure and cancellation leave `verdict` absent rather than being coerced into a check verdict. Every run has its own `CheckRunId`, operation, logs, observation, artifact manifest, and retention items.

A retry is admitted only after a **definite completed** `inconclusive` observation, only when declared by `retry.retryOn`, and only within `maxRuns`/deadline. Timeout, missing/malformed output, cancellation, infrastructure failure, lost completion, and unknown source state are never automatically repeated. If any earlier run was not a clean pass, a later pass sets `flaky = true` on the final result and retains all runs. A flaky required check cannot satisfy RED, handoff, or proof.

### 4.4 Process/report/artifact reconciliation

| Condition | Normalized result |
|---|---|
| Exit 0 + valid passed observation + complete required artifacts | `passed`, subject to source/mutation and flaky rules |
| Nonzero + valid assertion observation | `failed`; meaningful assertion evidence |
| Nonzero + setup/fixture/tool/contract observation | `inconclusive`; not valid RED and not an ordinary proof assertion |
| Exit 0 + failed observation | `malformed`; exit 0 + valid inconclusive/skipped observation remains that non-pass outcome |
| Timeout, even with a partial/valid-looking report | `timeout`; partial report is diagnostic only |
| Missing required observation or required artifact | `missing` |
| Malformed/duplicate/oversized/wrong-source observation or digest mismatch | `malformed` |
| SBX/bridge/storage/export failure or unknown execution outcome | `infrastructure_failure`; no assertion/gate success |
| Operator/owning-task abort | `cancelled`; cancellation is not a test failure |
| Nonzero planner hook exit with otherwise valid response | Invalid hook invocation; response is not used to run checks |
| Valid planner response followed by malformed check report after successful commands | That required check is `malformed`; gate/submission cannot succeed |

## 5. Content-addressed artifacts and complete export

### 5.1 Object, ownership, and grant model

The accepted `ArtifactRef` remains unchanged. Version 1 derives:

```text
projectTag = first 16 lowercase hex of SHA-256(projectId)
storeKey   = "projects/" + projectTag + "/objects/sha256/" +
             first 2 hex + "/" + remaining 62 hex
```

`storeKey` is therefore fully determined by project and digest. It is never accepted as a read request, never contains a logical filename, owner path, URL, or host path, and cannot select another namespace. The same bytes may have multiple `ArtifactId` publications/grants; one publication never inherits another's audience.

```ts
interface ArtifactOwnerNamespace {
  schemaVersion: 1;
  projectId: ProjectId;
  jobId?: FeatureJobId;
  attemptId?: AttemptId;
  invocationId?: HookInvocationId;
  workerId?: WorkerId;
  checkRunId?: CheckRunId;
  kind: "planning" | "red" | "green" | "prove" | "workspace" | "diagnostic";
}

type ArtifactAudience =
  | { kind: "host" }
  | { kind: "operator" }
  | { kind: "red_attempt"; attemptId: AttemptId }
  | { kind: "green_worker"; attemptId: AttemptId; workerId: WorkerId }
  | { kind: "green_orchestrator"; attemptId: AttemptId }
  | { kind: "prove_attempt"; attemptId: AttemptId }
  | { kind: "main"; projectId: ProjectId };

interface ArtifactRecord {
  schemaVersion: 1;
  ref: ArtifactRef;
  owner: ArtifactOwnerNamespace;
  logicalName?: RepoPath;
  confidentiality: "protected" | "worker_private" | "stage_private" | "public_review";
  state: "published"; // Staging/partial objects have no ArtifactRecord.
  retentionRevision: number;
  exportId: string;
  publishedOperationId: OperationId;
  digest: Sha256;
}

interface ArtifactGrant {
  schemaVersion: 1;
  artifactId: ArtifactId;
  audience: ArtifactAudience;
  grantedByOperationId: OperationId;
  createdAt: IsoDateTime;
}
```

Every read requires a validated `ArtifactRef`, exact `ArtifactRecord`, matching digest/length/media type/store key, an active grant for the caller, and a current attempt/worker fence where applicable. Missing and forbidden lookups return the same safe `ARTIFACT_FORBIDDEN` to unauthorized callers; no object-existence oracle is exposed. Agent `artifact_write` receives only a host-issued reference after publication and cannot choose grants, store keys, owner namespace, or another worker's artifact ID.

### 5.2 Store algorithm and partial-write recovery

The host store root is service-owned, outside the project checkout and every agent mount. Publication uses accepted `OperationRecord(kind = "artifact")` and an immutable `ArtifactOperationDetail`; it does not add another operation envelope.

1. Persist the prepared operation, exact owner/fence, expected media type/limits, source identity, retention revision/export ID, and request fingerprint before reading untrusted content.
2. Preflight a no-follow source descriptor: regular file only for blobs, bounded length, stable device/inode/type, and no symlink/special file. Guest copies use accepted Plan 04 export to a fresh trusted staging directory.
3. Stream bytes once into a unique host temporary file while computing SHA-256 and actual length. Enforce limits during transfer; never buffer unbounded content.
4. Reopen and independently rehash/read back the staged file. Compare actual digest/length with any declaration and include them in the operation expected identity before the atomic store mutation.
5. Link/rename into the derived store key without overwriting. If an object already exists, require byte-equivalent length/digest read-back; a conflict is an invariant failure. Sync file and parent according to host storage policy.
6. Publish `ArtifactRecord`, explicit grants, `RetentionItem.result`, and operation `committed` in one host commit. Only then return an `ArtifactRef` or let it satisfy evidence.
7. On interruption, inspect the original frozen source and staged/object postconditions. Adopt only exact complete bytes and the original request fingerprint. Otherwise retain pending/unknown state and reconcile; never expose a temporary/partial object or blindly repeat an uncertain guest copy.

Temporary files are not artifacts and cannot satisfy a declaration. Artifact deletion is not part of ordinary cleanup. Immutable objects remain until a future separately authorized retention operation outside this MVP.

### 5.3 `ArtifactManifest` and bundle rules

```ts
type ArtifactManifestEntry =
  | { path: RepoPath; kind: "file"; mode: "100644" | "100755";
      artifact: ArtifactRef }
  | { path: RepoPath; kind: "symlink"; target: RepoPath }
  | { path: RepoPath; kind: "directory"; mode: "0700" | "0755" }
  | { path: RepoPath; kind: "deletion" };

interface ArtifactManifest {
  schemaVersion: 1;
  projectId: ProjectId;
  owner: ArtifactOwnerNamespace;
  sourceIdentityDigest?: Sha256;
  retentionRevision: number;
  entries: ArtifactManifestEntry[]; // Bytewise path order; no duplicates/ancestors ambiguity.
  deletedPaths: RepoPath[];
  complete: boolean;
  digest: Sha256;
}
```

- Paths use the Plan 05 `RepoPathPolicy`: relative NFC concrete paths, no root/absolute/traversal/backslash/URI/control/collision, and no arbitrary logical names outside the authorized output projection.
- Files are regular files only. Sockets, FIFOs, devices, gitlinks, unknown types, and unexpected hardlinks fail export. Symlinks are represented as entries and never followed; targets are relative, bounded, lexically contained, and cannot enter protected/credential/`.git`/another mount. Directories preserve empty-directory metadata; deletions are explicit both in entries and `deletedPaths`.
- Media types use a bounded lowercase `type/subtype` grammar with optional validated parameters; byte length is a nonnegative safe integer. The host does not silently replace a declared type by sniffing, and JSON media types still require the applicable strict parser.
- Version 1 candidate limits are 4,096 entries, 1,024 MiB aggregate per workspace snapshot, 64 MiB per ordinary artifact, and 4 MiB canonical manifest; smaller per-check declarations take precedence. Overflow leaves pending evidence and cannot be silently truncated into a complete manifest.
- `complete: true` is valid only after every referenced object and deletion record is durable, authorized, and read back. The canonical manifest itself is then published as an artifact and its digest included in the export receipt. A manifest with missing entries, digest mismatch, or pending staging remains incomplete and cannot satisfy evidence or cleanup.
- Workspace snapshot/deletion/unaccepted-content sections continue to follow Plan 05. Hook/check manifests add file/log/spill requirements without weakening workspace export.

### 5.4 `ArtifactExportSink`, logs, and visibility

```ts
interface ArtifactExportSink {
  publish(input: {
    operationId: OperationId;
    owner: ArtifactOwnerNamespace;
    source:
      | { kind: "guest"; envPath: EnvironmentPath }
      | { kind: "staged"; stagedHostPath: string };
    logicalName?: RepoPath;
    mediaType: string;
    maxBytes: number;
    retentionRevision: number;
    exportId: string;
    grants: ArtifactAudience[];
  }, ctx: Context): Promise<ArtifactRef>;
  publishManifest(manifest: ArtifactManifest, operationId: OperationId, ctx: Context): Promise<ArtifactRef>;
  readAuthorized(ref: ArtifactRef, audience: ArtifactAudience, maxBytes: number, ctx: Context): Promise<Uint8Array>;
  verify(ref: ArtifactRef, ctx: Context): Promise<void>;
}
```

`stagedHostPath` is a trusted-host-only port value and never appears in an agent/tool request. Environment paths come only from accepted workspace/retention records. No API accepts a URL or arbitrary store key.

Before a planner/check starts, the host registers pending request, stdout/stderr, and possible spill requirements. Every nonempty spill and timeout/abort diagnostic gets a `RetentionItem` before result publication. Raw requests/responses/observations are also immutable evidence.

Visibility is assigned by trusted policy, not by the project:

| Evidence | Raw artifact audience | Parent/GREEN-visible derivative |
|---|---|---|
| RED request/response/check logs/spec reports | Exact RED attempt + operator; explicitly selected gate inputs may later be mounted into PROVE | Host `RedEvidence` with safe codes and RED-only refs; nothing automatically to GREEN |
| GREEN worker request/response/check logs | Exact worker + operator; accepted claim refs available to its GREEN orchestrator | Per-worker safe result and accepted claim only; no other-worker or RED refs |
| PROVE request/response/check logs/gate reports | Exact PROVE attempt + operator | Host `GateReport`/review artifacts only through explicit operator/Main grants; never GREEN by default |
| Infrastructure/provider/bridge errors and host paths | Operator/host only | Fixed `Failure.code`, IDs/digests/counts, and redacted message |
| Malformed/oversized output and partial artifacts | Original stage + operator only | `missing`/`malformed`/`infrastructure_failure`; no raw text injection |

The host never copies untrusted `summary`, stderr, failure text, artifact names, or raw report fields into a cross-boundary response. Safe messages come from fixed code templates. In particular, confidentiality does not rely on scanning arbitrary output for secrets. Protected raw artifacts may exist only in authorized RED/PROVE/operator namespaces; their digests and grants do not make them GREEN-readable.

## 6. Replay-safe `HookInvocation` and runner recovery

### 6.1 Journal contract

Accepted `OperationRecord(kind = "hook")` remains the side-effect envelope. `HookInvocation` is its one-to-one protocol journal, not another effect authority, task, or domain record.

```ts
type HookInvocationState = "prepared" | "unknown" | "committed" | "failed";
type HookInvocationPhase =
  | "planner_prepared" | "planner_running" | "manifest_validated"
  | "checks_running" | "artifacts_exporting" | "result_ready";

interface HookInvocation {
  schemaVersion: 1;
  invocationId: HookInvocationId;
  operationId: OperationId;
  request: HookRequest;
  requestFingerprint: Sha256;
  ownerFenceDigest: Sha256;
  state: HookInvocationState;
  phase: HookInvocationPhase;
  planner: ProcessEvidence;
  response?: ArtifactRef;
  responseDigest?: Sha256;
  manifestDigest?: Sha256;
  checkOperationIds: OperationId[];
  artifactOperationIds: OperationId[];
  artifactManifest?: ArtifactRef;
  resultDigest?: Sha256;
  failure?: Failure;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}
```

The invocation/operation IDs are obtained with accepted `runtime.memo("hook:<name>", ...)`; check runs use `hook-check:<invocationId>:<checkId>:<runIndex>` and artifact publications use stable artifact-operation keys. Replaying an identical committed request returns the original result without spawn. Reusing an ID with different content returns `OPERATION_ID_CONFLICT`.

```ts
interface HookCompletion {
  schemaVersion: 1;
  invocationId: HookInvocationId;
  operationId: OperationId;
  requestFingerprint: Sha256;
  outcome: "completed" | "invalid_contract" | "infrastructure_failure" | "cancelled";
  resultDigest?: Sha256; // Required for completed, including a failed assertion/gate verdict.
  failure?: Failure;     // Safe invalid/infrastructure detail; cancellation remains distinct.
  artifactManifest: ArtifactRef;
  digest: Sha256;
}
```

`HookInvocation.state = "committed"` means a deterministic `HookCompletion` is durable, not that evidence was accepted. A completed assertion failure or `RedEvidence` rejection is still committed. Definite invalid-contract/infrastructure outcomes use `failed`; unresolved effects use `unknown`.

Before preparation, before planner spawn, before each check, before each artifact publication, and before result commit, the host revalidates the root `activeAttempt`, exact stage task, worker/task/brief/result where applicable, config/hook package, workspace/mount/policy/sandbox spec, capture/candidate/spec/approval identities, and request fingerprint. A late result may finish old reconciliation but cannot satisfy a new attempt.

### 6.2 Definite versus unknown execution

A definite process receipt requires the exact operation, invocation/check run, bridge session/execution identity, exit/timeout/abort disposition, output/spill identities, and source pre/postcondition. A valid-looking JSON document without that receipt is not a completed planner/check.

After any uncertain connection/process result, the runner marks `unknown`, closes effect admission and the bridge, and uses the accepted microVM stop path when termination or escaped processes are uncertain. It inspects provider/process state, durable completion evidence, frozen source manifests, logs, and artifact postconditions. It never simply launches the same argv again.

### 6.3 Crash-window decision table

| Window | Required recovery |
|---|---|
| After prepared commit, provably before spawn | Revalidate the identical request/fence and absent process/session postcondition; the original operation may proceed once. If absence cannot be proven, mark unknown. |
| During planner/check spawn | Reconcile exact bridge session/process identity. No definite proof of non-spawn means unknown; no second spawn. |
| During planner/check execution | Stop/fence if needed, salvage logs/artifacts, and retain unknown. A fresh business attempt requires fresh identities. |
| After definite process exit before journal commit | Adopt only the exact durable `ExecutionCompletion`, captured bytes, source identity, and artifact postconditions; reconstruct the same deterministic result. Otherwise remain unknown. |
| Planner returned nonzero with valid JSON | Mark failed `HOOK_EXIT_NONZERO`; retain response, do not execute its manifest. |
| Manifest valid, crash before first check | If planner completion and all source/artifact postconditions are definite, resume the same invocation at the first unrun check; do not rerun planner. |
| During a check | Reconcile that check only. Earlier committed checks remain evidence but cannot cure an unresolved required run. |
| During artifact copy/hash/store rename | Compare frozen source, staged bytes, derived object, and original fingerprint; adopt exact objects only. Partial staging never becomes evidence. |
| After all checks before source post-scan | Recompute trusted source/spec/gate manifests. Mutation invalidates; do not clean or rerun in place. |
| After result commit before stage result | Return the committed result after full fence/digest validation. No hook/check process repeats. |
| After a fresh attempt or cancellation | Old journals may reconcile/retain only. Active-fence mismatch blocks current claim/spec/proof adoption and domain transition. |

Cancellation stops admission, aborts/drains the exact environment, records `cancelled` only with definite drainage, and otherwise remains unknown/recovery-required. Timeout is not cancellation and never maps to a failed assertion.

## 7. Hook-specific host protocols

### 7.1 `author_red` → `RedEvidence`

Trusted input validation precedes planner spawn:

1. Require the active RED attempt and exact worker/capture fence, `CaptureResult.outcome = "captured"`, one baseline parent, and exact commit/tree/read-back.
2. Recompute the protected projection and `SpecRevisionRef` from trusted capture; require `spec.revision/tree` to equal the capture and protected validation to have no unauthorized/recreated paths and equal frozen/post-capture manifests.
3. Assemble the A04-1/A05-2 exact post-capture RED validation view and verify its initial manifest/source/package/policy identities. The worker `spec_change_draft` is supplementary only.
4. Run the protected `author_red` planner, validate its manifest, then execute checks and collect artifacts under RED-only grants.

```ts
interface RedCheckEvidence {
  schemaVersion: 1;
  checkId: string;
  purpose: "intended_failure" | "control" | "regression" | "sabotage";
  classification:
    | "intended_failure_satisfied" | "control_passed" | "regression_passed"
    | "sabotage_detected" | "unexpected_pass" | "wrong_failure"
    | "control_failed" | "regression_failed" | "sabotage_survived"
    | "inconclusive" | "invalid";
  expected?: ExpectedAssertion;
  runs: CheckResult[];
}

interface RedEvidence {
  schemaVersion: 1;
  invocationId: HookInvocationId;
  attempt: StageAttemptRef;
  baseline: { commit: GitOid; tree: GitOid };
  spec: SpecRevisionRef;
  captureDigest: Sha256;
  manifestDigest: Sha256;
  checks: RedCheckEvidence[];
  unexpectedPasses: string[];
  sabotage:
    | { status: "satisfied"; checkIds: string[] }
    | { status: "not_applicable"; rationale: string }
    | { status: "unsatisfied"; checkIds: string[] };
  outcome:
    | "evidence_valid" | "unexpected_pass" | "wrong_failure"
    | "control_failed" | "regression_failed" | "sabotage_failed"
    | "inconclusive";
  artifacts: ArtifactRef[];
  artifactManifest: ArtifactRef;
  createdAt: IsoDateTime;
  digest: Sha256;
}
```

`evidence_valid` requires every required intended failure to fail for the exact expected assertion, every required control/regression to pass, no unexpected pass/wrong reason/flaky/missing/malformed/timeout/infrastructure outcome, and required sabotage to be detected. Explicit `not_applicable` preserves the rationale for human review; it is not silently treated as a successful mutation run. Missing required sabotage yields `sabotage_failed`.

Only `evidence_valid` is suitable for the accepted RED stage's `red_submitted` result. Unexpected pass, wrong failure, and failed controls are validation/evidence rejection, not infrastructure success. SBX/bridge/store failures remain infrastructure failures outside this verdict union. The host does not create an `ApprovalDecision`, set `red_approval_pending`, or start GREEN.

### 7.2 `claim_green` → `WorkerClaim` and `GreenHandoff`

There is one planner invocation per exact worker capture. Trusted finalization first validates:

- active GREEN attempt, expected worker ordinal/task/brief/result, and `worker_claim_draft` schema;
- exact `CaptureResult.fence`, captured commit/tree/parent, assigned scope, and host-computed changes/deletions;
- empty GREEN protected changes/recreations/unauthorized paths and equal frozen/post-capture manifests;
- exact post-capture GREEN validation projection, with no protected spec/gate/mutant/credential/`.git` or other-worker content and with a visible nonprotected `claim_green` package;
- draft summary/limitations/evidence bounds and grants. The draft cannot supply `claimId`, commit/tree, proof, candidate, approval, artifact grants, or another worker's identity.

```ts
interface WorkerClaim {
  schemaVersion: 1;
  projectId: ProjectId;
  jobId: FeatureJobId;
  greenAttempt: StageAttemptRef;
  workerId: WorkerId;
  workerTaskId: TaskId;
  briefDigest: Sha256;
  resultDigest: Sha256;
  captureDigest: Sha256;
  capturedTree: GitOid;
  changes: CaptureChange[];
  deletedPaths: RepoPath[];
  manifestDigest: Sha256;
  checks: CheckResult[];
  summary: string;       // Bounded worker draft text; same-worker/stage visibility only.
  limitations: string[];
  artifacts: ArtifactRef[];
  artifactManifest: ArtifactRef;
  outcome: "checks_passed";
  digest: Sha256;
}

interface ClaimRejection {
  schemaVersion: 1;
  invocationId: HookInvocationId;
  workerId: WorkerId;
  workerTaskId: TaskId;
  captureDigest: Sha256;
  outcome: "rejected" | "inconclusive";
  code: string; // Stable UPPER_SNAKE_CASE host code.
  checks: CheckResult[];
  artifacts: ArtifactRef[];
  artifactManifest: ArtifactRef;
  digest: Sha256;
}

type ClaimGreenResult =
  | { outcome: "accepted"; claim: WorkerClaim; claimRef: ClaimRef }
  | { outcome: "rejected" | "inconclusive"; rejection: ClaimRejection };

interface GreenHandoff {
  schemaVersion: 1;
  projectId: ProjectId;
  jobId: FeatureJobId;
  greenAttempt: StageAttemptRef;
  expectedWorkers: { workerId: WorkerId; workerTaskId: TaskId; ordinal: number }[];
  claims: ClaimRef[]; // Ordinal order, exactly one accepted claim per expected worker.
  captures: CaptureEvidenceRef[];
  artifacts: ArtifactRef[];
  artifactManifest: ArtifactRef;
  outcome: "accepted";
  createdAt: IsoDateTime;
  digest: Sha256;
}
```

An accepted `WorkerClaim` requires all required handoff checks to be clean non-flaky passes, required evidence/artifacts complete, and unchanged source. The trusted host then writes the host `WorkerClaim` evidence artifact and the accepted Plan 03 `WorkerClaimEnvelope`, inserting `capturedCommit` from `CaptureResult` rather than from `WorkerClaim` or the draft. The envelope's `evidence` references that host payload; its `artifacts` are the validated same-worker set.

Malformed/incomplete/late drafts, capture/fence mismatch, protected changes, rejected checks, missing evidence, and source mutation produce no current `ClaimRef`. They leave a host `ClaimRejection` and retained raw artifacts. Definite failed handoff assertions are `rejected`; timeout/missing/malformed/flaky/source-mutation outcomes are `inconclusive`; infrastructure/cancellation remain outside this union. `GreenHandoff.outcome = "accepted"` exists only when the exact expected worker set is complete and every worker has a valid current envelope. Missing/failed/aborted workers cannot be omitted to make the handoff pass. An incomplete aggregate returns the same safe rejection evidence, never a partial accepted `GreenHandoff`. Session 07 alone decides correction/rework or human escalation; no automatic retry/rework occurs here.

A worker receives only its own safe validation outcome. The GREEN orchestrator may receive accepted bounded claim references for its expected workers, but raw per-worker diagnostics and cross-worker artifact namespaces are not redistributed to workers.

### 7.3 `full_prove` → `GateReport` and `ProofRecord`

Before planner spawn, trusted host code requires:

1. Active host-only PROVE attempt and exact `CandidateRef`, approved `SpecRevisionRef`, authenticated exact-spec `ApprovalRef`, immutable config/gate/package/policy identities.
2. Fresh accepted Plan 05 standalone PROVE copy with detached candidate `HEAD`, exact tree/object closure, no parent history/unrelated refs/remotes/alternates/host authority, and candidate protected projection equal to the approved spec digest.
3. Exact initial source/spec/gate manifests and external gate artifacts. Any mismatch fails before checks.
4. No LLM conversation, GREEN workspace reuse, host fallback, or manifest-selected network/credential/policy change.

```ts
interface SourceIntegrityEvidence {
  schemaVersion: 1;
  initialSourceManifestDigest: Sha256;
  finalSourceManifestDigest: Sha256;
  initialGateManifestDigest?: Sha256;
  finalGateManifestDigest?: Sha256;
  candidateProjectionDigest: Sha256;
  approvedSpecDigest: Sha256;
  unchanged: boolean;
  digest: Sha256;
}

interface GateReport {
  schemaVersion: 1;
  invocationId: HookInvocationId;
  attempt: StageAttemptRef;
  candidate: CandidateRef;
  spec: SpecRevisionRef;
  specApproval: ApprovalRef;
  configSnapshot: ConfigSnapshotRef;
  hook: ResolvedHookIdentity;
  manifestDigest: Sha256;
  checks: CheckResult[];
  integrity: SourceIntegrityEvidence;
  verdict: ProofVerdict;
  code:
    | "PROVED" | "REQUIRED_CHECK_FAILED" | "REQUIRED_CHECK_INCONCLUSIVE"
    | "REQUIRED_CHECK_MISSING" | "REQUIRED_CHECK_MALFORMED"
    | "REQUIRED_CHECK_TIMEOUT" | "REQUIRED_CHECK_SKIPPED"
    | "REQUIRED_CHECK_FLAKY" | "EMPTY_MANIFEST" | "SOURCE_MUTATED";
  artifacts: ArtifactRef[];
  artifactManifest: ArtifactRef;
  startedAt: IsoDateTime;
  endedAt: IsoDateTime;
  digest: Sha256;
}
```

Gate normalization uses this precedence:

1. Cancellation is outside `GateReport`; infrastructure/unknown execution prevents a trustworthy gate verdict and returns a stage infrastructure failure. No proof record is synthesized.
2. A malformed planner is an invalid invocation and produces no `GateReport`. A syntactically valid empty/minimum-violating manifest produces `inconclusive`/`EMPTY_MANIFEST` without checks. Once checks begin, invalid observations and missing required evidence can produce a complete `GateReport`, never a pass.
3. Source/spec/gate mutation, changed candidate identity, or integrity mismatch always yields `inconclusive`/`SOURCE_MUTATED`, even if every check passed.
4. With integrity intact, any required skipped, timeout, missing, malformed, flaky, or inconclusive outcome yields `inconclusive`, even if another required check has a failed assertion. The sole exception is a later check skipped solely by an already-declared fail-fast after a definite required assertion failure; that skip does not erase the meaningful failure.
5. Otherwise any required `failed` assertion yields `failed`. Declared fail-fast may skip later checks only after that definite failure, and skipped checks remain visible.
6. `proved` requires a nonempty valid manifest, every required check clean passed on its first clean run, all required evidence/artifacts valid, and unchanged exact source/spec/gate. Optional non-pass evidence remains visible but cannot replace a required check. Any infrastructure failure, even while collecting an optional artifact, blocks `proved`.

```ts
interface ProofRecord {
  schemaVersion: 1;
  proofId: ProofId;
  projectId: ProjectId;
  jobId: FeatureJobId;
  attempt: StageAttemptRef;
  operationId: OperationId;
  invocationId: HookInvocationId;
  candidate: CandidateRef;
  spec: SpecRevisionRef;
  specApproval: ApprovalRef;
  configSnapshot: ConfigSnapshotRef;
  gate: {
    hook: ResolvedHookIdentity;
    manifestDigest: Sha256;
    responseDigest: Sha256;
    gateInputArtifacts: ArtifactRef[];
  };
  environment: {
    workspaceSpecDigest: Sha256;
    mountPlanDigest: Sha256;
    policyDigest: Sha256;
    sandboxSpecHash: Sha256;
    toolchainImageDigest: Sha256;
    sbxVersion: "0.55.0";
    piEnvVersion: "1.7.0";
    networkDigest: Sha256;
    credentialPolicyDigest: Sha256; // References policy only, never values.
  };
  checks: CheckResult[];
  integrity: SourceIntegrityEvidence;
  gateReportDigest: Sha256;
  artifacts: ArtifactRef[];
  artifactManifest: ArtifactRef;
  verdict: ProofVerdict;
  startedAt: IsoDateTime;
  endedAt: IsoDateTime;
  digest: Sha256;
}
```

The trusted host alone constructs the record and recomputes all digests. Failed/inconclusive records are retained gate evidence and cannot authorize `proved`; a `ProofRef` eligible for promotion requires `verdict = "proved"` and exact current candidate/spec/approval/config/environment/check/artifact bindings. Final production proof storage, lifecycle, root transition, and promotion linkage remain Session 09. This plan's fake `ProofWriter` has no agent-facing implementation and cannot update a target ref or domain snapshot.

## 8. Examples, fixtures, and confidentiality data flow

### 8.1 Normalized examples

The following abbreviate common IDs only for readability; executable fixtures contain complete valid branded identities and digests.

**Successful required check:**

```json
{
  "schemaVersion": 1,
  "invocationId": "hin_01jycq8f7wq2v4n6m0k8e3t5c0",
  "checkRunId": "chr_01jycq8f7wq2v4n6m0k8e3t5c1",
  "checkId": "behavior.rejects-expired-token",
  "runIndex": 1,
  "checkSpecDigest": "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "required": true,
  "outcome": "passed",
  "verdict": "passed",
  "flaky": false,
  "process": {
    "schemaVersion": 1,
    "operationId": "op_01jycq8f7wq2v4n6m0k8e3t5c2",
    "state": "exited",
    "exitCode": 0,
    "stdout": [],
    "stderr": [],
    "spills": []
  },
  "artifacts": [],
  "digest": "sha256:fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210"
}
```

**Assertion failure:** the same host shape has `process.state = "exited"`, nonzero `exitCode`, `outcome = "failed"`, `verdict = "failed"`, and a validated observation artifact whose failure is `{ "kind": "assertion", "assertionId": "auth.expired.status" }`. In RED this satisfies an intended failure only when it equals `ExpectedAssertion`; in PROVE it yields `REQUIRED_CHECK_FAILED`. Setup/fixture/tool failures instead normalize to `inconclusive`.

**Infrastructure failure:** no observation is accepted. `process.state = "unknown"`, `outcome = "infrastructure_failure"`, and safe failure code `COMMAND_OUTCOME_UNKNOWN` are retained. The runner stops/fences the environment and does not respawn; there is no `ProofRecord` eligible for any verdict.

**Malformed planner output:**

```text
{"schemaVersion":1,"protocolVersion":1,...}
{"schemaVersion":1,"protocolVersion":1,...}
```

The host returns `HOOK_OUTPUT_INVALID` with a safe JSON path/reason and a stage-only raw-output artifact. It does not select the first document, execute checks, or treat nonzero/exit 0 as success. Duplicate keys, unknown versions/fields, oversized stdout, and valid JSON with the wrong `sourceIdentityDigest` follow the same invalid-contract path.

**Timeout:** `process.state = "timed_out"`, `outcome = "timeout"`, and `verdict = "inconclusive"`; a complete-looking late observation remains diagnostic. A required PROVE timeout produces `REQUIRED_CHECK_TIMEOUT`, not `failed` or `proved`.

**Partial artifact:** the object store has only an unreferenced staging temp file and a pending `RetentionItem`. The required check is `missing`, no `ArtifactRef` is issued, the manifest has `complete = false`, and cleanup is refused. Replay may adopt only byte-complete digest-verified objects under the original operation.

**Committed replay:** a request with the same `invocationId`, `operationId`, and `requestFingerprint` returns the original `resultDigest`, `CheckResult`s, and artifact manifest without invoking SBX. Changed content returns `OPERATION_ID_CONFLICT`; a late old-attempt result remains retained history and cannot satisfy the active attempt.

### 8.2 No-network fixture protocol

Extend the serial fixture with local adapter executables and prebuilt dependencies only:

- successful RED: one intended assertion failure, one passing control, one passing regression, and one detected sabotage;
- wrong RED failure: setup/fixture failure and an assertion ID mismatch;
- unexpected RED pass and surviving sabotage mutant;
- valid assertion failure for GREEN/PROVE and valid full PROVE success;
- empty manifest, empty executed suite, skip, explicit fail-fast, retry-then-pass flakiness, malformed/duplicate/unknown-version output, wrong source identity, nonzero hook with valid JSON, and valid command with malformed observation;
- planner/check timeout, SBX/bridge/storage failure, lost completion, cancellation, and late old-attempt output;
- missing/partial/digest-mismatched artifacts, symlink/traversal/special-file export, interrupted store rename/export, and committed replay;
- GREEN draft rejection, protected recreation, late/malformed worker, incomplete expected-worker handoff, and cross-worker artifact access;
- candidate/spec/gate/source mutation after all checks pass.

Fixture commands use no network and deterministic clocks/seeds. Protected and secret canaries appear in RED/PROVE fixtures, while distinct worker canaries test cross-worker isolation. Every fixture has expected request/manifest/observation/result/artifact digest vectors. Fake storage/Git/SBX ports drive all crash windows first; real temporary Git and SBX 0.55.0 conformance then repeat the process, capture, spill, and mutation cases without claiming Session 07/09 workflow acceptance.

### 8.3 Redaction/data-flow diagram

```text
RED capture/spec ──► RED request/planner/checks ──► raw RED logs/artifacts
      │                         │                         │
      │                         │                         └─► RED/operator grants only
      │                         └─► host RedEvidence ──► Session 07 review
      │                                                        │
      │                              authenticated human       │
      │                              exact-spec approval       │
      └──────────────────────────────► PROVE exact inputs ◄────┘

GREEN worker draft + host capture ──► own claim_green request/checks
      │                                      │
      │                                      └─► own raw logs/artifacts
      │                                      └─► host WorkerClaimEnvelope
      │                                             (host capturedCommit)
      └─ X no spec/approval/RED/gate/other-worker/host-path inputs

Candidate + approved spec + gate inputs ──► fresh PROVE copy
      │                                         │
      │                                         └─► raw PROVE logs/artifacts
      │                                              PROVE/operator only
      └─► host GateReport + host ProofRecord evidence ──► Session 09

All stdout/stderr/spills/failures ──► stage-scoped raw retention
                                   └─► cross-boundary fixed codes only
```

Tests place canaries in protected file bytes, spec/gate paths, approval rationale, artifact logical names, reports, stderr, spills, malformed output, and host paths. They assert absence from every GREEN request/response, `ChildResult`, `Failure`, claim visible to another worker, artifact manifest/grant, log view, and parent-visible safe result. Structural input exclusion is the primary defense; canary scanning verifies test coverage rather than serving as the confidentiality mechanism.

## 9. Security, attack, and recovery matrix

Every row additionally asserts: no host fallback; no weaker layout/policy; no hook/worker approval, promotion, candidate, proof, or domain write; no claim-to-proof shortcut; no blind repeat of an unknown effect; and no deletion before complete current retention/export.

| Attack/failure | Required behavior |
|---|---|
| Hook/check argv injection, shell/MCP substitution, model-selected cwd/env | Strict argv/cwd/policy validation rejects before spawn. No host environment or shell is constructed. |
| Duplicate JSON keys, unknown fields/versions, multiple documents, trailing prose, wrong request/source identity | Invalid contract with bounded safe path/code; raw bytes stage-only; no checks or success. |
| Oversized stdout/stderr/spill | Abort/fence at accepted cap, retain pending spill/log evidence, normalize non-pass; never parse truncated JSON as valid. |
| Secret/protected strings in failures, artifact names, logs, reports | No raw text crosses audience boundary; fixed safe codes and explicit grants only. Protected raw evidence stays RED/PROVE/operator scoped. |
| `claim_green` used as an exfiltration channel | Request has no protected refs/content; executable is nonprotected; output is host-normalized. Per-worker artifacts cannot reference other namespaces. |
| ArtifactRef/storeKey/URL/host path guessing | Only validated ref + active audience grant + exact object read-back succeeds; derived store keys are not authority. |
| Symlink/traversal/special file/hardlink/case collision | Shared path/no-follow policy rejects; no target is followed or published; evidence remains pending export. |
| Digest/length/media mismatch or duplicate artifact ID/path | Reject publication/evidence; existing different content is never overwritten and duplicate IDs cannot alias grants. |
| Partial write/export interruption | No accepted ref/complete manifest; reconcile exact postconditions by original operation, retain pending items, refuse removal. |
| Invalid RED capture/spec identity | Fail before planner; worker SHA/prose cannot repair it. No RED submission. |
| Unexpected RED pass | `unexpected_pass`; no `evidence_valid` and no human approval record synthesized. |
| RED wrong failure/setup/missing module | `wrong_failure` or `inconclusive`; not valid intended assertion evidence. |
| Missing/failed RED control or regression | `control_failed`/`regression_failed`; intended failures alone are insufficient. |
| Surviving required sabotage/mutant | `sabotage_failed`; no score laundering or silent exclusion. Explicit not-applicable remains review evidence. |
| GREEN protected delta/recreated `.git` or protected path | Trusted capture/validation rejects; no envelope/ClaimRef; all unaccepted content retained. |
| Late/malformed/incomplete worker or missing expected claim | No current claim/handoff acceptance; Session 07 decides policy, never automatic success/rework. |
| Worker declares commit/proof/candidate/artifact grants | Strict draft parser rejects/ignores no authority; host capture/writer alone supplies accepted fields. |
| Empty/skipped/timed-out/missing/malformed required check | Never success; normalized missing/inconclusive/timeout codes and retained evidence. |
| Any later run passes after an earlier non-pass | All runs retained, `flaky = true`; required success blocked. Unknown outcomes are not retried. |
| Nonzero hook with valid report | `HOOK_EXIT_NONZERO`; manifest not executed and report cannot authorize anything. |
| Valid report with wrong source identity | `malformed`/invalid invocation; no result adoption. |
| Malformed observation after successful check command | Required check `malformed`; no PROVE/claim/RED success. |
| Source/spec/gate mutation after checks | `SOURCE_MUTATED`, proof invalid even with all passes; no cleaning/reuse. Candidate/spec change needs new proof. |
| Crash before spawn/during execution/after exit before commit | §6.3 postconditions decide resume/unknown; no duplicate arbitrary effect. |
| Crash during artifact export/result persistence/stage handoff | Adopt only exact committed/digest-verified results; partial evidence stays pending and late fences hold. |
| Cancellation/timeout with escaped process or uncertain drainage | Close admission/bridge and stop microVM; cancellation remains unresolved until fenced. |
| Hook/check capacity exhaustion | Immediate safe capacity failure; no queue, second FeatureJob, scheduler, or automatic eviction. |
| Cleanup with unexported logs/spills/artifacts | Stop/preserve only; complete current export precedes separate authenticated removal. Export itself is not proof. |

## 10. Implementation phases

### Phase 06.1 — Schemas, canonical fixtures, and compatibility tests

**Objective:** Implement the strict wire/evidence contracts and deterministic validators without executing processes.

**Dependencies:** Accepted Plans 01–06, including amendment A04-1/A05-2; Phase 01.1 contract tooling.

**Modules/files:**

- `packages/hooks/src/{contracts,requests,responses,check-manifest,check-observation,check-result,identities}.ts`.
- `packages/hooks/src/{red-evidence,worker-claim,green-handoff,gate-report,proof-record}.ts`.
- `packages/hooks/schemas/`, `packages/hooks/examples/`, and validator/canonicalization tests.
- `fixtures/serial-project/tools/claim-green.mjs` relocation and protected `hooks/` layout fixtures.

**Ordered steps:**

1. Implement branded invocation/check-run identities, all §§3–4 and §7 schemas, strict JSON grammar, and canonical digest vectors.
2. Implement hook/package/source/purpose/expectation/minimum validation and fixed argv/env/cwd policy.
3. Implement host-only record builders and ensure hook/worker wire schemas have no approval/proof/domain/captured-commit authority fields.
4. Add success/assertion/infra/malformed/timeout/partial/replay examples and compatibility fixtures for every supported version (initially only 1).
5. Validate the `claim_green` visibility rule and fixture relocation; reject a protected claim hook before any environment effect.

**Acceptance:** Every valid example round-trips; duplicate/unknown/oversized/wrong-source/contradictory documents fail with stable safe codes; changing any command/env/cwd/source/approval/check identity changes the appropriate digest; no response schema can express approval, promotion, proof, candidate creation, or domain state.

**Fixtures/docs:** Versioned JSON Schemas, digest vectors, project-adapter guide, protocol compatibility policy.

**Explicit non-goals:** Process execution, artifact I/O, real SBX/Git, workflow orchestration, proof persistence.

**Handoff:** Frozen version 1 contracts and malicious wire corpus for artifact/runner phases.

### Phase 06.2 — Content-addressed store, manifests, log/spill export, and retention

**Objective:** Implement immutable verified publication, explicit grants, complete bundles, and interruption recovery against fake storage first.

**Dependencies:** Phase 06.1; accepted Plan 02 operations and Plan 04 retention ports.

**Modules/files:**

- `packages/artifacts/src/{store,keys,records,grants,operations,read-authorization}.ts`.
- `packages/artifacts/src/{manifest,bundle,limits,retention,export-sink,reconcile}.ts`.
- `packages/artifacts/test/{digests,partials,grants,manifests,export,restart}.test.ts`.
- Host-only filesystem staging and fake guest-export adapters.

**Ordered steps:**

1. Implement derived keys, owner/grant records, prepared publication operations, no-follow preflight, streaming hash/length limits, read-back, atomic no-overwrite publication, and authorized reads.
2. Implement manifests with file/symlink/directory/deletion entries, complete/read-back rules, and Plan 05 snapshot integration points.
3. Register request/stdout/stderr/spill/artifact retention requirements at current revisions and implement `ArtifactExportSink` receipts/export manifests.
4. Implement stage/role visibility policy and safe cross-boundary derivatives; add canary/data-flow tests.
5. Inject crashes at staging, hash, rename, record, retention, and export commit; then run real temporary-filesystem/SBX copy conformance.

**Acceptance:** Partial/unowned/forbidden/mismatched content never satisfies evidence or reads; replay adopts exact bytes only; symlink/special-file attacks fail; all logs/spills/artifacts survive until complete current export; GREEN canaries never appear in unauthorized views; no export is labeled proof.

**Fixtures/docs:** Artifact layout/grant matrix, bundle examples, interruption/recovery runbook, redaction/data-flow tests.

**Explicit non-goals:** Automatic artifact deletion, public bucket URLs, hook execution, domain transitions, proof semantics.

**Handoff:** Tested `ArtifactExportSink` and retention primitives for the hook runner and workspace lifecycle.

### Phase 06.3 — Replay-safe planner/check runner over `ExecutionEnv`

**Objective:** Execute planners and checks through accepted scoped environments with stable operations, bounded output, observations, and complete crash journaling.

**Dependencies:** Phases 06.1–06.2 and Phase 04.4 scoped resolver/completions.

**Modules/files:**

- `packages/hooks/src/runner/{invocation,request-builder,planner,check-executor,process-evidence,reconcile}.ts`.
- `packages/hooks/src/runner/{argv-policy,environment,output,source-integrity}.ts`.
- `packages/hooks/test/runner/{spawn,timeout,abort,output,replay,late-effects}.test.ts`.
- Controllable fake `ExecutionEnv`, completion journal, clock, and operation store.

**Ordered steps:**

1. Implement exact request construction/fences and memoized invocation/check/artifact identities.
2. Implement planner prepared→spawn→strict response→manifest validation and sequential check execution with per-run operations.
3. Add fixed environment identity variables, observation collection/reconciliation, artifact declarations, output/spill retention, and source pre/post scans.
4. Implement definite versus unknown completion, timeout/abort drainage, microVM stop handoff, and every §6.3 crash window.
5. Add bounded declared retry/flaky handling and fail-fast without automatic unknown retries.
6. Run no-network fixture hooks through fake SBX, then real SBX 0.55.0 planner/check conformance.

**Acceptance:** No shell/MCP/host execution path exists; every effect has exact identities; duplicate committed requests cause zero spawns; every unknown process follows reconciliation without blind repeat; timeout/malformed/missing/infra/cancel outcomes never pass; late output cannot cross attempts; real spill/process drainage evidence is retained.

**Fixtures/docs:** Hook runner traces, crash matrix, ExecutionEnv conformance report, operator recovery codes.

**Explicit non-goals:** RED/GREEN business decisions, candidate/proof lifecycle, automatic process retry, concurrent check scheduler.

**Handoff:** Generic replay-safe execution engine for all three normalizers.

### Phase 06.4 — `author_red` adapter and baseline-evidence classification

**Objective:** Consume exact RED captures and produce validated `RedEvidence` without approval/domain behavior.

**Dependencies:** Phases 06.1–06.3 and Phase 05.4 capture/post-capture RED view.

**Modules/files:**

- `packages/hooks/src/red/{request,validate-capture,normalize,evidence}.ts`.
- `packages/hooks/test/red/{intended-failure,unexpected-pass,wrong-reason,controls,sabotage,replay}.test.ts`.
- No-network RED fixture adapters and protected canaries.

**Ordered steps:**

1. Validate exact capture/spec/protected evidence and assemble the sequential post-capture RED coordination validation view.
2. Invoke the protected planner and enforce RED manifest minimums/purpose/expected assertions.
3. Normalize intended failures, unexpected passes, wrong reasons, controls/regressions, sabotage/not-applicable, retries, and source integrity.
4. Publish RED-only evidence/manifests and construct the host `RedEvidence` suitable for the later RED stage.
5. Test invalid capture identity, infrastructure separation, late worker/capture, and replay after a fresh RED attempt/worker.

**Acceptance:** Only exact expected assertion failures plus required passing controls/regressions and satisfied sabotage policy yield `evidence_valid`; unexpected pass/setup failure/missing evidence/infra cannot submit; no worker/hook creates spec identity or approval; GREEN receives no RED input/artifact/log.

**Fixtures/docs:** RED evidence examples, expected-assertion authoring guide, sabotage classification and fixture report.

**Explicit non-goals:** Human/RED collaboration, approval sequencing, GREEN start, spec capture reimplementation.

**Handoff:** Validated RED evidence port for Session 07.

### Phase 06.5 — `claim_green` adapter, host envelopes, redaction, and rejection

**Objective:** Validate each exact worker capture/draft and construct accepted claims/handoff only from host-verified data.

**Dependencies:** Phases 06.1–06.3, Phase 05.4 capture, and accepted Plan 03 envelope/result stores.

**Modules/files:**

- `packages/hooks/src/green/{request,validate-worker,normalize,claim-writer,handoff}.ts`.
- `packages/hooks/src/green/{visibility,rejection}.ts`.
- `packages/hooks/test/green/{claims,rejection,fences,redaction,handoff}.test.ts`.
- Two-worker fixture with per-worker canaries and visible nonprotected claim hook.

**Ordered steps:**

1. Validate active worker/task/brief/result/capture/protected/scope identities and exact post-capture GREEN projection.
2. Run per-worker planner/checks and normalize clean non-flaky required handoff evidence.
3. Construct host `WorkerClaim` and accepted `WorkerClaimEnvelope` with trusted `capturedCommit`, refs, artifacts, and safe bounded worker content.
4. Implement rejection for late/malformed/incomplete drafts, checks/artifacts/source mutation, and incomplete expected-worker handoff.
5. Exercise two concurrent isolated validations, cross-worker reads, protected/RED/gate/canary injection, replay, and fresh-attempt fencing.

**Acceptance:** A claim never supplies its own commit or becomes proof/candidate; only complete exact expected workers produce accepted `GreenHandoff`; rejection causes no automatic rework/domain change; no protected/other-worker/host/credential data reaches a worker through any protocol/artifact/log/failure path.

**Fixtures/docs:** Claim/evidence/envelope examples, rejection code matrix, GREEN data-flow conformance report.

**Explicit non-goals:** Worker assignment, orchestration/rework policy, integration/candidate construction, full PROVE.

**Handoff:** Trusted claim and handoff ports for Sessions 07/09.

### Phase 06.6 — `full_prove` normalization and proof evidence

**Objective:** Run the authoritative manifest against the exact fresh candidate/spec/gate environment and construct host gate/proof evidence with fail-closed verdicts.

**Dependencies:** Phases 06.1–06.3 and Phase 05.6 standalone PROVE copies/mutation detection.

**Modules/files:**

- `packages/hooks/src/prove/{request,validate-inputs,normalize,gate-report,proof-evidence}.ts`.
- `packages/hooks/src/prove/{integrity,proof-writer-port}.ts` and strict fake writer.
- `packages/hooks/test/prove/{verdicts,flaky,empty,malformed,infra,mutation,replay}.test.ts`.

**Ordered steps:**

1. Validate candidate/spec/approval/config/package/workspace/environment/object-closure identities before spawn.
2. Run the protected full-PROVE planner and enforce the nonempty authoritative manifest minimum.
3. Execute checks with declared fail-fast/retry and normalize every required/optional outcome using §7.3 precedence.
4. Recompute trusted source/spec/gate/candidate manifests after execution and invalidate any mutation.
5. Construct `GateReport` and exact bound `ProofRecord`; exercise the host-only fake writer without production lifecycle/root/promotion integration.
6. Run real temporary Git + SBX no-network success/failure/mutation/conformance fixtures.

**Acceptance:** Only complete clean required passes with intact exact inputs produce `proved`; failed assertion is a completed failed gate, inconclusive/skip/timeout/missing/malformed/flaky cannot succeed, infrastructure produces no fabricated verdict, and mutation always invalidates. No claim/hook output writes proof or promotion state.

**Fixtures/docs:** Gate/proof examples, verdict truth table, environment-binding vectors, real SBX/Git evidence.

**Explicit non-goals:** Candidate construction, final durable proof lifecycle, root transition, promotion/CAS, automatic GREEN rework.

**Handoff:** Exact proof-evidence schema and host gate port for Session 09.

### Phase 06.7 — End-to-end fixture protocol and reproducible release evidence

**Objective:** Compose all three adapters with no network, reproducible artifacts, complete attack/crash coverage, and real-provider conformance while leaving workflows in later sessions.

**Dependencies:** Phases 06.1–06.6.

**Modules/files:**

- `fixtures/serial-project/{spec,hooks,tools}/` executable planners/check adapters and deterministic observations.
- `packages/hooks/test/acceptance/{author-red,claim-green,full-prove,replay,data-flow}.test.ts`.
- `packages/hooks/test/conformance/{real-git,sbx-0.55}.test.ts`.
- `docs/reference/hooks.md`, `docs/reference/artifacts.md`, and sanitized verification reports.

**Ordered steps:**

1. Compose successful RED, rejected RED variants, two-worker GREEN acceptance/rejection, and full PROVE outcomes against fake ports.
2. Replay every §9 attack/crash row and assert the common no-fallback/no-authority/no-loss invariants.
3. Run the complete fixture with real temporary Git captures/workspaces and SBX 0.55.0, recording versions and no-network evidence.
4. Verify byte-reproducible canonical requests/manifests/results/artifact hashes across repeated clean fixture runs; process timestamps are injected fixed values in deterministic vectors.
5. Export complete current bundles, interrupt/reconcile them, and prove cleanup remains blocked until every log/spill/artifact is retained.
6. Document the exact handoff ports and explicitly mark Session 07/09 integration as untested/unaccepted here.

**Acceptance:** All fixture outcomes and digest vectors pass with no network; fake and real conformance agree; protected/canary data stays within authorized audiences; no unknown effect repeats; no hook/worker can approve/promote/write domain state; no unexported evidence is removed; no serial workflow acceptance is claimed.

**Fixtures/docs:** Adapter developer guide, fixture protocol, attack/crash matrix results, redaction/data-flow proof, reproducibility and retention reports.

**Explicit non-goals:** Actual RED/GREEN orchestration, approvals, candidate merging, final proof persistence/promotion, admission, transport, TUI, real-project certification.

**Handoff:** Complete tested hook/check/artifact subsystem and explicit interfaces for Sessions 07 and 09.

## 11. Traceability and completion boundary

### 11.1 Planning invariants

| Invariant | Session 06 enforcement |
|---|---|
| Serial MVP; no second scheduler | Sequential per-invocation checks, immediate capacity errors, no queues/reservations/admission changes. |
| Root-owned domain state | Host normalizers return evidence only; no hook/artifact/worker API can write root snapshots or decisions. |
| Fresh attempt/task/worker fencing | Every request/run/artifact/result binds full attempt plus worker/task/brief/result and active-fence checks. |
| Accepted SBX/`ExecutionEnv` and workspaces | Fixed scoped argv execution, sequential exact post-capture views, fresh standalone PROVE copy, no host fallback. |
| GREEN confidentiality | Physically absent protected inputs, nonsecret claim hook, per-worker grants, raw diagnostics stage-scoped, canary data-flow tests. |
| Claims are not proof | Host claim envelope uses captured commit; independent PROVE manifest/environment/host writer required for proof. |
| Exact proof binding | Candidate/spec/approval/config/gate/toolchain/policy/check/artifact/source-integrity digests in `ProofRecord`. |
| Human authority | `ApprovalRef` is host validated for PROVE; no protocol emits or mutates approvals/promotion. |
| Replay-safe effects | Stable operations/fingerprints, definite completion rules, postcondition reconciliation, no blind unknown repeat. |
| Retention before cleanup | Every raw/derived output has retention items and complete export manifests; partial content never authorizes removal. |
| Context is not authority | Only exact records/digests/captures feed results; transcript prose and worker claims remain supplementary evidence. |

### 11.2 Sketch acceptance criteria

- Criteria 3, 5, 7–10 receive concrete executable RED/claim/PROVE evidence and host-authority contracts; actual sequencing remains Sessions 07/09.
- Criterion 11 receives invocation/check/artifact journaling and restart recovery; full host/workflow restart proof remains later integration work.
- Criteria 19 and 21–23, and enforceable cross-job claims in criterion 20, remain post-MVP and unchanged.
- Criteria 25–26 receive exact worker/candidate/proof bindings; candidate construction and two-branch integration remain Session 09.
- Criteria 27–30 receive only safe evidence references; transport/TUI rendering remains Sessions 10–11.
- Criteria 31–32 receive structural no-host-fallback, complete artifact/log/spill retention, and export-first cleanup primitives.

### 11.3 Explicit later-session owners

- **Session 07:** Human/RED collaboration and approval sequencing, worker assignments, GREEN orchestration, use of `GreenHandoff`, and correction/rework policy.
- **Session 08:** Post-MVP concurrent FeatureJobs, reservations, and admission; unchanged by hook capacity or check ordering.
- **Session 09:** Candidate construction, production `ProofRecord` persistence/lifecycle, root PROVE integration, and fast-forward-only promotion.
- **Sessions 10–11:** Authenticated transport, operator workflows, audit presentation, artifact review, and TUI behavior.
- **Session 12:** Complete end-to-end workflow certification, cross-platform measurements, and dependency-ordered delivery planning.

### 11.4 Session 06 completion check

This accepted plan, including amendment A04-1/A05-2, provides:

- Strict versioned argv/JSON planner protocols for all three hooks, machine check manifests/observations, and host-owned normalized outcomes.
- Exact RED capture, worker capture, and fresh candidate/spec/gate bindings, with no hook/worker self-issued source, approval, claim commit, candidate, or proof.
- A replay-safe planner/check/artifact journal covering spawn, execution, exit, export, result, cancellation, and late-attempt windows without blind repetition.
- Content-addressed immutable artifacts, explicit ownership/grants, safe path/type/deletion manifests, digest/length read-back, and complete log/spill/retention integration.
- Structural GREEN confidentiality and fixed-code cross-boundary failures rather than best-effort redaction of protected raw output.
- Fail-closed RED, claim, and gate rules for unexpected pass, wrong failure, empty/skipped/timeout/missing/malformed/flaky/infrastructure outcomes and source mutation.
- Seven independently testable implementation phases with fake-first crash tests, no-network fixtures, and real Git/SBX conformance.

Approval does not approve actual RED/GREEN orchestration, candidate/proof lifecycle/promotion, concurrent FeatureJobs/admission, transport, TUI behavior, or real-project certification, and does not change the accepted serial/root-owned/human-controlled MVP architecture.
