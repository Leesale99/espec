# Plan 04 — Sandbox runtime and ExecutionEnv

> **Status:** Accepted, including Plan 06 amendment A04-1
> **Session:** 04 — Sandbox runtime and ExecutionEnv
> **Accepted foundations:** [`01-mvp-and-domain.md`](01-mvp-and-domain.md), including A02-1; [`02-durable-state-and-tasks.md`](02-durable-state-and-tasks.md), including A03-1; and [`03-agents-main-and-context.md`](03-agents-main-and-context.md)
> **Prior handoff:** [`../handoffs/03-to-04.md`](../handoffs/03-to-04.md)
> **Next:** [Handoff to session 05](../handoffs/04-to-05.md)
> **Accepted amendment:** A04-1 permits one sequential post-capture validation materialization per RED/GREEN owner so hook validation uses exact captured bytes; it adds no binding, mount, or agent capability
> **Verified provider:** local SBX **v0.55.0**, build `46438929366.1`, commit `4e3a1998da25c1634f14e4c6ddc6ccefc9904449`
> **Verified bridge:** `@earendil-works/pi-env` **1.7.0** package artifact and a disposable SBX smoke test
> **Scope rule:** This plan defines trusted physical execution primitives and strict fake/provider conformance tests. It does not assemble project workspaces, capture Git revisions, implement hook/check semantics, implement RED/GREEN workflows, or define transport/TUI behavior.

## 1. Decisions and preserved architecture

### 1.1 Decisions preserved

- The MVP remains serial: at most one non-terminal FeatureJob per project. Capacity failure returns an error immediately; it never queues a start, stage, worker, or Planning request and never admits a second FeatureJob.
- Main remains one independent durable project conversation. Planning remains an independent durable ownerless conversation per planning effort. Neither owns a FeatureJob or writes its application snapshot.
- The ownerless jobs conversation owns the background FeatureJob root. Only the root workflow and its accepted dead-root recovery path write domain state. Sandbox records are infrastructure associations, not domain/runtime mirrors.
- Every retry receives a fresh `AttemptId`, attempt number, and Pi `TaskId`. A RED retry also receives a fresh RED worker task. Job-scoped sandbox assignments carry the full accepted fence plus the exact worker/owner task.
- Accepted role profiles and `ExecutionBinding` remain unchanged. Session 04 resolves them; it does not let a role, brief, tool argument, or model choose a sandbox, host path, network rule, credential, or toolchain.
- Main/Planning abort/reset and TUI disconnect do not stop a FeatureJob or authorize sandbox cleanup. Terminal job handling stops unneeded sandboxes but preserves workspaces, commits, logs, artifacts, and audit records.
- Integration, PROVE, and promotion have no LLM conversation. Host-only integration/PROVE execution requests below do not extend the model-facing `ExecutionBinding` union or grant any agent capability.

### 1.2 Session 04 decisions

1. **Adopt SBX 0.55.0; do not downgrade to 0.54.0.** The installed CLI and daemon are healthy and the exact create/inspect/exec/cp/policy/secret/stop/rm control surface was checked locally. Runtime adapters accept only the verified version/build until a later compatibility review.
2. **Use one preassembled, digest-pinned V3 workload image.** It contains the toolchain and matching root-owned `pi-env` daemon. Runtime creation uses the immutable kit reference directly, not a mutable agent/tag, per-sandbox daemon copy, `sbx env`, or undocumented daemon socket.
3. **Use one lazy `Connection` per sandbox and one guarded `RemoteExecutionEnv` per binding/cwd.** The environment ID is stable across bridge reconnects but unique to the provider sandbox. The connection is disposable process state; durable assignment/spec/operation records are recovery authority.
4. **Allocate sandboxes by writable/trust boundary, not by role name.** Main and each Planning effort have persistent identities. RED coordination and its one RED worker use different sandboxes because their write authority differs. Every concurrent GREEN worker has a separate sandbox. Read-only Scouts share only when their exact read boundary and mount policy permit it.
5. **Make both physical mounts and a host-side guard fail closed.** Minimal mounts are the confidentiality/write boundary for shell-capable roles. A `ScopedExecutionEnv` additionally checks every path and effect. Canonical-path checks are defense in depth, not a substitute for excluding sensitive content from the sandbox.
6. **Treat every non-read-only provider or remote-environment effect as an operation.** Stable IDs, request fingerprints, exact owner fences, and postcondition reconciliation precede any retry. An unknown exec outcome is never blindly repeated.
7. **Use only sandbox-scoped, proxy-managed custom credentials for harness grants in this MVP.** A trusted profile registry maps accepted `CredentialGrant` values to exact host/env/header policy. The image declares no credential or SSH-agent capability. Global/ambient credentials are never treated as a grant.
8. **Require explicit network reconciliation, including ambient policy.** Exact host/TCP-port allows come from the immutable stage policy. Extra effective allows, unexpected usable credentials, or denied required rules fail closed. `policy check` supplements rather than replaces real egress tests.
9. **Separate desired lifecycle from observed provider health.** Stop preserves state; export proves retention; remove is authenticated and destructive. Missing/mismatched resources quarantine rather than silently recreating. No `prune`, `reset`, `rm --all`, or host fallback exists in the runtime.
10. **Interpret `resources.maxSandboxes` as the active harness-owned sandbox budget for this project.** `creating`/running resources consume it; stopped retained resources do not. Restarting one consumes a slot again. A separate host retention/disk health policy prevents unbounded retained state without automatically deleting evidence.

### 1.3 Rejected alternatives

- **Downgrading to researched SBX 0.54.0:** rejected because the installed 0.55.0 provider passed version, daemon, CLI, and bridge checks.
- **CLI-per-file-operation:** rejected; it cannot provide the complete efficient `ExecutionEnv` contract.
- **Copying the daemon on every sandbox start:** rejected for normal operation. Baked, hash-verified binaries avoid writable deployment and ownership drift. The disposable probe used copying only as a test mechanism.
- **One sandbox per role or one sandbox for an entire stage:** rejected. The boundary is the exact read/write/trust set; RED orchestration and RED writing cannot safely share a writable spec mount.
- **Sharing a RED worker or GREEN worker sandbox with a Scout:** rejected. A Scout receives no writable project/spec mount.
- **Treating `:ro`, clone mode, `.gitignore`, prompts, or tool omission as confidentiality:** rejected. Only physical exclusion protects content a role must not read.
- **Returning `NodeExecutionEnv`, a host shell, or a weaker environment on failure:** rejected without exception.
- **Blindly retrying create, policy, secret, filesystem, or command mutations after disconnect:** rejected. Reconcile the exact postcondition first.
- **Using global SBX secrets or SSH forwarding as implicit stage grants:** rejected. Scoped proxy-managed custom secrets and no SSH-agent capability are the MVP boundary.
- **Relying on `sbx inspect.network_policy.scope` or `policy check` alone:** rejected. Effective rules and actual egress behavior must be checked.
- **Automatic deletion after terminal work or external `sbx prune`:** rejected. Stop/export/remove are separate deliberate transitions.

No amendment to Plans 01–03 is required. A non-job `InfrastructureOperationRecord` below complements the accepted stage-owned `OperationRecord`; it does not add domain state, a queue, or a second workflow writer.

## 2. Verified installed contracts

### 2.1 SBX 0.55.0 evidence

Local checks established:

- `sbx version` reports exactly `v0.55.0`, the build/commit recorded above. `sbx diagnose` reports a healthy matching daemon, supported virtualization, writable storage, authenticated local operation, and deny-all global network policy.
- `sbx create AGENT|SANDBOX_KIT [PATH...]` accepts a digest-pinned OCI kit, deterministic `--name`, required `--cpus`/`--memory`, `--skills off`, `--static-mcp none`, `--pull missing`, and `--no-progress`. Mounts and skills/MCP choices are create-time decisions.
- `sbx exec [flags] SANDBOX COMMAND [ARG...]` supports argv, `-i`, `--no-progress`, `--user`, and `--workdir`; it auto-starts a stopped sandbox and cannot detach. Exit 125 means the command could not run; 127 normally means a missing guest executable.
- `sbx cp SRC DST` requires exactly one `SANDBOX:/absolute/path` side. Local copies can preserve numeric ownership/permissions; no symlink-following flag is used by the harness.
- `sbx inspect SANDBOX --format json` exposes provider ID, name, created/daemon versions, state, image digest, CPUs/memory, mounts, effective network policy metadata, secret names/sources, MCP mode/servers, sessions, and working directory. `sbx ls --format json` supplies the list envelope.
- `sbx policy allow|deny network --sandbox NAME ...` supports exact hosts/ports and TCP. `policy ls NAME --json` includes effective local/global rules and rule IDs. `policy rm network` removes an exact owned rule by ID/resource. `policy check network|http --json` evaluates policy without making a request.
- `sbx secret set-custom --sandbox NAME --host ... --env ... --header ...` stores a host-side value/source and exposes only a placeholder to the sandbox. Values can be read over stdin; dynamic `--ref`/`--command` sources stay on the host. `secret ls --json` includes metadata but also masked secret fragments/placeholders, so raw output is sensitive and is never persisted or logged.
- `sbx stop NAME --format json` and `sbx rm NAME --force --format json` return arrays of action objects. `rm` destroys the VM/container filesystem and sandbox-scoped secrets. Host-mount directories are not removed. The harness never uses `--all`, `prune`, or `reset`.
- Local create has no JSON output flag. Creation output is diagnostic only; a subsequent inspected name/ID/spec is authoritative. Local `--allow-network` is cloud-only, so local allows use `sbx policy allow network` before the first bridge/command.
- The V3 `com.docker.sandbox/long-running@1` capability prevents auto-stop after the last session. V3 kits must request `ssh-agent@1` to receive SSH forwarding; the harness image omits it. Global SSH forwarding is also false on the verified host, but the image/egress checks do not rely on that host setting.

A disposable mountless probe created with 0.55.0 verified the actual flow, not just help text:

1. Created `espec-plan04-probe` with one CPU, 1 GiB, skills off, and static MCP none.
2. Inspected `created_version: "v0.55.0"` and `daemon_version: "v0.55.0"`.
3. Deployed the exact Linux/arm64 daemon solely for the probe and ran `pi-env 1.7.0`.
4. Connected through `sbx exec -i`; `Connection.info()` returned protocol 1, version 1.7.0, OS `linux`, architecture `aarch64`, and features `listFiles` and `process`.
5. `RemoteExecutionEnv` successfully wrote/read a file and returned argv exit code 3.
6. Stopped and removed the probe. Both JSON results contained the expected `stopped`/`removed` action; a final check confirmed removal.

The probe also showed ambient global custom secret entries in `inspect.secrets` despite static MCP none and skills off. Therefore an empty MCP/skill configuration is not a credential boundary. Section 9 defines the required ambient-secret check.

### 2.2 `pi-env` 1.7.0 evidence

The project has not yet executed Phase 01.1 and does not currently have `@earendil-works/pi-env` installed in `node_modules`. The exact 1.7.0 npm artifact was therefore fetched outside the repository and checked; installation/pinning remains Phase 01.1 work.

- Package integrity: `sha512-H0dH3rCbxe6PAHNCW6q21Px4CHZJcy/QbXLF7YSbodvz9ca8otART9r3n13nW/eerk5IM8+Fd+gkJg/LUwH6+Q==`.
- Package shasum: `d2e4abc05a5e357271cede3f8c87e8c21f2e7c84`.
- Linux/arm64 daemon SHA-256: `7a7aab807cece7657fd21d46a053bbb1620841882fbfc5c4253496350c82fcb9`.
- Linux/x64 daemon SHA-256: `50f81cf1db8626119dec016ea59e759217ee1b2476a5f2dbf621f1eab71e885a`.
- Both guest binaries are statically linked executables. The package also ships other platforms, but Session 04 supports only Linux guests.

Verified API/semantics used here:

```ts
new Connection({
  command: readonly string[] | (() => Promise<readonly string[]>),
  onLog?: (text: string) => void,
});

connection.info(signal?): Promise<RemoteInfo>;
connection.session(): Promise<number>;
connection.request(op, json, options?): Promise<Reply>;
connection.close(): void;
connection.kill(id, session): void;
isConnectionLost(error): boolean;

new RemoteExecutionEnv({
  connection,
  id: string,
  cwd: string,
  shellPath?: string,
  shellEnv?: Record<string, string>,
  watch?: RemoteWatchOptions,
});
```

