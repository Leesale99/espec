# Plan 03 — Agents, Main, delegation, and context

> **Status:** Accepted, including Plan 02 amendment A03-1 and Plan 05 amendment A05-1
> **Session:** 03 — Agents, Main, delegation, and context
> **Accepted foundations:** [`01-mvp-and-domain.md`](01-mvp-and-domain.md), including A02-1, and [`02-durable-state-and-tasks.md`](02-durable-state-and-tasks.md)
> **Accepted amendment:** A03-1 adds one bounded RED worker beneath the accepted RED stage; it does not change root/domain ownership or fencing
> **Prior handoff:** [`../handoffs/02-to-03.md`](../handoffs/02-to-03.md)
> **Next:** [Handoff to session 04](../handoffs/03-to-04.md)
> **Verified runtime:** installed `@earendil-works/pi-durable` **1.7.0**, limited to conversation/configuration/transcript/compaction APIs used here
> **Scope rule:** This plan defines conversational contracts, host capability boundaries, and fake-based tests. It does not implement physical sandboxes/mounts, Git capture, executable claims/checks, RED/GREEN business workflows, transport, or TUI rendering.

## 1. Decisions and preserved architecture

### 1.1 Architecture decisions preserved

- The MVP remains serial: at most one non-terminal FeatureJob per project, no waiting-job collection, and no automatic queueing. Main/Planning may prepare any number of immutable plan revisions, but start still returns `PROJECT_BUSY` while the slot is held.
- The ownerless jobs conversation owns every background `espec.feature-job` root. Main owns no FeatureJob and never calls `tx.createTask` for one.
- The root workflow alone writes the session-scoped `FeatureJobApplicationSnapshot` and performs ordinary domain transitions. Pi owns runtime state/outcomes. Main reads composed views only.
- Plan approval and start are separate authenticated operator operations. `espec.plan-decision` is a notification, never an admission/start trigger.
- Integration, PROVE, and promotion have no LLM conversation. Worker/specialist output is evidence, never approval, proof, promotion, or domain authority.
- Every retry receives a fresh `AttemptId`, incremented attempt number, and fresh Pi `TaskId`. Model generation attempts remain diagnostic only.
- Stable operation/request IDs, exact attempt/task tuples, and `SubmissionSettled` provide replay and parking behavior. Transcripts, compaction output, Main memory, and continuation summaries are never recovery authority.

### 1.2 Session 03 decisions

1. **Main is an always-available, lean project assistant, not a job controller or primary planner.** It answers simple questions, routes substantial planning to a durable Planning conversation, gives concise reference-based attention responses, and presents operator actions. Substantial analysis is delegated rather than expanded inside Main. “Always-on” means a persistent project conversation available on submission while the host service is running, not a perpetually running LLM. Main cannot record decisions, start jobs, issue job commands, create roots, or write application state.
2. **Planning is a separate durable, ownerless conversation per planning effort/FeaturePlan.** It can collaborate with the human and use bounded specialists. Its Pi submissions run independently of Main reset/abort. Planning has no `background: true` application task, FeatureJob, admission authority, or place in the FeatureJob ownership tree; “background” describes independent conversation lifetime.
3. **MVP roles are Main, Planning, RED orchestrator, RED worker, GREEN orchestrator, GREEN worker, Scout, and Researcher.** Scout and Researcher are the only MVP specialist profiles. The accepted `SpecialistTaskInput.role` union remains unchanged; `librarian` is reserved but returns `ROLE_UNAVAILABLE` in the MVP registry.
4. **RED has one bounded worker per RED attempt.** The human and RED orchestrator collaborate on the specification plan, Scout explores, and the RED worker writes the assigned `/spec` scope. The RED worker is an ordinary child of the RED stage, not a specialist or another orchestrator. Human conversation is not RED approval.
5. **Librarian, its knowledge base, and General are deferred.** No generic catch-all role receives ad hoc elevation. A future role requires an explicit versioned capability profile. A future knowledge base requires its own ownership, provenance, scope, and isolation design.
6. **No persistent or background specialist conversations are needed in MVP.** Planning specialists are short-lived conversations owned by the bounded delegation tool's built-in task. Stage/worker specialists use the accepted ordinary `espec.specialist` child only when an independently durable join/abort lifecycle is useful; otherwise they are task-owned conversations. None is a FeatureJob or another orchestration hierarchy.
7. **Agent configuration is attenuated, never inherited.** Task-owned conversations initially copy Pi agent state, so the factory always replaces extensions, enabled tools, model tools, instructions, model, cwd, turn limit, and compaction with an exact resolved role profile. Code mode and dynamic tool search are not enabled for MVP agents.
8. **Context inheritance is by bounded excerpt, not fork.** No child automatically receives Main's, Planning's, or a parent's transcript. Durable references are preferred; inline excerpts are explicit, bounded, and role-authorized.
9. **Planning freshness is content- and baseline-bound without changing `FeaturePlan`.** A separate immutable `PlanPreparationRecord` binds each exact `PlanRevisionRef` to the exploration baseline and structured child results. Approval and start validate that record. A newer target baseline requires revalidation and a newly approved plan revision.
10. **Compaction is an admission-tested model policy.** Exact `provider/modelId` overrides come from representative measurements. A production role is not enabled with an unmeasured model or Pi's example defaults presented as measured policy. “Never overflows” means no unhandled overflow in accepted workloads and no loss of durable memory, not unlimited active context or a guarantee against every provider failure.
11. **Main notifications are event-driven and reference-only.** Normal status changes update subscriptions/dashboards without a Main model run. A bounded, durable delivery outbox coalesces only events that need human attention or interpretation; it is not a status store.

### 1.3 Rejected alternatives

- **Main-owned background roots:** rejected by accepted Plan 02; Main abort/reset must not affect approved work.
- **Approval automatically starting a job:** rejected; it would merge two deliberate human decisions and make busy behavior implicit.
- **General or Librarian as nominal MVP roles without their own enforced capabilities:** rejected as privilege ambiguity and unjustified scope.
- **A perpetually running Main loop or unbounded Main prompt:** rejected; durable identity, measured compaction, and explicit delegation provide availability without continuous spend or infinite context.
- **Main as the primary long-form planner:** rejected; it would accumulate exactly the research and planning context Main should avoid. Durable Planning conversations are the bounded alternative.
- **Persistent specialists as a memory architecture:** rejected; short-lived briefs plus durable results are sufficient and easier to bound. This does not preclude durable Main/Planning conversations.
- **RED orchestrator writing the specification itself:** rejected in favor of a read-only orchestrator and one write-scoped RED worker with a durable join/abort boundary.
- **Treating human chat with RED as approval:** rejected; only the separate authenticated exact-spec decision can advance the job.
- **Forking Main into every child:** rejected because it copies irrelevant or sensitive context and inherits configuration by default.
- **Transcript prose as a result, claim, approval, or recovery record:** rejected; only validated structured records/references cross the boundary.
- **Using Pi defaults as universal compaction settings:** rejected; context windows, token growth, and workloads differ by model.

### 1.4 Amendment A03-1 — RED worker within the accepted task tree

**Accepted with this plan.** The not-yet-implemented Plan 02 registry and RED stage row include:

| Task definition | Version | Owner | Result authority |
|---|---:|---|---|
| `espec.red-worker` | 1 | RED stage attempt | One specification-authoring result or structured failure; never approval/domain state |

```ts
interface RedWorkerTaskInput {
  schemaVersion: 1;
  projectId: ProjectId;
  jobId: FeatureJobId;
  redStage: StageRef;
  redAttemptId: AttemptId;
  workerId: WorkerId;
  ordinal: 1;
  approvedPlan: PlanRevisionRef;
  configSnapshot: ConfigSnapshotRef;
}

type RedWorkerTaskResult = {
  schemaVersion: 1;
  jobId: FeatureJobId;
  redAttemptId: AttemptId;
  workerId: WorkerId;
  artifacts: ArtifactRef[];
} & (
  | { kind: "red_work_completed"; result: ChildResultRef }
  | { kind: "worker_failed"; failure: Failure }
  | { kind: "worker_aborted" }
);
```

The RED stage may create at most one ordinary RED worker child per attempt and joins it with `allSettled`, reusing the accepted `AgentWorkCheckpoint`/`settle_workers` pattern. This fixed RED bound does not change `FeaturePlan.proposedWorkerCount` or the GREEN `maxGreenWorkers` setting, which continue to describe GREEN fan-out. The worker receives a task-owned conversation and exact `AgentBrief`. Trusted RED stage/host code still captures and validates the exact `SpecRevisionRef`, invokes `author_red`, and returns the accepted `StageTaskResult.red_submitted`; the worker result alone cannot produce that spec identity or submit for approval. A retry creates a fresh RED attempt/task and a fresh RED worker task. The root, application snapshot, active slot, attempt fence, and RED approval flow are unchanged.

## 2. Role catalog and least-privilege capabilities

### 2.1 Lifetime and delegation catalog

| Role | Conversation/lifetime | Purpose | May delegate to | May not delegate to |
|---|---|---|---|---|
| Main | One durable, always-available ownerless project conversation; reset/compaction allowed | Answer simple questions, route work, interpret attention | A durable Planning conversation through `planning_request` | Direct specialists, workers, stage tasks, any FeatureJob root |
| Planning | One durable ownerless conversation per planning effort/FeaturePlan; independent of Main lifecycle | Collaborate with human, explore, and save exact FeaturePlan revisions | Bounded planning Scout/Researcher through its delegation tool task | Workers, stage tasks, FeatureJob roots, persistent specialists |
| RED orchestrator | One task-owned conversation per RED attempt; human can collaborate through trusted submissions | Agree specification approach, coordinate Scout/worker, review result | Scout within RED scope; one RED worker per attempt | Researcher with protected content, GREEN workers, nested orchestrators |
| RED worker | One task-owned conversation per RED worker task | Implement the agreed bounded `/spec` changes | None | Any child, implementation outside the assigned spec write scope |
| GREEN orchestrator | One task-owned conversation per GREEN attempt | Decompose approved work and collect bounded child results | GREEN workers; Scout; Researcher under GREEN network/input policy | RED, proof/promotion agents, nested GREEN orchestrators |
| GREEN worker | One task-owned conversation per worker task | Implement one bounded assignment in its own writable scope | One bounded Scout at a time when necessary | Other workers, orchestrators, Researcher by default, specialists of specialists |
| Scout | Short-lived task-owned specialist conversation | Read/search and report structure, dependencies, and evidence | None | Any child |
| Researcher | Short-lived task-owned specialist conversation | Public web/documentation research with cited artifacts | None | Any child |
| Librarian | **Reserved, unavailable in MVP** | Future knowledge-base role | — | — |
| General | **Not in MVP** | No catch-all execution profile | — | — |

The maximum model delegation path is:

```text
Main ⇢ Planning                                  durable request, not parent/child ownership
Planning → planning specialist                   depth 1
FeatureJob root (no LLM)
  → RED orchestrator → Scout                     depth 1
  → RED orchestrator → RED worker                depth 1
  → other stage orchestrator → specialist        depth 1
  → GREEN orchestrator → worker → Scout          depth 3
```

