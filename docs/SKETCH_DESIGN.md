# Executable Specification — Local Agent Harness

> **Status:** Draft for an architecture/planning session  
> **Purpose:** Establish the product intent, architectural direction, invariants, and open decisions. This is a starting point for planning, not a complete implementation specification.  
> **Last reviewed:** 2026-12-01
> **Revision:** Expanded to include context management, Main sandbox, parallel FeatureJob admission/integration, and dashboard-first TUI direction

## 1. Overview

Build a local-first, reusable agentic workflow harness that helps coding agents produce changes whose results can be mechanically verified against requirements.

The central idea is to move important correctness constraints **outside the implementer agent loop**. Agents can help author requirements, explore a codebase, implement changes, and run fast feedback checks. However, the implementation agent must not be the authority that decides whether its own work is correct. A separate verification gate runs the project's executable specifications and produces the only authoritative proof.

The harness is intended to work with different repositories and technology stacks (for example, TypeScript/Next.js, React Native, Go, and other projects). It provides orchestration, agent roles, workspace isolation, lifecycle management, and hook integration. Each project supplies its own executable specifications and verification commands.

The system has two main parts:

1. **Workflow harness** — Pi Durable, a dashboard-first Pi TUI, project-level admission control, Docker Sandboxes (`sbx`), Git workspaces, agent roles, context management, and project hook integration.
2. **Executable specifications** — project-owned rules and checks implemented as code: BDD scenarios, unit/integration/E2E tests, architecture tests, fitness functions, mutation/sabotage checks, static analysis, linters, and other mechanical checks.

This design focuses on the workflow harness. It does not prescribe how an individual project must implement its specifications.

## 2. Design principles

1. **Pi Durable is the orchestration and durable-state backbone.** Do not build a second job queue or workflow engine alongside it.
2. **A feature job is a durable workflow, not a queue record.** Its lifecycle is represented by Pi Durable tasks, ownership, checkpoints, waits, and outcomes.
3. **Conversations reason; tasks coordinate.** Agent conversations do the LLM work. Durable tasks own lifecycle, dependencies, retries, and stage transitions.
4. **The Main conversation is long-lived but lightweight.** It delegates substantial work, relies on durable state for memory, and does not continuously poll jobs with LLM calls.
5. **Context is not the source of truth.** Compaction summaries help an agent continue; typed durable documents, Git revisions, and verification artifacts hold authoritative state.
6. **Parallel FeatureJobs require project-level admission control.** Main can reason about semantic conflicts, but deterministic code must enforce resource reservations and concurrency limits.
7. **Verification is outside the implementer agent's authority.** Workers can report claims; only the PROVE gate can produce a proof.
8. **Isolation is mechanical.** Do not rely on system prompts or instructions to hide specifications, secrets, or host resources.
9. **Sandbox boundaries follow writable workspace and trust boundaries, not agent names.** Do not create one sandbox per role by default.
10. **Fail closed.** If the required sandbox or isolation boundary is unavailable, do not fall back to host execution or silently weaken access controls.
11. **Keep the harness project-agnostic.** Project-specific verification is exposed through a small, versioned hook contract.
12. **Make external side effects replay-safe.** Durable task retries must not accidentally create duplicate sandboxes, commits, hook runs, reservations, or reports.
13. **Keep human approval explicit.** RED approval and any exceptional scheduling approval are deliberate authenticated workflow events.
14. **Separate workflow from presentation.** The TUI is an interface to the harness, not the owner of jobs, task state, or scheduling decisions.

## 3. Terminology and core concepts

| Concept | Meaning in this design |
|---|---|
| **Harness** | The local application/runtime built around Pi Durable. |
| **Main conversation** | The human-facing conversation used for simple questions, planning, and creating approved feature jobs. |
| **Feature job** | One end-to-end feature/change request, represented by a durable Pi Durable workflow. |
| **Task** | A durable unit of orchestration or execution with a lifecycle and checkpoint. |
| **Conversation** | An agent's ongoing context, instructions, model configuration, and transcript. |
| **Stage** | One part of the RED → GREEN → PROVE lifecycle. |
| **Workspace** | A Git checkout/worktree/clone associated with a job or worker's writable scope. |
| **Sandbox** | A Docker SBX microVM that provides the execution and filesystem boundary for a workspace. |
| **Claim** | A worker's report of checks it ran and passed. A claim is evidence of progress, not proof. |
| **Proof** | The authoritative result emitted by the independent PROVE gate. |
| **Project hook** | A project-provided command or adapter invoked at a defined workflow boundary. |
| **Job catalog** | Optional query/history index for jobs. It is not a scheduler or source of live execution state. |
| **FeaturePlan** | A structured, reviewable proposal describing a feature's goal, constraints, dependencies, expected impact, and proposed resource claims. |
| **Project coordinator / Admission Controller** | Deterministic project-level service that admits stage work, checks declared resource conflicts, and manages reservations. It is not a second job queue. |
| **Resource claim** | A declaration that a stage needs read, write, or exclusive access to a logical project resource or path. |
| **Reservation** | A time-bounded or task-owned grant of access to a resource, recorded with an owner and recovery metadata. |
| **Integration candidate** | An immutable Git revision produced by combining one or more GREEN results for integration and final proof. |
| **Main sandbox** | A persistent project-scoped sandbox used by Main for read-only project inspection and private scratch work. |
| **Context handoff** | A deliberate transition that stores relevant state in durable documents and starts a fresh or compacted conversational context. |

## 4. High-level architecture

### 4.1 Control plane and execution plane

Run one Pi Durable harness on the host. Run Main's project inspection tools and all agent shell/filesystem operations inside Docker Sandboxes. Main has a dedicated, persistent project sandbox; each FeatureJob has separate stage workspaces/sandboxes according to its trust and write boundaries.

```mermaid
flowchart TB
    Human[Human] <--> Main[Main conversation]

    subgraph Host[Trusted control plane]
        Durable[One Pi Durable Harness]
        MainState[(Durable documents and transcripts)]
        Jobs[FeatureJob tasks]
        Coordinator[Project Coordinator / Admission Controller]
        Catalog[(Optional job history index)]
        Registry[Agent and tool registry]
        SandboxManager[Workspace and Sandbox Manager]
        TaskGraph[TaskGraph / TUI services]
        Durable --> Jobs
        Durable --> MainState
        Jobs <--> Coordinator
        Jobs <--> Catalog
        Durable --> Registry
        Coordinator --> SandboxManager
        Durable --> TaskGraph
    end

    subgraph MainSBX[Persistent Main sandbox]
        MainTools[Read-only project mount + writable scratch]
    end

    subgraph JobSBX[FeatureJob execution sandboxes]
        Red[RED workspace / conversation]
        Green[GREEN orchestrator / workspace]
        Workers[Isolated worker workspaces as needed]
        Integration[Temporary integration workspace]
        Prove[PROVE gate workspace]
    end

    Main --> Durable
    Main --> MainTools
    SandboxManager --> MainSBX
    SandboxManager --> Red
    SandboxManager --> Green
    Green --> Workers
    SandboxManager --> Integration
    SandboxManager --> Prove
```