- `Connection` appends `serve --token <hex>` to the supplied command. The command therefore ends at the daemon path, or at a trusted resource-wrapper's daemon argument.
- Connections start lazily and restart on the next request after loss. Requests in flight during loss fail with code `unknown` and `lost: true`; mutation outcome is then unknown. Handles are valid only in the daemon session that opened them.
- Protocol frames are capped at 16 MiB. The daemon sends pings every five seconds and exits after 30 seconds without input, stdin EOF, or termination signals. It kills commands it can reach; a process that deliberately leaves its session, for example through `setsid`, is not guaranteed to be killed.
- `exec` timeout/abort/cleanup kills the command's process group/session. Timeout and abort are distinct. `ShellExecOptions.timeout` is in **seconds**. Output supports independent stdout/stderr streaming, bounded windows, and spill files.
- Spill output is written to a guest `pi-output-<uuid>.log` under a fresh temporary directory. `ShellExecResult.spillPath` and timeout/abort `ExecutionError.spillPath` are guest paths that must feed retention/export.
- Relative paths, `~`, and `file://` are resolved by the client using remote path rules. Symlink behavior is not a general “beneath this root” security primitive. The harness therefore combines path guards with minimal physical views.
- `registerEnvConformance` is not the 1.7.0 factory name. Installed `@earendil-works/pi-durable/testing` exports `createEnvConformance(options)`, which returns runner-independent cases; `withEnv` must supply a fresh empty writable cwd and `listFiles: true` enables those cases.
- The daemon environment is the guest image/SBX environment, not the host's environment. Command wrappers may inherit that guest baseline to retain SBX proxy settings, but callers never inherit the host environment and caller-supplied variables are filtered. No host secret is passed through `sbx --env`, `--env-file`, or argv.

### 2.3 Provider facts not assumed

- SBX 0.55.0 has no supported local create-time `--allow-network`; it is applied with `policy allow` after create and before use.
- SBX has no supported per-command idempotency token. A local `OperationId` does not make an arbitrary guest command idempotent.
- `policy check` does not model every resolved-IP/runtime transport case. Negative checks and real egress probes remain necessary.
- `inspect.secrets` does not prove whether a credential is usable for a granted host. The adapter correlates scoped metadata, the credential profile, ambient custom-secret targets, and effective network rules.
- `RemoteExecutionEnv` connection recovery does not prove a mutation did or did not happen. Its automatic reconnect is wrapped by the operation rules below.
- CPU/memory flags do not provide a process cap. The image includes `prlimit`, and the trusted bridge starts the daemon under an exact `RLIMIT_NPROC`; this is conformance-tested rather than inferred.

## 3. Architecture and ownership

```text
Trusted host control plane
  Accepted binding + owner/fence + immutable ConfigSnapshot/policy
                         │
                         ▼
               ExecutionEnvResolver
                 │             │
                 │             └── kind none → no project env/cwd/filesystem
                 ▼
       SandboxManager ─── Sandbox/Assignment/Operation records
                 │
                 ▼
          typed SbxCli ─── local sandboxd (CLI only)
                 │
                 ▼
          BridgeManager ─── one Connection per provider sandbox
                 │           sbx exec -i ... pi-env
                 ▼
       Scoped/Fenced RemoteExecutionEnv per binding/cwd
                 │
                 ▼
       accepted workspace_* / project_* tool adapters

Trusted host-only stages ── integration/PROVE request ── same primitives
Session 05 WorkspaceProvider ── trusted mount plan ──► SandboxManager
Session 06 ArtifactExportSink ◄── retention/export ── SandboxManager
```

| Module | Sole responsibility | May not do |
|---|---|---|
| `SbxCli` | Versioned argv execution, strict output parsing, normalized provider errors | Select policy, infer recovery, parse table output, expose a shell |
| `SandboxManager` | Canonical specs/names, allocation, create/inspect/reattach, policy/secret reconciliation, capacity | Write FeatureJob state, queue work, delete host workspaces |
| `BridgeManager` | Connection cache/leases, daemon handshake, session/command accounting | Own durable identity, retry unknown mutations, expose raw connections to agents |
| `ExecutionEnvResolver` | Validate binding/policy/fence and return a scoped env or `none` | Infer host paths, broaden a brief, select arbitrary sandboxes |
| `ScopedExecutionEnv` | Path/effect guards, env/output limits, completion identity | Substitute for physical mounts or claim arbitrary commands are idempotent |
| `SandboxReconciler` | Restart operation/provider/bridge recovery and quarantine | Infer domain transitions, release the project slot, silently recreate |
| `WorkspaceProvider` port (Session 05) | Produce trusted sanitized mount/access plans from accepted scopes | Receive model-selected host paths or expose `.git` pointers |
| `ArtifactExportSink` port (Session 06) | Persist/digest exported logs/spills/evidence | Declare proof or accept unverified worker output as proof |

All records are host-only session-scoped infrastructure documents. They contain no `domainState`, Pi runtime outcome, admission queue, reservation, or mutable job catalog. The root reads failure/evidence references through accepted effect results; observers receive derived health snapshots only.

```ts
interface SandboxManager {
  prepare(input: {
    spec: SandboxSpec;
    mountPlan: WorkspaceMountPlan;
    policy: ExecutionPolicySnapshot;
    operationId: OperationId;
  }, ctx: Context): Promise<{ record: SandboxRecord; assignment: SandboxAssignment }>;
  ensureActive(input: {
    sandboxId: SandboxId;
    ownerFenceDigest: Sha256;
    operationId: OperationId;
  }, ctx: Context): Promise<{ record: SandboxRecord; assignment: SandboxAssignment }>;
  inspect(sandboxId: SandboxId, ctx: Context): Promise<SandboxStatusRecord>;
  stop(input: { sandboxId: SandboxId; operationId: OperationId }, ctx: Context): Promise<SandboxStatusRecord>;
  export(input: { sandboxId: SandboxId; operationId: OperationId; manifest: ExportManifest }, ctx: Context): Promise<{ manifest: ExportManifest; items: RetentionItem[] }>;
  remove(input: { sandboxId: SandboxId; operationId: OperationId; expectedManifestDigest: Sha256 }, ctx: Context): Promise<void>;
}

interface SandboxReconciler {
  reconcileOnOpen(ctx: Context): Promise<{
    healthy: SandboxId[];
    recoveryRequired: { sandboxId: SandboxId; failure: Failure }[];
  }>;
}
```

`prepare` persists intent and capacity admission but does not start a bridge. `ensureActive` performs create/reattach reconciliation and returns only after exact identity/policy verification. `inspect` returns the infrastructure status record, not a live job view. `stop`/`export`/`remove` require the preconditions in §10. `reconcileOnOpen` runs before environment admissions or Pi resume and never returns a replacement `SandboxId` implicitly.

## 4. Versioned contracts

### 4.1 Owners and bindings

The accepted `ExecutionBinding` is consumed unchanged. The trusted resolver uses a separate owner argument rather than adding authority to brief fields:

```ts
type MainExecutionOwner = {
  schemaVersion: 1;
  kind: "main";
  projectId: ProjectId;
  conversationId: ConversationId; // Accepted harness.root Main identity.
};

type PlanningExecutionOwner = {
  schemaVersion: 1;
  kind: "planning";
  projectId: ProjectId;
  planningRequestId: string;
  conversationId: ConversationId;
  ownerTaskId?: TaskId; // Required for a Planning specialist, absent for Planning itself.
};

type JobExecutionOwner = {
  schemaVersion: 1;
  kind: "stage" | "red_worker" | "green_worker" | "specialist";
  projectId: ProjectId;
  jobId: FeatureJobId;
  stageAttempt: StageAttemptRef;
  ownerTaskId: TaskId;
  workerId?: WorkerId;
  parentTaskId?: TaskId; // Scout's attenuating caller.
};

type ExecutionOwner = MainExecutionOwner | PlanningExecutionOwner | JobExecutionOwner;

interface HostStageExecutionBinding {
  schemaVersion: 1;
  kind: "integration" | "prove"; // Host-only; never accepted from an agent profile.
  workspaceId: WorkspaceId;
  sandboxId: SandboxId;
  cwd: string;
  policyDigest: Sha256;
}

interface ExecutionResolutionRequest {
  schemaVersion: 1;
  owner: ExecutionOwner;
  binding: ExecutionBinding;
  configSnapshot: ConfigSnapshotRef;
  roleProfileDigest: Sha256;
  briefDigest?: Sha256; // Required for RED worker and every specialist.
}

interface ResearchAccessPolicy {
  schemaVersion: 1;
  stage: NetworkStage;
  allow: { host: string; port: number }[];
  publicArtifacts: ArtifactRef[];
  policyDigest: Sha256;
}

type ExecutionResolution =
  | { kind: "none"; research: ResearchAccessPolicy }
  | { kind: "environment"; handle: ScopedExecutionHandle };
```

A host-stage request uses `JobExecutionOwner.kind = "stage"`, `HostStageExecutionBinding`, and no agent role/brief. The resolver entry point for it is separate and not registered as a conversation environment factory.

Owner/binding compatibility is exact:

- `main` requires the accepted Main owner and no job/planning fields.
- `planning` requires the exact Planning request/conversation. A Planning Scout additionally carries its live built-in delegation `ownerTaskId`.
- `red_coordination` and `green_coordination` require `owner.kind = "stage"` and `ownerTaskId = stageAttempt.taskId`.
- `red_worker`/`green_worker` require the corresponding worker kind, exact `workerId`, and `ownerTaskId` equal to the fresh worker task, not the parent stage task.
- `scout` requires a specialist owner, `attenuatedFrom = parentTaskId`, and a current parent fence. Planning Scouts use the Planning owner/task fence rather than a fabricated job attempt.
- `none` is valid only for Researcher. It has no sandbox/workspace/cwd and cannot resolve to an `ExecutionEnv` later in the same call.
- `integration`/`prove` require host-only caller capability and the exact current stage attempt. Promotion has no sandbox resolver entry point.

### 4.2 Trusted workspace and access inputs

Session 05 owns physical path assembly. Session 04 defines the port and validates its output:

```ts
type EnvironmentPath = string; // Absolute, clean Linux path; no "~", URI, NUL, newline, or "..".

interface SandboxMount {
  mountId: string;
  hostPath: string;             // Trusted host-only record; never model/tool input.
  target: EnvironmentPath;
  readOnly: boolean;
  sourceKind: "sanitized_view" | "worktree" | "scratch" | "artifact_input" | "artifact_output";
}

interface PathAccessRule {
  prefix: EnvironmentPath;
  read: boolean;
  write: boolean;
  exec: boolean;                // Execution below this tree; independent of read/write.
}

interface WorkspaceMountPlan {
  schemaVersion: 1;
  projectId: ProjectId;
  workspaceId: WorkspaceId;
  sandboxId: SandboxId;
  bindingKind: ExecutionBinding["kind"] | HostStageExecutionBinding["kind"];
  mounts: SandboxMount[];
  access: PathAccessRule[];
  assignedScopeDigest?: Sha256; // Exact RED worker brief assignment when applicable.
  canonicalCwd: EnvironmentPath;
  digest: Sha256;
}

interface WorkspaceProvider {
  plan(input: {
    owner: ExecutionOwner;
    binding: ExecutionBinding | HostStageExecutionBinding;
    configSnapshot: ConfigSnapshotRef;
    briefDigest?: Sha256;
  }): Promise<WorkspaceMountPlan>; // Trusted Session 05 implementation; strict fake now.
}
```

Validation before create:

- Host paths come only from this trusted port. They are absolute, normalized, NUL/newline/colon-free for unambiguous SBX argv, and opened with no-follow/canonical parent checks. Every mount target is absolute, clean, non-root, colon-free, and unique.
- Overlapping targets are rejected unless a provider fixture proves the exact nested-mount behavior. Any read-only parent with a writable child must preserve the child's intended boundary and hide every unassigned sibling. A writable `/spec` ancestor can never authorize unassigned paths.
- Host symlinks, `.git` file pointers, mount-target traversal, and duplicate/ambiguous paths fail. No path is inferred by reading an untrusted `.git` pointer.
- `canonicalCwd` must be inside an allowed readable mount and equal `binding.cwd`. It cannot be `/`, `/home/agent`, `/tmp`, the daemon directory, or an arbitrary image directory.
- The mount plan digest covers ordered mounts, access rules, workspace/sandbox/binding identities, assigned scope, and cwd. The RED worker's `assignedScopeDigest` must equal the exact sealed brief's assignment.
- GREEN/GREEN Scout plans contain no protected spec, mutant, gate-internal, unrelated Git metadata, or credential mounts. Main/Planning plans contain only their accepted sanitized read view plus the permitted scratch.
- A Scout plan has no writable project/spec mount. A Scout cannot reuse a RED/GREEN worker sandbox.