Specialists cannot delegate. Workers cannot create workers. Main cannot create application stage/worker tasks. Main is the single durable `harness.root` conversation for the project, created/configured once and reopened by that identity rather than duplicated on reset. Main and Planning are independent ownerless conversations; Main abort/reset cannot cancel Planning, and neither can traverse the jobs conversation or cancel a background FeatureJob root. Cancelling Planning may cancel its own unapproved specialist exploration but never a FeatureJob.

### 2.2 Agent-facing tool and environment matrix

Names below are application tool names, not privileged host objects. Every listed tool has a narrow schema and an explicit role/scope check. `workspace_exec` means an argument-vector execution tool inside the assigned `ExecutionEnv`, never host shell execution.

| Role | Enabled tools offered to the model | `ExecutionEnv` and data visibility | Artifact/transcript access | Operator interaction |
|---|---|---|---|---|
| Main | `project_read`, `project_search`, `project_list`, `artifact_read`, `plan_read`, `planning_request`, `planning_read`, `job_read`, `own_transcript_read`, `operator_present` | `main`: sanitized read-only project view; no arbitrary host/home path, project write, Docker socket, credential store, broad environment, or planning scratch requirement | Plan/result summaries and explicitly granted public job artifacts; own transcript and Planning results by paged request | Routes substantial planning and presents plan/start/action reviews. Cannot approve, start, pause, resume, retry, cancel, promote, or clean up |
| Planning | `project_read`, `project_search`, `project_list`, `scratch_write`, `artifact_read`, `artifact_write`, `plan_read`, `plan_save`, `planning_delegate`, `job_read`, `own_transcript_read`, `operator_present` | `planning`: sanitized read-only project view plus planning-effort scratch; same Main confidentiality restrictions | Planning briefs/results/artifacts and own transcript; no arbitrary job transcripts | Collaborates on and presents exact plan reviews. Cannot approve/start or issue job commands |
| RED orchestrator | `workspace_read`, `workspace_search`, `workspace_exec`, `artifact_read`, `artifact_write`, `scout_delegate`, `red_worker_delegate`, `child_result_read`, `operator_present` | `red_coordination`: read-only RED source/specification view plus private scratch; execution cannot write the project/spec scope | Artifacts owned by the exact RED attempt and granted inputs; owned child result/transcript references | Human may collaborate in this conversation. Returns a RED submission for separate authenticated review; no approval/lifecycle tool |
| RED worker | `workspace_read`, `workspace_search`, `workspace_write`, `workspace_exec`, `workspace_status`, `workspace_diff`, `artifact_read`, `artifact_write` | `red_worker`: source read-only and write access only to the brief-assigned `/spec` paths; no implementation/proof/policy writes | RED-worker-owned artifacts and brief-granted inputs | Returns a specification change draft/failure; cannot approve or submit domain transitions |
| GREEN orchestrator | `workspace_read`, `workspace_search`, `artifact_read`, `artifact_write`, `worker_delegate`, `scout_delegate`, `research_delegate`, `child_result_read`, `operator_present` | `green_coordination`: read-only implementation/coordination view plus private scratch; no protected specifications, mutants, proof harness, worker writable checkout, or unrelated credentials | Approved plan, accepted worker result/claim refs, and GREEN-owned artifacts | May report a blocker for interpretation; cannot admit work or declare proof |
| GREEN worker | `workspace_read`, `workspace_search`, `workspace_write`, `workspace_exec`, `workspace_status`, `workspace_diff`, `artifact_read`, `artifact_write`, `scout_delegate`, `child_result_read` | `green_worker`: only that worker's isolated writable implementation workspace and explicitly allowed stage network/credentials | Worker-owned artifacts and explicitly granted inputs; no protected spec/proof artifacts | Returns a claim draft/failure; cannot approve, prove, integrate, or promote |
| Scout | `workspace_read`, `workspace_search`, `workspace_list`, `artifact_read` | Read-only attenuation of the caller's explicitly granted workspace scope; never broader than the caller and never writable | Only brief-granted artifacts and its own report artifacts | None |
| Researcher | `web_search`, `documentation_query`, `web_fetch` | `none`: no project `ExecutionEnv`, cwd, project filesystem, or inherited credentials; network policy is assigned separately | Only explicitly public research artifacts; no protected/job artifact namespace | None |

The exact extension configuration behind that matrix is:

| Role | Exact ordered extension names | Enabled/model/callable tool relationship |
|---|---|---|
| Main | `espec.role-guard`, `espec.structured-output`, `espec.main-tools` | Main row only; `tools = modelTools = callable`, with no hidden extras |
| Planning | `espec.role-guard`, `espec.structured-output`, `espec.planning-tools` | Planning row only; same exact-set rule |
| RED orchestrator | `espec.role-guard`, `espec.structured-output`, `espec.red-tools` | RED orchestrator row only; same exact-set rule |
| RED worker | `espec.role-guard`, `espec.structured-output`, `espec.red-worker-tools` | RED worker row only; same exact-set rule |
| GREEN orchestrator | `espec.role-guard`, `espec.structured-output`, `espec.green-orchestrator-tools` | GREEN orchestrator row only; same exact-set rule |
| GREEN worker | `espec.role-guard`, `espec.structured-output`, `espec.green-worker-tools` | Worker row only; same exact-set rule |
| Scout | `espec.role-guard`, `espec.structured-output`, `espec.scout-tools` | Scout row only; same exact-set rule |
| Researcher | `espec.role-guard`, `espec.structured-output`, `espec.research-tools` | Researcher row only; same exact-set rule |

`espec.role-guard` supplies only budget/fence/output guards and prompt sections, not additional callable capabilities. The host registry may contain privileged task definitions, but they are not selected as conversation tools/extensions. No role inherits the host default extension set.

Additional rules:

- `planning_request` creates/reuses a durable Planning conversation and submits a stable request through trusted host code. It returns `planningRequestId/conversationId` immediately and never creates a FeatureJob or waits for planning completion.
- `plan_save` is available only to Planning and writes a new immutable plan/preparation revision through the planning host. It cannot write `PlanLifecycleDoc`, `ApprovalDecision`, `FeatureJobMetadata`, project control, or a task outcome.
- `operator_present` produces a display/attention request containing exact references. It is not an authenticated decision or `OperatorCommand` and does not signal a workflow.
- `job_read` returns a freshly composed, bounded view or `snapshotRevision`, never a writable draft. Main has no `job_write`, `job_signal`, `task_create`, or `task_abort` tool.
- A05-1 `workspace_status` and `workspace_diff` are host-mediated, bounded, read-only views of the exact current RED/GREEN worker workspace and baseline. They accept only an optional in-scope normalized repository path and output bound, never a host path, revision, ref, Git argument, or another workspace. Plan 05 §8 defines their consistency, deletion/binary/symlink, and protected-content rules; they do not provide standalone Git.
- `artifact_read` accepts a validated `ArtifactRef`/grant, not an arbitrary `storeKey`, host path, or URL. `artifact_write` returns a host-issued reference after digest/size validation and uses a stable owning-request/attempt operation identity so replay cannot duplicate an artifact publication.
- `child_result_read` returns the bounded structured result. Full child transcripts are diagnostic, paged, and available only to the owning task or authorized human inspector; they are not injected by default.
- Researcher receives no inherited project transcript. RED cannot delegate protected material to a network-capable Researcher. Planning/GREEN research queries are treated as disclosures and must exclude protected material and credentials.
- The RED orchestrator and worker share the exact RED attempt fence but not writable authority: the orchestrator environment is read-only outside scratch, while the worker can write only the assigned specification paths. A shell tool cannot bypass those environment restrictions.
- Physical mount, network, secret, and sanitized-path enforcement belongs to sessions 04–05. These profiles are the required policy inputs and fake test expectations, not a claim that a prompt provides isolation.

### 2.3 Privileged host capabilities are not model tools

The following exist only as trusted TypeScript host ports, never as tools installed in an agent extension:

| Host capability | Sole allowed caller |
|---|---|
| `DecisionService`, approval/command signal delivery, actor authentication | Authenticated operator application service |
| `StartService`, jobs-conversation `tx.createTask(FeatureJobTask, ...)` | Authenticated start helper using accepted Plan 02 |
| `FeatureJobApplicationSnapshot` writer/root transition module | Root workflow and its narrow accepted dead-root recovery path |
| `FeatureJobMetadata`, project-control, active-slot writers | Atomic start/root/recovery helpers |
| `ProofWriter`, integration/promotion ports | Trusted host stages |
| Raw `Harness`, `Session`, `Tx`, `Runtime`, `scanTasks`, `signal`, `abortTask`, `executeTool` | Trusted host/task implementation only |
| Secret resolution, sandbox management, physical workspace/Git mutation | Trusted runtime services in their owning later sessions |
| Conversation registry/factory and delegation budget ledger | Owning trusted task/tool adapter |

Agent extensions use exact `extensions`, `tools`, and `modelTools` arrays. The factory compares Pi's resolved `agent.tools` and `agent.callable` with the role allowlist and fails with `CONVERSATION_CONFIG_MISMATCH` on any extra callable tool. No privileged `callers: ["tools"]` tool is hidden behind a model-facing wrapper. Code mode, `tool_search`, arbitrary MCP configuration, host default extensions, and dynamic `control.addTools` are disabled for MVP role profiles.

### 2.4 Model and execution selection

The accepted project model fields are used without adding a specialist model setting:

| Role | Resolved `ModelPolicy` |
|---|---|
| Main | `models.main` |
| Planning | `models.main` |
| RED orchestrator | `models.red` |
| RED worker | `models.red` |
| GREEN orchestrator | `models.greenOrchestrator` |
| GREEN worker | `models.worker` |
| Scout/Researcher under Planning | Concrete resolution of `models.main` |
| Scout under RED | Concrete resolution of `models.red` |
| Scout/Researcher under GREEN orchestrator | Concrete resolution of `models.greenOrchestrator` |
| Scout under a GREEN worker | Concrete resolution of `models.worker` |

Only the concrete model is inherited; tools, extensions, instructions, cwd, and budgets are not. The conversation factory records the exact model and role-profile digest. The model/brief cannot select a different provider, model, environment, or tool set.

```ts
type ExecutionBinding =
  | { schemaVersion: 1; kind: "none" }
  | { schemaVersion: 1; kind: "main" | "planning" | "red_coordination" | "red_worker" | "green_coordination" | "green_worker";
      workspaceId: WorkspaceId;
      sandboxId: SandboxId;
      cwd: string;              // Environment-internal path, never a host fallback.
      policyDigest: Sha256 }
  | { schemaVersion: 1; kind: "scout";
      attenuatedFrom: TaskId;
      workspaceId: WorkspaceId;
      sandboxId: SandboxId;
      cwd: string;
      policyDigest: Sha256 };
```

The trusted owner supplies this binding. The brief carries references, not a writable environment choice. Session 04 maps it to a real `ExecutionEnv`; a missing/failed mapping fails closed rather than selecting `NodeExecutionEnv`.

## 3. Bounded delegation and budgets

### 3.1 Initial version 1 role budgets

Every profile has finite limits. These are harness limits, not provider guarantees; per-model context/compaction values are measured separately in §8.