**Host responsibilities**

- Run the single Pi Durable harness and own its durable storage.
- Host Main's conversation, FeatureJob orchestration, project coordination, and trusted application services.
- Maintain durable references to project workspaces and sandboxes.
- Authenticate human actions before delivering approval or scheduling signals.
- Enforce resource reservations and concurrency policy deterministically.
- Render the dashboard and expose job/conversation operations through UI-independent application services.
- Avoid exposing unrestricted host shell or filesystem tools to agents.

**Main sandbox responsibilities**

- Provide Main with a persistent project-scoped environment for codebase inspection.
- Mount the selected project workspace read-only by default.
- Provide a separate writable scratch area for temporary notes or generated planning artifacts that are not authoritative project changes.
- Never mount the user's entire home directory or broad credential directories.
- Remain independent of individual FeatureJob lifecycles.

**FeatureJob sandbox responsibilities**

- Execute stage-specific shell and filesystem operations.
- Enforce RED/GREEN/PROVE separation and worker workspace isolation.
- Provide a temporary integration workspace for producing and validating an immutable integration candidate.
- Keep execution state separate from durable orchestration state.

The first implementation uses one host-side Pi Durable harness. Main and FeatureJobs are conversations/tasks managed by that harness; they are not separate Pi Durable server instances. A separate harness inside each sandbox is not part of the initial design.

### 4.2 Pi Durable is the workflow engine

The FeatureJob lifecycle should use Pi Durable's durable task model rather than a custom queue.

Use the current Pi Durable concepts where they fit:

- **Tasks and checkpoints** for durable orchestration and stage transitions.
- **Task ownership** for the job's child work and stage work.
- **Task-owned conversations** for stage orchestrators and subagents.
- **Waiting tasks** for joining worker tasks and other dependencies.
- **Signals and sleeping tasks** for human approval and other external events.
- **TaskGraph/watch APIs** for observing live work in the TUI.
- **Typed durable documents** for application-owned metadata or indexes where needed.
- **Replay policies/idempotency** for operations that cross the Pi Durable boundary, such as creating a sandbox or invoking a project hook.

The exact mapping of FeatureJob, stage tasks, and stage conversations must be validated against the pinned Pi Durable version during planning. Prefer native Pi Durable primitives over custom abstractions when possible.

### 4.3 No separate job queue

The previous design included a Job Queue connecting RED, GREEN, and PROVE. Replace it with Pi Durable task ownership and workflow state.

- Creating a feature job creates a durable FeatureJob task.
- The FeatureJob task starts and coordinates RED, GREEN, and PROVE.
- Child tasks represent stage work, worker work, and gate execution as appropriate.
- The live TaskGraph is the operational view of active work.
- If completed-job browsing or search is required, add a small typed job catalog/document. Do not use that catalog to schedule work or duplicate the live task state.

Important distinction: a TaskGraph is a view of **live** tasks. Completed tasks leave the live graph. A durable catalog may therefore be useful for historical listing, but Pi Durable task state remains authoritative for execution and task outcomes.

## 5. Main conversation, context management, and job creation

The human starts in the Main conversation. Main is a persistent project assistant and the primary planning interface, but it must remain a lightweight coordinator rather than becoming the execution context for every project activity.

### 5.1 Main responsibilities

- Answer straightforward questions directly.
- Help clarify feature requests and prepare structured FeaturePlans.
- Delegate substantial research, codebase exploration, and knowledge-base lookup to focused specialist conversations.
- Request impact analysis when a proposed FeatureJob may overlap with active work.
- Present a plan and obtain explicit human approval before creating a FeatureJob.
- Create a durable FeatureJob after approval and submit its initial stage/resource requirements to project admission control.
- Explain whether a job can start, is waiting for a dependency/resource, or requires a human decision.
- Provide links/IDs to active jobs and their stage conversations.
- Let the human inspect, pause, cancel, resume, or intervene through supported controls.

Main is not the implementation orchestrator. Most specialist agents should be spawned by the relevant background stage orchestrator, not directly by Main. Main may use specialists for planning or impact assessment, but it should receive focused structured reports rather than absorb entire child transcripts.

### 5.2 Main context-management policy

Main may be long-lived, but its conversational context must not be the application's memory store. Use four layers:

1. **Active conversation context** — recent messages and information needed for the current interaction.
2. **Compaction/handoff summary** — a concise continuation aid containing current goals, important decisions, constraints, pending questions, active job IDs, and next actions.
3. **Durable application documents** — structured project context, FeaturePlans, active-job references, decisions, and summaries/outcomes.
4. **External artifacts** — Git revisions, design documents, reports, specifications, logs, and proof artifacts, each with an explicit source of truth.

Use Pi Durable's supported background compaction as the normal context safety mechanism. Configure reserve/background thresholds per selected model after measuring real token budgets; do not hard-code example thresholds from documentation without testing. Compaction is a continuation aid, not a replacement for durable application state.

Use explicit context handoffs at natural boundaries, for example after a substantial planning session or after a FeatureJob is created. Before starting a fresh context, persist any decisions or state that must survive in typed durable documents or external artifacts. Retain old transcripts in durable history and retrieve them when needed rather than carrying them all in every prompt.

Main's compact continuation summary should normally include:

- Current project and user goal.
- Important approved decisions and constraints not already retrievable by reference.
- Active FeatureJob IDs and their concise statuses.
- Pending human decisions or approvals.
- Relevant FeaturePlan/document identifiers.
- The next useful action.

It should not include full worker transcripts, verbose test output, or implementation details that are available from a job report or artifact.

### 5.3 Delegation and context boundaries

- Create focused child conversations with a task brief, relevant project context, explicit questions, expected output schema, and references to source artifacts.
- Do not automatically fork all of Main's history into every specialist. Fork only when inherited context is materially useful and supported by the selected Pi Durable API.
- Workers receive only their assigned work, necessary code context, and workspace/tool permissions.
- Return structured reports, changed revision references, claims, and artifact links to the parent; do not inject the entire child transcript.
- Planning conversations may be separate from Main for substantial research or architecture work. Persist the approved result as a FeaturePlan document.

### 5.4 Event-driven monitoring

Main must not continuously poll FeatureJobs with LLM turns. Use Pi Durable task state/TaskGraph subscriptions and application events for operational monitoring. The dashboard can update directly from these events.

Wake or involve Main only when:

- The human asks a question or gives new instructions.
- A job requires a human decision or approval.
- A result needs interpretation or a project-level decision.
- A meaningful event warrants a concise notification or summary.

A normal stage transition or worker completion should not consume a Main conversation turn merely to update a status display.