The durable mount plan contains sensitive host paths and is readable only by trusted host infrastructure. Logs, errors, notices, and agent-visible records use IDs/digests, not those paths.

### 4.3 `SandboxSpec` and immutable identity

```ts
type SandboxOwnerRef =
  | { kind: "main"; projectId: ProjectId; conversationId: ConversationId }
  | { kind: "planning"; projectId: ProjectId; planningRequestId: string; conversationId: ConversationId }
  | { kind: "job"; projectId: ProjectId; jobId: FeatureJobId; attempt: StageAttemptRef;
      ownerTaskId: TaskId; workerId?: WorkerId }
  | { kind: "operator"; projectId: ProjectId; operationId: OperationId };

type GuestPlatform = "linux/arm64" | "linux/amd64";

interface ToolchainResolution {
  schemaVersion: 1;
  sourceKit: string;              // Exact immutable config toolchain.image.
  platform: GuestPlatform;
  assembledImageDigest: Sha256;  // Expected inspect.image_digest for this platform.
  daemonVersion: "1.7.0";
  daemonBinaryDigest: Sha256;
  daemonPath: "/usr/local/bin/pi-env";
  resourceWrapperPath: "/usr/bin/prlimit";
  evidenceDigest: Sha256;        // Build/provenance/test record, not a tag.
}

interface NetworkPolicySpec {
  stage?: NetworkStage;           // Absent means no network, e.g. integration.
  allow: { host: string; port: number }[]; // Canonical unique exact host/TCP-port pairs.
  denyAll: boolean;               // True exactly when allow is empty.
}

interface CredentialProfile {
  schemaVersion: 1;
  name: string;                   // Matches CredentialGrant.name.
  secretName: string;             // Matches grant.secret.name.
  kind: "custom";
  hosts: { host: string; port: 443 }[];
  envName: string;
  headers: string[];
  format: string;                 // Exactly one %s; never contains a value.
  profileDigest: Sha256;
}

interface CredentialSpec {
  grantName: string;
  profileDigest: Sha256;
  secretBindingId: string;        // Reference only; no value/source command.
}

interface SandboxResourcePolicy {
  cpus: number;
  memoryMiB: number;
  maxProcesses: number;
  maxConcurrentExec: number;
  maxConcurrentRequests: number;
  commandTimeoutMsDefault: number;
  commandTimeoutMsMax: number;
  bridgeStartTimeoutMs: number;
  outputWindow: { maxBytes: number; maxLines: number; minIntervalMs: number; bytesPerSecond: number };
  spill: { afterBytes: number; afterLines: number };
  maxCommandOutputBytes: number;
}

interface SandboxSpec {
  schemaVersion: 1;
  projectId: ProjectId;
  sandboxId: SandboxId;
  workspaceId: WorkspaceId;
  owner: SandboxOwnerRef;
  bindingKind: ExecutionBinding["kind"] | HostStageExecutionBinding["kind"];
  provider: "local_sbx";
  providerName: string;
  toolchain: ToolchainResolution;
  configSnapshot: ConfigSnapshotRef;
  mountPlanDigest: Sha256;
  network: NetworkPolicySpec;
  credentials: CredentialSpec[];
  resources: SandboxResourcePolicy;
  lifecycle: { longRunning: true; skills: "off"; staticMcp: "none"; sshAgent: false };
  specHash: Sha256;
}
```

`specHash` hashes canonical content excluding `specHash`. Names are derived without parsing Pi/provider IDs:

```text
projectTag = first 8 lowercase hex of SHA-256(projectId)
sandboxTag = first 16 lowercase hex of SHA-256(sandboxId)
providerName = "espec-" + projectTag + "-" + stableKindCode + "-" + sandboxTag
```

The result is unique by full `sandboxId` in the durable name index and satisfies the 2–63 character/name grammar. A hash-prefix collision is `SANDBOX_NAME_CONFLICT`, never an overwrite.

```ts
interface SandboxRecord {
  schemaVersion: 1;
  spec: SandboxSpec;
  providerId?: string;            // Set once after verified create; immutable thereafter.
  createOperationId: OperationId;
  createdAt: IsoDateTime;
}

interface SandboxAssignment {
  schemaVersion: 1;
  projectId: ProjectId;
  sandboxId: SandboxId;
  workspaceId: WorkspaceId;
  owner: SandboxOwnerRef;
  bindingKind: SandboxSpec["bindingKind"];
  cwd: EnvironmentPath;
  specHash: Sha256;
  policyDigest: Sha256;
  assignmentRevision: number;
  state: "prepared" | "active" | "stopped" | "quarantined" | "removed";
  updatedAt: IsoDateTime;
}

type SandboxLifecycle =
  | "creating" | "active" | "stopping" | "stopped"
  | "exporting" | "exported" | "removing" | "removed" | "recovery_required";

interface SandboxStatusRecord {
  schemaVersion: 1;
  sandboxId: SandboxId;
  lifecycle: SandboxLifecycle;
  retentionRevision: number;
  observed?: {
    providerId?: string;
    state: "running" | "stopped" | "missing" | "mismatched" | "unknown";
    sessions?: number;
    imageDigest?: Sha256;
    observedAt: IsoDateTime;
  };
  pendingExportIds: string[];
  unknownOperationIds: OperationId[];
  lastFailure?: Failure;
  updatedAt: IsoDateTime;
}
```

Bridge lease counts are disposable `BridgeManager` process state, not durable assignment fields. They never authorize work or appear in domain state. Main/Planning records live independently of jobs. A removed `SandboxId` is never reused.

### 4.4 Execution policy snapshot

```ts
interface ExecutionPolicySnapshot {
  schemaVersion: 1;
  projectId: ProjectId;
  owner: ExecutionOwner;
  binding: ExecutionBinding | HostStageExecutionBinding;
  configSnapshot: ConfigSnapshotRef;
  roleProfileDigest?: Sha256;     // Absent for host-only integration/PROVE.
  briefDigest?: Sha256;
  mountPlanDigest: Sha256;
  sandboxSpecHash: Sha256;
  accessDigest: Sha256;
  networkDigest: Sha256;
  credentialPolicyDigest: Sha256;
  resourcePolicyDigest: Sha256;
  policyDigest: Sha256;           // Canonical content excluding this field.
}
```

The resolver loads by `binding.policyDigest`, recomputes the digest, and requires exact equality of every field, including `workspaceId`, `sandboxId`, `cwd`, owner/fence, spec hash, and role/brief identities. Unknown versions/kinds/digests or an unresolvable snapshot fail before a provider call.

### 4.5 Operation envelopes and detail

Accepted Plan 02 `OperationRecord(kind = "sandbox")` remains the envelope for stage-owned effects. Main, Planning, and operator-only infrastructure use:

```ts
type InfrastructureOperationOwner =
  | { kind: "main"; conversationId: ConversationId }
  | { kind: "planning"; planningRequestId: string; conversationId: ConversationId }
  | { kind: "operator"; actor: ActorRef; purpose: "secret_provision" | "export" | "cleanup" | "repair" };

interface InfrastructureOperationRecord {
  schemaVersion: 1;
  projectId: ProjectId;
  operationId: OperationId;
  kind: "sandbox";
  owner: InfrastructureOperationOwner;
  jobId?: FeatureJobId;            // Correlation only for operator cleanup; no stage authority.
  requestFingerprint: Sha256;
  state: "prepared" | "unknown" | "committed" | "failed";
  resultRefs?: JsonObject;
  failure?: Failure;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

type SandboxOperationAction =
  | { kind: "create"; specHash: Sha256 }
  | { kind: "apply_network"; networkDigest: Sha256 }
  | { kind: "verify_credentials"; credentialPolicyDigest: Sha256 }
  | { kind: "revoke_credentials"; credentialPolicyDigest: Sha256 }
  | { kind: "stop"; expectedProviderId: string; retentionRevision: number }
  | { kind: "export"; exportManifestDigest: Sha256; retentionRevision: number }
  | { kind: "remove"; expectedProviderId: string; retentionRevision: number; exportManifestDigest: Sha256 }
  | { kind: "remote_file_mutation"; effectDigest: Sha256; bridgeSession?: number }
  | { kind: "remote_exec"; effectDigest: Sha256; bridgeSession?: number };

interface SandboxOperationDetail {
  schemaVersion: 1;
  operationId: OperationId;
  sandboxId: SandboxId;
  action: SandboxOperationAction;
  ownerFenceDigest: Sha256;
  createdAt: IsoDateTime;
}
```

There is exactly one lifecycle envelope per operation: accepted `OperationRecord` for a stage, otherwise `InfrastructureOperationRecord`. `SandboxOperationDetail` is immutable request detail, not a second status store. The request fingerprint covers the complete canonical action, sandbox/provider identity, exact owner fence, spec/policy/retention revisions, and effect content/preconditions.

Stage operations obtain IDs through accepted `runtime.memo`. Main/Planning allocation stores `createOperationId` before the call. Other trusted operations persist/memoize their ID before execution. Replaying an identical operation returns its receipt; changed content returns `OPERATION_ID_CONFLICT`.

### 4.6 Secret and retention records

```ts
interface SecretBindingRecord {
  schemaVersion: 1;
  secretBindingId: string;
  projectId: ProjectId;
  sandboxId: SandboxId;
  grantName: string;
  profileDigest: Sha256;
  providerName: string;
  scope: "sandbox";
  provisionedBy: ActorRef;
  sourceKind: "stored" | "ref" | "command";
  sourceDescriptorDigest?: Sha256; // No raw value, token, command, or resolver stderr.
  state: "provisioned" | "revoked";
  createdAt: IsoDateTime;
  revokedAt?: IsoDateTime;
}

interface RetentionItem {
  schemaVersion: 1;
  exportId: string;
  sandboxId: SandboxId;
  retentionRevision: number;
  kind: "workspace" | "command_log" | "spill" | "artifact" | "diagnostic";
  source: { envPath?: EnvironmentPath; operationId?: OperationId; artifactRef?: ArtifactRef };
  state: "pending" | "exported";
  result?: { artifactRef?: ArtifactRef; digest: Sha256; byteLength: number; exportedAt: IsoDateTime };
}

interface ExportManifestItem {
  exportId: string;
  kind: RetentionItem["kind"];
  source: RetentionItem["source"];
}

interface ExportManifest {
  schemaVersion: 1;
  sandboxId: SandboxId;
  retentionRevision: number;
  items: ExportManifestItem[]; // Immutable requirements; no state/result fields.
  digest: Sha256;
}
```

A new write/exec after export increments `retentionRevision` and creates required pending items; an old export cannot authorize removal of newer state. An `ExportManifest` is the immutable requirement projection for one revision. `RetentionItem.state/result` changes separately as exports complete; removal compares the manifest's IDs with current exported receipts. Session 05 supplies workspace retention items and Session 06 artifact/log items without changing this lifecycle.

## 5. Typed `SbxCli` boundary

### 5.1 API and process rules

```ts
interface SbxCli {
  verifyInstallation(ctx: Context): Promise<SbxInstallation>;
  create(spec: SandboxSpec, mounts: SandboxMount[], ctx: Context): Promise<{ name: string }>;
  inspect(name: string, ctx: Context): Promise<SbxInspectJson>;
  list(ctx: Context): Promise<SbxListEntryJson[]>;
  execManagement(request: SbxManagementExec, ctx: Context): Promise<SbxManagementExecResult>;
  copy(request: SbxCopyRequest, ctx: Context): Promise<void>;
  allowNetwork(name: string, rule: { host: string; port: number }, ctx: Context): Promise<void>;
  removeNetworkRule(name: string, ruleId: string, ctx: Context): Promise<void>;
  listNetworkRules(name: string, ctx: Context): Promise<SbxPolicyRuleJson[]>;
  checkNetwork(name: string, rule: { host: string; port: number }, ctx: Context): Promise<SbxPolicyCheckJson>;
  listSecretMetadata(name: string, ctx: Context): Promise<SbxSecretMetadata>;
  revokeCustomSecret(binding: SecretBindingRecord, ctx: Context): Promise<void>;
  stop(name: string, ctx: Context): Promise<SbxActionJson[]>;
  remove(name: string, ctx: Context): Promise<SbxActionJson[]>;
}
```