| Role | Pi `maxTurns` per submission | Max submissions per conversation/run | Cumulative input/output token cutoff | Wall-clock limit | Child bound |
|---|---:|---:|---:|---:|---|
| Main | 8 | 1 per human/notice wake; no automatic continue | 80,000 / 8,000 per run | 10 min | 1 Planning request per human request; at most 2 active Planning submissions/project |
| Planning | 16 | 8 per plan revision, including human collaboration | 240,000 / 32,000 | 45 min active execution | 2 planning specialists total, at most 2 active |
| RED orchestrator | 24 | 8 per attempt, including human collaboration | 240,000 / 32,000 | 45 min active execution | 1 RED worker plus 2 Scouts total; at most 2 active children |
| RED worker | 32 | 4 | 160,000 / 24,000 | 45 min | None |
| GREEN orchestrator | 24 | 6 | 240,000 / 32,000 | 45 min | Workers below; plus 2 specialists total, at most 2 active |
| GREEN worker | 32 | 4 | 160,000 / 24,000 | 45 min | 1 Scout total/active |
| Scout | 6 | 1 | 40,000 / 8,000 | 10 min | None |
| Researcher | 6 | 1 | 30,000 / 6,000 | 10 min | None |

- A continuation consumes a new sequence/submission and is allowed only for a declared orchestration need or an explicit human follow-up. There is no hidden host loop that resets Pi's per-run turn count indefinitely. Durable idle time awaiting a human does not consume active-execution wall-clock budget.
- Planning conversations may remain durable/idle without a global count limit, but at most two Planning submissions may be active per project. Excess requests return `PLANNING_BUSY`; they are not durably queued and do not consume Main polling turns.
- RED may create exactly zero or one RED worker in an attempt; no concurrent RED writers or replacement worker in the same attempt are allowed. Scout results and the human/orchestrator agreement are bound into the worker's immutable brief.
- GREEN may create at most `min(FeaturePlan.proposedWorkerCount, ConfigSnapshot.effectiveConfig.resources.maxGreenWorkers)` total/active workers in one attempt. Start rejects an incompatible proposed count with `PLAN_CONFIG_INCOMPATIBLE`. The acceptance fixture still requires at least two concurrent workers; an ordinary job need not use two.
- No replacement worker or extra specialist can exceed the total bound within the same attempt. A later operator-authorized stage retry creates fresh attempt/task identities and a fresh budget; it does not mutate the old ledger.
- Token accounting includes model and compaction usage available in Pi usage records. The host checks budgets before every new submission and after settlement, and stops further submissions/tools when exhausted. One in-flight provider request/run can overshoot a token cutoff; the harness does not claim a hard dollar cap. Provider quotas are outside MVP.
- Each model sleep also has a durable deadline. A time wake prevents new effects/submissions and aborts/drains the owned conversation/subtree before returning a safe `BUDGET_EXCEEDED`/`DEADLINE_EXCEEDED` failure. A late provider result remains fenced to the old task/conversation.
- Child limits are derived from the parent's remaining ledger. A model cannot raise its own or a child's limits. Delegation admission, child creation, and ledger reservation occur in one owner commit.

### 3.2 Delegation admission

1. Validate role, depth, total/active child count, remaining time/turn/token budget, input visibility, expected output, and result cap.
2. Validate/canonicalize the unsigned brief and reserve the child slot and stable request identity in the owning task/tool commit.
3. Create the task-owned conversation with an exact fresh role profile, then seal the brief with that conversation ID and its `briefDigest` in the same commit. Create an ordinary `espec.specialist` child only when the accepted durable-join case applies.
4. Submit with the sealed brief's stable `requestId` and `SubmissionSettled.notify`; park without holding a process.
5. On settlement, validate the exact brief/scope/conversation/request/sequence, strict output schema, size, artifacts, and active attempt/task fence.
6. Persist the immutable `ChildResult` before returning a bounded reference/result to the parent. Release the active slot while retaining total-spend accounting.
7. Malformed, late, unanswered, over-budget, or unauthorized output cannot become a stage success, claim, plan approval, proof, or domain transition.

For Planning specialists, steps 2–6 run in the bounded delegation tool's built-in task owned by the independent Planning conversation's current run. They are not an `espec.feature-job`, `espec.stage`, or background specialist. For stage/worker work, the accepted task tree and `allSettled` joins remain authoritative. RED worker creation uses accepted A03-1 and the same brief/result/fence validation rather than being misclassified as a specialist.

## 4. Versioned brief, result, and claim-envelope contracts

### 4.1 Common references and scope

All contracts use Plan 01 canonical JSON, strict unknown-field rejection, camelCase properties, lower-snake-case enum values, and integer schema versions. Digests hash canonical content excluding the digest field being computed.

```ts
type AgentRole =
  | "main"
  | "planning"
  | "red_orchestrator"
  | "red_worker"
  | "green_orchestrator"
  | "green_worker"
  | "scout"
  | "researcher"
  | "librarian";       // Reserved by Plan 02; unavailable in MVP.

type ChildAgentRole = Exclude<AgentRole, "main" | "planning">;

interface TranscriptRef {
  schemaVersion: 1;
  conversationId: ConversationId;
  requestId?: string;
  answerEntryId?: string; // Opaque Pi entry ID; never parsed.
}

interface ChildResultRef {
  schemaVersion: 1;
  briefDigest: Sha256;
  resultDigest: Sha256;
}

interface PlanningRequestRef {
  schemaVersion: 1;
  planningRequestId: string;
  conversationId: ConversationId;
}

type BriefScope =
  | {
      kind: "planning";
      projectId: ProjectId;
      ownerConversationId: ConversationId; // Durable Planning conversation.
      ownerTaskId: TaskId;                 // Built-in bounded delegation tool task.
      planningRequestId: string;
      requestedByMainConversationId?: ConversationId;
      expectedBasePlan?: PlanRevisionRef;
      baseline: { targetRef: string; commit: GitOid };
    }
  | {
      kind: "job";
      projectId: ProjectId;
      jobId: FeatureJobId;
      stageAttempt: StageAttemptRef;       // Includes exact stage/attempt number/task ID.
      ownerTaskId: TaskId;                 // Stage, worker, or specialist owning this conversation.
      workerId?: WorkerId;
      parentRequestDigest?: Sha256;
    };
```

A planning scope deliberately has no fabricated job/stage/attempt. A job scope always carries the full accepted attempt fence and exact model-owning task. The host validates `ownerTaskId`, optional worker identity, and task input against the active root record before admitting a result or effect.

### 4.2 `AgentBrief`

```ts
type BriefInput =
  | { kind: "plan"; ref: PlanRevisionRef }
  | { kind: "spec"; ref: SpecRevisionRef }       // RED-authorized scopes only.
  | { kind: "candidate"; ref: CandidateRef }
  | { kind: "artifact"; ref: ArtifactRef }
  | { kind: "text"; label: string; text: string; digest: Sha256 };

type InheritedContext =
  | { mode: "none" }
  | {
      mode: "transcript_excerpt";
      source: TranscriptRef;
      text: string;             // Host-selected bounded excerpt, not a fork.
      digest: Sha256;
      truncated: boolean;
    };

interface DelegationLimits {
  maxTurnsPerSubmission: number;
  maxSubmissions: number;
  maxInputTokens: number;
  maxOutputTokens: number;
  maxWallTimeMs: number;
  maxChildrenTotal: number;
  maxChildrenActive: number;
  maxResultBytes: number;
}

interface AgentBrief {
  schemaVersion: 1;
  role: ChildAgentRole;
  scope: BriefScope;
  conversationId: ConversationId;
  requestId: string;
  purpose: string;
  questions: string[];
  expectedOutput: "report" | "spec_change_draft" | "worker_claim_draft";
  allowedInputs: BriefInput[];
  inheritedContext: InheritedContext;
  limits: DelegationLimits;
  roleProfileDigest: Sha256;
  createdAt: IsoDateTime;
  digest: Sha256;
}
```

Version 1 bounds:

- Canonical brief maximum: 64 KiB; `purpose` maximum 4 KiB; at most 16 questions totaling 8 KiB.
- At most 64 allowed inputs. Inline text inputs total at most 16 KiB; larger source material is an authorized artifact/reference.
- Inherited context defaults to `{ mode: "none" }`; one excerpt is at most 16 KiB. There is no `fork` or `full_transcript` mode in version 1.
- `spec` inputs are forbidden to Main, GREEN, workers, and Researcher. GREEN additionally rejects gate/proof artifacts and protected paths even if a reference is supplied.
- Researcher accepts only explicit research text/public research artifacts and always has `inheritedContext.mode = "none"` and `ExecutionBinding.kind = "none"`.
- `roleProfileDigest` and `limits` come from trusted policy, not model arguments. Unknown roles/versions and privilege-widening inputs fail before conversation submission.

Immutable briefs are stored in session family `espec.agent-brief` keyed by `digest`. They are provenance/execution records, not domain state. A repeated request resolves the same brief; the same digest cannot describe different canonical bytes.

### 4.3 `ChildResult`

```ts
interface Finding {
  summary: string;
  evidence: ArtifactRef[];
  sourceRefs: (PlanRevisionRef | SpecRevisionRef | CandidateRef | TranscriptRef)[];
}

type ChildResultPayload =
  | {
      kind: "report";
      summary: string;
      findings: Finding[];
      openQuestions: string[];
    }
  | {
      kind: "spec_change_draft";
      summary: string;
      changeSet: ArtifactRef;      // Proposed spec diff/report; host still captures exact spec content.
      limitations: string[];
    }
  | {
      kind: "worker_claim_draft";
      summary: string;
      evidence: ArtifactRef;       // Future versioned claim-evidence JSON, sessions 06/07.
      limitations: string[];
    };

interface ChildResult {
  schemaVersion: 1;
  role: ChildAgentRole;
  briefDigest: Sha256;
  scope: BriefScope;
  conversationId: ConversationId;
  requestId: string;
  sequence: number;
  outcome:
    | { kind: "completed"; payload: ChildResultPayload }
    | { kind: "failed"; failure: Failure }
    | { kind: "aborted" };
  artifacts: ArtifactRef[];
  transcript: TranscriptRef;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    modelGenerationAttempts?: number; // Diagnostic only, never a fence.
  };
  createdAt: IsoDateTime;
  digest: Sha256;
}
```

Version 1 limits are 32 KiB canonical inline result, 4 KiB summary, 50 findings, 64 total artifact references, and 8 KiB redacted failure details. Larger reports/logs/diffs must be content-addressed artifacts. The raw answer stays in Pi transcript history; it is not copied into a parent prompt.

Results are stored in session family `espec.child-result` keyed by `digest`, with an operation/request index preventing two different accepted results for one `(conversationId, requestId)`. The task adapters then map validated content to the accepted `WorkerTaskResult`, `SpecialistTaskResult`, or `StageTaskResult`; they do not replace those task outcome authorities with transcript text.

Validation requires:

1. `SubmissionSettled` is `done` and matches the exact conversation/request/owning task/key. `unanswered`, `turn_limit`, reset, abort, and provider failure are not completed reports.
2. The answer contains exactly one strict JSON result without Markdown fencing or trailing prose. Unknown fields, invalid references/digests, duplicate/conflicting identities, and oversize output fail closed.
3. Brief digest, role, full scope, conversation ID, request ID, and sequence equal the admitted brief. A result for another attempt/task is diagnostic history only.
4. Every artifact exists at the declared digest, belongs to an allowed namespace, and passes role visibility. The host recomputes/validates digests rather than trusting names.
5. The current root `activeAttempt` and exact task/worker identity still authorize this publication. A late result cannot settle a retry or another worker.
6. `Failure.message/details` and diagnostics are bounded and redacted; provider payloads, environment dumps, credentials, and raw protected content are not safe diagnostics.

