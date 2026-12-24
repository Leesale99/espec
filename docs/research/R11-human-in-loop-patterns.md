## Summary

Durable engines converge on one core HITL pattern: **durably persist a blocking wait for a correlated decision, race it against a durable timeout, then branch on approve/reject/escalate** — with the "queue" being an index of suspended workflow executions plus a status projection, not a separate state machine. The differences that matter for **espec** are (a) whether decision submission can be *validated synchronously before entering history* (Temporal Update w/ validator; otherwise Signal / event / external callback), (b) how multiple votes are correlated and deduplicated, and (c) whether approvals are invalidated when the underlying artifact changes (GitHub stale-review dismissal, GitLab `patch-id`-based reset).

Recommendation for espec: model each gate as a **Temporal-style Update + `wait_condition` with timeout** (or Restate signal / DBOS `recv` / Inngest `waitForEvent` equivalents), store a **structured decision record** (`approver`, `decision`, `comments`, `timestamp`, `artifact_hash`) rather than a boolean, and define the gate policy as data (`k`, eligible approvers, veto rule, timeout chain), so the single-approver MVP is a `k=1` instance of a quorum gate. For `JobTask`, the cleanest lifecycle is **GitHub check-runs' two-axis `status` × `conclusion` model** combined with **Buildkite's `blocked` state + `blocked_state`**, **Jira's explicit one-way/loop transitions**, and **Separation of mechanical retry (bounded exponential backoff) from human feedback loop (PROVE→GREEN with `FailureFeedback`)**.

## Facts with sources

### 1. Durable engines — exact "pause, wait for human, resume" pattern