The executable is a host-deployment setting resolved to an absolute path before project config is accepted. It is never read from a brief/tool argument. Every invocation uses an argv array without a host shell, a minimal trusted host environment, `--no-input`, bounded stdout/stderr, abort support, and an operation-specific timeout. No resolved secret or arbitrary host environment is inherited.

Initial measured-candidate timeouts are: version/inspect/list/policy/secret metadata 10 s, network mutation 15 s, management exec 30 s, create 10 min including an immutable pull, copy 2 min after size/count preflight, stop 60 s, and remove 60 s. Bridge start is separately 30 s. Conformance measurements can tighten these values in the immutable runtime policy; timeout never converts uncertainty to success.

Management stdout defaults to 1 MiB and stderr to 64 KiB. Excess is `SBX_OUTPUT_TOO_LARGE`, not truncated JSON accepted as valid. Error diagnostics are bounded/redacted and exclude environment, argv values marked sensitive, secret-list output, raw resolver errors, and host paths.

### 5.2 Exact argv templates

```text
version:
  sbx --no-input version

create:
  sbx --no-input create
    --name <providerName>
    --cpus <cpus> --memory <memoryMiB>m
    --skills off --static-mcp none
    --pull missing --no-progress
    <sourceKit@sha256:...>
    [<hostPath>:<target> | <hostPath>:<target>:ro ...]

inspect:
  sbx --no-input inspect <providerName> --format json

list:
  sbx --no-input ls --format json

management exec:
  sbx --no-input exec --no-progress <providerName> <argv...>

copy:
  sbx --no-input cp <hostAbsolutePath> <providerName>:<guestAbsolutePath>
  sbx --no-input cp <providerName>:<guestAbsolutePath> <hostAbsolutePath>

network allow:
  sbx --no-input policy allow network --sandbox <providerName> --protocol tcp <host:port>

network rule removal:
  sbx --no-input policy rm network --sandbox <providerName> --id <observedRuleId> --force

network rules/check:
  sbx --no-input policy ls <providerName> --json
  sbx --no-input policy check network --sandbox <providerName> --json <host:port>

secret metadata/removal:
  sbx --no-input secret ls --sandbox <providerName> --json
  sbx --no-input secret rm --sandbox <providerName> --placeholder <observedPlaceholder> --force

stop/remove:
  sbx --no-input stop <providerName> --format json
  sbx --no-input rm <providerName> --force --format json
```

Zero-network creation additionally uses `--deny-network "**"` so even an ambient global/org allow cannot widen it. Network-enabled creation cannot combine blanket deny with allows because deny wins; it instead requires the effective-policy equality/subset checks in §9 before any bridge or management command that could use credentials.

The runtime never invokes `sbx run`, `sbx env`, `sbx kit add`, cloud commands, `prune`, `reset`, `rm --all`, `secret import`, `secret set --token/--value`, or an undocumented daemon API. Registry provisioning is a separate trusted build operation.

### 5.3 JSON and text validation

- Version text must exactly match the supported release grammar and expected `0.55.0`/build identity. `inspect.daemon_version` and new `created_version` must also match. Any other version is `SBX_VERSION_MISMATCH`.
- JSON is exactly one UTF-8 document with bounded depth, safe numbers, duplicate-key rejection, and no leading/trailing progress or table text. `--no-progress` is mandatory where available.
- Version-pinned validators reject unknown fields in security-relevant records, missing required fields, invalid enums, wrong types, and malformed digests/timestamps. Informational additive fields require an intentional adapter fixture update.
- `inspect.host_mounts` entries require exact `host_path`, `container_target`, and boolean `read_only`. Mount comparison is canonical by target/host/mode. `runtime_mounts` must contain only declared entries.
- `kits` entries are treated as provider strings, not stable IDs. The expected source/toolchain digest set must match the resolved toolchain evidence and no undeclared kit digest may appear. `image_digest` must exactly equal the platform resolution.
- `memory` is parsed with strict binary units and compared to `memoryMiB`; CPUs must be exact positive integers. `mcp_mode` must be `static`, `mcp_servers` empty, and sessions a nonnegative safe integer.
- `secrets` and `secret ls` output are sensitive raw input. Only normalized scope/type/name/target/env/profile matching survives in memory; masked fragments and placeholders are not written to durable records or ordinary logs. A placeholder is used ephemerally only for an exact owned revocation command.
- `stop`/`rm` require an array containing exactly one matching action/resource/name. `create`, `cp`, policy, and secret mutation text is not parsed as success evidence; postconditions are inspected independently.
- `sbx exec` exit 125 is infrastructure failure; 127 is `TOOLCHAIN_COMMAND_MISSING`. Other exit codes are command results only and never become a check verdict in this package.

### 5.4 Normalized errors

```ts
type InfrastructureErrorKind =
  | "validation" | "unavailable" | "not_found" | "mismatch"
  | "timeout" | "aborted" | "unknown_outcome" | "policy" | "capacity" | "internal";

interface InfrastructureError extends Error {
  kind: InfrastructureErrorKind;
  code: string;                  // Stable UPPER_SNAKE_CASE.
  operationId?: OperationId;
  sandboxId?: SandboxId;
  retryable: boolean;            // Informational only; never automatic retry authority.
  safeDetails?: JsonObject;
}
```

Required codes include `SBX_VERSION_MISMATCH`, `SBX_UNAVAILABLE`, `SBX_NOT_FOUND`, `SBX_OUTPUT_INVALID`, `SBX_OUTPUT_TOO_LARGE`, `SBX_IDENTITY_MISMATCH`, `SBX_SPEC_MISMATCH`, `SANDBOX_NAME_CONFLICT`, `SANDBOX_MISSING`, `SANDBOX_STATE_CONFLICT`, `SANDBOX_CAPACITY_EXCEEDED`, `SANDBOX_RETENTION_LIMIT`, `COMMAND_CAPACITY_EXCEEDED`, `TOOLCHAIN_COMMAND_MISSING`, `BINDING_UNSUPPORTED`, `POLICY_DIGEST_MISMATCH`, `ROLE_PROFILE_MISMATCH`, `ATTEMPT_FENCE_MISMATCH`, `WORKSPACE_GRANT_INVALID`, `PATH_ESCAPE`, `NETWORK_POLICY_MISMATCH`, `CREDENTIAL_NETWORK_MISMATCH`, `SECRET_UNAVAILABLE`, `SECRET_POLICY_CONFLICT`, `DAEMON_VERSION_MISMATCH`, `TOOLCHAIN_PLATFORM_UNSUPPORTED`, `BRIDGE_UNAVAILABLE`, `BRIDGE_SESSION_CONFLICT`, `COMMAND_OUTCOME_UNKNOWN`, `OUTPUT_LIMIT_EXCEEDED`, `EXPORT_REQUIRED`, and `SANDBOX_BRIDGE_ACTIVE`.

Mapping to accepted `Failure` is explicit: invalid trusted input is `validation`, policy denial is `policy`, provider/daemon/network/missing/timeout/unknown outcomes are `infrastructure`, and harness defects are `internal`. Abort remains cancellation, not a check failure. No mapper emits `CheckVerdict` or `ProofVerdict`. Safe details contain IDs/codes only.

## 6. Allocation, reattachment, and replay-safe provider effects

### 6.1 Allocation and creation

1. A trusted binding planner selects the accepted lifetime and allocates new `SandboxId`/`WorkspaceId` or names an existing exact assignment. Model values cannot supply them.
2. Load the immutable config/profile and trusted mount plan; construct/canonicalize `SandboxSpec`, `ExecutionPolicySnapshot`, assignment, `SandboxRecord`, and operation detail.
3. Check active capacity and host retention/disk health. Excess returns `SANDBOX_CAPACITY_EXCEEDED` or `SANDBOX_RETENTION_LIMIT` immediately. Nothing queues or stops another active owner to make room.
4. In one owning commit, persist the prepared operation, records, and next task checkpoint before calling SBX. Main/Planning use their own trusted host commits; job stages use accepted effect commits.
5. Reconcile by `providerName` before create. Absence permits create under the same operation. An existing resource enters the adoption checks below; a different request is a conflict.
6. Create with exact immutable argv. Do not attach or run an agent. The custom image has no install/startup command, credential request, or runtime network requirement.
7. Apply exact per-sandbox network allows and verify credentials/effective policy. For zero-network sandboxes the create-time blanket deny is already present.
8. Inspect and compare provider ID/name, created/daemon versions, assembled image/source kits, CPU/memory, all mounts/modes, MCP/runtime mounts, network, credentials, and no SSH agent. Any mismatch quarantines; there is no automatic remove/recreate.
9. Commit immutable `providerId`, observed postconditions, active assignment/spec, and operation `committed`. Only then may `BridgeManager` start a daemon.

### 6.2 Reattach decision table

| Condition | Required behavior |
|---|---|
| Same name, stored provider ID, exact spec/mount/image/policy/secret state | Reuse the sandbox and `ExecutionEnv.id`; create no operation or duplicate resource. |
| Create outcome unknown, no stored provider ID, exact matching resource found | Adopt only after every creation postcondition matches; commit the original operation. |
| Same name but different provider ID after create was already committed | `SBX_IDENTITY_MISMATCH`; quarantine and require operator recovery. |
| Image, mount, writable mode, kit, network, secret, CPU/memory, MCP, or cwd mismatch | `SBX_SPEC_MISMATCH`/`NETWORK_POLICY_MISMATCH`; never silently broaden or recreate. |
| Name absent before create ever committed | Original create may be retried once reconciliation proves absence. |
| Name absent after create committed | `SANDBOX_MISSING`; preserve assignment/history and fail the owning work. New recovery uses a new `SandboxId`, never silent reuse. |
| Provider state stopped | Revalidate everything, consume an active slot, then allow `sbx exec` bridge start to restart the same resource. |
| Provider state running with no current host bridge and zero sessions | Reattach after exact checks. |
| Provider reports unsupported/new state, malformed JSON, or unavailable daemon | Recovery-required infrastructure health; no domain rewrite or fallback. |

Reattachment never mints a new provider name to bypass a mismatch. Main/Planning recreation after external loss requires an explicit trusted repair operation and a new assignment/ID; stage retry follows accepted fresh-attempt behavior.

### 6.3 Mutation reconciliation

| Effect | Postcondition read before any repeat | Safe continuation |
|---|---|---|
| Create | `inspect` by deterministic name plus full spec | Adopt exact result; retry only if absent and create never committed. |
| Network allow | `policy ls --json` for exact scoped resource/action | Adopt observed owned rule ID; add only if absent. Never delete another rule to make it fit. |
| Network removal | Rule ID absence | Commit if absent; remove only the exact recorded owned ID. |
| Secret provision | Scoped metadata + durable `SecretBindingRecord` + profile | Adopt exact scoped binding. Existing different mapping is a conflict; never overwrite automatically. |
| Secret revocation | Scoped mapping absence | Commit if absent; revoke only the exact recorded placeholder/scope. |
| Stop | `inspect.state`, provider ID, sessions | Commit when stopped. Reissue the same stop only after identity/lease checks and still-running observation. |
| Copy/export | Guest source identity plus fresh host temp content digest/size | Publish only verified content; never overwrite an existing artifact. Repeat only while preconditions still match. |
| Remove | Name/provider absence and prior exact removal preconditions | Commit only within the original remove operation. External absence elsewhere is not a remove receipt. |
| Remote write/append/truncate | Before/after content digest and exact path identity | Adopt desired after-state; repeat only if the complete expected before-state still holds. |
| Rename/remove/mkdir/temp | Source/destination/type/content preconditions | Adopt proven after-state; repeat only from the exact before-state. Conflicts become unknown/recovery. |
| Remote exec | Operation record, bridge session, process/sandbox state, declared artifacts | Never blind-repeat. See the quarantine rules below. |

Every accepted result still carries the original exact attempt/task/operation fence. Reconciliation of an old effect cannot publish evidence into a newer attempt.

## 7. Toolchain and bridge

### 7.1 Image build and upgrade gate