### 4.4 Worker claim envelope

Session 03 owns only the host-written envelope. Check schemas, hook execution, and claim acceptance semantics remain sessions 06–07.

```ts
interface WorkerClaimEnvelope {
  schemaVersion: 1;
  claimId: ClaimId;
  projectId: ProjectId;
  jobId: FeatureJobId;
  greenAttempt: StageAttemptRef; // stage.kind = green; exact attempt number/task ID.
  workerId: WorkerId;
  workerTaskId: TaskId;
  briefDigest: Sha256;
  resultDigest: Sha256;
  capturedCommit: GitOid;        // Supplied by trusted host capture, not model assertion.
  evidence: ArtifactRef;         // Versioned evidence payload finalized in sessions 06/07.
  artifacts: ArtifactRef[];
  summary: string;
  limitations: string[];
  createdAt: IsoDateTime;
  digest: Sha256;
}
```

A worker's `worker_claim_draft` is only a request to construct this envelope. Trusted worker-finalization code validates the active GREEN attempt, worker/task binding, artifact/evidence contract, and host-captured commit before writing `espec.worker-claim` and returning the accepted `ClaimRef`. A model cannot supply `claimId`, an authoritative captured commit, a proof reference, or a domain transition.

The accepted claim has no `proof` field and no approval semantics. Late/malformed drafts may leave a diagnostic result/artifact, but cannot produce a current `ClaimRef`. Integration/PROVE must still validate every claim and the exact candidate.

### 4.5 Session 03 persistence ownership

| Definition / key | Scope | Value and sole writer | Readers and authority |
|---|---|---|---|
| `espec.agent-brief` / `digest` | Session family | Immutable `AgentBrief`; trusted conversation factory | Delegation replay, provenance, diagnostics. Never domain state |
| `espec.child-request` / `<conversationId>:<requestId>` | Session family | Immutable request fingerprint plus accepted `ChildResultRef`; trusted conversation runner | Duplicate/conflict detection and recovery. Not a task-status projection |
| `espec.child-result` / `digest` | Session family | Immutable `ChildResult`; trusted conversation runner after exact validation | Parent/task adapters, planning reconstruction, diagnostics. Evidence only |
| `espec.planning-request` / `planningRequestId` | Session family | Immutable `PlanningRequestRecord`; trusted Planning request helper | Main/Planning routing, replay, reconstruction. No planning/job status |
| `espec.plan-preparation` / `<planId>:<revision>` | Session family | Immutable `PlanPreparationRecord`; trusted save-plan helper | Review, decision/start freshness, Main/Planning reconstruction |
| `espec.save-plan-operation` / `operationId` | Session family | Immutable `SavePlanOperationRecord`; trusted save-plan helper | Save replay/conflict detection and provenance |
| `espec.main-continuation` / singleton | Conversation | Bounded current `MainContinuationSummary`; trusted handoff helper | Main continuation only; disposable/non-authoritative |
| `espec.main-notice-outbox` / singleton | Conversation | Bounded `MainNoticeOutbox`; trusted notification dispatcher | Delivery recovery/coalescing only; never current attention/job authority |

All session records survive task termination and use strict version 1 schemas. The two singleton conversation documents survive reset/compaction but may be rebuilt or discarded without changing any plan, decision, job, task, claim, or proof. No document above contains a mutable FeatureJob domain/runtime status or active-job slot.

## 5. Conversation factory and structured model execution

### 5.1 Resolved configuration record

```ts
interface ResolvedConversationConfig {
  schemaVersion: 1;
  role: AgentRole;
  roleProfileDigest: Sha256;
  model: ModelPolicy;
  extensions: string[];       // Exact ordered names.
  tools: string[];            // Exact enabled set.
  modelTools: string[];       // Exact model-offered set; no hidden callable tools.
  instructionsDigest: Sha256;
  execution: ExecutionBinding;
  maxTurns: number;
  compactionProfileDigest: Sha256;
  budget: DelegationLimits;
}

interface ConversationCreation {
  conversationId: ConversationId;
  briefDigest: Sha256;
  requestId: string;
  submissionKey: string;
  config: ResolvedConversationConfig;
}

interface ConversationFactory {
  createInCommit(tx: unknown, request: {
    brief: Omit<AgentBrief, "conversationId" | "digest">;
    owner: { kind: "task"; taskId: TaskId };
    config: ResolvedConversationConfig;
  }): Promise<ConversationCreation>;
  configureMainExact(config: ResolvedConversationConfig): Promise<void>;
  createPlanningInCommit(tx: unknown, request: {
    config: ResolvedConversationConfig;  // role = planning; ownerless, exact configuration.
  }): Promise<{ conversationId: ConversationId }>;
}
```

`tx: unknown` in the application port deliberately prevents agent code from obtaining a raw transaction; the durable adapter uses the pinned Pi `Tx` type internally. Main is configured exactly at host initialization/reopen. Planning creation uses `tx.createConversation({ ownership: { kind: "ownerless" }, agent: exactChange })` and is independently durable without an application task root. Child creation uses `tx.createConversation({ ownership: { kind: "task" }, agent: exactChange })` in the owning task/tool commit.

The adapter creates the conversation first within the commit, seals the unsigned brief with the resulting `conversationId` and canonical digest, and returns that sealed brief identity. It must:

1. Select exact extension and tool arrays, not `{ add }`/`{ remove }` against inherited state.
2. Set concrete model, role instructions, environment-assigned cwd, `maxTurns`, and measured compaction configuration in the creating commit.
3. Resolve and verify the resulting agent before submission. Missing registry entries, extra tools, a host cwd, or an unmeasured compaction profile fail closed.
4. Record configuration/profile digests with the brief. Restart reinstalls the same pinned registry before resuming conversations.
5. Never let brief text set system instructions, extensions, tools, model, cwd, or budget. Role instructions treat all brief content and tool output as untrusted data.

### 5.2 Request IDs and parking

Job conversations use the accepted identity format with a per-conversation sequence:

```text
requestId     = espec:<jobId>:<attemptId>:<role>:<sequence>
submissionKey = submission:<jobId>:<stageId>:<attemptId>:<conversationId>:<requestId>
```

Worker/specialist conversations have distinct conversation IDs, so equal role/attempt strings cannot collide across conversations. The full submission key additionally binds stage, conversation, and request. A continuation increments `sequence`; a stage retry creates a fresh attempt, task, conversation, request ID, and key.

The initial Main-to-Planning request and later human Planning submissions use stable UI/host request IDs, with a monotonically increasing per-conversation sequence:

```text
requestId = espec:planning-root:<projectId>:<planningRequestId>:<sequence>
```

The initial Planning conversation creation and immutable `PlanningRequestRecord` share one trusted host commit. The host then submits with the stable request ID in a separate operation. A crash before submission replays submission to the existing conversation; a crash after submission but before the response deduplicates by request ID. Conflicting reuse fails. Planning specialist conversations instead use:

```text
requestId     = espec:planning:<projectId>:<ownerTaskId>:<role>:<sequence>
submissionKey = submission:planning:<projectId>:<ownerTaskId>:<conversationId>:<requestId>
```

The runner follows accepted Plan 02 §8.3: submit with `notify`, commit `sleeping` on the exact built-in `SubmissionSettled` key, and rerun submission with the same request ID after a submit/sleep crash. Early settlement wakes the later sleep. On wake, the runner re-reads and validates the settled record before parsing output.

No runner awaits a provider while holding a durable task invocation. No model generation retry number becomes an attempt/task fence. Late output can mutate only its old Pi conversation/submission records.

### 5.3 Output failure behavior

Interactive human ↔ Planning and human ↔ RED orchestrator submissions may return ordinary bounded conversational prose. Their chat agreement is not an authoritative plan/spec decision. A `plan_save` must still create the immutable FeaturePlan record, and a final RED submission must still pass host validation and separate authenticated approval. Structured-output validation applies to every child brief with `expectedOutput` and to the final stage/worker result submission, not to every interactive human response.

| Condition | Required handling |
|---|---|
| Valid current structured result | Persist immutable result, map to accepted task result/report, return bounded reference |
| `unanswered`, turn limit, provider/reset failure | Structured safe failure or aborted mapping; never success |
| Malformed JSON, unknown fields, wrong digest/scope/sequence | `OUTPUT_INVALID`; retain transcript for diagnostics only |
| Oversize answer/result | `RESULT_TOO_LARGE`; require artifact-based report on a deliberate subsequent submission if budget allows |
| Wrong/stale attempt or worker task | `ATTEMPT_FENCE_MISMATCH`; no current claim/result adoption |
| Artifact missing/digest mismatch/forbidden | `ARTIFACT_INVALID` or `ARTIFACT_FORBIDDEN`; no stage success |
| Duplicate same request/content | Return already persisted result; no second child or publication |
| Same request ID with different content | `REQUEST_ID_CONFLICT`; fail closed |
| Budget/deadline exhausted | Stop admissions, abort/drain owned work, return safe structured failure |

There is no automatic GREEN rework or new business attempt merely because output failed. Accepted root/operator policy decides any fresh attempt.

### 5.4 Human/RED orchestrator/Scout/RED-worker sequence

1. The root launches a RED attempt and its task-owned orchestrator conversation. A trusted service may route human submissions to that exact conversation with stable request IDs; Main does not proxy or own the conversation.
2. The human and RED orchestrator discuss and agree on an authoring approach. This agreement is conversational guidance, not an `ApprovalDecision` and not permission to start GREEN.
3. The orchestrator delegates bounded Scout exploration. It then seals the RED worker brief with the agreed assignment, relevant Scout `ChildResultRef`s, exact RED `StageAttemptRef`, allowed source inputs, and the precise `/spec` write scope.
4. The RED stage creates at most one ordinary `espec.red-worker` child and joins it with `allSettled`. The worker implements the brief and returns a strict `spec_change_draft`; it cannot write implementation/proof policy or approve its work.
5. The orchestrator reviews the bounded result and may collaborate further with the human within budget. Trusted stage/host code captures the actual spec content, validates artifacts, invokes `author_red`, and constructs the exact `SpecRevisionRef` before returning accepted `red_submitted`.
6. The root enters `red_approval_pending`. The human's separate authenticated exact-spec approval/rejection is authoritative. Rejection/rework uses a fresh RED attempt and fresh RED worker task; old worker output cannot satisfy the new attempt.

Human idle time between submissions requires no running LLM/process and does not consume active-execution wall-clock budget. Accepted pause/cancel commands still use the root's command receiver, never a conversational instruction interpreted by RED.

## 6. Main/Planning collaboration, approval, and start

### 6.1 Additional planning records

`FeaturePlan`, `PlanLifecycleDoc`, `ApprovalDecision`, and the accepted start records remain unchanged. Planning adds provenance/freshness records, not another approval state:

```ts
interface PlanningRequestRecord {
  schemaVersion: 1;
  projectId: ProjectId;
  planningRequestId: string;
  planningConversationId: ConversationId;
  requestedByMainConversationId?: ConversationId;
  goal: string;                  // Bounded initial goal; later chat remains non-authoritative.
  requestFingerprint: Sha256;
  createdAt: IsoDateTime;
}

interface PlanPreparationRecord {
  schemaVersion: 1;
  projectId: ProjectId;
  plan: PlanRevisionRef;
  baseline: { targetRef: string; commit: GitOid };
  origin: {
    planningConversationId: ConversationId;
    planningRequestId: string;
    requestedByMainConversationId?: ConversationId;
    roleProfileDigest: Sha256;
  };
  exploration: ChildResultRef[];
  createdAt: IsoDateTime;
  digest: Sha256;
}

interface SavePlanOperationRecord {
  schemaVersion: 1;
  projectId: ProjectId;
  operationId: OperationId;
  requestFingerprint: Sha256;
  plan: PlanRevisionRef;
  createdAt: IsoDateTime;
}

interface ReviewedPlanStart {
  schemaVersion: 1;
  projectId: ProjectId;
  plan: PlanRevisionRef;
  preparationDigest: Sha256;
  configSnapshot: ConfigSnapshotRef;
  baseline: { targetRef: string; commit: GitOid };
}
```

`ReviewedPlanStart` is the exact human-reviewed input to the separate start operation; it is not a queued-job record. The authenticated start request binds this review, actor, and `startOperationId`.

A Planning request goal is at most 16 KiB. Planning requests, preparations, and save receipts are immutable session family records; preparation content is canonicalized and hashed excluding its `digest` field. Planning request replay compares `requestFingerprint` and returns the existing `conversationId`; conflicting reuse returns `REQUEST_ID_CONFLICT`. The request record contains no mutable planning status. The preparation baseline is the exact target commit used for bounded exploration and human review. It is not a mutable branch name or a summary assertion.

Request fingerprints include all semantically significant inputs:

- Planning request: project, bounded initial goal, and requesting Main conversation if any. The newly allocated `planningConversationId` is stored in the receipt/record but is not part of the client's replay fingerprint.
- Save: project, complete plan content, expected base plan revision/digest if any, baseline, exploration result digests, Planning origin/request ID, and requesting Main identity if any.
- Decision: exact `ApprovalSubject`, decision, actor, rationale, expected preparation baseline.
- Start: accepted Plan 02 tuple—project, exact plan, exact config snapshot digest, actor—plus the preparation digest/baseline checked by this plan.

Operation IDs are minted/memoized by trusted host/tool code. Models do not supply arbitrary `OperationId` values. Reuse with identical fingerprints returns the original receipt; reuse with different content returns `OPERATION_ID_CONFLICT`.

### 6.2 Exact sequence

```text
authenticated human input + stable Main submission requestId
  → Main answers directly or creates/reuses durable Planning conversation
  → human/Planning clarification and bounded Scout/Researcher ChildResults
  → Planning requests trusted save of immutable FeaturePlan + preparation
  → human reviews exact plan digest, baseline, and evidence in Planning
  → authenticated plan decision + PlanLifecycleDoc + optional notification
  → separate prepare-start review: exact plan + ConfigSnapshot + baseline
  → authenticated confirmed start in ownerless jobs conversation
  → completed start receipt with jobId/rootTaskId
  → optional Main notification; dashboard/subscriptions observe progress
```

| Step | Conversation submission or trusted operation | Durable outcome and Main boundary |
|---|---|---|
| 1. Route | Human/UI submits to Main with a stable conversation `requestId`; Main answers simply or calls `planning_request` | Main transcript plus immutable `PlanningRequestRecord` and independent Planning submission. No plan/approval/job is implied |
| 2. Exploration | Human/Planning submissions and bounded tool-owned planning specialists | Immutable briefs/results/artifacts. Main abort/reset does not cancel Planning; Planning abort may cancel its own unapproved exploration only |
| 3. Save revision | Trusted planning host transaction requested by Planning's `plan_save` | Writes `FeaturePlan`, `PlanPreparationRecord`, and save receipt atomically. The operation record supplies provenance; no lifecycle decision or job |
| 4. Review | Planning reads exact persisted plan/preparation; human reviews in Planning or trusted UI/service | Model prose/chat agreement is only a review aid. UI displays digest and baseline |
| 5. Decide | Authenticated host `jobs.commit` using accepted decision helper | Writes immutable decision/receipt/current lifecycle and optional `espec.plan-decision`; never starts a job |
| 6. Prepare start | Trusted read/config snapshot operation | Human reviews exact plan, config digest, resolved target commit, and preparation baseline. Snapshot alone does not consume the slot |
| 7. Start | Separate authenticated confirmed `jobs.commit(startOperationId)` | Accepted atomic active-slot + metadata + application + root + receipt + audit commit. Main never calls it |
| 8. Observe | Host subscriptions and reference-only Main notices | Main receives IDs/references and rereads current records. Root remains independent of Main |

### 6.3 Save, revision, and stale-baseline rules

- For a new plan, trusted code allocates `planId` and revision `1`. For a revision, the request names the exact expected base `PlanRevisionRef`; the next revision must be current for that plan or save fails `PLAN_REVISION_CONFLICT`. Two racing saves cannot silently overwrite one another.
- Before save, the host resolves the current target and compares it with the candidate preparation baseline carried by the fingerprinted save request. A mismatch returns `PLAN_BASELINE_STALE`; Planning must revalidate affected exploration and save a new operation/revision. The old operation is not rebound to new content. The committed `PlanPreparationRecord` preserves that exact reviewed baseline.
- Saving does not require an OS actor decision record, but does record Planning and requesting-Main conversation/request provenance. A model-authored statement such as “the human approved” has no effect.
- Plan rejection leaves the immutable revision intact and sets its current lifecycle to `rejected`. Rework saves a new revision with a new digest and requires a new approval. An approval for one revision/digest never applies to another.
- A later rejection of the same exact subject supersedes its older approval. A later authenticated approval of that same still-current subject may supersede the rejection; start always reads the current lifecycle and exact decision.
- Git is external to a Pi commit. Baseline comparison at save/decision is a freshness check, not a claim of an atomic Git lock. Start performs the decisive comparison against the immutable reviewed `ConfigSnapshot.resolvedTargetCommit`; later target movement remains subject to accepted candidate/proof/CAS rules.

### 6.4 Decision behavior

1. Authenticate the local OS operator and require deliberate approval/rejection confirmation.
2. Compare the operation ID/fingerprint and return an existing identical receipt or conflict on different content.
3. Require the exact immutable plan and preparation record, matching plan revision/digest and expected baseline. Stale input returns `PLAN_SUBJECT_STALE` or `PLAN_BASELINE_STALE`; it is never rebound to a newer plan.
4. Write `ApprovalDecision`, `DecisionOperationRecord`, and current `PlanLifecycleDoc` in one accepted decision commit. Plan decisions do not use the job pending-operation gate.
5. Optionally signal an exact-subject `espec.planning-wait`/Main notification after persistence. `delivered`, `duplicate`, `closed`, or `not_found` does not change decision authority. There is no admission signal and no start side effect.

A different operation ID represents a new deliberate decision and is retained as new history; clients must use stable operation IDs to make retries idempotent. The current lifecycle determines start eligibility, not the number of approval-looking transcript messages.

### 6.5 Start, busy, and duplicate behavior

Prepare-start strictly validates/snapshots configuration and resolves the target. Start then executes accepted Plan 02 §4.3 and additionally requires:

- The exact `PlanPreparationRecord` exists for the approved plan.
- Its baseline target ref/commit equals the reviewed config snapshot's `targetRef/resolvedTargetCommit`; otherwise `PLAN_BASELINE_STALE` and no root/slot mutation.
- `proposedWorkerCount` is valid for the snapshot's `maxGreenWorkers`; otherwise `PLAN_CONFIG_INCOMPATIBLE`.

Validation failures before the accepted atomic start leave no partial metadata/root/slot. The existing `StartOperationRecord` union continues to persist completed starts and `PROJECT_BUSY` rejections; other validation exceptions roll back rather than inventing new start states.

| Case | Result |
|---|---|
| Exact approved plan, current baseline/config, idle slot | One root and completed receipt |
| Plan rejected, older approval superseded, wrong digest/revision | `PLAN_NOT_APPROVED`/`PLAN_SUBJECT_STALE`; no root |
| Preparation baseline differs from reviewed snapshot | `PLAN_BASELINE_STALE`; plan content/lifecycle unchanged |
| Another non-terminal job holds slot | Durable `PROJECT_BUSY` rejection; approved plan unchanged; no queue/root |
| Same busy operation replay after slot becomes free | Original `PROJECT_BUSY` receipt; a later deliberate attempt needs a new operation |
| Same completed start operation replay | Original `jobId/rootTaskId`; no second root |
| Same operation ID with any different request content | `OPERATION_ID_CONFLICT` |
| Crash after start commit before response | Replay returns committed metadata/receipt |
| Main reset/abort before, during, or after start | No effect on jobs conversation/root; durable replay/reconstruction continues |

After start, Main is told only the completed start receipt (`jobId`, `rootTaskId`, exact plan/config references) and a freshly read composed view if requested. It is not given root ownership, a cancellation handle, or authority to mutate status.

### 6.6 Main restart/reset at every planning step

| Main loss point | Reconstruction behavior |
|---|---|
| After Main routes, before/during Planning exploration | Main reconstructs `PlanningRequestRef`; Planning and its submissions continue independently. No plan/job is implied |
| Planning reset/abort before exploration completes | Its transcript/request record remains; incomplete tool-owned exploration may be aborted. Main/root/job state is unaffected |
| After child result, before plan save | Planning/Main reopen immutable result by brief/result digest; no need to repeat research merely because summary is gone |
| After plan save, before decision | Load exact plan/preparation and absent/current lifecycle; approval still required |
| After decision, before notification | Load current lifecycle/decision by exact subject; notification replay is optional and never starts work |
| After config snapshot, before start | Snapshot is reusable by digest; no active slot/root exists until start commit |
| After start commit | Read completed start receipt, metadata, root/application snapshot; never create a replacement root |
| After any compaction/reset | Reread all of the above. Continuation text can be stale and cannot authorize any action |

## 7. Main/Planning continuation, transcript retrieval, and reconstruction

Always-available Main has four distinct memory layers: its durable conversation identity/transcript, bounded active context, non-authoritative compaction/continuation summaries, and durable planning references/results. Its useful project memory is the union of `PlanningRequestRecord`, immutable plans/decisions, child results, artifacts, and current job views—not an ever-growing prompt or a new knowledge base. Planning uses the same layers within one planning effort. Neither conversation consumes model turns while idle.

Measured automatic compaction bounds active context, Pi's overflow recovery remains a final safety mechanism, and explicit reset/handoff bounds cross-effort context. Thus “never overflows” is an operational acceptance target of **no unhandled overflow and no durable-memory loss in measured representative workloads**, not a claim of infinite provider context.

### 7.1 Non-authoritative continuation-summary contract

```ts
type MainAttentionRef =
  | { kind: "plan_review"; plan: PlanRevisionRef }
  | { kind: "red_review"; jobId: FeatureJobId; stage: StageRef; spec: SpecRevisionRef }
  | { kind: "job_revision"; jobId: FeatureJobId; expectedSnapshotRevision: number }
  | { kind: "decision"; decisionId: DecisionId };

interface MainContinuationSummary {
  schemaVersion: 1;
  projectId: ProjectId;
  summaryRevision: number;
  source: {
    conversationId: ConversationId;
    throughEntryId?: string;
  };
  userGoal?: string;
  planningRequests: PlanningRequestRef[];
  planRefs: PlanRevisionRef[];
  decisionRefs: DecisionId[];
  activeJob?: {
    jobId: FeatureJobId;
    rootTaskId: TaskId;
    observedSnapshotRevision: number; // Staleness hint, not copied domain/runtime status.
  };
  attentionRefs: MainAttentionRef[];
  childResults: ChildResultRef[];
  artifacts: ArtifactRef[];
  nonRetrievableConstraints: string[]; // Only facts not already available by durable reference.
  nextActionHint?: string;
  createdAt: IsoDateTime;
  digest: Sha256;
}
```