### 5.5 FeaturePlan and job creation

A FeaturePlan is a structured proposal and the handoff boundary between planning and execution. At minimum it should capture:

- Feature goal and user-visible outcome.
- Requirements, constraints, and acceptance intent.
- Relevant project/repository identity and baseline revision.
- Known dependencies on other jobs or project work.
- Initial impact assessment and likely affected paths/logical resources.
- Proposed resource claims for RED/GREEN/integration stages.
- Open questions and risks.
- Human approval status and decision provenance.

After the human approves the plan, Main creates a FeatureJob durable task. The job may begin RED immediately or wait for admission/resource availability according to project policy. Main does not directly manage the subsequent stage lifecycle.

A FeatureJob must continue independently of Main's foreground interaction. The planning session must validate the exact Pi Durable ownership/background semantics used to achieve this without allowing a Main interrupt to unintentionally cancel an approved job.

## 6. FeatureJob lifecycle: RED → GREEN → PROVE

A feature job represents one end-to-end feature or change. Its core workflow is RED → GREEN → PROVE, with a serialized integration step between GREEN and PROVE when combining concurrent changes is required.

```mermaid
stateDiagram-v2
    [*] --> Created
    Created --> RedAuthoring
    RedAuthoring --> AwaitingRedApproval
    AwaitingRedApproval --> RedAuthoring: Changes requested
    AwaitingRedApproval --> RedApproved: Human approves
    RedApproved --> GreenImplementation
    GreenImplementation --> AwaitingGreenClaims
    AwaitingGreenClaims --> GreenImplementation: Work incomplete / claims rejected
    AwaitingGreenClaims --> GreenClaimed: claim_green accepted
    GreenClaimed --> AwaitingIntegration
    AwaitingIntegration --> Integrating: admission granted
    Integrating --> Proving: immutable candidate created
    Proving --> Proved: full_prove passed
    Proving --> ProofFailed: full_prove failed
    ProofFailed --> GreenImplementation: Rework policy allows retry
    ProofFailed --> NeedsHuman: Human decision required
    NeedsHuman --> GreenImplementation: Resume implementation
    NeedsHuman --> Integrating: Rebuild candidate after an approved fix
    Proved --> [*]
```

The diagram is a conceptual lifecycle. Exact status names, retry behavior, and whether a failed proof returns automatically to GREEN are planning decisions.

### 6.1 RED — author the executable specification

**Purpose:** Human and agent co-author the rules and scenarios that define the requested behavior before implementation begins.

Responsibilities:

- Explore the existing codebase and relevant project conventions.
- Draft or update executable rules and scenarios.
- Configure and wire specifications to the project code.
- Create sabotage/mutant steps and other negative checks that attempt to break the implementation.
- Add or update relevant fitness functions and static checks where in scope.
- Run the appropriate checks against the current implementation.
- Confirm that intended failing tests are red for the right reason, not because of broken setup or unrelated failures.
- Invoke the `author_red` project hook.
- Present the specification and its expected behavior to the human for review.

**Human approval is mandatory.** The FeatureJob must not proceed to GREEN until the human explicitly approves the RED result. Approval should be delivered as a typed Pi Durable signal or equivalent durable external event, after the UI authenticates the human.

After approval, the RED stage's outcome records that the specification is approved and ready for implementation.

RED has access to the source workspace and protected specification-authoring artifacts. RED must not be allowed to weaken the intended independence of PROVE; changes to verification policy or protected gate code may require an explicit separate approval policy.

### 6.2 GREEN — implement the approved behavior

**Purpose:** Implement the feature against the approved behavior, with fast feedback and parallelism where work can be safely separated.

Responsibilities:

- A GREEN orchestrator conversation decomposes the approved feature into bounded implementation tasks.
- It uses Scout to understand relevant code areas and dependencies.
- It delegates implementation to Worker conversations, and uses Researcher, Librarian, or General where appropriate.
- Workers make changes in their assigned workspace and run static checks and scoped tests for rapid feedback.
- Each worker reports a structured claim containing its task, changed files/commit, checks run, results, and known limitations.
- The GREEN orchestrator reviews worker results, ensures all required work is complete, and invokes `claim_green`.

**Claim is not proof.** A worker claim means only that the worker reports that its selected checks passed. The GREEN orchestrator cannot declare the feature proven.

`claim_green` validates the GREEN handoff and its required claims. If accepted, the stage outcome becomes GREEN-claimed and the FeatureJob requests admission to the integration lane. The integration lane combines the required GREEN revisions into an immutable candidate; PROVE then verifies that exact candidate. The exact validation rules for this hook are project-configurable.

GREEN must not have access to protected specification source, mutant definitions, or the independent proof harness. This must be enforced by workspace and mount design, not merely by agent instructions.

### 6.3 PROVE — independent verification gate

**Purpose:** Determine mechanically whether the candidate implementation satisfies the approved specification.

PROVE is a gate/task, not an interactive implementation session. It runs in a separate sandbox and does not need an LLM conversation for its initial implementation.

The gate receives:

- The immutable IntegrationCandidate revision (commit or equivalent immutable reference) produced by the integration lane.
- The exact approved specification revision and protected verification artifacts.
- The project's configured verification commands and environment setup.

It runs the project's full verification suite, which may include:

- Static analysis, linters, and formatting checks.
- Unit, integration, database, and E2E tests.
- BDD/specification proofs.
- Architecture tests and fitness functions.
- Mutation/sabotage checks.
- Any additional project-defined checks.

The gate invokes `full_prove` and records a structured result. Only this gate can create the authoritative `Proof` result and transition a job/candidate to `PROVED`. The system must promote the exact proved candidate; if promotion would change its revision, it must create and prove a new candidate.

A successful PROVE result must identify the exact candidate revision, specification revision, gate configuration/version, executed checks, and their results. A failed or incomplete gate must never be represented as `PROVED`.

The retry and rework policy after a failed proof must be explicit. The initial design should prefer returning to GREEN or asking for human intervention over silently changing the approved specification.

### 6.4 Parallel FeatureJobs and project-level coordination

Multiple FeatureJobs may exist and progress concurrently. Coordination between workers inside one GREEN stage is not sufficient: different FeatureJobs can affect shared files, schemas, APIs, configuration, or architectural decisions.

Introduce a small **Project Coordinator / Admission Controller** in the trusted host control plane. It is a deterministic policy service, not another job queue or workflow engine. Pi Durable FeatureJob tasks remain the source of truth for each job's lifecycle. Jobs that cannot yet begin a stage remain durable tasks in a waiting/sleeping state and are resumed by a durable event/signal when admission becomes possible.

Separate the responsibilities:

- **Main + Scout:** assess semantic overlap, discover affected areas, identify dependencies, and recommend which jobs can run together.
- **FeaturePlan:** declares dependencies and proposed resource claims.
- **Admission Controller:** validates claims against active reservations, project policy, and concurrency limits.
- **Reservation manager:** atomically grants/releases resource reservations and records owner/recovery metadata.
- **FeatureJob:** waits for admission, then executes the stage.
- **Human:** approves exceptions or scheduling policies that require judgment.

Main is an intelligent planning assistant, not the lock manager. The system must not rely on an LLM to prevent two jobs from acquiring conflicting resources.

#### Resource claims

Claims should cover both paths and logical project resources. An initial model may use `read`, `write`, and `exclusive` modes:

```typescript
interface ResourceClaim {
  resource: string; // e.g. "src/auth/**", "db/schema/users", "api/contracts"
  mode: "read" | "write" | "exclusive";
}

interface StageResourcePlan {
  stage: "red" | "green" | "integration" | "prove";
  claims: ResourceClaim[];
}
```

This is an illustrative application contract, not a Pi Durable API. Resource names and wildcard semantics must be defined and tested. Logical resources may include database schemas, public API contracts, shared configuration, generated code, deployment configuration, and protected verification artifacts.

A conservative initial conflict policy is:

| Existing claim | Requested claim | Default behavior |
|---|---|---|
| Read | Read | Compatible |
| Read | Write | Conflict |
| Write | Read | Conflict |
| Write | Write | Conflict |
| Exclusive | Any | Conflict |

This policy can later be refined for resources with safe merge/partition semantics. Unknown or undeclared overlap should be treated conservatively; Git workspace isolation prevents accidental file overwrites but does not prove semantic independence.

#### Stage-specific reservations

Do not reserve every resource for the entire FeatureJob lifetime. Acquire claims when a stage is admitted and release them only when the stage's outputs are safely frozen or the stage terminates.

- **RED:** reserve specification-authoring resources while they are being changed. Once approved, freeze/version the specification package and release write reservations.
- **GREEN:** reserve declared implementation resources for the stage, while giving concurrent workers isolated writable workspaces/branches. Claims coordinate project-level intent; Git isolation prevents shared-checkout corruption.
- **PROVE:** consume immutable candidate/specification revisions. Read-only verification can run concurrently when infrastructure capacity permits.
- **Integration:** serialize promotion into the shared target line where necessary.

Reservation acquisition must be atomic. Persist owner task/stage IDs and enough recovery metadata to reconcile reservations after a host restart. Define safe release, cancellation, stale-owner recovery, and fencing/revision behavior during planning. Never release a reservation merely because a UI client disconnected.

#### Integration lane and exact proof target

Independent GREEN branches can complete concurrently, but integration can still expose conflicts that separate branch tests did not detect. Introduce a serialized integration lane (initially a temporary integration workspace/branch) that combines selected GREEN revisions into an immutable **IntegrationCandidate**.

The PROVE gate must verify the exact candidate revision intended for promotion. If the target branch changes or the candidate is rebased/merged differently after proof, the candidate identity changes and the relevant proof must be rerun. Do not claim that a proof of an earlier worker branch proves a later merged result.

A failed integration or proof returns the affected work to the appropriate FeatureJob stage or a human decision, according to an explicit policy. Automatic promotion/merge is not assumed in the initial design.

#### Scheduling policy

The preferred initial direction is: jobs whose FeaturePlans are approved and whose stage claims are conflict-free may be admitted automatically, subject to configured concurrency limits. Keep a manual scheduling mode and require human approval for exceptions or uncertain/high-impact conflicts. Whether automatic admission is enabled by default remains an open planning decision.

The dashboard should show ready, running, waiting, and blocked FeatureJobs with a human-readable explanation of each conflict/dependency. This is a projection of durable task state and reservations, not a separate queue implementation.

## 7. Project hooks and executable specifications

The harness remains generic. Each repository integrates its executable specifications through three lifecycle hooks:

| Hook | Stage | Intended responsibility |
|---|---|---|
| `author_red` | RED | Validate and publish the authored specification package; check that intended baseline failures are present for the expected reasons. |
| `claim_green` | GREEN | Validate the implementation handoff and required worker claims before the gate is run. |
| `full_prove` | PROVE | Run the authoritative full audit and specification proof against the candidate revision. |

These are **application-level project hooks**, not Pi Durable's own agent lifecycle hooks. The harness calls them at explicit workflow boundaries.

The hook adapter should define a stable contract covering:

- Hook name and contract version.
- Inputs (job ID, stage, workspace/revision IDs, artifact locations, and configuration).
- Output schema (success/failure/inconclusive, summary, check results, artifacts, and diagnostics).
- Exit/error semantics and timeout behavior.
- Idempotency key and replay behavior.
- Environment requirements and sandbox policy.

The harness should provide a documented example project adapter, but project-specific test definitions and business rules remain outside this repository's scope.

## 8. Agent roles and access policy

Agent roles are capability profiles, not sandbox types. A role defines purpose, instructions, model preferences, and permitted tools. The execution environment is assigned separately.

| Role | Purpose | Intended access |
|---|---|---|
| **Main** | Human interaction, clarification, planning, job creation | Main conversation tools; no unrestricted project shell. |
| **Researcher** | Web research and technical documentation lookup | Internet search and Context7-style documentation tools; no project write access by default. |
| **Librarian** | Search and maintain the project's knowledge base | The only role with Knowledge Base access, subject to its own read/write policy. |
| **Scout** | Explore a repository and report structure, dependencies, and relevant code | Read-only project workspace and code-search tools. Usually invoked by RED/GREEN orchestrators. |
| **Worker** | Implement a bounded unit of work | Read/write access only to its assigned implementation workspace; no protected specification access. |
| **General** | Handle tasks that do not fit the specialist roles | Explicitly scoped tools and workspace permissions; no implicit elevation. |
| **RED orchestrator/agent** | Co-author rules and scenarios with the human | RED workspace, specification authoring tools, and RED hook. |
| **GREEN orchestrator** | Plan and coordinate implementation | GREEN workspace, delegation tools, worker claims, and GREEN hook. |
| **PROVE gate** | Run independent verification | Read-only protected specifications plus candidate implementation; controlled execution tools only. |

Most specialist conversations should be created by the relevant stage orchestrator. Main may use a specialist directly for planning or clarification, but this should not be the normal path for job execution.

The planning session should decide which roles need persistent conversations, which are short-lived foreground children, and which run as durable background work. Do not assume that every role needs a permanent conversation.

## 9. Workspace and sandbox model

### 9.1 Default placement

- One Pi Durable harness and its durable storage run on the host.
- Main has a dedicated, persistent project-scoped Docker Sandbox.
- Main's sandbox has a read-only direct mount of the selected project workspace by default, plus a separate writable scratch directory.
- RED/GREEN/PROVE and write-capable workers use job-scoped or task-scoped sandboxes/workspaces according to trust and concurrency boundaries.
- Shell and filesystem tools execute inside the assigned sandbox through an `ExecutionEnv` adapter.
- Sandbox lifecycle is managed by a trusted host-side `SandboxManager`.
- Host tools must fail closed when the sandbox is unavailable; no automatic host execution fallback is allowed.