The trusted toolchain source contains a V3 descriptor, matching Dockerfile, daemon binaries or verified extraction step, `prlimit`, required project tools, and a version/evidence manifest. The descriptor:

- uses `# syntax=docker/sandbox-kit:3`;
- declares `com.docker.sandbox/long-running@1` and build-time resource defaults only;
- declares **no** `credential@1`, `ssh-agent@1`, runtime network allow, MCP, skills, install hook, startup hook, OAuth passthrough, or agent launch requirement;
- installs `/usr/local/bin/pi-env` root-owned mode `0755` and `/usr/bin/prlimit` from the pinned toolchain;
- matches the exact platform's daemon digest and `pi-env --version` = 1.7.0;
- contains no secret, host home/config, Docker socket, project checkout, or writable daemon path.

Build/provision uses the verified SBX kit flow (`sbx kit validate`, a pinned Buildx/V3 build, and an immutable OCI publication). `sbx kit provenance --json` and, where configured, `sbx kit verify --json` supply evidence. Unsigned provenance is informational, not proof. `ToolchainResolution` binds the config source kit to each supported platform's assembled image digest. An unavailable platform fails `TOOLCHAIN_PLATFORM_UNSUPPORTED`; it never selects another image or host execution.

The verified development target is macOS/arm64 → Linux/arm64. Linux/amd64 is supported only after its own provider/bridge/conformance evidence. Other hosts/guests are disabled until explicitly reviewed.

Upgrade requires a new source/assembled digest, daemon hash/version compatibility check, all fixtures and real conformance tests, and a new `ConfigSnapshot`/execution policy for new work. Existing assignments reattach only to their original immutable spec; they are not silently upgraded.

### 7.2 Connection cache and leases

```ts
interface BridgeManager {
  acquire(input: {
    assignment: SandboxAssignment;
    record: SandboxRecord;
    ownerFenceDigest: Sha256;
  }, ctx: Context): Promise<BridgeLease>;
  reconcileOrphans(input: { sandboxId: SandboxId; expectedDaemonExitMs: number }, ctx: Context): Promise<void>;
  closeAll(ctx: Context): Promise<void>;
}

interface BridgeLease {
  sandboxId: SandboxId;
  providerId: string;
  specHash: Sha256;
  connectionSession(): Promise<number>;
  newEnvironment(cwd: EnvironmentPath): RemoteExecutionEnv; // Wrapped before return by resolver.
  release(ctx: Context): Promise<void>;
}
```

Cache key is `(sandboxId, providerId, specHash, assignmentRevision)`. A changed tuple closes/quarantines the old entry rather than reusing it. One lazy `Connection` exists per key; environment objects may differ by cwd but share `id = "sbx:" + providerId`. Equal IDs therefore mean the same file namespace; different sandboxes never share an ID.

Leases are explicit:

- Main: acquired lazily and cached for the host service lifetime, independent of jobs.
- Planning: held during active Planning/specialist execution and closed at the settled idle boundary. The ordinary idle policy then stops the sandbox without deleting its identity/scratch; the next submission revalidates and restarts it.
- RED/GREEN stage coordination: held from stage preparation through finalization, including durable model sleeps, then released.
- Worker/specialist: held for that exact task lifecycle and released on terminal/abort after drainage.
- Host integration/PROVE: held only for the exact attempt.
- A04-1: RED coordination and GREEN worker validation each acquire a **separate** lease after the pre-capture lease is released and drained, and never before. At most one active environment/lease exists per `(owner, binding)` at a time; the validation successor is a fresh workspace/sandbox/policy under the same exact attempt/worker fence, and its mutation invalidates the invocation rather than becoming new capture content.

Holding a connection while a Pi task sleeps does not hold a task invocation or poll an LLM. Restart discards the cache and reconstructs it only on demand.

The command callback supplied to `Connection` revalidates assignment, provider identity/spec, current owner fence, and bridge/session admission on every reconnect. It returns:

```text
sbx --no-input exec --no-progress -i <providerName>
  /usr/bin/prlimit --nproc=<maxProcesses>:<maxProcesses> --
  /usr/local/bin/pi-env
```

`Connection` appends `serve --token <hex>`. The daemon runs as the sandbox agent, not root. No TTY, port, SSH, or host process transport is used.

On first connection and every new daemon session, `BridgeManager` requires:

- `Connection.info()` within the bridge-start timeout; protocol 1, version 1.7.0, `os = linux`, expected `aarch64`/`x86_64`, and `listFiles` support;
- `Connection.session()` recorded with all exec completions;
- a fresh provider inspect matching identity/spec and no unexpected sessions;
- the exact environment/cwd and root-owned daemon/resource-wrapper postconditions from toolchain evidence.

### 7.3 Orphan daemon and disconnect recovery

After host crash there is no live local `Connection`. Before opening another:

1. Inspect exact sandbox identity and `sessions`.
2. If zero, proceed. If nonzero, quarantine new bridge admission and wait up to the daemon's 30-second idle exit plus a measured five-second margin.
3. Reinspect. Zero allows recovery. Persistent nonzero sessions return `BRIDGE_SESSION_CONFLICT`; do not guess a PID or start a second writer.
4. Recovery may close admitted new effects and perform an authenticated/exact-owner `stop` operation. Stop the microVM to fence escaped processes, reconcile files/artifacts, and only then permit a fresh session/attempt.

On connection loss, in-flight reads may be retried once only after the old transport session is gone, the new daemon handshake succeeds, and the fence is rechecked. The same session-admission rule applies to ordinary reconnects: never open a new daemon over a still-active previous transport. Watchers re-open according to Pi semantics and emit `overflow`; callers rescan. Old binary/directory/process handles are never reused across sessions.

A lost exec, timeout, abort requiring guaranteed drainage, or suspicion of an escaped process marks the sandbox `recovery_required`, rejects new mutations, closes the bridge, and requires microVM stop before retry/cleanup. This is stronger than relying on `SIGKILL` to the original session. Filesystem effects remain unknown until reconciled; no command is automatically rerun.

### 7.4 Completion identity and command bounds

Every mutating tool call receives trusted effect metadata from its adapter:

```ts
interface ExecutionEffect {
  schemaVersion: 1;
  operationId: OperationId;
  ownerFenceDigest: Sha256;
  expectedPolicyDigest: Sha256;
  kind: "file_mutation" | "exec";
  before?: { pathDigest?: Sha256; treeDigest?: Sha256; exists: boolean };
}

interface ExecutionCompletion {
  schemaVersion: 1;
  operationId: OperationId;
  sandboxId: SandboxId;
  providerId: string;
  bridgeSession: number;
  ownerFenceDigest: Sha256;
  resultDigest?: Sha256;
  spill?: { envPath: EnvironmentPath; exportId: string };
}
```

```ts
interface ScopedExecutionEnv extends ExecutionEnv {
  forEffect(effect: ExecutionEffect): ExecutionEnv;
}
```

`ScopedExecutionEnv.forEffect(effect)` returns an effect-bound view; raw model code never receives this host object. Read-only calls require a current cached fence. Every mutation/exec requires a fresh trusted fence/policy check before admission and again before result publication.

`onStart(id, session)` binds each exec to the exact daemon session. Late output with an old session/operation cannot settle a new call or attempt. `cleanup()` affects only that environment's commands; releasing the last lease closes the daemon connection.

The initial per-sandbox limits are four concurrent execs and 32 concurrent requests; the initial host total is 16 execs. Acquisition is try-now: saturation returns `COMMAND_CAPACITY_EXCEEDED` rather than holding a process/task in an infrastructure queue. File-handle usage remains below the daemon's 4096 limit through a per-owner cap of 256. These values and the resource table below are measured candidate defaults in the immutable runtime policy, not provider guarantees.

## 8. Exact environment resolution

### 8.1 Resolver algorithm

```ts
interface ExecutionEnvResolver {
  resolve(request: ExecutionResolutionRequest, ctx: Context): Promise<ExecutionResolution>;
  resolveHostStage(request: {
    owner: JobExecutionOwner & { kind: "stage" };
    binding: HostStageExecutionBinding;
    configSnapshot: ConfigSnapshotRef;
  }, ctx: Context): Promise<ScopedExecutionHandle>;
}

interface ScopedExecutionHandle {
  env: ExecutionEnv;               // Scoped/fenced wrapper, never a raw remote env.
  sandboxId: SandboxId;
  workspaceId: WorkspaceId;
  providerId: string;
  policyDigest: Sha256;
  release(ctx: Context): Promise<void>;
}
```

For an environment binding, perform in order:

1. Strictly parse owner/binding/request; exhaustively reject unknown kinds, versions, and role/binding mismatches.
2. Load Main/Planning identity or the accepted job task/attempt records. Require the root's current `activeAttempt` and exact task/worker/parent identities for job work. Planning specialists validate their independent live built-in owner task.
3. Load the exact `ConfigSnapshot`, role profile, brief, execution policy, mount plan, assignment, and sandbox spec. Recompute every digest and compare all binding fields. RED worker assignment and role/brief scope must match exactly.
4. Validate network/credential stage, resource policy, path rules, and mount plan. For Scout, prove its read set is a non-widening subset of the caller's granted read set and that every write/exec grant is removed.
5. Validate/create/reattach through `SandboxManager` under the exact owner operation. Re-check active capacity on every stopped→active transition.
6. Acquire a bridge lease, complete handshake/session checks, and remotely canonicalize cwd. Require a readable directory within the physical allowed root; reject relative, `~`, URI, traversal, symlink escape, or host-selected cwd.
7. Return only `ScopedExecutionEnv` with `id = sbx:<providerId>`, fixed binding cwd, exact path/effect/output guards, and the lease. The raw `Connection`, `SbxCli`, mount host paths, secret metadata, and provider controls never enter conversation/tool state.

For `none`, validate Researcher and return no env, cwd, project path, project artifact namespace, or inherited credential. `ResearchAccessPolicy` contains only exact external host/TCP-port rules and explicit public-input grants for the trusted web/documentation adapters. Those adapters are application services, not an `ExecutionEnv` or host-shell fallback. Redirects and fetched URLs are re-authorized against the same exact hosts.

### 8.2 Binding matrix

| Binding | Lifetime/sharing | Filesystem and execution authority | Network/credentials |
|---|---|---|---|
| `main` | One persistent `SandboxId` per project; same identity across Main reset/abort and jobs | Sanitized project view read-only; no project shell/exec, host home, broad environment, Planning scratch, or project write | Main-stage explicit rules only; default none. No ambient credential grant |
| `planning` | One persistent `SandboxId` per `planningRequestId`; independent of Main and jobs | Same sanitized read confidentiality as Main plus only that effort's scratch write; no job ownership or required shell | Main-stage policy only; explicit grants, no inheritance from Main process |
| `red_coordination` | One per RED attempt/stage task; never shares worker's writable spec sandbox | RED source/spec read-only plus private scratch; `workspace_exec` cannot write source/spec | RED stage only |
| `red_worker` | One per exact RED worker task; fresh with RED retry | Source read-only; only sealed-brief-assigned `/spec` paths writable; no implementation/proof/policy writes | RED stage only |
| `green_coordination` | One per GREEN attempt; read-only Scout sharing only on exact view match | Implementation coordination view read-only plus scratch; no protected specs/mutants/gate internals or worker checkout writes | GREEN stage only |
| `green_worker` | One per exact worker task; at least two isolated in acceptance fixture | Only that worker's implementation workspace writable; no protected spec/proof/gate/unrelated Git metadata | Explicit GREEN stage grants only |
| `scout` | Exact specialist task; separate from any worker sandbox; coordination sharing only with identical read boundary | Read-only subset of caller's granted scope; all mutation and exec removed; scratch/parent-private paths excluded unless explicitly granted | No network widening; normally none, otherwise exact parent-stage non-credential rules |
| `none` / Researcher | No sandbox/project env | No project filesystem/cwd/credential/artifact inheritance | Only explicit external research host policy from the owning stage |
| Host `integration` | One fresh host-only sandbox per integration attempt | Only trusted integration input/output mounts; no LLM or target update | No network or credentials |
| Host `prove` | One fresh isolated host-only sandbox per PROVE attempt | Exact immutable candidate + approved spec + gate inputs; artifact output only; no GREEN reuse | PROVE policy only, separate from RED/GREEN |

Scout sharing is an optimization, not a default. If exact read/mount equality cannot be proven, allocation returns a separate read-only sandbox or capacity error; it never widens the Scout to reuse a convenient environment.