The current summary is a versioned conversation document `espec.main-continuation`, not session/job authority. It is at most 16 KiB canonical JSON, with at most 32 references in each collection and 4 KiB total non-retrievable constraints. It contains no full plans, worker transcripts, verbose checks, secrets, environment dumps, candidate patches, or copied job/runtime status.

Every reference must have existed durably before the summary is written. On use, Main treats `observedSnapshotRevision`, attention refs, and next-action text as potentially stale hints and resolves current facts from source records.

The rendered reset handoff begins with an explicit non-authoritative warning and contains the summary reference/digest plus short goal/constraints/next hint. After reset, a trusted Main prompt section supplies a freshly reconstructed reference snapshot; it does not trust the rendered handoff for approval or job state.

### 7.2 Persistence-before-reset/handoff protocol

1. Finish or abort Main's current simple-answer/routing run and wait for Main idle when performing an operator-requested reset. This does not cancel independent Planning conversations or touch the jobs conversation/background root.
2. Ensure every plan revision, child result, artifact, decision, and start/job reference needed later has already been committed by its authoritative host path.
3. Validate references and bounds; write/read back `MainContinuationSummary` with a new summary revision/digest.
4. Only then call `main.reset(renderedHandoff, ctx)`. Old transcript entries remain stored and retrievable.
5. Reconstruct current plan/job/decision facts from durable records before any new approval/start interpretation.

A mid-run tool handoff is allowed only after its plan/result mutations have committed; the tool returns `control.handoff` with the bounded rendered reference summary. A queued operator reset is preceded by Main abort/idle so later tool output cannot silently escape the summary. Losing uncommitted planning prose is acceptable; losing an authoritative record is not.

Automatic Pi compaction needs no just-in-time application save: every authoritative tool/host result was persisted before being returned to the model. Pi `pi.compaction` entries and generated prose remain continuation aids and are not required to conform to `MainContinuationSummary`.

Natural Main handoff points are after routing a substantial planning request, after a plan review/start notice, and after a reviewed terminal outcome. Planning may compact during a plan effort and reset/handoff between plan efforts using the same durable-reference rules. These are optional optimizations, never lifecycle requirements.

### 7.3 Transcript pagination and retrieval

- `conversation.watch()` is a bounded live window, not a complete transcript. UI and diagnostic services merge every value into `ConversationTranscript` and use `loadEarlier()`/`fillGap()` with explicit cursors.
- Reconnect uses `conversation.watch(ctx, transcript.resume)` and fills gaps. No code treats the newest 50/100 entries as all history.
- Model-facing transcript reads require an owned/authorized `conversationId`, an optional cursor/range, and a page limit of at most 50 entries/64 KiB. Larger tool output is truncated with a safe artifact/reference where available.
- Main can page its own transcript and read Planning request/result records; it does not automatically absorb Planning's full transcript. Planning can page its own and owned specialist transcripts. Stage/worker parents can page only owned child transcripts for diagnostics. Full human Planning/job-conversation inspection belongs to sessions 10–11 and uses the same pagination contract.
- Parent prompts receive `ChildResult` by default, never a full transcript. Reset/compaction does not delete old entries.

### 7.4 Authoritative Main reconstruction order

On open, reset, compaction uncertainty, or stale notice:

1. Read project control and the optional active job pointer; validate metadata/root/application links as in Plan 02.
2. Read the exact active plan/config/decision references and current application `snapshotRevision/domainState`; compose runtime health separately from Pi task state.
3. Page durable planning requests and plan revisions; resolve Planning conversation IDs, each exact `PlanLifecycleDoc`, preparation record, and referenced decision when needed. A missing lifecycle means draft, not approved.
4. Resolve pending RED/promotion/recovery subjects from current application/decision/proof records, not continuation attention labels.
5. Read planning child results/artifacts by digest only when relevant.
6. Supply a bounded reference snapshot to Main. Do not persist this composed view as a Main status document.

## 8. Measured context and compaction policy

### 8.1 Configuration contract

```ts
interface CompactionCandidate {
  enabled: true;
  reserveTokens: number;
  keepRecentTokens: number;
  backgroundTokens: number;
}

interface CompactionMeasurementRecord {
  schemaVersion: 1;
  model: { provider: string; modelId: string; contextWindowTokens: number };
  corpusDigest: Sha256;
  tokenizerOrProviderAccounting: string;
  candidate: CompactionCandidate;
  observed: {
    runs: number;
    maxSingleTurnGrowthTokens: number;
    p95SingleTurnGrowthTokens: number;
    maxPostCompactionTokens: number;
    automaticCompactions: number;
    overflowRetries: number;
    compactionFailures: number;
    summarizationInputTokens: number;
    summarizationOutputTokens: number;
  };
  accepted: boolean;
  measuredAt: IsoDateTime;
  digest: Sha256;
}
```

The exact registry key is `provider/modelId`. Conversation-level settings can disable automatic compaction only for a focused short-lived test, not to bypass a missing production measurement. Main and task conversations select the measured exact-model override; changing provider/model requires a new record.

Candidate values must satisfy, for measured context window `W` and measured safety headroom `H`:

```text
0 < reserveTokens < backgroundTokens < W
keepRecentTokens < W - backgroundTokens
keepRecentTokens + reserveTokens + H <= W
H >= ceil(maxSingleTurnGrowthTokens * 1.25)
```

`backgroundTokens` is the distance below the blocking threshold at which Pi starts early compaction, so it must exceed `reserveTokens` to run earlier. `H` covers observed tool/output growth and provider/tokenizer mismatch. These relationships are validated, but measurements—not fixed ratios or Pi's 16,384/20,000/32,768 examples—decide the numbers.

### 8.2 Representative corpus

Store sanitized, versioned fixtures with expected durable references and deterministic fake-tool outputs:

1. **Direct Main:** clarification/Q&A with no delegation and moderate file reads.
2. **Main routing + Planning delegation:** Main routes without absorbing research; Planning uses two Scouts plus Researcher, large code/documentation results, two plan revisions, one rejection, exact approval, and separate start.
3. **Long Main lifetime:** repeated planning, compacted context, reset/handoff, stale notices, and job-history reconstruction.
4. **Stage/worker:** human/RED planning, Scout exploration, one RED worker spec draft, GREEN briefs with two worker results, artifact-heavy output, and one malformed/oversize result.
5. **Adversarial context:** very large tool results, transcript gaps/reconnects, repeated compaction near threshold, summarization failure, and provider overflow retry.
6. **Model extremes:** each selected small-context model and large-context model using the same semantic corpus and exact production role profiles.

No credentials or protected fixture content is included in research/Main/Planning-visible corpora. Fixtures contain canary strings to test that disallowed inherited context/artifacts are absent.

### 8.3 Measurement procedure and acceptance

For every exact model and candidate profile:

1. Verify context-window metadata and token accounting against a small known corpus; record tokenizer/provider limitations rather than assuming exact equality.
2. Replay the corpus with deterministic fake tools and controlled model output for threshold logic, then run representative selected-model evaluations for real token usage and summarization behavior.
3. Record per-turn growth, post-compaction size, automatic/background timing, overflow retries, failures, latency, and all summarization spend from `pi.usage`.
4. Assert references needed after compaction/reset still resolve and produce the same plan/decision/start/job facts as an uncompacted control run.
5. Adjust and rerun until no avoidable overflow occurs, recent context remains useful, and background compaction precedes blocking with measured headroom. If no safe/useful candidate exists, reject that model for the role rather than silently widening limits.

A profile is accepted only with zero unresolved durable-reference mismatches, zero authority differences from the control, no unhandled context overflow in the accepted corpus, and bounded summarization spend. Provider/model, corpus, Pi, or prompt/profile changes invalidate the relevant measurement and require rerunning affected cases.

## 9. Event-driven Main notifications

### 9.1 Reference-only notice and bounded outbox

```ts
interface MainNotice {
  schemaVersion: 1;
  noticeId: Sha256;           // Deterministic digest of kind + exact subject/reference.
  kind: "plan_ready" | "plan_decision" | "job_started" | "red_review" | "needs_human" |
        "proved" | "job_terminal" | "runtime_unhealthy";
  projectId: ProjectId;
  plan?: PlanRevisionRef;
  planningRequest?: PlanningRequestRef;
  decisionId?: DecisionId;
  operationId?: OperationId;
  jobId?: FeatureJobId;
  rootTaskId?: TaskId;
  snapshotRevision?: number;
  occurredAt: IsoDateTime;
}

interface MainNoticeOutbox {
  schemaVersion: 1;
  conversationId: ConversationId;
  revision: number;
  pending: MainNotice[];      // Delivery aid only; never current status authority.
  rebuildRequired: boolean;   // Overflow hint; reconstruction uses authoritative records.
  lastSubmissionRequestId?: string;
}
```

The conversation-scoped outbox holds at most 16 distinct subjects. Duplicate notices coalesce by `noticeId`; repeated revisions for the same job/attention kind coalesce to the newest exact reference. Overflow drops superseded delivery hints and sets a bounded `rebuildRequired` delivery marker, causing the next Main run to reconstruct all current attention from durable records. It never drops the underlying decision/job record.

Submission uses `requestId = espec:main-notice:<conversationId>:<outboxRevision>`. A crash before/after submission is reconciled by that stable request ID and durable outbox revision. Main may be busy; one coalesced follow-up is submitted at the next idle boundary rather than spawning parallel Main runs. Notice submission is independent of root commits and cannot delay/start/cancel a job.

On wake, Main rereads current records. A stale notice receives no stale mutation and may simply yield “already resolved” with the current reference.

### 9.2 Wake versus dashboard-only policy

| Authoritative occurrence | Main model wake | Dashboard/subscription behavior |
|---|---|---|
| Human message/instruction | Yes | Show conversation activity |
| Planning saves a plan revision ready for human review | Yes, one `plan_ready` notice with Planning request/plan refs; no approval/start | Show ready-for-review plan |
| Exact plan approval/rejection | Yes, one coalesced notice with plan/decision ref; never auto-start | Update plan review/eligibility |
| Start completed | Yes, with start operation/job refs | Show active job |
| `red_approval_pending` for a new exact spec | Yes, with job/stage/spec reference read from current snapshot | Show approval required |
| `needs_human` | Yes once per current snapshot revision/reason | Show reason/failure/evidence |
| `proved` | Yes once per exact proof/current revision; promotion still manual | Show promotion available |
| `promoted`, `cancelled`, `failed` | Yes once per terminal snapshot revision | Show terminal outcome/history |
| Root `faulted`/`orphaned`, storage/registry health requiring intervention | Yes, coalesced runtime-health notice; domain state is reread, not inferred | Show health prominently |
| Ordinary RED/GREEN/integration/PROVE/promotion active transitions | No | Live update only |
| Stage attempt creation, worker/specialist progress/completion, claims, artifacts, usage | No | Live detail/history update only |
| Pause/resume acknowledgement, duplicate signal, pending-command rejection | No unless accompanied by `needs_human`/fault | Show operation result |
| Config snapshot saved without start, ordinary Planning exploration/progress before a reviewable revision | No additional wake | Update relevant view |