Main's sandbox does not contain a second Pi Durable harness. The host-side harness manages Main's conversation and routes Main's project tools to its sandbox. The Main sandbox remains available across FeatureJob completion and is not deleted when an individual job ends.

### 9.2 Main sandbox

Main needs to inspect project files while remaining unable to modify the project directly.

- Use an additional read-only direct mount for the selected project workspace (validate exact syntax and behavior against the installed `sbx` version).
- Use a separate writable scratch workspace for temporary notes or non-authoritative planning output.
- Do not mount the entire home directory, host credentials, Docker socket, or unrelated repositories.
- Exclude secrets and any protected artifacts that Main does not need. Read-only does not mean confidential: anything mounted read-only can still be read by the agent.
- Main gets read/search/list and other scoped inspection tools, but no project write/edit tools and no unrestricted host shell.
- Researcher and Librarian access remain separate role capabilities; Main does not inherit Knowledge Base access if Librarian is intended to be the sole role with that access.
- Main can request Scout or another specialist to perform deeper exploration or operations requiring a different capability profile.

The exact persistence/recreation policy for Main's sandbox, project mount selection, and scratch retention must be defined. A host restart should reattach to the same sandbox where possible; it must not silently recreate a different project view.

### 9.3 FeatureJob isolation boundaries

At minimum, isolate these environments:

1. **RED workspace/sandbox** — can author and access protected specifications.
2. **GREEN workspace/sandbox** — can modify implementation code but cannot read protected specifications or gate internals.
3. **PROVE workspace/sandbox** — receives the immutable integration candidate and protected verification artifacts in a clean environment; it alone runs the authoritative gate.
4. **Integration workspace** — combines selected GREEN revisions and produces a candidate revision for PROVE; it does not alter the protected specification package.

The PROVE workspace should be prepared from explicit immutable inputs rather than simply reusing the mutable GREEN workspace. The exact Git and artifact transfer mechanism must be selected during planning.

### 9.4 Worker parallelism

Do not create one sandbox per agent role by default. Create an independent writable workspace/sandbox when concurrent agents could otherwise overwrite or contaminate one another's changes.

- Read-only Scout/Researcher work may share a read-only view when permissions permit.
- Sequential GREEN work may reuse a job's GREEN workspace.
- Concurrent write-capable workers should receive isolated branches/worktrees/clones and corresponding sandbox access.
- A reviewer should inspect a stable candidate revision and should not be able to modify the reviewed workspace.
- PROVE must use a fresh or otherwise demonstrably isolated verification workspace.
- Separate FeatureJobs must not share a mutable checkout. Their declared resource claims are checked independently of Git workspace isolation.

Evaluate Git worktrees versus Docker SBX `--clone` mode. Do not assume they are interchangeable: validate the installed SBX version's restrictions and the chosen fetch/export workflow.

### 9.5 Durable sandbox identity and cleanup

Persist the relationship between durable work and infrastructure, for example:

```text
Project ID
  └── Main sandbox ID / project mount identity

FeatureJob task ID
  ├── stage conversation/task IDs
  ├── workspace IDs
  ├── sandbox IDs
  ├── resource reservation IDs / owner stage IDs
  ├── Git branch / commit / IntegrationCandidate IDs
  └── hook invocation IDs and results
```

The exact storage shape is open, but it must support recovery after a host restart. Reopening a task must reattach to its existing workspace/sandbox where possible, not blindly create a new one.

Do not remove a sandbox until its required changes, commits, logs, proof artifacts, and other outputs have been safely exported or retained. Sandbox removal is an explicit lifecycle operation, not an automatic consequence of a conversation ending. Main's project sandbox has a separate project-level retention policy.

## 10. Durable state, history, context, and operator experience

### 10.1 Source of truth

- Pi Durable task state and outcomes are authoritative for active workflow execution.
- Pi Durable conversations are authoritative for agent transcripts and conversational history, but not the only place important decisions are stored.
- Typed durable documents hold structured application state such as project context, FeaturePlans, active-job references, scheduling decisions, and compact job summaries.
- Git revisions are authoritative for source changes and integration candidates.
- Project hook outputs and gate artifacts are authoritative for check results.
- Resource reservation records are authoritative for current admission grants and must be reconciled with owning task/stage state.
- A job catalog may index jobs for search/history but must not become a second workflow engine or duplicate live task state.

### 10.2 Context management across agents

Use the context policy in Section 5 for Main and apply the same principles to stage and specialist conversations:

| Conversation | Context policy |
|---|---|
| Main | Long-lived; background compaction; concise continuation summary; explicit handoff/reset at natural boundaries; durable project/job references. |
| Planning | Focused per substantial planning effort; save approved result as a FeaturePlan and decision artifacts. |
| RED | Compaction during human collaboration; retain approved requirements/specification references and pending feedback. |
| GREEN orchestrator | Compaction plus structured worker-result summaries; keep task decomposition and current blockers durable. |
| Worker | Narrow task context; return structured claim and artifact references; do not carry unrelated feature history. |
| Scout / Researcher | Short-lived focused investigation; return concise evidence-backed reports and file/URL references. |
| Librarian | Retrieve/update the knowledge base through its dedicated capability; avoid using conversation transcripts as the knowledge store. |
| PROVE | Minimal context; prefer deterministic gate execution without an LLM conversation. |

Background compaction is the normal safety mechanism, not the application memory system. Configure thresholds per model and test with representative workloads. Use explicit handoffs when a conversation has completed a major unit of work or accumulated stale context. Preserve source artifacts and durable documents before resetting or compacting.

All summaries should be bounded and structured. Prefer references to full transcripts, logs, diffs, and reports. A parent agent should receive a structured child result rather than the child's complete transcript by default.

### 10.3 Task graph and event-driven monitoring

Use Pi Durable's TaskGraph/watch functionality as the live operational view. The dashboard should inspect:

- FeatureJobs and their current stage/state.
- Task ownership and parent/child relationships.
- Running, pending, waiting, sleeping, completing, failed, and terminal outcomes as available from the pinned API.
- Stage and worker conversations.
- Current sandbox/workspace associations.
- Human approval waits.
- Resource reservations, conflicts, dependencies, and admission reasons.
- Worker claims, integration candidates, and gate results.

TaskGraph events and durable task state should drive status updates. Do not implement continuous LLM polling in Main just to monitor jobs. Main is invoked only when the human asks, a decision is required, or an event needs meaningful interpretation.

### 10.4 Frontend direction: dashboard-first TUI

The initial operator interface should be a dashboard-first terminal application built with `@earendil-works/pi-tui` (validate the package/API against the pinned Pi version). The dashboard is the default landing screen; Main is a prominent, directly accessible conversation view.