### 8.3 Path, environment, and output guards

`ScopedExecutionEnv` implements the complete `ExecutionEnv`, including binary/line readers, paged directories, listFiles, temp operations, rename, stat, watch, exec, and cleanup. It does not expose only a shell subset.

- Every path argument is normalized with remote path rules and checked against `PathAccessRule`. Existing paths use canonical resolution; new paths use canonical existing parents. The final target and every ancestor must remain within an allowed mount/prefix.
- Read methods require read; all mutation methods require write plus an `ExecutionEffect`; exec requires exec plus an effect and a valid options cwd. `createTempDir/File` is confined to authorized scratch. `watch`/`listFiles` cannot escape the read scope.
- Physical mounts, not canonical checks alone, carry confidentiality and shell-write enforcement. No sandbox contains sensitive host content that its guard merely promises to hide.
- String commands use the image's verified shell; argv executes directly. Tool adapters prefer argv. No host shell interpretation occurs.
- `options.cwd` is canonicalized and authorized. Empty argv, missing cwd/shell, and missing executable are infrastructure/toolchain errors, not passing checks.
- `inheritEnv` may retain only the daemon's guest SBX/image baseline needed for proxy operation. There is no host-env mode. Caller `env` is filtered against a role/tool allowlist; `shellEnv` is fixed trusted nonsecret metadata. Proxy-controlled variables cannot be redirected to unapproved hosts. Actual secret values never appear.
- Every agent exec has a bounded timeout in the remaining role budget, a bounded output window, and spill thresholds. Callers cannot disable these bounds. `timeout` milliseconds in harness policy are converted to Pi's seconds without rounding to zero.
- Initial output candidates: 64 KiB/1,000-line delivered tail, 100 ms minimum interval, 1 MiB or 10,000 lines before spill, and 64 MiB cumulative decoded command output. Exceeding the cumulative cap aborts with `OUTPUT_LIMIT_EXCEEDED`, creates a retention item for any spill, and invokes the stop/fence path if command termination is uncertain.
- Every nonempty `spillPath` creates a pending `RetentionItem` before the command result is published. Timeout/abort errors also carry spill retention. Cleanup cannot delete the only copy before export.

## 9. Network, secrets, and resources

### 9.1 Network translation and verification

Accepted `NetworkRule.ports` omitted means **TCP 443 only**. Otherwise every listed port becomes one exact host/TCP-port rule. No wildcard, CIDR, UDP, HTTP method/path relaxation, port publishing, or implicit credential host is accepted in version 1.

Stage selection is fixed:

- Main and Planning: `main`.
- RED orchestration/worker/Scout: `red`.
- GREEN orchestration/worker/Scout and GREEN Researcher's external policy: `green`.
- PROVE: `prove`.
- Integration and ordinary zero-network bindings: no stage allows and `denyAll = true`.
- A credential profile never adds a network rule implicitly. Every profile host:443 must also be explicitly present in that stage's `network.allow`, or resolution returns `CREDENTIAL_NETWORK_MISMATCH`.

After create and after every policy mutation/reattach:

1. Read `policy ls <name> --json` and normalize active effective rules, actions, scopes, origins, and IDs.
2. Require every desired exact allow and `net:connect:tcp`. A same-scope opposite rule is a conflict; the harness does not remove pre-existing/global/org rules.
3. For zero-network, require the exact sandbox blanket deny for TCP/UDP and verify canaries. For network-enabled sandboxes, any additional effective allow not in the immutable policy is `NETWORK_POLICY_MISMATCH`; governance that cannot be narrowed fails creation rather than being hidden by another allow.
4. Run `policy check network --json` for every desired host/port and require `allowed: true`. Check `example.invalid:443`, loopback, and `169.254.169.254:80` as denied canaries where applicable.
5. Run real provider conformance for allowed and denied TCP/HTTP(S) cases, including an allowed hostname resolving to a denied address, cleartext HTTP, and redirect behavior. `policy check` alone is insufficient because of documented host/IP/transport limitations.
6. Persist only normalized policy digest, owned rule IDs, and verification references. Raw policy output is bounded diagnostic data.

Existing long-lived connections may retain old policy until restart. Network revocation therefore closes the bridge and stops/restarts the sandbox before the environment is considered narrowed.

### 9.2 Credential profile and provisioning

`CredentialGrant` resolution requires an exact trusted `CredentialProfile` with matching grant and secret names, `kind = custom`, exact HTTPS hosts, one env name, explicit safe headers, and a format containing exactly one `%s`. The grant's `allowedStages` must contain the binding's stage. Unknown profiles, wildcard hosts, credential-bearing formats, proxy-controlled headers, plaintext HTTP, and stage/network mismatch fail closed.

The harness does not read or copy the secret value:

1. Allocation creates the deterministic provider name and required `SecretBindingRecord` reference before activation.
2. A trusted authenticated operator provisioning action runs `sbx secret set-custom` for that exact sandbox/profile. Literal values, if used, go directly from operator stdin through `--value-stdin`; preferred `--ref`/`--command` sources remain host-side. The host service never receives the value and never uses argv token/value flags. Dynamic helpers and their dependencies use absolute trusted paths outside every writable sandbox mount; the host temporary directory is also outside those mounts.
3. The provisioning receipt stores actor, source kind, safe source-descriptor digest, profile, scope, and operation identity. Raw source commands, resolver stderr, values, and masked secret-list fragments are not receipts.
4. Before activation, verify exact sandbox-scoped metadata and the durable binding. A global-only secret is `SECRET_UNAVAILABLE`. A conflicting mapping is `SECRET_POLICY_CONFLICT`; it is never overwritten automatically.
5. The guest sees only the placeholder. Durable documents, task outcomes, logs, errors, proofs, and artifact metadata contain grant/profile/binding references only.

Example operator provisioning primitive, with no value entering the service:

```text
sbx --no-input secret set-custom
  --sandbox <providerName>
  --name <profileSecretName>
  --host <exactProfileHost>
  --env <profileEnvName>
  --header <profileHeader>
  --ref <operatorSuppliedHostSecretReference>
```

Interactive/stdin provisioning is a host operator boundary and cannot use `--no-input`; the noninteractive runtime never performs it. Ref/command registration is noninteractive only when the trusted operator request already contains the complete source policy and initial verification succeeds without `--show-error`.

### 9.3 Ambient credential defense

The verified host demonstrates that ambient custom secrets can appear without being requested. Therefore:

- The image requests no service credential and no OAuth path, so built-in/global service secrets are not harness grants.
- Enumerate ambient custom metadata and compare each target with effective allowed hosts. If an ambient credential can inject into an allowed host without an exact accepted grant/profile/binding, fail `SECRET_POLICY_CONFLICT` or remove that host from policy through a new reviewed config. Do not rely on the placeholder being harmless once network access is allowed.
- Denied-target placeholders may remain visible but unusable for zero-network/unrelated-host bindings; they are not logged or treated as values. The real credential remains outside the guest.
- A sandbox-scoped grant shadows an identical ambient mapping only when exact provider semantics and metadata prove the shadow. Otherwise fail rather than assume precedence.
- Proxy substitution is HTTPS/header-only, and SBX response masking cannot recognize every transformed, body, or WebSocket secret. Grant credentials only to necessary trusted hosts, treat returned output/artifacts as potentially sensitive, and test reflection canaries rather than claiming response filtering is a confidentiality guarantee.
- On terminal/pause/cancel cleanup, close the bridge and revoke every harness-owned scoped custom secret by exact recorded placeholder/scope. Stop preserves other state. Reactivation requires fresh verification/provisioning; global/ambient grants are never revived by the harness.
- SSH agent forwarding is absent because the V3 image omits `ssh-agent@1`; a conformance command asserts `SSH_AUTH_SOCK` is unset without dumping the environment. No home, SSH, cloud, Docker, or credential directories are mounted.

### 9.4 Resource and capacity policy

Initial candidate values for a worker/coordinator sandbox are 2 CPUs, 2,048 MiB, 512 processes, four execs, and the output/command limits above. PROVE may use a separately measured 4 CPU/4,096 MiB profile. Main/Planning use 1 CPU/1,024 MiB. Every value is part of `SandboxSpec`/policy digest and validated against host measurements before production enablement.

`maxSandboxes` counts harness-owned `creating`/running assignments for this project, including Main and active Planning. Stopped retained sandboxes do not consume it but must pass the separate host retention/disk limits. `sbx ls` filters by exact owned names/assignments; unrelated user sandboxes are never mutated or counted as project-owned, although total host health may degrade capacity.

Capacity checks are synchronous facts, not reservations:

- New active assignment above `maxSandboxes` returns `SANDBOX_CAPACITY_EXCEEDED` immediately.
- `maxGreenWorkers` still bounds GREEN workers independently; the acceptance fixture requires at least two concurrent isolated GREEN workers.
- There are no cross-job reservations, admission queues, priority rules, or automatic eviction. Main/Planning active submission bounds remain accepted Plan 03 policy.
- `sbx df --format json`, free-space watermarks, retained sandbox count, active exec counts, and bridge failures feed an ephemeral `SandboxCapacityHealth` snapshot. Low disk or unknown measurement fails new allocation closed; it does not alter running domain state.
- Command/output/retention caps limit resource consumption. No claim is made that SBX supplies a configurable hard disk quota in 0.55.0.

## 10. Lifecycle, export, and restart reconciliation

### 10.1 State machine

```text
prepared assignment
   │ create + policy + identity committed
   ▼
creating ───────────────────────────────► recovery_required
   │                                      ▲   │   ▲
   ▼                                      │   │   │
active ── release leases/close bridge ──► stopping
   │                                      │   │
   │ stop committed                       │   │
   ▼                                      │   │
stopped ◄── exact revalidate/restart ─────┘   │
   │                                          │
   ├─ new effect after restart ─► active (increments retentionRevision)
   │
   └─ retention items frozen ─► exporting ─► exported
                                  │             │
                                  └─────────────┴── recovery_required
exported + exact identity + no unknowns + no pending exports
   │ authenticated remove
   ▼
removing ─► removed
```

`recovery_required` can accompany any observed state and never automatically releases ownership/capacity or changes FeatureJob domain state. `exported` is a retention receipt for one `retentionRevision`, not a claim of proof or domain completion.

### 10.2 Stop, export, and remove rules

**Ordinary terminal handling** first drains the owning task, rejects new effects, releases/closes bridges, revokes harness-scoped credentials, then stops. Pending exports are allowed while stopped because nothing is deleted. Main is not stopped because a job ended; Planning is independent.

**Direct stop** refuses active leases/bridges, an export/remove in progress, or provider identity mismatch with `SANDBOX_BRIDGE_ACTIVE`/`SBX_IDENTITY_MISMATCH`. Stop is nevertheless the required safe fence after uncertain exec: close the bridge, then stop the VM. The result remains recovery-required until effects are reconciled.

**Export** requires stopped exact identity, no active bridge, and a frozen retention revision. Each source is preflighted for type, size, file count, and links. `sbx cp` targets a fresh trusted host temp directory outside every writable sandbox mount and without `-L`; symlink/special-file behavior is provider-tested and suspicious input fails. Host temp files are never executed. The `ArtifactExportSink` verifies bytes/digests and publishes immutable references before items become exported. Session 05 owns workspace capture semantics; Session 06 owns artifact/log semantics.

**Remove** requires all of the following:

- authenticated deliberate operator operation with exact `sandboxId`, provider ID, spec hash, retention revision, and export manifest digest;
- observed stopped exact provider and zero live bridge/sessions;
- `lifecycle = exported`, every required item exported at the current retention revision, and no unknown/prepared operation;
- no uncollected commit, workspace change, command log, spill, claim, proof, or diagnostic represented by a pending item;
- no active job/stage/worker/Main/Planning owner lease.

Only then invoke single-name `rm --force`. Reconcile absence before committing. `rm` is never used to resolve a create/spec mismatch automatically. Host workspaces and audit history are not deleted by this operation. A missing resource outside an authorized remove is recovery-required, not an implicit successful cleanup.

### 10.3 Ordered restart reconciliation