#### Temporal (docs last-updated 2026-12-17 / 2026-12-09 / 2026-09-15)
- Documented Approval Pattern: start workflow → `wait_condition(..., timeout=...)` → `@workflow.signal def submit_approval(data: ApprovalData)` sets `approval_data` → on `asyncio.TimeoutError`, status `TIMEOUT` and timeout path (reject/escalate); `@workflow.query` exposes status without mutating state. `ApprovalData = {approver, decision: "APPROVED"|"REJECTED"|"ESCALATED", comments, timestamp}`. Condition must be pure (no blocking ops, no mutation, no time checks) because it is evaluated on every state transition. [Approval Pattern](https://docs.temporal.io/design-patterns/approval) (2026-12-09).
- Signal vs Update: Signal = asynchronous write, returns when server accepts, writes `WorkflowExecutionSignaled`, does not wait for worker; Update = synchronous tracked write with `@<name>.validator`; a validator raising an exception rejects the Update and **no `WorkflowExecutionUpdateAccepted` event is written to history**. Queries never add history events and work on closed executions. [Workflow message passing](https://docs.temporal.io/encyclopedia/workflow-message-passing) (2026-12-17); [Python SDK message passing](https://docs.temporal.io/develop/python/message-passing) (2026-12-17).
- Escalation variant: first `wait_condition` with `initial_timeout_seconds` → on timeout set `escalated=True`, execute `send_escalation_email` activity, second `wait_condition` with 24h → return `"Escalation timeout - auto-rejected"`. Multi-level chain loops `required_levels = ["L1","L2","L3"]`, each with its own `timeout`, exiting early on `"REJECTED"`. [Approval Pattern](https://docs.temporal.io/design-patterns/approval) (2026-12-09).
- HITL tutorial feedback loop: `@workflow.signal` stores `UserDecisionSignal(decision: KEEP|EDIT|WAIT, additional_prompt)`; main loop runs activity → `await workflow.wait_condition(lambda: self._user_decision.decision != WAIT)` → KEEP exits, EDIT mutates prompt and resets decision to `WAIT`. [Part 2: Adding Durable Human-in-the-Loop](https://learn.temporal.io/tutorials/ai/building-durable-ai-applications/human-in-the-loop/) (undated; retrieved 2026-12).

```python
# Temporal Approval Pattern (Python), condensed from docs.temporal.io/design-patterns/approval (2026-12-09)
@dataclass
class ApprovalData:
    approver: str
    decision: str  # "APPROVED", "REJECTED", "ESCALATED"
    comments: str
    timestamp: int

@workflow.defn
class GateWorkflow:
    def __init__(self):
        self.decision: ApprovalData | None = None
        self.status = "PENDING"

    @workflow.run
    async def run(self, gate_id: str, timeout_seconds: int) -> str:
        try:
            await workflow.wait_condition(
                lambda: self.decision is not None,
                timeout=timedelta(seconds=timeout_seconds),
            )
            self.status = self.decision.decision
            return f"{gate_id} {self.status} by {self.decision.approver}"
        except asyncio.TimeoutError:
            self.status = "TIMEOUT"
            return f"{gate_id} timed out"

    @workflow.signal  # or @workflow.update + @submit_decision.validator for synchronous validation
    def submit_decision(self, data: ApprovalData) -> None:
        self.decision = data

    @workflow.query
    def get_status(self) -> str:
        return self.status
```

#### Restate (undated; retrieved 2026-12)
- Three durable coordination primitives: **Signal** (target invocation ID + signal name; can be resolved multiple times; each `await` receives next resolution), **Awakeable** (generated unique one-shot ID, resolvable/rejectable via HTTP API, "similar to a task token"), **Workflow promise** (workflow key + name; resolved/rejected once, retrievable by all handlers during retention, default 24h after run handler completes). All survive retries/restarts; idle invocations suspend. [Signals and external events](https://docs.restate.dev/develop/python/external-events); [Actions](https://docs.restate.dev/foundations/actions).
- Harness human-approval: `needsApproval: true` on a tool → `onApproval` publishes request via journaled `restate.run` → `await ctx.signal("approval", ...)` → `restate.invocation(invocationId).signal(signalName).resolve(approved)`. `ApprovalRequest` carries `invocationId`, `signalName`, `call`, `question`, `details`; use `(invocationId, signalName)` as notification idempotency key. If the agent runs in a Virtual Object, make `approve` a **shared handler** so it does not wait on the object lock held by the waiting run. [Human approval](https://docs.restate.dev/harness/human-approval).
- Timeout: `onHumanApproval` replaces built-in wait using `restate.select({ decision: restate.signal<boolean>(request.signalName), timeout: restate.sleep({hours: 24}) })`; `tag === "timeout"` returns `false` (deny). [Human approval](https://docs.restate.dev/harness/human-approval).
- Virtual Objects provide single-writer consistent state, automatically journaled with execution steps; suspensions on FaaS mean no cost while waiting. [Key Concepts](https://docs.restate.dev/foundations/key-concepts).

```typescript
// Restate Harness onHumanApproval timeout race — verbatim pattern from docs.restate.dev/harness/human-approval
*onHumanApproval(request) {
  const {tag, future} = yield* restate.select({
    decision: restate.signal<boolean>(request.signalName),
    timeout: restate.sleep({hours: 24}),
  });
  if (tag === "timeout") return false; // deny when nobody answers within a day
  return (yield* future) as boolean;
}
// Approver side:
*approve({invocationId, signalName, approved}) {
  restate.invocation(invocationId).signal(signalName).resolve(approved);
  return true;
}
```

#### DBOS (undated; retrieved 2026-12)
- Steps (`@DBOS.step`) checkpoint nondeterministic operations; on restart the workflow resumes from last completed step. Configurable retries: `retries_allowed=False`, `interval_seconds=1.0`, `max_attempts=3`, `backoff_rate=2.0`, `max_interval_seconds=3600`, `should_retry`; `durable_retries=True` checkpoints every attempt. [Steps](https://docs.dbos.dev/python/tutorials/step-tutorial).
- HITL: `DBOS.recv(topic, timeout_seconds, suspend=True)` durably waits for a message; `DBOS.send(workflow_id, message, topic)` from an HTTP endpoint delivers it. Both deadline and notification live in the DB; with `suspend=True` a week-long wait consumes no resources. Messages are persisted — once `send` succeeds, `recv` is guaranteed to get it (exactly-once from a workflow; `idempotency_key` for external senders). [Reliable Human-in-the-Loop](https://docs.dbos.dev/ai/hitl); [Communicating with Workflows](https://docs.dbos.dev/python/tutorials/workflow-communication).
- Approval queue view: `DBOS.set_event(key, value)` publishes status (`"working"`, `"pending_approval"`, `"denied"`); `DBOS.list_workflows(status="PENDING", name=...)` + `DBOS.get_event` builds an "inbox" of workflows awaiting human input. Streams are immutable and append-only. [Reliable HITL](https://docs.dbos.dev/ai/hitl); [Communicating with Workflows](https://docs.dbos.dev/python/tutorials/workflow-communication).

```python
# DBOS Reliable HITL / workflow-communication (docs.dbos.dev/ai/hitl, /python/tutorials/workflow-communication)
@DBOS.workflow()
def gate_workflow(request: GateRequest):
    DBOS.set_event("gate_status", {"status": "pending_approval"})
    decision = DBOS.recv("approval", timeout_seconds=7 * 24 * 60 * 60, suspend=True)
    if decision is not None and decision.response == "approve":
        DBOS.set_event("gate_status", {"status": "approved"})
        return proceed()
    DBOS.set_event("gate_status", {"status": "denied_or_timed_out"})
    raise Exception("Gate denied or timed out")

@app.post("/gates/{workflow_id}/respond")
def respond(workflow_id: str, response: HumanResponseRequest):
    DBOS.send(workflow_id, response, "approval")
    return {"ok": True}
```

#### Inngest (undated; retrieved 2026-12)
- `step.waitForEvent(id, { event, match, timeout })` suspends the run at zero compute cost until a matching event arrives, returning `null` on timeout. "The wait only sees events sent after it starts listening" — register the wait before sending notifications, or check persisted state first. In a `group.parallel()` race, a losing `waitForEvent` stays active until its timeout. [step.waitForEvent()](https://www.inngest.com/docs/durable-execution/primitives/step-waitforevent).
- Documented three-outcome approval: `!approval` → `timed_out`; `approval.data.approved` → execute; else `rejected` with `reason`. Correlation via `match: "data.approvalId"` emitted from UI/Slack webhook with `respondedBy`. Four documented timeout strategies: **auto-reject** (high-risk), **auto-approve** (low-risk/time-sensitive), **escalate** (notify different reviewer then `waitForEvent` again with a new timeout), **retry notification**. [Human-in-the-loop (HITL)](https://www.inngest.com/docs/durable-execution/durable-agents/human-in-the-loop).
- `step.subscribe()` opens an ordered inbox of matching events (experimental in TypeScript only; Python/Go unsupported) — its documented `autoMerge` example accumulates `prReviewed` and `prChecked` events until both conditions hold, a natural k-of-n building block. [step.subscribe](https://www.inngest.com/docs/durable-execution/primitives/step-subscribe).

```typescript
// Inngest HITL — condensed from docs.inngest.com/docs/durable-execution/durable-agents/human-in-the-loop
const approval = await step.waitForEvent("wait-for-approval", {
  event: "agent/approval.response",
  match: "data.approvalId",
  timeout: "4h",
});
if (!approval) {
  await step.run("escalate-to-manager", () => sendSlackDM({ userId: escalationContact, text: ... }));
  const escalated = await step.waitForEvent("wait-for-escalation", {
    event: "agent/approval.response", match: "data.approvalId", timeout: "4h",
  });
  if (!escalated) return { status: "timed_out", escalated: true };
  return handleApproval(escalated);
}
return handleApproval(approval);
```

#### XState (v5 stable / v6 final-states docs; undated; retrieved 2026-12)
- Actor model: an actor has encapsulated state updated only by itself, communicates by async events, processes one message at a time from an internal mailbox, can invoke/spawn child actors. `createActor(logic, { snapshot: persistedState })` restores from a persisted snapshot (`getPersistedSnapshot()`). [Actors (v5)](https://stately.ai/docs/xstate/v5/actors).
- Guards must be **pure, synchronous** functions returning boolean; arrays of guarded transitions are tested in order with a final default transition; `and`/`or`/`not` compose guards. [Guards (v5)](https://stately.ai/docs/xstate/v5/guards).
- `type: 'final'` marks completion; parent's `onDone` reads `event.output`; top-level final sets `snapshot.status = 'done'`; parallel states complete only when every region is final; completion cancels pending timers and stops children. `invoke.onDone` (actor complete) ≠ state `onDone` (compound state reached a final child). [Final states (v6)](https://stately.ai/docs/xstate/v6/final-states); [Invoke (v5)](https://stately.ai/docs/xstate/v5/invoke).

```ts
// XState v5/v6 idiomatic gate + retry loop (synthesized from docs.stately.ai guards/final-states/invoke)
const jobMachine = setup({
  guards: {
    quorumReached: ({ context }) => context.approvals.size >= context.required,
    noVeto: ({ context }) => ![...context.approvals.values()].some(v => v === "REJECTED"),
    feedbackValid: ({ event }) => event.feedback.reason.length > 0,
  },
}).createMachine({
  initial: "awaitingPlanGate",
  states: {
    awaitingPlanGate: {
      on: { DECISION: [
        { guard: and(["quorumReached", "noVeto"]), target: "red" },
        { guard: "noVeto", target: "awaitingPlanGate" }, // partial quorum: stay
        { target: "rejected", actions: "recordRejection" },
      ]},
    },
    red: { invoke: { src: "runRedTests", onDone: "awaitingRedGate", onError: "escalate" } },
    awaitingRedGate: { /* ... */ },
    green: { /* receives structured FailureFeedback from prove failure */ },
    done: { type: "final", output: ({ context }) => ({ status: "proven", version: context.artifactHash }) },
  },
});
```

#### Azure Durable Functions / Durable Task SDKs (updated 2026-11-29)
- Official "Human Interaction Pattern": (1) orchestrator calls activity to notify a person, (2) starts a durable timer and simultaneously waits for an external event, (3) response before timer → process, (4) timer first → timeout handling. Docs explicitly recommend setting a timeout, handling duplicate events, and **canceling pending timers** before the orchestration exits. `context.SetCustomStatus(...)` exposes state so requesters can check progress. [Human Interaction Pattern](https://learn.microsoft.com/en-us/azure/azure-functions/durable/durable-functions-human-interaction) (2026-11-29).

```python
# Durable Task SDKs approval orchestrator — condensed from learn.microsoft.com/.../durable-task-human-interaction (2026-11-29)
def human_interaction_orchestrator(ctx, input_data):
    yield ctx.call_activity("submit_approval_request", input=request_data)
    ctx.set_custom_status({"stage": "Awaiting approval", "request_id": request_id})
    timeout_deadline = ctx.current_utc_datetime + datetime.timedelta(hours=timeout_hours)
    timeout_task = ctx.create_timer(timeout_deadline)
    approval_task = ctx.wait_for_external_event("approval_response")
    winner = yield task.when_any([approval_task, timeout_task])
    if winner == approval_task:
        approval_data = yield approval_task
        return yield ctx.call_activity("process_approval", input={
            "is_approved": approval_data.get("is_approved", False),
            "approver": approval_data.get("approver", "Unknown")})
    return {"status": "Timeout", "timed_out_at": ctx.current_utc_datetime.isoformat()}
```

#### AWS Step Functions (undated; retrieved 2026-12)
- `.waitForTaskToken` callback pattern: resource ARN suffixed `.waitForTaskToken`; append `$.Task.Token` (Context object) into the outbound message (e.g. SQS); workflow pauses **up to the one-year execution quota** until an external principal calls `SendTaskSuccess` or `SendTaskFailure` with that token. Tokens must be sent from principals in the **same AWS account**. `.waitForTaskToken` is **Standard Workflows only** (Express supports Request Response only). [Discover service integration patterns](https://docs.aws.amazon.com/step-functions/latest/dg/connect-to-resource.html); [SendTaskSuccess](https://docs.aws.amazon.com/step-functions/latest/apireference/API_SendTaskSuccess.html).
- Bound waits with `TimeoutSeconds` or `HeartbeatSeconds` (plus `SendTaskHeartbeat`); on failure the error is `States.Timeout` (or `States.HeartbeatTimeout`), catchable to a fallback/escalation state. If a callback task times out, a **new random token is generated**. [connect-to-resource](https://docs.aws.amazon.com/step-functions/latest/dg/connect-to-resource.html); [Handling errors](https://docs.aws.amazon.com/step-functions/latest/dg/concepts-error-handling.html).

```json
// Step Functions callback gate — condensed from docs.aws.amazon.com/.../connect-to-resource.html
"Request Human Approval": {
  "Type": "Task",
  "Resource": "arn:aws:states:::sqs:sendMessage.waitForTaskToken",
  "HeartbeatSeconds": 600,
  "Parameters": {
    "QueueUrl": "https://sqs.us-east-1.amazonaws.com/123456789012/approvals",
    "MessageBody": { "GateId.$": "$.gateId", "TaskToken.$": "$.Task.Token" }
  },
  "Catch": [{ "ErrorEquals": ["States.Timeout", "States.HeartbeatTimeout"], "Next": "Escalate" }],
  "Next": "ContinueAfterApproval"
}
// Approver: stepfunctions.sendTaskSuccess({ taskToken, output: JSON.stringify({approved: true}) })
```

### 2. Approval queues, audit trails, timeout/escalation policies

- **GitHub required reviews (rulesets)**: require a specific number of approving reviews from users with write permission or designated code owners; optionally **dismiss stale reviews when new commits change the diff** (or use the weaker "require approval from someone other than the last person to push"); "Request changes" blocks until that reviewer approves; self-review prevention available. **Required reviewers** rule supports up to 15 teams, each with 0–10 approvals from team members, scoped by `.gitignore`-style file patterns. If multiple code owners exist for a file, **any one** suffices. [Available rules for rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets) (API version 2026-03-10; retrieved 2026-12).
- **GitHub environment gates**: **Required reviewers** = up to six people/teams, **only one approval needed**, optional "prevent self-reviews"; **Wait timer** = 1–43,200 minutes (30 days), uncounted as billable time; environment secrets are inaccessible until approval; up to 6 protection rules per environment; custom GitHub App protection rules (public preview) allow ServiceNow/Datadog external approval. [Deployments and environments](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments) (undated; retrieved 2026-12).
- **GitLab approval rules (Premium/Ultimate)**: `approvals_required` = 0 (optional) to 100 (required); multiple rules permitted; **one eligible approver's approval reduces the count for every rule they belong to**; eligible approvers defined by direct project/group membership; author and committers can be barred; **Remove all approvals** on new commits uses `git patch-id` to avoid false resets on rebase/merge, or "Remove approvals by Code Owners if their files changed"; "Require user re-authentication (password or SAML) to approve" explicitly enables an electronic signature for 21 CFR Part 11. [MR approval rules](https://docs.gitlab.com/user/project/merge_requests/approvals/rules/); [MR approval settings](https://docs.gitlab.com/user/project/merge_requests/approvals/settings/) (undated; retrieved 2026-12).
- **Buildkite block step (human queue with ACL + typed payload)**: `- block: "Release"` pauses build; attributes `allowed_teams` (only members may unblock, independent of pipeline write access), `fields` (`text`/`select`, `required`, `format` regex validation) stored in build meta-data, `blocked_state` (`passed`|`failed`|`running`; default `passed`, GitHub check conclusion defaults to `action_required`), `depends_on`, `if`; after **maximum build lifetime**, unblocking is rejected. [Block step](https://buildkite.com/docs/pipelines/configure/step-types/block-step) (undated; retrieved 2026-12).
- **Audit trail fields**: NIST SP 800-171r3 §03.03.02 specifies audit record content: (1) what type of event, (2) when, (3) where, (4) source, (5) outcome, (6) identity of individuals/subjects/objects/entities; §03.03.03 requires retention per policy. [NIST SP 800-171r3](https://nvlpubs.nist.gov/nistpubs/SpecialPublications/800-171r3/NIST.SP.800-171r3.html) (May 2024 — older, potentially stale). Temporal's Approval Pattern embeds `approver`, `decision`, `comments`, `timestamp` in the Signal payload, which is durable in Event History; Temporal Cloud Audit Logs are **control-plane only**, not workflow events. [Approval Pattern](https://docs.temporal.io/design-patterns/approval) (2026-12-09); [Cloud Audit Logs](https://docs.temporal.io/cloud/audit-logs) (undated). DBOS `set_event`/immutable append-only streams and Inngest's stored events serve as status/audit projections. [DBOS workflow communication](https://docs.dbos.dev/python/tutorials/workflow-communication); [Inngest step.waitForEvent](https://www.inngest.com/docs/durable-execution/primitives/step-waitforevent).
- **Concrete timeout/escalation policies**:
  - Inngest documented strategies: auto-reject (default for high-risk), auto-approve (low-risk), escalate (new reviewer + second `waitForEvent`, example 4h → 4h), retry notification. [HITL](https://www.inngest.com/docs/durable-execution/durable-agents/human-in-the-loop).
  - Temporal: initial timeout → `send_escalation_email` → 24h extended wait → `"Escalation timeout - auto-rejected"`. [Approval Pattern](https://docs.temporal.io/design-patterns/approval) (2026-12-09).
  - PagerDuty escalation policies: first target notified immediately; "escalates after ___ min" is per-rule timeout (**30 min default**; **min 1 min** for single target, **3 min** for multiple targets); up to 20 rules, repeat up to 9 times; policy snapshot frozen at incident trigger. [Escalation Policy Basics](https://support.pagerduty.com/main/docs/escalation-policies) (undated; retrieved 2026-12).
  - GitHub wait timer 1–43,200 min; AWS `HeartbeatSeconds: 600` (10 min) example; Buildkite maximum build lifetime; Azure durable timer race with explicit timer cancellation. Sources above.

### 3. Job lifecycle state machines & retry conventions

- **GitHub check runs** — two orthogonal axes: `status` ∈ `queued`, `in_progress`, `completed`, `waiting`, `requested`, `pending` (the latter three only set by GitHub Actions) and `conclusion` ∈ `success`, `failure`, `neutral`, `cancelled`, `skipped`, `timed_out`, `action_required`, `stale` (required when `status=completed`; `stale` only set by GitHub). Check runs carry `output` (`title`, `summary`, `text`, `annotations` with `annotation_level` notice/warning/failure, `images`) and up to 3 `actions` buttons that emit `check_run.requested_action` webhooks. Re-requesting resets the suite to `queued` and clears conclusion. [Check runs REST API](https://docs.github.com/en/rest/checks/runs) (API version 2026-03-10; retrieved 2026-12).
- **GitLab pipelines**: `created`, `waiting_for_resource`, `preparing`, `waiting_for_callback`, `pending`, `running`, `success`, `failed`, `canceling`, `canceled`, `skipped`, `manual`, `scheduled`. Manual jobs: `allow_failure=true` (default outside `rules`) → optional; `allow_failure=false` (default inside `rules`) → pipeline stops and shows **blocked**; protected environments restrict who may trigger. `when: delayed` has `start_in` from 1s to 1 week. [Pipelines API](https://docs.gitlab.com/api/pipelines/); [Control how jobs run](https://docs.gitlab.com/ci/jobs/job_control/) (undated; retrieved 2026-12).
- **Buildkite builds & jobs**: build states `creating`, `scheduled`, `running`, `passed`, `failing`, `failed`, `blocked`, `canceling`, `canceled`, `skipped`, `not_run`; `finished` is a query shortcut for `passed|failed|blocked|canceled`. Timestamps `created_at → scheduled_at → started_at → finished_at`; **a terminal build can return to a non-terminal state when a failed job is retried** (before maximum lifetime). Job states include `blocked`, `blocked_failed`, `unblocked`, `unblocked_failed`, `timing_out`, `timed_out`, `expired`, `broken`, `skipped` with explicit progression table. [Defining your pipeline steps](https://buildkite.com/docs/pipelines/configure/defining-steps); [Block step](https://buildkite.com/docs/pipelines/configure/step-types/block-step) (undated; retrieved 2026-12).
- **Jira workflows**: statuses + one-way transitions; loop transitions (same status) exist for screens/actions; workflow schemes map workflows to work types and spaces. [Understand workflows](https://support.atlassian.com/jira-cloud-administration/docs/work-with-issue-workflows/) (undated; retrieved 2026-12).
- **Retry/backoff & escalation thresholds**:
  - Temporal: Activity default `InitialInterval=1s`, `BackoffCoefficient=2.0`, `MaximumInterval=100×InitialInterval`, `MaximumAttempts=∞` (0=unlimited; 1=no retries); formula `min(InitialInterval × BackoffCoefficient^retry_number, MaximumInterval)`; Workflows do **not** retry by default; use `non_retryable=True` `ApplicationError` for permanent failures; per-error next retry delay override. [Retry Policy](https://docs.temporal.io/encyclopedia/retry-policies) (2026-09-15).
  - DBOS step defaults: `retries_allowed=False`, `max_attempts=3`, `interval_seconds=1.0`, `backoff_rate=2.0`, `max_interval_seconds=3600`; `should_retry` predicate; `durable_retries=True` checkpoints attempts. [Steps](https://docs.dbos.dev/python/tutorials/step-tutorial).
  - Step Functions: `IntervalSeconds=1`, `MaxAttempts=3` (**retries, excluding initial attempt** — contrast Temporal's total attempts), `BackoffRate=2.0`, optional `MaxDelaySeconds`, `JitterStrategy` `FULL|NONE`; `Catch` checked after `Retry` exhausted. [Handling errors](https://docs.aws.amazon.com/step-functions/latest/dg/concepts-error-handling.html).

### 4. Multi-approver / k-of-n quorum patterns

- No fetched durable-engine doc publishes a turnkey "k-of-n quorum" recipe; documented building blocks are:
  - **Temporal**: `@workflow.signal` collecting `MultiLevelApprovalData(level, approver, decision, comments)` with serial `required_levels` loop and per-level timeout + early veto (sequential chain, not parallel quorum). [Approval Pattern](https://docs.temporal.io/design-patterns/approval) (2026-12-09). The official AI Cookbook HITL README lists "multiple approvers with voting" only as an **extension idea**, not implemented code. [ai-cookbook HITL README](https://github.com/temporalio/ai-cookbook/blob/main/agents/human_in_the_loop_python/README.md) (undated; retrieved 2026-12).
  - **GitHub rulesets**: per-team `0..10` required approvals across up to 15 teams with path patterns (multiple independent k-of-n rules). [Available rules](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets).
  - **GitLab**: `approvals_required` up to 100 over an eligible-approver set, with one vote counting toward multiple rules. [MR approval rules](https://docs.gitlab.com/user/project/merge_requests/approvals/rules/).
  - **Inngest**: `step.subscribe` inbox aggregating distinct event streams, or an external vote table emitting a single correlated `approval/quorum-reached` event matched by `requestId`; note `waitForEvent` returns one event, so `Promise.all` over multiple waits requires *all* approvers and losing parallel waits stay active until timeout. [step.subscribe](https://www.inngest.com/docs/durable-execution/primitives/step-subscribe); [step.waitForEvent](https://www.inngest.com/docs/durable-execution/primitives/step-waitforevent).
  - **Restate**: repeated resolutions of one named signal (`await ctx.signal("steer")` in a loop) or `restate.select` racing signal vs timer. [Signals and external events](https://docs.restate.dev/develop/python/external-events); [Human approval](https://docs.restate.dev/harness/human-approval).

## Fit assessment for espec

*The following is design synthesis grounded in the cited patterns, not a quoted external fact.*

**Gate mapping (single-approver MVP)**

| Gate | Durable primitive | Decision payload | Timeout policy |
|---|---|---|---|
| PlanGate | `@workflow.update` + `@validator` (Temporal) / `ctx.signal` (Restate) / `DBOS.recv("approval", suspend=True)` / `step.waitForEvent` | `{gate: "PLAN", approver, decision, comments, timestamp, plan_hash}` | 4h → escalate; second 4h → auto-reject (Inngest/Temporal escalation pattern) |
| RedGate | Same primitive, keyed by `attempt_id` | `{..., red_run_id, expected_failure_reason, observed_failure_signature}` | Auto-reject on timeout; wrong-reason red is a rejection → feedback into plan/RED cycle |
| ProveGate | Same primitive, gated on no-agent verification pass | `{..., proof_hash, verifier_run_id, no_agent_result}` | Auto-reject on timeout; failure → PROVE→GREEN feedback loop |

- Use **Update with validator** (not Signal) for gate decisions in the MVP: it rejects invalid payloads, unauthorized approvers, stale `artifact_hash`, and duplicate votes *before* writing to Event History ([Temporal message passing](https://docs.temporal.io/encyclopedia/workflow-message-passing), 2026-12-17). Keep `@workflow.query` (or DBOS `set_event`, Buildkite `blocked` status) as the read-only approval-queue projection. Keep Signal for fire-and-forget notifications/escalation reminders.
- Every gate decision must carry **NIST §03.03.02 fields** (event type, when, where, source, outcome, identity) plus `artifact_hash`/version — mimicking GitHub's stale-review dismissal and GitLab's `patch-id` reset so approvals cannot be silently reused after the plan/RED tests/proof change ([NIST](https://nvlpubs.nist.gov/nistpubs/SpecialPublications/800-171r3/NIST.SP.800-171r3.html), [GitHub rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets), [GitLab settings](https://docs.gitlab.com/user/project/merge_requests/approvals/settings/)). Append-only event log; corrections are new events, never edits.

**Design now for multi-approver / quorum / escalation later**
- Store a `GatePolicy` object rather than a boolean: `{ quorum_k, eligible_approvers, allow_self_approval, veto_policy, timeout_ms, escalation_chain, invalidation_key }`. MVP instantiates `k=1`; no workflow logic changes for `k>1`.
- Accumulate votes in a durable map `votes: dict[approver_id, GateDecision]` (Temporal workflow state / Restate Virtual Object state / DBOS messages), deduplicated by `approver_id` and correlated by `(job_id, gate_id, attempt_id)` — following GitLab's "one vote counts per rule" and Inngest's `match: "data.approvalId"` correlation.
- Express the transition condition as a **pure synchronous guard** (XState-style `quorumReached && noVeto`), evaluated on each vote or timeout; expose partial quorum via Query/API. This avoids inventing ad-hoc state checks and directly supports "any-one-of-code-owners" (GitHub) or "2-of-3" rules.
- Model escalation as an explicit ordered list of `(reviewer_set, timeout)` pairs with a terminal policy `auto_reject | auto_approve | hold`, using Temporal's escalating-approval loop or PagerDuty's rule-snapshot semantics (freeze policy at gate creation so mid-flight policy edits do not change in-flight gates).

**Cleanest `JobTask` lifecycle: RED→GREEN→PROVE with failure feedback**
- Adopt **GitHub check-runs' two-axis model**: `status = queued | in_progress | waiting_for_gate | completed` and `conclusion = success | failure | action_required | timed_out | cancelled | stale` (the latter only when `status=completed`). This prevents overloading "blocked" with both lifecycle and outcome; `action_required` maps exactly onto a pending human gate ([check runs](https://docs.github.com/en/rest/checks/runs)).
- Combine with **Buildkite's `blocked` + `blocked_state`** for human gates (`blocked_state=failed` for PlanGate/RedGate/ProveGate so CI remains non-green while awaiting approval, matching Buildkite's GitHub-check mapping) and **Jira's explicit one-way + loop transitions** so `PROVE_FAILED → GREEN_FIX` is a named transition carrying `FailureFeedback`, not an implicit state reset. Note Buildkite explicitly supports retry moving a terminal build back to non-terminal before max lifetime — use that for bounded retries, not for unbounded agent loops.
- Separate two retry loops:
  1. **Mechanical retries** (tool/LLM/verifier flakiness): bounded exponential backoff `InitialInterval=1s, BackoffCoefficient=2.0, MaxInterval≤100s, max_attempts=3–5`, `non_retryable` on validation errors; use `durable_retries` for long windows. ([Temporal](https://docs.temporal.io/encyclopedia/retry-policies), [DBOS](https://docs.dbos.dev/python/tutorials/step-tutorial), [Step Functions](https://docs.aws.amazon.com/step-functions/latest/dg/concepts-error-handling.html) — note the attempt-count semantics differ).
  2. **Agent PROVE→GREEN iteration loop**: explicit `iteration` counter in durable workflow state, `FailureFeedback` (test output, verifier verdict, human rejection comments) passed as transition input, capped at `max_iterations` then transition to `escalate_to_human` gate (Inngest's tool-loop pattern with `iterations < 20` and rejection injected as tool feedback is a close precedent: [HITL](https://www.inngest.com/docs/durable-execution/durable-agents/human-in-the-loop); Temporal's KEEP/EDIT loop is the other: [HITL tutorial](https://learn.temporal.io/tutorials/ai/building-durable-ai-applications/human-in-the-loop/)).

```text
# Proposed JobTask state machine (synthesis; status × conclusion axes from GitHub check runs)
PLAN_DRAFT ──> PLAN_GATE[blocked] ──approve──> RED_RUN ──red_fails_for_right_reason──> RED_GATE[blocked]
                    │ reject/timeout                         │ wrong_reason / red_passes / timeout
                    └──────────> ESCALATE                    └──> PLAN_REVISE (feedback) ──> PLAN_DRAFT
RED_GATE ──approve──> GREEN_RUN ──> PROVE_RUN ──> NO_AGENT_VERIFY ──> PROVE_GATE[blocked]
                                       │ prove_failed            │ approve
                                       └──> GREEN_FIX(FailureFeedback) ──> GREEN_RUN (iteration++, cap→ESCALATE)
PROVE_GATE ──approve──> COMPLETED(success)
       └──reject/timeout──> GREEN_FIX(FailureFeedback)
```

**Engine trade-offs**: Temporal is the strongest fit for `espec` because Update-with-validator gives pre-history rejection of stale/unauthorized gate decisions and its Approval Pattern explicitly covers timeout→escalation→auto-reject with structured metadata. Restate's Virtual Objects + `restate.select` are the cleanest if you want low-overhead FaaS suspension and stateful per-job objects, but lack a documented pre-acceptance validator equivalent. DBOS is simplest if the harness already lives in a Python/Postgres stack (`recv(suspend=True)` + `set_event` inbox). Inngest's `waitForEvent` is easy for event-driven gate delivery, but the documented "wait must be registered before notification" and lingering losing waits in parallel races are real correctness hazards. AWS Step Functions `.waitForTaskToken` is viable only for Standard workflows, same-account callbacks, and ≤1-year gates. XState is best used **as the pure, testable state-machine specification layer** (guards/final states/persistence snapshots) on top of a durable engine, not as the durability substrate itself.

## Open questions

1. **No authoritative k-of-n quorum recipe in any fetched durable-engine doc**: Temporal's published Approval Pattern is single-decision or serial multi-level; GitHub/GitLab publish k-of-n configs but not a durable-engine implementation. Any parallel-quorum code must be treated as a design derived from documented primitives, not verified prior art.
2. **Publication dates missing on most vendor docs**: Restate, DBOS, Inngest, XState, AWS Step Functions, GitHub/GitLab/Buildkite/Jira/PagerDuty pages carry no explicit publish/update date on page (retrieved 2026-12). Temporal (2026-12-17, 2026-12-09, 2026-09-15), Azure (2026-11-29), and NIST (May 2024) are dated. Verify freshness of undated pages before committing to API details.
3. **Context7 tools were unavailable in this environment** (`resolve-library-id`/`query-docs` not exposed); library docs were verified directly against official sites instead.
4. **Grafana approval workflow**: search found RBAC/resource-permission docs only, no built-in approval workflow or approval queue ([Grafana RBAC](https://grafana.com/docs/grafana/latest/administration/roles-and-permissions/access-control/), undated). Treat "Grafana approval flow" as unverified; use GitHub/GitLab/Buildkite as the approval-queue prior art instead.
5. **Unverified specifics for espec implementation**: Temporal Cloud per-workflow Update concurrency limits, Restate workflow retention configuration details, Inngest step/state platform limits, and exact `SendTaskFailure` error propagation from `.waitForTaskToken` — check current vendor limits pages before setting gate timeouts or vote counts.
6. **Audit compliance scope**: whether `espec` gates fall under 21 CFR Part 11 / NIST 800-171 is unspecified; GitLab's re-authentication setting is documented as enabling a Part 11-style e-signature, but full compliance requires legal/regulatory validation beyond these docs.