The dashboard should answer four questions immediately:

1. What is happening now?
2. What needs human attention?
3. Which FeatureJobs are ready to start?
4. Which jobs are blocked, and why?

Initial views:

- **Overview:** runtime health, active/ready/blocked jobs, pending approvals, recent outcomes, and resource conflicts.
- **FeatureJob detail:** RED/GREEN/PROVE state, stage progress, conversations, workers, resource claims, sandbox/workspace identity, Git changes, claims, and proof artifacts.
- **Main conversation:** human-facing planning and project assistant.
- **Conversation inspector:** stage and worker transcripts with relevant tool/activity information.
- **Project view:** project identity, workspace, resource policy, and hook configuration.

The TUI is a presentation layer. It must call UI-independent application services for operations such as creating a FeatureJob, reading job status, approving RED, sending a message, pausing/cancelling work, and inspecting artifacts. It must not own workflow state or implement its own scheduler.

Prefer one interactive TUI application connected to one Pi Durable harness. Do not spawn a separate Pi Durable runtime per job just to give each job its own screen.

### 10.5 tmux and future GUI

tmux is optional terminal ergonomics, not the job runtime or source of truth.

- The preferred initial arrangement is one tmux session per project/application, with windows for the dashboard, Main, optional diagnostics, and (when useful) an attached FeatureJob/conversation view.
- Do not create one tmux session per FeatureJob as the canonical lifecycle model.
- A detached/destroyed tmux session must not stop, lose, or change a FeatureJob.
- Future `agent attach <job-id>`-style clients may connect to the same harness through a local IPC/client-server boundary, but this is not required for the first MVP.
- Keep application services and operations independent of Pi TUI so a future web GUI can reuse them without changing orchestration.

A web GUI is a possible later enhancement for rich diff review, side-by-side specification/implementation views, dependency visualization, proof artifact browsing, and remote approvals. It is not required for the initial harness.

### 10.6 Restart and recovery

The system must recover after the host process exits unexpectedly:

- Reopen Pi Durable storage and resume eligible tasks.
- Reconcile durable task references, reservations, and actual sandbox/workspace state.
- Reattach to existing Main and FeatureJob sandboxes rather than duplicate them.
- Detect missing or externally removed sandboxes and surface a recoverable error.
- Avoid repeating completed external side effects through idempotency keys and durable hook/sandbox/reservation operation records.
- Preserve uncollected worker commits, integration candidates, logs, and proof artifacts before cleanup.
- Reconstruct dashboard state from durable data and TaskGraph; tmux session presence is not required.

Pin the Pi Durable and Pi TUI versions during development. Their APIs may evolve; verify actual APIs and behavior in the selected versions.

## 11. Security and trust boundaries

The design depends on a deliberate separation of authority.

- **Host control plane is trusted.** Do not give model-generated code unrestricted host execution or arbitrary host filesystem access.
- **Main is sandboxed too.** Its project workspace is mounted read-only by default, with a separate writable scratch area; no broad host/home mount is allowed.
- **Read-only is not confidentiality.** Any file mounted read-only is still readable. Exclude secrets and protected artifacts that a role must not inspect.
- **Admission control is deterministic.** Main may recommend scheduling, but only trusted coordinator code grants resource reservations.
- **Agents are untrusted workers.** Treat generated code, shell commands, extensions, project scripts, and tool output as untrusted.
- **RED and PROVE can access protected specifications; GREEN cannot.** Enforce this with actual filesystem/mount/permission boundaries.
- **Workers cannot create proof.** They can only submit claims to the GREEN orchestrator.
- **Only the gate can emit the authoritative proof record.** Protect the gate implementation and proof artifact path from RED/GREEN modification as appropriate.
- **Credentials are scoped.** Do not mount the host home directory or broad credential directories into sandboxes. Use the SBX credential/secret mechanisms where suitable and verify what the agent process can actually read.
- **Network access is role/stage-specific.** Researcher needs internet access. Build/test sandboxes should receive only the network access necessary for dependency installation and verification.
- **Sandbox failure is an error, not permission to execute on the host.**
- **Approval is authenticated.** Only a trusted UI/host action may submit a RED approval signal or an exceptional scheduling override.
- **tmux is not trusted workflow state.** Losing a terminal session must not affect task ownership, sandbox lifecycle, or job progress.

A particularly important design issue is how to physically keep specifications away from GREEN if project spec files would normally live inside the same Git repository. The planning session must choose a concrete mechanism (for example, separate protected artifact storage, separate mount layout, or a controlled workspace assembly process) and test that GREEN cannot read the protected material through alternate paths.

## 12. Failure handling and retry semantics

The workflow must distinguish at least these outcomes:

- **Completed successfully** — stage or task produced its expected result.
- **Validation failed** — checks ran and reported failing assertions.
- **Infrastructure failure** — sandbox, storage, network, or hook infrastructure prevented a meaningful result.
- **Aborted/cancelled** — a human or owning task intentionally stopped the work.
- **Needs human decision** — the workflow cannot safely choose the next action.

Do not treat infrastructure failure as a red test or as proof failure. Do not treat a skipped/timed-out check as passed.

For every external side effect, define whether it is safe to replay. Examples include sandbox creation, workspace initialization, Git commit, hook execution, artifact upload, and signal delivery. Where replay is not intrinsically safe, use a stable operation ID/idempotency key and reconcile the external system before retrying.

The initial planning session should define:

- What happens when RED authoring or `author_red` fails.
- Whether a rejected RED approval returns to authoring or cancels the job.
- What happens when a worker fails, is interrupted, or loses its sandbox.
- Whether `claim_green` can reject a handoff and request more implementation work.
- What happens after `full_prove` fails: automatic GREEN rework, human review, or another policy.
- How a job is resumed after a sandbox was removed outside the harness.

## 13. Initial scope and non-goals

### In scope

- One local Pi Durable harness.
- Main conversation with compaction/handoff and structured durable project context.
- Persistent Main sandbox with read-only project mount and writable scratch area.
- FeaturePlan creation and explicit human approval before FeatureJob creation.
- Durable FeatureJob lifecycle and RED/GREEN/PROVE stages.
- Specialist agent definitions and scoped delegation.
- Docker SBX execution environments and sandbox lifecycle management.
- Git-based workspace isolation and worker claims.
- Project-level admission control, resource claims/reservations, and parallel FeatureJob visibility.
- Serialized integration candidate creation and proof of the exact candidate revision.
- RED approval signal.
- Project hook contract for `author_red`, `claim_green`, and `full_prove`.
- Dashboard-first TUI built with `@earendil-works/pi-tui`, backed by TaskGraph and application services.
- Optional tmux usage as terminal ergonomics, not workflow state.
- Host restart recovery and safe cleanup.