1. Install pinned task/document/operation/sandbox definitions before resuming Pi. Open scheduling paused and keep new starts/environment admissions disabled.
2. Read all sandbox specs, assignments, operation envelopes/details, retention items, and current accepted Main/Planning/job fences. Validate internal links and digests. Inconsistency quarantines rather than implying absence.
3. Reconcile every prepared/unknown create/policy/secret/stop/export/remove operation using §6 before repeating anything. A conflicting reuse or unresolvable effect remains recovery-required.
4. Inspect needed provider resources and compare exact identity/spec/mount/image/network/credentials. Mark missing/mismatch; do not create replacements.
5. For every accepted stage `OperationRecord(kind = "sandbox")`, preserve its original owner fence. An old result may finish/fence that operation but cannot transition the root's newer `activeAttempt`.
6. Reconcile orphan bridge sessions using the 30-second daemon-exit rule. Stop sandboxes with uncertain exec/escaped-process risk before resuming effectful work.
7. Recompute active capacity from owned provider state and assignments. Do not queue excess work or auto-evict stopped/active resources.
8. Rebuild disposable connection/health projections. Revalidate Main and Planning independently; neither reconstruction touches the jobs conversation/root.
9. Enable environment admissions and host queries, then resume Pi. Fresh retry behavior remains owned by the accepted root/operator workflow.

### 10.4 Main/Planning/job loss behavior

| Loss | Behavior |
|---|---|
| Main abort/reset/TUI disconnect | Main bridge may close; Main identity/spec remain. Planning and FeatureJob sandboxes/tasks continue. No cleanup authority arises. |
| Planning abort/reset | Only its own unapproved specialist execution may drain. Its durable assignment/scratch remain; no job is affected. |
| FeatureJob pause/cancel | Accepted root drains tasks, then infrastructure closes/revokes/stops old attempt resources. Resume/retry gets fresh attempt/task/assignment identity. |
| Host crash | No in-memory connection is authority. Reconcile operations/providers/orphans before resume; never fallback to host tools. |
| External sandbox stop | Reattach only after exact policy/spec/fence checks and active-capacity admission. |
| External sandbox remove | `SANDBOX_MISSING`; preserve history and require explicit repair/new ID. Never silently recreate under the old assignment. |
| Daemon death alone | Reconnect after exact handshake; retry reads only, reconcile file mutations, quarantine unknown exec. |
| Main/Planning sandbox missing | Explicit independent repair with new sandbox assignment; no FeatureJob/root creation or implicit broader project mount. |

## 11. Security and failure-injection analysis

### 11.1 Threat model and enforced boundary

| Threat | Enforcement and required test |
|---|---|
| Brief/tool supplies host cwd, another sandbox, broader role/policy, or arbitrary image | Strict trusted owner/binding/policy lookup; unknown digest/kind fails before spawn. No model field reaches SBX management argv or provider/policy selection; guest command argv remains confined to the resolved env. |
| Symlink/mount escape or malicious `.git` pointer | Trusted Session 05 mount plan, no-follow/canonical host validation, environment path guard, minimal physical views, malicious link fixtures. |
| RED orchestrator writes spec through shell | Its source/spec mounts are read-only; only private scratch is writable. Separate RED worker sandbox holds the assigned writable spec mount. |
| RED worker writes implementation or unassigned spec | Exact brief/attempt/worker fence plus source RO and only assigned spec writable. Nested/ancestor escape tests fail closed. |
| GREEN reads protected spec/mutants/gate/Git history | Excluded from mount plan and any alternate mount/artifact path; canary tests through read/search/exec/listFiles/symlinks. |
| GREEN workers contaminate each other | Distinct sandbox/provider/env IDs and isolated writable plans; two-worker concurrent write test shows disjoint files/effects. |
| Scout gains caller write/private scope | Subset proof, no writable project/spec mount, no exec, separate worker sandbox prohibition. |
| Researcher inherits project or credentials | `none` has no env/cwd/project artifact namespace; external adapters allow exact public hosts and reauthorize redirects. |
| Ambient global secret becomes usable | Profile/host/network correlation fails on unexpected usable credential; real proxy injection canary test. |
| SSH/skills/MCP crosses host boundary | V3 omits SSH-agent; create uses skills off/static MCP none; mount/server/session inspection and `SSH_AUTH_SOCK` assertion. |
| Writable daemon/toolchain | Root-owned baked binary + digest/version/handshake; guest/platform mismatch fails. |
| Malicious CLI/JSON/progress/secret output | Bounded bytes/depth/time, duplicate/unknown field rejection, one-document grammar, sensitive-output normalization, no raw logs. |
| Late command output crosses retry | Exact attempt/task/worker/operation/policy plus `(bridgeSession, execId)` completion identity; old results diagnostic only. |
| Mutation happened before disconnect but response was lost | Operation `unknown`, postcondition reconcile, no blind repeat; exec quarantine/stop. |
| Timeout/abort leaves escaped process | Do not declare drainage from Pi alone; close and stop microVM before retry/removal. |
| TUI/Main lifecycle cancels jobs or cleanup | Separate ownerless jobs/root architecture and explicit infrastructure leases; tests prove no effect. |
| Infrastructure error becomes red test/proof | Error taxonomy has no verdict mapping; Session 06 receives structured infra failure only. |

### 11.2 Required crash/failure matrix

1. Before create, after provider create before operation commit, after network rule before rule record, and after final inspect before active commit.
2. Existing same-name exact resource after uncertain create; same-name wrong provider/spec/mount/image; externally stopped/removed resource.
3. Policy add/remove crash, extra global/org allow, required rule denied, ambient credential targeting an allowed host, and scoped-secret removal crash.
4. Daemon missing/wrong version/wrong architecture/wrong hash, connection loss before request/during read/during write/during exec, and persistent orphan sessions after host crash.
5. Exec nonzero, missing executable 127, SBX 125, cold-start timeout, command timeout, caller abort, escaped `setsid` process, and cleanup while output descendants hold pipes.
6. Output window skip accounting, spill on success/timeout/abort, 64 MiB output cap, missing spill during export, and malicious guest paths/output.
7. File write/rename/remove disconnect with before-state intact, after-state complete, and conflicting third-party state; no automatic second mutation.
8. Main/Planning/job restart at every lease boundary; Main/Planning abort/reset and TUI disconnect with an active fake background root.
9. RED coordination shell write denial, one RED worker exact `/spec` grant, stale RED worker on retry, two isolated GREEN workers, GREEN Scout attenuation, Researcher `none`.
10. Capacity at limit, stopped→active at limit, retained/disk pressure, and immediate error with zero queued jobs/tasks/operations.
11. Stop with live bridge, export during active writes, remove before export, remove with unknown operation, late provider completion after stop/rm, and external remove during export.
12. For every SBX/daemon/bridge failure, assert no `NodeExecutionEnv`, host shell, host filesystem environment, or weaker network/mount policy is constructed.

### 11.3 No-host-fallback structural test

Production sandbox packages do not import `NodeExecutionEnv`. The only host `ExecutionEnv` used in their unit tests is an injected fake for comparison/conformance. A startup composition test replaces SBX/bridge factories with throwing spies and instruments the host-env factory: every binding except `none` returns a structured infrastructure failure and the host-env spy remains uncalled. `none` returns no environment rather than a host one.

## 12. Implementation phases

### Phase 04.1 — Typed SBX 0.55 adapter and provider fixtures

**Objective:** Implement the exact local CLI boundary with strict argv/output/error behavior and no domain or task integration.

**Dependencies:** Accepted Plan 04 and Phase 01.1 exact workspace pins, including `@earendil-works/pi-env 1.7.0` installation.

**Modules/files:**

- `packages/sandbox/src/sbx/{cli,argv,process,schemas,errors,redact}.ts`.
- `packages/sandbox/src/sbx/index.ts` and narrow installation config.
- `packages/sandbox/test/sbx/{cli,schemas,errors}.test.ts`.
- `packages/sandbox/test/fixtures/sbx-0.55.0/` sanitized version/create/inspect/list/policy/secret/stop/rm outputs.

**Ordered steps:**

1. Implement trusted executable/version/build verification, minimal process environment, argv-only spawn, abort/timeouts, and output caps.
2. Implement duplicate-safe bounded JSON parsing and exact 0.55 inspect/list/policy/secret/action validators.
3. Implement create/inspect/list/exec/cp/policy/secret/stop/rm templates and postcondition-only success handling.
4. Implement normalized error taxonomy and sensitive raw-output redaction, including masked secret-list fragments.
5. Record the verified local probe as sanitized fixtures without host paths, real secret metadata, or user project names.

**Tests and acceptance:**

- Exact argv snapshots include digest-pinned kit, required resource values, skills off, static MCP none, single-name force rm, and no forbidden commands.
- Wrong version/build/daemon, unavailable CLI/daemon, exit 125/127, timeout/abort, malformed/duplicate/oversize JSON, progress contamination, invalid mounts, and malicious values produce stable safe errors.
- Raw secret-list/environment/host-path data never enters errors or logs.
- The real opt-in provider smoke repeats §2.1 create → inspect → exec/cp → stop → rm and cleans up only its unique fixture name.

**Explicit non-goals:** No durable records, policy planner, agent bridge, host execution, or real credential provisioning.

**Handoff:** Narrow tested `SbxCli` and provider schema fixtures for identity/lifecycle code.

### Phase 04.2 — Sandbox specs, assignments, operations, and deterministic reattachment

**Objective:** Implement canonical identity/persistence and create/inspect/reattach with replay/mismatch recovery against fake CLI/storage.

**Dependencies:** Phase 04.1; Plan 01 canonical contracts and Plan 02 operation/task records.

**Modules/files:**

- `packages/sandbox/src/{spec,names,records,operations,capacity}.ts`.
- `packages/sandbox/src/{sandbox-manager,sandbox-store,infrastructure-operations}.ts`.
- `packages/sandbox/test/{spec,create,reattach,operations,capacity}.test.ts`.
- Strict JSON examples for specs, assignments, Main/Planning/stage/operator operations, and statuses.

**Ordered steps:**

1. Implement branded validation, canonical specs/policy snapshots, deterministic name indexing, and immutable platform/toolchain references.
2. Implement Main/Planning/job/operator operation envelopes and immutable sandbox operation detail with exact fingerprints/fences.
3. Implement allocation, active-capacity accounting, prepare→effect→commit/reconcile, verified provider ID installation, and assignment state.
4. Implement full inspect comparison and the reattach decision table, including unknown-create adoption and missing/mismatch quarantine.
5. Add Main/Planning persistent and RED/GREEN fresh-attempt assignment fixtures without integrating actual workflows.

**Tests and acceptance:**

- Fixed spec/name/digest vectors round-trip; unknown fields and changed mount/network/resource/owner content change hashes or fail.
- Repeated create uses one operation/provider; crash windows never duplicate. Wrong ID/spec and post-commit missing never silently recreate.
- Main and Planning have no fabricated job fence; job assignments require full exact attempt/task/worker identity.
- `maxSandboxes` counts active owned resources only, stopped→active rechecks capacity, and excess never queues/evicts.
- No record contains domain state, Pi runtime outcome, secret value, or reservation/queue fields.

**Explicit non-goals:** Physical Session 05 mount assembly, real bridge, hooks, Git capture, or domain transitions.

**Handoff:** Tested records/manager/reconciliation ports for image and bridge phases.

### Phase 04.3 — Pinned toolchain image and matching daemon evidence

**Objective:** Produce the V3 image/kit and platform evidence containing the exact daemon/resource wrapper with no ambient kit capabilities.

**Dependencies:** Phases 04.1–04.2 and the pinned 1.7.0 npm artifact.

**Modules/files:**

- `toolchain/espec/{espec.yaml,espec.dockerfile,README.md}` and locked build context.
- `toolchain/espec/bin/` or reproducible daemon extraction/verification script.
- `toolchain/espec/evidence/{linux-arm64.json,linux-amd64.json}` after real builds.
- `packages/sandbox/src/toolchain/{manifest,verify,platform}.ts` and tests.

**Ordered steps:**

1. Author the V3 descriptor with long-running only and no credential/SSH/runtime-network/install/startup/agent capabilities.
2. Install the toolchain and architecture-correct root-owned daemon/`prlimit`; assert the §2.2 hashes/version and non-writable paths.
3. Validate/build/publish immutable references and record source→platform assembled digest/provenance evidence. Sign/verify where the project trust policy requires it.
4. Implement runtime toolchain resolution and rejection of unmeasured platforms, mutable refs, daemon/version/hash mismatch, and undeclared kit additions.
5. Run real arm64 bridge smoke and the conditional amd64 matrix before marking that platform supported.