The host watcher derives notices from durable plan-save/audit/document/task changes and startup reconciliation. It does not ask Main to poll Planning or jobs, sleep-poll, or repeatedly read `scanTasks` with model turns. `planning_read`/`job_read` are for a human question or actual notice interpretation, not monitoring loops. Planning likewise receives no periodic job-status submissions.

## 10. Security, provenance, and recovery analysis

### 10.1 Authority and provenance

| Output/action | Authority required | Agent/Main limitation |
|---|---|---|
| FeaturePlan revision | Immutable planning host record + preparation + save operation | Main routes; Planning may request save; neither can mutate old bytes/lifecycle |
| Plan approval/rejection | Authenticated actor, exact subject, immutable decision/receipt/lifecycle | Model-authored approval is untrusted text; no agent tool reaches decision service |
| FeatureJob start | Separate authenticated operation, exact approval/config/baseline, atomic jobs commit | Main cannot create a root or convert notice into admission |
| Domain state/project slot | Root workflow/accepted recovery only | No Main/Planning/agent document draft or status writer |
| Child report | Exact brief/scope/request + strict validated result | Evidence only; cannot self-issue approval/proof |
| Worker claim | Host-written envelope + active GREEN fence + captured commit/evidence | Draft/report alone is not an accepted claim and never proof |
| Proof/promotion | Trusted host proof and exact candidate/proof operator flow | No role has proof/promotion capability |
| Context summary | Non-authoritative conversation document | Cannot supply missing approvals, identities, status, or evidence |

### 10.2 Configuration and data-boundary threats

- Fresh exact configuration defeats a task-owned conversation's inherited tools/extensions/cwd. Tests start with deliberately hostile parent configuration and require a resolved exact allowlist.
- No agent receives raw host transactions, harness signal/abort functions, unrestricted nested tool execution, code mode, dynamic tool loading, or secret/sandbox/Git control.
- Brief/input validation is role- and scope-specific. Artifact references are capabilities checked on every read; a digest or store key does not grant unrelated access.
- Read-only Scout/Main/Planning views are not treated as confidentiality boundaries for content they are explicitly allowed to read. Protected material is excluded from unauthorized bindings/briefs by physical sessions 04–05, not by instructions.
- Researcher has no project environment and no inherited transcript. RED cannot delegate protected content to it. Network policy remains stage-specific and fail-closed.
- RED orchestrator execution is read-only outside scratch; only the RED worker receives the brief-assigned `/spec` write scope. Human/orchestrator chat cannot widen that scope or authorize implementation/proof-policy edits.
- Diagnostics use accepted redacted `Failure` data and bounded artifact references. Raw provider errors, request headers, resolved secrets, host environment, and protected gate internals are excluded.

### 10.3 Replay, late output, and cancellation

- Stable brief/result/request/operation digests make retries idempotent. Identical replays return existing records; conflicting reuse fails closed.
- Exact `(jobId, stageId, attemptId, attemptNumber, taskId)` plus worker/owner task, conversation, request, and sequence binds every job brief/result. A late result cannot publish into a fresh attempt.
- A worker claim additionally binds `workerId`, `workerTaskId`, result/brief digests, and host-captured commit. Changing any of them requires separate host validation; none produces proof.
- Main abort/reset affects only Main's current ordinary run; independent ownerless Planning conversations continue. Planning abort/reset can drain only its ordinary specialist exploration. Neither can cross the jobs conversation's background boundary. Job cancellation remains an authenticated root command with accepted bottom-up drainage.
- Host restart reinstalls exact registry/profile definitions before resuming. Stable submission IDs recover parked model work; the outbox and authoritative records reconstruct notifications without treating summaries as history.
- Notification loss affects only delivery convenience. Startup rescans current authoritative attention subjects; duplicate notices do not duplicate decisions/jobs/effects.

### 10.4 Required adversarial tests

1. Main emits “approved and started” prose without any operator operation: no decision, lifecycle, metadata, or root changes.
2. A malicious brief requests parent tools, host cwd, proof access, a larger budget, or another attempt's identity: factory/admission rejects before model submission.
3. A fake child returns valid JSON for the wrong attempt/task/conversation, then valid JSON for the current one: only the exact current result can be accepted.
4. A worker emits a self-issued `proof` field or guessed `capturedCommit`: strict parsing/host capture rejects it; no `proved` transition is possible.
5. Plan approval followed by rejection, stale digest approval, duplicate operation with changed content, and busy start all preserve exact authority rules.
6. Main/Planning reset or compaction immediately before/after decision/start loses no authoritative fact and creates no duplicate Planning conversation, plan, or job.
7. Main abort during Planning leaves the independent Planning submission and any already started fake background root alive; Planning abort does not cancel that root.
8. Human/RED chat agrees to a specification but no authenticated decision exists: GREEN cannot start. The RED worker can write only `/spec`, and a new RED attempt receives a fresh worker task.
9. Dashboard-only event storms create zero Main submissions; duplicate attention events coalesce and replay without LLM status polling.

## 11. Implementation phases

### Phase 03.1 — Agent registry, exact capability profiles, and budget policy

**Objective:** Implement the version 1 role catalog, exact tool/environment/model profiles, delegation matrix, and finite budgets without invoking real providers or sandboxes.

**Dependencies:** Accepted Plans 01–03; Phase 01.1 contract tooling and Plan 02 registry/fake harness.

**Modules/files:**

- `packages/agents/src/{roles,registry,profiles,tools,execution-binding,budgets}.ts`.
- `packages/agents/src/extensions/` narrow fake tool extensions and role instructions.
- `packages/agents/test/{registry,capabilities,inheritance,budgets}.test.ts` and profile fixtures.

**Ordered steps:**

1. Implement role/profile schemas, model resolution, execution bindings, tool/extension allowlists, and role-profile digests.
2. Implement delegation depth/role/input policy and the initial budget table, including one RED worker per attempt and GREEN worker caps from exact plan/config snapshots.
3. Add the Pi adapter that resolves `agent.tools`, `agent.callable`, model, cwd, max turns, and compaction and compares them with exact policy.
4. Implement reserved Librarian/General rejection and no-KB/no-code-mode/no-dynamic-tool defaults.
5. Document host-only capabilities and the session 04/05 physical binding requirements.

**Tests and acceptance:**

- Every matrix row has an executable profile test; no role has approval/start/domain/proof/promotion/raw-host tools.
- Hostile inherited agent configuration is completely replaced; an extra callable tool or missing extension fails `CONVERSATION_CONFIG_MISMATCH` before submission.
- Main routes substantial work without direct specialists; Planning is independently durable; specialist depth, RED/GREEN worker fan-out, total/active children, turn/submission/time/token cutoffs, and role/input visibility are deterministic and bounded.
- Scout can only attenuate caller scope; Researcher has no project environment; RED orchestrator is read-only outside scratch and RED worker can write only assigned spec paths; Librarian returns `ROLE_UNAVAILABLE`.
- Missing/fake execution binding fails closed and never constructs a host environment.

**Fixtures/docs:** Role matrix fixture, hostile parent profile, budget-edge fixtures, operator/developer capability documentation.

**Explicit non-goals:** Real tools, providers, SBX/mounts, MCP, knowledge base, physical secret/network enforcement.

**Handoff:** Digested exact role profiles and delegation admission functions for the conversation factory.

### Phase 03.2 — Brief/result/claim envelopes and bounded conversation factory

**Objective:** Implement strict versioned envelopes, exact conversation creation, durable request parking, structured output validation, and bounded fake delegation.

**Dependencies:** Phase 03.1 and Plan 02 `SubmissionSettled` runner/task definitions.

**Modules/files:**

- `packages/agents/src/{brief,result,claim-envelope,result-store}.ts` and versioned schemas/examples.
- `packages/agents/src/{conversation-factory,request-ids,structured-output,delegation}.ts`.
- `packages/agents/test/{contracts,factory,parking,late-output,delegation}.test.ts`.
- Controllable fake Scout/Researcher/worker models and artifact store.

**Ordered steps:**

1. Implement canonical schemas/digests/size limits for `AgentBrief`, `ChildResult`, `WorkerClaimEnvelope`, scopes, references, and operation indexes.
2. Implement exact in-commit conversation creation/configuration and stable planning/job request/submission keys.
3. Implement submit/sleep/settle/replay, output parsing, artifact grants, fence checks, and immutable result persistence.
4. Implement durable ownerless Planning creation/request replay, Planning-tool-owned specialist delegation, and accepted stage/worker joins with budget ledgers and deadlines.
5. Implement accepted A03-1 RED worker input/result, one-worker fan-out, `spec_change_draft` validation, and fake host spec capture.
6. Implement trusted GREEN claim-envelope construction using fake host-captured commits, leaving evidence internals as a referenced placeholder contract.

**Tests and acceptance:**

- Valid examples round-trip; unknown fields, bad digests/roles/scopes, oversize content, forbidden specs/artifacts, and privilege-widening briefs fail with stable codes.
- Duplicate submissions create one conversation/result; conflicting request IDs fail; submit/sleep and result/response crash windows replay safely.
- At most one fake RED worker writes the assigned fake `/spec` scope; its result alone cannot create a `SpecRevisionRef`/approval. Fake GREEN workers run concurrently within configured bounds; no nested delegation exceeds depth or budget.
- Late, malformed, unanswered, oversize, or wrong-attempt output cannot settle a retry or create a current spec result/claim.
- A model claim draft cannot choose `claimId`/captured commit/proof; only fake trusted finalization creates a `ClaimRef`.
- Parents receive bounded results, never automatic full transcripts.

**Fixtures/docs:** Brief/result/spec-draft/claim-envelope JSON examples, malformed/late fixtures, fake transcripts/artifacts, schema versioning and diagnostic-redaction documentation.

**Explicit non-goals:** Actual RED/GREEN assignment semantics, real check evidence, Git capture, provider calls, physical artifact transport.

**Handoff:** Validated Planning reports, RED worker result boundary, and conversation runner for later stage workflows.

### Phase 03.3 — Main routing, background Planning, authenticated decision, and separate serial start

**Objective:** Implement Main response/routing → independent Planning exploration → immutable plan/preparation → authenticated exact decision → separate prepare/start using fake specialists and a trusted approval/start stub.

**Dependencies:** Phase 03.2 and accepted Plan 02 plan/decision/start helpers with fake root.

**Modules/files:**

- `packages/planning/src/{documents,operations,save-plan,baseline,decisions,prepare-start}.ts`.
- `packages/planning/src/{main-tools,main-service,planning-service,reconstruct}.ts`.
- `packages/planning/test/{happy-path,rejection,stale,duplicates,busy,reset}.test.ts`.
- Trusted local-operator approval stub and controllable fake target/config ports.

**Ordered steps:**