### Out of scope for the initial harness

- Implementing a project's actual BDD scenarios, business rules, test suite, or fitness functions.
- Replacing the project's existing test runner or CI system.
- Distributed orchestration across multiple hosts.
- A web GUI in the initial release.
- One tmux session per FeatureJob as the canonical runtime model.
- A generic workflow DSL or general-purpose queue service.
- A separate Pi Durable harness per worker.
- Automatic merging or deployment without an explicit policy.
- A complex agent-to-agent messaging bus. Start with hierarchical delegation and structured results.

## 14. Initial acceptance criteria

The first end-to-end prototype should demonstrate the following. The planning session may split these into milestones, but should not weaken the security/proof invariants.

### Workflow and durability

1. Main can discuss a feature, create a structured FeaturePlan, and create a FeatureJob only after explicit human approval.
2. The FeatureJob is represented by Pi Durable state and appears in the live TaskGraph; no custom job queue is required.
3. RED runs in its own isolated workspace, authors a minimal specification fixture, invokes `author_red`, and waits for a human approval signal without keeping a process busy.
4. RED approval survives host restart and resumes the same FeatureJob.
5. GREEN starts only after approval and runs in a separate workspace that cannot access the protected specification fixture.
6. GREEN can delegate to at least two workers. Concurrent write-capable workers use isolated writable workspaces.
7. Workers return structured claims; those claims are not represented as proof.
8. `claim_green` validates the handoff and allows the job to enter integration/PROVE only when its contract is satisfied.
9. The integration lane creates an immutable candidate revision. PROVE verifies that exact revision plus the approved protected specifications.
10. Only a successful PROVE result can transition the relevant candidate/job to `PROVED`; a failing or inconclusive result cannot.
11. Killing and restarting the host process does not lose workflow state or create duplicate sandboxes/hook invocations.

### Main context and sandbox

12. Main can continue across representative long-running planning/delegation sessions without losing important decisions after automatic compaction.
13. Main can perform a context handoff after persisting durable project/job state; prior transcript history remains retrievable.
14. Main receives structured child results rather than full child transcripts by default.
15. Main's project inspection tools execute inside its dedicated persistent sandbox.
16. Main can read the selected project through a read-only mount but cannot modify that project workspace or access arbitrary host paths.
17. A host restart reattaches Main to the same project/sandbox identity where possible without granting broader access.
18. Main does not continuously poll jobs with LLM turns; status views update from TaskGraph/application events.

### Parallel jobs and admission control

19. At least two FeatureJobs can exist concurrently as independent Pi Durable tasks.
20. Main/Scout can produce an impact assessment and proposed resource claims for a FeaturePlan.
21. The Admission Controller atomically admits compatible stage claims and blocks incompatible claims with an inspectable explanation.
22. A blocked FeatureJob remains durable and can resume when its required resources/dependencies become available.
23. Stage resource reservations are acquired/released at defined boundaries and recover correctly after host restart or task failure.
24. Separate FeatureJobs do not share a mutable checkout.
25. Two independently passing GREEN branches are combined through the integration lane, and the resulting immutable candidate is the exact revision verified by PROVE.
26. A changed/stale integration candidate cannot reuse a proof that was produced for a different revision.

### Operator experience and recovery

27. A dashboard-first Pi TUI shows active, ready, blocked, and attention-required jobs, including why a job is blocked.
28. The operator can open Main, inspect a FeatureJob, navigate to stage/worker conversations, review claims, and inspect proof artifacts.
29. TUI actions call application services and cannot bypass workflow or admission policies.
30. Killing or detaching tmux does not stop or lose FeatureJobs; tmux is optional and not authoritative.
31. If SBX is unavailable, agents cannot fall back to host shell or filesystem execution.
32. Sandboxes are not removed before uncollected commits and artifacts have been retained.

## 15. Planning-session agenda and open decisions

The planning agent should inspect the pinned Pi Durable package and current Docker `sbx` installation before committing to API details. Resolve these questions and record decisions as short ADRs or an implementation plan.

### A. Pi Durable task model

1. Should FeatureJob be one durable task with explicit phases, or a parent task that owns separate RED/GREEN/PROVE stage tasks? Which model best matches task ownership, conversation ownership, waiting, abort, and recovery semantics in the current version?
2. How should the job task be detached from Main so a Main interrupt does not cancel approved background work?
3. Which work should be represented as child tasks, and which should be represented as task-owned conversations?
4. Which agent conversations are foreground children, persistent background conversations, or short-lived task-owned conversations?
5. What should be stored in task checkpoints versus typed durable documents?
6. How should completed-job history be indexed without duplicating task state?

### B. Stage and approval semantics

7. What exact RED artifacts must exist before the human can approve?
8. Does `author_red` run before human review, after approval, or in two steps? What does its result guarantee?
9. What are the typed signal payload, signal key, timeout, and rejection behavior for RED approval?
10. Does GREEN begin immediately after approval, or is there another explicit transition?
11. What is the exact meaning and required content of a worker claim?
12. What does `claim_green` validate, and what happens when it rejects the handoff?
13. After PROVE fails, does the workflow automatically return to GREEN, require human review, or depend on the failure category?

### C. Workspace and sandbox model

14. Should RED/GREEN/PROVE use three persistent sandboxes per job, or should some be created on demand and retained only while needed?
15. Choose between per-worker Git worktrees, SBX `--clone`, or another workspace strategy. Validate actual `sbx` constraints and Git behavior.
16. How are worker branches/revisions collected and integrated into a single candidate revision?
17. How are protected specifications physically excluded from GREEN while remaining available to PROVE?
18. What are the sandbox image/toolchain requirements for a generic harness versus project-specific setup?
19. Which network and credential policies apply to each role and stage?
20. What is the cleanup/retention policy for successful, failed, cancelled, and abandoned jobs?

### D. Project hook contract

21. Are project hooks shell commands, a Node adapter, an MCP interface, or a combination?
22. How are hook versions, input/output schemas, timeouts, logs, artifacts, and idempotency represented?
23. How does a project declare required checks for `claim_green` and `full_prove`?
24. How can the harness distinguish test failures from an invalid environment or broken hook setup?

### E. TUI and operations

25. What should the Main TUI show for active jobs, stage conversations, worker conversations, approvals, claims, and proof artifacts?
26. Which operations are supported in the first version: inspect, approve, reject, pause, resume, cancel, retry, and clean up?
27. How will task IDs, conversation IDs, job IDs, workspace IDs, and sandbox IDs be exposed to the user?
28. What minimum logs and diagnostics are required to troubleshoot recovery and replay?

### F. Context management and Main sandbox