**Tests and acceptance:**

- Image inspection proves exact source/assembled digests, no secret/project content, no SSH-agent/credential/network/MCP/skill request, and no lifecycle command.
- Guest `pi-env --version` and binary hashes match; daemon path is root-owned `0755`; `prlimit` enforces the process-limit fixture.
- A changed image/daemon/build input invalidates evidence and requires a new config/policy snapshot.
- No runtime daemon copy or host fallback occurs.

**Explicit non-goals:** Mutable `latest`, universal architecture claims, treating unsigned provenance as verification, or project-specific hook installation.

**Handoff:** Accepted `ToolchainResolution` records and a provisioned image for real bridge conformance.

### Phase 04.4 — Bridge, scoped resolver, and full ExecutionEnv conformance

**Objective:** Implement shared connections, guarded environments, all accepted bindings, effect identity, and complete remote semantics.

**Dependencies:** Phases 04.1–04.3; accepted Plan 03 role profiles/briefs and Plan 02 fences.

**Modules/files:**

- `packages/sandbox/src/bridge/{manager,lease,handshake,commands}.ts`.
- `packages/sandbox/src/env/{remote,scoped,fenced,paths,effects,output}.ts`.
- `packages/sandbox/src/{execution-env-resolver,research-policy}.ts`.
- `packages/sandbox/test/{bridge,resolver,paths,output,late-effects}.test.ts`.
- `packages/sandbox/test/conformance/{remote-env,fake-env}.test.ts` and SBX integration fixture.

**Ordered steps:**

1. Implement lease/cache keying, lazy command revalidation, exact `prlimit` daemon command, info/session handshake, orphan-session quarantine, and close semantics.
2. Implement `RemoteExecutionEnv` factory with stable `sbx:<providerId>` and per-binding cwd; wrap every `ExecutionEnv` method.
3. Implement mount/access validation, path/effect guards, guest-env filtering, timeout/window/spill limits, and `ExecutionCompletion` identities.
4. Implement exact resolver matrix, `none` research policy, Main/Planning fences, RED worker brief scope, GREEN workers, Scout attenuation, and host integration/PROVE entry points.
5. Implement read-only reconnect, file-mutation postcondition reconciliation, unknown-exec quarantine/stop, and no-host-fallback composition.
6. Run `createEnvConformance({ listFiles: true })` against a fresh writable remote cwd. A test-only conformance adapter issues a fresh trusted `ExecutionEffect` for each mutating call because the stock suite does not supply operation IDs; no production auto-issue/bypass exists. Then add malicious/failure cases outside the stock suite.

**Tests and acceptance:**

- Every stock 1.7.0 conformance case passes over real SBX/pi-env on each enabled platform through the test-only per-call effect adapter; listFiles/watch/symlink/exec/window/timeout/abort behavior matches the reference contract.
- Every §8.2 row has positive and privilege-widening negative tests. RED orchestration cannot write spec; RED worker writes only assigned `/spec`; two GREEN workers are isolated; Scout cannot write/broaden; Researcher gets no env.
- Stable env IDs match only the same sandbox; reconnect invalidates old handles and late completion cannot cross session/attempt/task/operation fences.
- Unknown file effects reconcile without blind repeat; unknown exec never repeats and requires VM stop before new effects.
- No failure constructs `NodeExecutionEnv` or host filesystem/shell fallback.

**Explicit non-goals:** Real workspace/Git assembly, project checks, actual RED/GREEN business workflows, or model/provider calls.

**Handoff:** Full trusted `ExecutionEnv` primitives for Sessions 05–07 and host stages.

### Phase 04.5 — Network, scoped secrets, lifecycle policy, and failure injection

**Objective:** Enforce exact network/credential/resource translation and active lifecycle behavior under ambient policy and adversarial failures.

**Dependencies:** Phases 04.1–04.4.

**Modules/files:**

- `packages/sandbox/src/policy/{network,credentials,profiles,resources}.ts`.
- `packages/sandbox/src/policy/{secret-provisioner,secret-reconciler}.ts`.
- `packages/sandbox/src/{lifecycle,capacity-health}.ts`.
- `packages/sandbox/test/policy/{network,secrets,resources,lifecycle}.test.ts` and opt-in provider policy suite.
- Sanitized credential profiles for the serial fixture; no values.

**Ordered steps:**

1. Implement stage/rule/profile validation, omitted-port→443 semantics, exact allow/reconcile/rule ownership, effective-policy comparison, and canary checks.
2. Implement authenticated operator custom-secret provisioning receipts, scoped metadata verification, ambient credential conflict detection, and revocation.
3. Implement resource defaults, process/exec/request/output caps, active/retained/disk capacity health, and immediate saturation errors.
4. Implement lease draining, bridge close, credential revocation, stop, and network narrowing restart semantics.
5. Inject every §11.2 policy/daemon/timeout/output/capacity failure through fake ports, then run opt-in real provider cases.

**Tests and acceptance:**

- Allowed exact hosts work and wildcard/unlisted/loopback/metadata/UDP cases fail; extra ambient allow or unexpected usable credential blocks activation.
- Missing global-only secrets, wrong scope/profile/stage/network, raw secret diagnostics, and SSH forwarding fail closed. Scoped proxy-managed placeholder flow works without exposing a value to the host service.
- Main/Planning/RED/GREEN/PROVE use their own stage policy; integration has none; Researcher receives only its external policy.
- Terminal/pause/cancel closes/revokes/stops without deleting; capacity errors create no queue or cross-job reservation.

**Explicit non-goals:** Global secret inheritance, arbitrary secret providers, wildcard network, SSH agent support, MCP/skills, or automatic scheduler/admission behavior.

**Handoff:** Verified policy/lifecycle adapters and sanitized operator provisioning runbook.

### Phase 04.6 — Export-aware cleanup and restart reconciliation

**Objective:** Complete retention/export/remove state machines and whole-service restart recovery without duplicate resources/effects.

**Dependencies:** Phases 04.1–04.5; strict fake Session 05 workspace exporter and Session 06 artifact sink.

**Modules/files:**

- `packages/sandbox/src/{retention,export,cleanup,sandbox-reconciler}.ts`.
- `packages/sandbox/test/{export,remove,restart,orphans,late-effects}.test.ts`.
- `packages/sandbox/test/acceptance/serial-sandbox-lifecycle.test.ts`.
- Operator recovery/export documentation and sanitized crash fixtures.

**Ordered steps:**

1. Implement retention revisions/items/manifests, spill registration, safe guest preflight/copy/temp digest verification, and export receipts.
2. Implement stop/export/remove preconditions, exact remove reconciliation, and no automatic workspace/audit deletion.
3. Implement ordered startup operation/provider/orphan/fence/capacity reconciliation and disposable health projection rebuilding.
4. Compose Main, independent Planning, one fake background root, RED coordination + one RED worker, GREEN coordination + two workers, Scouts, integration, and PROVE assignments in one serial acceptance fixture.
5. Inject all remaining §11.2 cleanup/restart/late-completion windows and assert export/no-host-fallback invariants.

**Tests and acceptance:**

- Stop preserves unexported evidence; export produces verified immutable references; remove is impossible while any required item/operation is unresolved.
- Restart after every provider/remote effect crash adopts/reconciles exactly once, never creates duplicate sandboxes, and never lets late output satisfy a fresh attempt.
- Main/Planning reset/abort and client disconnect do not stop the fake root; Main/Planning missing-resource repair creates no job.
- Ordinary terminal handling stops rather than deletes. Authenticated exported cleanup removes only the exact provider sandbox, never host workspaces/audit history.
- No-host-fallback and no-domain-write assertions hold across the complete matrix.

**Explicit non-goals:** Actual Git capture, claim/proof semantics, automatic cleanup, concurrent FeatureJobs/admission, RPC/TUI, or real project certification.

**Handoff:** Complete sandbox runtime contract and fake/provider evidence for Session 05 physical workspaces and Session 06 artifact/hook integration.

## 13. Traceability and completion boundary

### 13.1 Planning invariants

| Invariant | Session 04 enforcement/handoff |
|---|---|
| Pi owns workflow; no second scheduler | Infrastructure records/leases only; immediate capacity failures; no queue, reservation, or domain writer |
| Serial MVP | Active project sandbox budget cannot admit work; one accepted root remains the only job authority |
| Main/Planning independence | Separate durable identities/lifetimes and repair paths; no job ownership or cleanup side effects |
| Ownerless jobs/background root/root domain | Job sandbox owners carry accepted fences; infrastructure never writes application snapshots or releases slots |
| Fresh attempt/task/worker fencing | Exact stage tuple + worker/owner/brief/policy + bridge session/operation completion identities |
| Least privilege/no host fallback | Minimal mounts, scoped env, strict resolver, no production host-env import, structural failure tests |
| GREEN protection | Protected material excluded by trusted mount plans; separate workers and Scout attenuation; physical canaries |
| Human authority | Only operator provisioning/export/remove/repair actions; no agent sandbox/secret/approval capability |
| Replay-safe effects | Stable operation envelopes/fingerprints, postcondition reconciliation, unknown-exec quarantine/stop |
| Cleanup preserves evidence | Retention revisions/export manifests; stop rather than delete; remove requires current complete export |
| Context is not authority | No transcript/summary field participates in identity, recovery, policy, or reattachment |

### 13.2 Session brief completion check

This accepted plan provides:

- Verified SBX 0.55.0 and `pi-env` 1.7.0 APIs, a real disposable bridge probe, exact typed CLI/bridge boundaries, and normalized infrastructure failures.
- Canonical sandbox/toolchain/mount/policy identities, stable names/provider IDs/environment IDs, deterministic reattachment, and replay-safe operation envelopes for both stage and non-job owners.
- A pinned V3 long-running image with matching daemon hashes, lazy shared connections, full `ExecutionEnv` conformance, per-cwd handles, bounded commands/output, and orphan/disconnect recovery.
- Exact fail-closed resolution for `main`, `planning`, `red_coordination`, `red_worker`, `green_coordination`, `green_worker`, `scout`, and `none`, plus host-only integration/PROVE primitives.
- Physical RED orchestrator/worker write separation, isolated GREEN workers, Scout subset enforcement, no Researcher project environment, and no host fallback.
- Exact stage network/credential/resource policy, ambient-policy/secret defenses, no SSH/skills/MCP inheritance, and immediate capacity health errors without scheduling.
- Stop/export/remove lifecycle, retention evidence, restart decision tree, and six independently testable phases with fake and real provider failure injection.

### 13.3 Explicit later-session owners

| Question | Owner |
|---|---|
| Sanitized Main/Planning physical views, protected-path assembly, RED `/spec` mount mapping, GREEN isolation, host Git capture | Session 05; consumes `WorkspaceProvider`, mount plans, retention items, and exact resolver |
| Executable hook/check/artifact schemas, command verdict mapping, content-addressed export sink | Session 06; infrastructure errors never become verdicts |
| Actual human/RED orchestration, worker assignments, GREEN workflows/rework | Session 07; consumes fenced handles without changing role boundaries |
| Concurrent FeatureJobs, reservations, admission | Session 08, post-MVP; no fields/behavior introduced here |
| Real candidate construction, proof, and promotion | Session 09; consumes host-only integration/PROVE primitives |
| Authenticated transport and operator service integration | Session 10; consumes operator provisioning/export/remove/repair ports |
| TUI health rendering and operations | Session 11; consumes derived health snapshots only |
| Final cross-platform measurements and complete real-fixture certification | Session 12; Phases 04.3–04.6 supply provider evidence gates |

### 13.4 Implementation measurements still required

These are implementation gates, not unresolved planning decisions:

- Build and record actual source/assembled toolchain digests for Linux/arm64 and, conditionally, Linux/amd64.
- Measure/tighten candidate CPU/memory/process/command/output/timeout/capacity values against the serial fixture; persist accepted values in immutable runtime policy.
- Prove any nested mount layout Session 05 proposes on SBX 0.55.0 before accepting overlapping targets, especially read-only `/spec` with a writable assigned child.
- Run real credential proxy and egress tests with sanitized fixture credentials; never record values or masked fragments.
- Enable each additional host/guest platform only after its own provider and `createEnvConformance` evidence passes.

Approval of this plan does not approve physical workspace/Git layouts, executable claims/checks, real RED/GREEN workflows, transport/TUI behavior, concurrent FeatureJobs, or any change to accepted root/domain/human authority.