1. Implement durable Planning request/conversation creation, the create/record-then-submit crash window, stable request replay, bounded Main routing, and independent Planning submissions without an application workflow root.
2. Implement plan/preparation/save records, request fingerprints, expected-base revision checks, exploration result binding, and immutable storage.
3. Implement Planning-only `plan_save`, Main/Planning `plan_read`/review presentation, and exact authenticated decision behavior without exposing decision functions as model tools.
4. Implement prepare-start config/target review, preparation-baseline validation, worker-count compatibility, and the accepted atomic jobs-conversation start call.
5. Implement all duplicate/conflict/busy/rejection/revision cases and post-start receipt/view reconstruction.
6. Test Main/Planning abort/reset/reopen at every §6.6 boundary and against the ownerless fake background root.

**Tests and acceptance:**

- No FeatureJob exists before exact authenticated approval and a separate confirmed start; plan notification alone never starts one.
- Rejection requires a new revision for rework; a superseding rejection invalidates older approval; wrong digest/baseline cannot be rebound.
- Same Planning request/operation replays one conversation/receipt/job; changed fingerprint conflicts; concurrent Planning requests, plan saves, and starts cannot duplicate/overwrite/admit twice.
- Main abort/reset does not cancel Planning; Planning abort/reset does not cancel the fake root or erase saved plans/results.
- Busy start returns durable `PROJECT_BUSY`, leaves the plan approved, creates no queue/root, and same-operation replay remains busy.
- Main/Planning reset/compaction at every step reconstructs from records and cannot cancel/replace the fake root.
- Main has no direct specialist or `plan_save` path; neither Main nor Planning has root creation, domain writes, decision/proof records, or job commands.

**Fixtures/docs:** Two plan revisions, stale target/digest fixtures, authenticated actor stub, duplicate operation fixtures, operator sequence documentation.

**Explicit non-goals:** Real socket authentication/UI, Git candidate construction, concurrent jobs/admission, automatic start/rework/promotion.

**Handoff:** Tested lean-Main/durable-Planning/start service boundary and reconstruction inputs for context/notification phases.

### Phase 03.4 — Continuation, transcript pagination, compaction/reset, and model-budget measurement

**Objective:** Implement non-authoritative continuation summaries, persistence-before-reset, complete paged retrieval, and the exact-model measurement gate.

**Dependencies:** Phase 03.3; installed Pi 1.7.0 transcript/compaction APIs.

**Modules/files:**

- `packages/context/src/{continuation-summary,handoff,reconstruct,transcript-pages}.ts`.
- `packages/context/src/{compaction-policy,measure-models,measurement-record}.ts`.
- `packages/context/test/{compaction,reset,handoff,pagination,reconstruction}.test.ts`.
- `fixtures/context/` representative sanitized corpora and measurement reports.

**Ordered steps:**

1. Implement summary validation/storage/rendering and idle/mid-run persistence-before-reset protocols.
2. Implement `ConversationTranscript` watch merging, earlier/gap loading, reconnect resume, and authorized bounded model-facing pages.
3. Implement authoritative reconstruction and equivalence checks against an uncompacted control after automatic/manual compaction and reset.
4. Build the measurement harness/corpus, candidate validation formulas, exact-model override generation, usage/overflow/failure reporting, and unmeasured-model rejection.
5. Run fake deterministic threshold/failure tests; record real selected-model measurements before enabling each production profile.

**Tests and acceptance:**

- Reset occurs only after required records/summary are durable; old pages remain retrievable and gaps/reconnects are filled.
- Continuation text cannot supply an approval, active job, attempt, claim, or proof absent from authoritative records.
- Compacted/reset and control runs produce byte-equivalent Planning-request/plan/decision/start reconstruction and no duplicate conversations or operations.
- Every enabled exact model has an accepted measurement record satisfying §8; Pi example defaults are not treated as measurements.
- Threshold, overflow-once-retry, compaction failure, and summarization usage cases are observable; summarization spend is included in budget reports.

**Fixtures/docs:** §8 corpus, measured profile records, compaction runbook, summary/handoff examples, model-change re-measurement policy.

**Explicit non-goals:** Treating summaries as application memory, deleting transcript history, universal token thresholds, unmeasured production model support.

**Handoff:** Measured Main/Planning/task conversation configuration and durable-reference handoff for event-driven operation.

### Phase 03.5 — Reference-only Main notification policy

**Objective:** Implement event-to-Main attention delivery with bounded coalescing, replay-safe submissions, and zero LLM status polling.

**Dependencies:** Phases 03.3–03.4 and Plan 02 live/document/history watchers.

**Modules/files:**

- `packages/notifications/src/{notice,outbox,policy,dispatcher,reconcile}.ts`.
- `packages/notifications/test/{routing,coalescing,replay,restart,no-polling}.test.ts`.
- Fake task/document watchers and Main submission spy.

**Ordered steps:**

1. Implement notice derivation/deduplication for exact plan/job/snapshot/health subjects and the dashboard-only event filter.
2. Implement the bounded conversation outbox, coalescing/overflow reconstruction marker, stable request IDs, and idle follow-up submission.
3. Implement startup reconciliation from current durable attention records and stale-notice reread behavior.
4. Keep notification delivery outside root/domain commits and verify Main/Planning/root lifecycle isolation.
5. Add operator/developer documentation distinguishing delivery aids from current authority.

**Tests and acceptance:**

- Every §9.2 row has a routing test; ordinary transition/worker/artifact/usage event storms cause zero Main submissions.
- Each required attention event produces at most one coalesced current Main wake per subject/revision, including restart/replay.
- Outbox overflow never loses authoritative records; Main reconstructs all current attention.
- Stale notices perform no mutation; duplicate submissions do not duplicate notices/jobs/decisions.
- Main abort/reset and TUI disconnect affect neither Planning nor the fake background root; no timer invokes an LLM for Planning/job status polling.

**Fixtures/docs:** Event-routing matrix fixtures, duplicate/out-of-order event streams, notification recovery and operator-attention documentation.

**Explicit non-goals:** TUI rendering, transport push protocol, a persistent job-status catalog, automatic operator decisions, post-MVP admission events.

**Handoff:** Complete fake-tested Main/agent/context layer for sessions 04–07 and service/UI integration in sessions 10–11.

## 12. Traceability and completion boundary

### 12.1 Planning invariants

| Invariant | Session 03 enforcement/handoff |
|---|---|
| Pi owns workflow; no second scheduler | Main/Planning conversations have no queue/admission path; accepted root/tasks remain workflow authority |
| Serial MVP | Many plans, one atomic active-slot start; busy never queues; no parallel-job notice/admission design |
| Ownerless jobs/background root | Main only presents authenticated start; independent ownerless Planning has no job root; reset/abort tests use the separate jobs conversation |
| Root-owned domain state | Main/Planning/agents receive composed reads only; no status writer/synchronizer |
| Fresh attempt/task fencing | Full `StageAttemptRef` plus owner/worker/conversation/request identities in every job brief/result/claim; RED retry creates a fresh worker task |
| Least privilege/no host fallback | Exact profiles, no inherited tools, no raw host ports, explicit `ExecutionBinding`; physical proof assigned to sessions 04–05 |
| Human authority | Exact authenticated decisions/start are trusted host operations; `operator_present` and prose have no authority |
| Claims are not proof | Worker draft → host claim envelope only; no proof field/transition |
| Replay-safe work | Operation IDs, request IDs, immutable digests, settlement parking, active-fence checks |
| Context is not authority | Reference-only summaries/notices, paged transcripts, durable reconstruction and control-equivalence tests |

### 12.2 Sketch acceptance criteria

| Criteria | Session 03 disposition |
|---|---|
| 1–2 | Exact Main routing, durable Planning, approval/start, and root linkage contracts with fake tests; real workflow proof remains later sessions |
| 3–8 | Human/RED collaboration, one fenced RED worker, role briefs/results/claim envelope; executable spec capture/hooks and RED/GREEN policy remain sessions 06–07 |
| 9–10, 26 | No proof semantics added or weakened; exact candidate/proof authority remains accepted |
| 11 | Stable request/operation IDs and parking/replay tests; real sandbox/hook reconciliation remains later |
| 12 | Representative per-model compaction measurement and uncompacted-control equivalence |
| 13 | Versioned reference summary, persistence-before-reset, and retrievable transcript pages |
| 14 | Bounded `ChildResult` and artifact refs; no full child transcript injection |
| 15–17 | Main/Planning/role `ExecutionBinding` and sanitized capability requirements; real SBX/mount/reattachment proof remains sessions 04–05 |
| 18 | Reference-only event routing, bounded coalescing, and zero LLM polling tests |
| 19, 21–23 | **Remain post-MVP** with concurrent FeatureJobs/admission; no criteria moved into MVP |
| 20 | Planning/Scout exploration feeds existing informational `FeaturePlan.impact`; Main stays lean; enforceable cross-job claims remain deferred |
| 24 | Serial jobs continue to make cross-job mutable-checkout sharing impossible |
| 25 | Bounded concurrent GREEN workers remain inside one FeatureJob; fixture still requires at least two |
| 27–30 | UI-independent references/events/operator boundaries; transport and TUI remain sessions 10–11 |
| 31 | No host fallback is permitted by profiles/factory; physical SBX failure tests remain session 04 |
| 32 | No cleanup behavior changed; retention remains accepted |

### 12.3 Deferred implementation owners

| Question | Owner |
|---|---|
| Real `ExecutionEnv`, network, credentials, no-host-fallback enforcement | Session 04 |
| Sanitized Main/Planning filesystem views, RED worker `/spec` write boundary, protected paths, physical workspaces/capture | Session 05 |
| Claim evidence/check/artifact internals | Sessions 06–07 |
| Actual RED/GREEN orchestration and worker assignment/rework | Session 07 |
| Concurrent FeatureJobs, reservations, admission | Session 08, post-MVP |
| Real candidate/proof/promotion | Session 09 |
| Authenticated transport and operator service integration | Session 10 |
| TUI rendering, transcript inspector, operator presentation | Session 11 |
| Final real-model/real-fixture evidence and delivery schedule | Session 12; Phase 03.4 supplies the measurement gate |

### 12.4 Session 03 completion check

This accepted plan provides:

- An always-available lean Main and independent durable Planning conversation, with exact routing/exploration/plan/decision/prepare/start behavior for rejection, stale revision/digest/baseline, duplicates, busy, crash, and reset.
- A human/RED-orchestrator collaboration flow, bounded Scout exploration, and accepted A03-1 one-worker RED task with `/spec`-only write authority and fresh retry fencing.
- A least-privilege role/tool/environment matrix, explicit MVP role deferrals, exact configuration replacement, bounded delegation depth/fan-out/turn/spend/time limits, and cancellation rules.
- Strict versioned `AgentBrief`, `ChildResult`, worker-claim-envelope, resolved-conversation, and `MainContinuationSummary` contracts compatible with accepted task/result identities.
- Host-only approval/proof/domain authority and structured evidence boundaries that reject late, malformed, or self-authorized output.
- Paged transcript recovery, persistence-before-reset/handoff, measured exact-model compaction overrides, and authoritative reconstruction.
- Event-driven reference-only Main notices with dashboard-only filtering and no LLM polling.
- Five independently testable fake-based phases and updated traceability without introducing concurrent-job/admission scope.

This plan approves conversational and host-boundary design plus A03-1's bounded RED worker addition. It does not approve physical sandbox/mount behavior, executable claim/check semantics, real RED/GREEN workflows, transport/TUI behavior, or any change to the serial MVP, root-owned domain state, and human-controlled lifecycle.