29. Which Pi Durable compaction settings are appropriate for each selected model, and how will they be measured with representative workloads?
30. What fields must Main's compact continuation summary preserve, and which state belongs in typed durable documents instead?
31. At which workflow boundaries should Main explicitly hand off/reset context?
32. Which Pi Durable document APIs and transaction semantics should be used for project context, FeaturePlans, active-job references, and summaries?
33. What is the exact `ExecutionEnv` mapping for Main's conversation and its persistent sandbox?
34. How is the project workspace mounted read-only, how are secrets/protected files excluded, and where is Main's writable scratch area stored?
35. What is the persistence, recovery, and cleanup policy for Main's sandbox across host restarts and project changes?

### G. Parallel FeatureJobs and integration

36. Which resource namespaces and wildcard rules are needed for file paths and logical resources such as DB schemas/API contracts?
37. What is the initial conflict matrix, and how conservative should unknown overlap be?
38. Where are reservations stored, how is acquisition atomic, and how are stale reservations reconciled after crashes or failed tasks?
39. Which stage boundaries acquire/release claims, especially for RED approval waits and GREEN completion?
40. Should conflict-free approved jobs start automatically by default, or should Main present a proposed batch for human approval?
41. Which concurrency limits apply per project, stage, sandbox capacity, and model/provider budget?
42. How is the integration lane serialized, and what exact Git operation creates the immutable candidate revision?
43. What happens when the target branch advances after candidate creation or proof?
44. Does proof occur before promotion to the target branch, and how do we guarantee the promoted revision is byte-for-byte the proved candidate?

### H. TUI, tmux, and UI-independent services

45. What is the minimum dashboard information architecture: Overview, FeatureJob detail, Main conversation, conversation inspector, and Project view?
46. Which parts of `@earendil-works/pi-tui` should be reused, and which TUI behaviors need custom components?
47. Which application-service operations should be exposed independently of the TUI?
48. Is a single project-level tmux session useful for the first release, or should tmux remain entirely optional until attach workflows are needed?
49. If future attach clients are desired, what local IPC/client-server boundary is appropriate without creating multiple Pi Durable harnesses?

### I. MVP boundary



50. What is the smallest fixture repository that can validate the full RED → GREEN → PROVE loop, including parallel FeatureJobs and integration?
51. Which acceptance criteria above must be demonstrated before integrating this harness with a real project?
52. Which Pi Durable, Pi TUI, and Docker SBX versions will be pinned for the first implementation?

The planning agent should not silently decide unresolved security or lifecycle questions. It should present options, trade-offs, and a recommendation, then update this document or produce ADRs after the human chooses.

## 16. Suggested implementation increments

A possible sequence, subject to planning:

1. **Durability and context spike:** Main creates a FeaturePlan and FeatureJob task; verify task ownership, restart, TaskGraph observation, background compaction, durable documents, and explicit context handoff using fake stage tasks.
2. **Main sandbox:** route Main's project inspection tools through a persistent SBX with a read-only project mount and separate writable scratch area; prove there is no host fallback or project write access.
3. **RED approval spike:** RED stage waits on a typed signal; approve/reject through a minimal trusted host command or TUI action; verify restart while waiting.
4. **GREEN delegation:** orchestrator delegates to two workers; use isolated writable workspaces; collect structured claims.
5. **Admission-control spike:** create two concurrent FeatureJobs with compatible and conflicting resource claims; verify atomic admission, waiting/resume, reservation recovery, and stage-scoped release.
6. **Integration and PROVE:** combine two GREEN revisions in a serialized integration workspace; create an immutable candidate; run fixture `full_prove` against that exact candidate; only the gate can emit proof.
7. **TUI and application services:** implement the dashboard-first `pi-tui` views and UI-independent operations for inspection, approval, scheduling, cancellation, resume, artifact export, and cleanup.
8. **Project adapter and operations:** document the hook contract, add optional project-level tmux ergonomics if useful, and integrate with a real repository.

## 17. Reference documentation

> **Research handoff (2026-12-01):** see [`docs/research/07-planning-handoff.md`](research/07-planning-handoff.md) for verified Pi Durable 1.7.0 / Docker Sandboxes 0.54.0 findings, recommended architecture, decisions, risks, and the next spike plan. Detailed notes are in [`docs/research/`](research/).

Use the current documentation for the exact installed versions. Pi Durable is experimental; pin versions and verify APIs rather than copying examples blindly.

- [Pi Durable README](https://github.com/earendil-works/pi/blob/main/packages/durable/README.md) — tasks, ownership, conversations, signals, TaskGraph, durable documents, execution environments, storage, and replay behavior.
- [Pi Durable package](https://github.com/earendil-works/pi/tree/main/packages/durable) — source and examples for the pinned version.
- [Pi TUI package](https://github.com/earendil-works/pi/tree/main/packages/tui) — component-based terminal UI primitives for the dashboard-first TUI.
- [Docker Sandboxes usage](https://docs.docker.com/ai/sandboxes/usage/) — create, run, stop, remove, and use local sandboxes.
- [Docker `sbx exec` reference](https://docs.docker.com/reference/cli/sbx/exec/) — execute commands inside a sandbox.
- [Docker Sandbox lifecycle skill](https://github.com/docker/skills/tree/main/skills/docker-sandboxes-lifecycle) — bind-mount versus `--clone`, reattachment, workspace isolation, and cleanup considerations.
- [tmux manual](https://man.openbsd.org/tmux) — optional session/window/pane management; tmux is not workflow state.

---

## Appendix A. Key invariants

These invariants should be treated as design constraints and tested directly:

1. No GREEN agent can read protected specifications or proof-harness internals.
2. No Worker claim can transition a job to `PROVED`.
3. Only the PROVE gate can emit the authoritative proof result.
4. PROVE evaluates an identifiable, immutable candidate revision against an identifiable specification revision.
5. RED approval is an explicit, authenticated human action.
6. A host restart does not create duplicate jobs, stage conversations, sandboxes, or hook side effects.
7. Loss of a sandbox never causes execution to fall back to the host.
8. Concurrent writable workers do not share the same mutable checkout unless serialization is explicit.
9. A failed or incomplete verification is never reported as success.
10. The harness owns orchestration; the project owns executable specification content and project-specific verification logic.
11. Main's conversational context is not the source of truth for project/job state; required decisions and plans are persisted as durable documents or external artifacts.
12. Main's project inspection runs inside its own sandbox and the project mount is read-only by default.
13. Main does not continuously poll jobs with LLM turns; operational monitoring is event-driven.
14. The Admission Controller, not an LLM, grants resource reservations.
15. No two incompatible stage claims may hold the same resource reservation simultaneously.
16. Resource reservations are recoverable and owned by identifiable durable task/stage IDs.
17. Git workspace isolation does not replace semantic conflict analysis or integration testing.
18. PROVE validates the exact immutable integration candidate intended for promotion.
19. A changed integration candidate requires a new proof.
20. The dashboard/TUI is a client of workflow services; it does not own scheduling or task state.
21. Removing/detaching tmux or closing the TUI does not affect FeatureJob execution.
