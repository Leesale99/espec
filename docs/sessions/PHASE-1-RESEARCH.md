# Phase 1 — Deep Research (session handoff)

**You are starting a session with a clean context.** This document is self-contained. Execute it end to end.

## Context

We are defining **espec** — an "Executable Specification" harness. Read `docs/OVERVIEW.md` first, in full. Condensed intent:

- Move from "rules as markdown suggestions to agents" to "rules as mechanically enforced code, verified outside the implementer agent's reach".
- Two parts: (1) a **workflow harness** built on **pi-durable** (durable conversation/task engine from the pi ecosystem) and **Docker MicroVM sandboxes (sbx)**, (2) **executable specifications** owned by each project (BDD/Gherkin tests, unit/integration/e2e, arch tests, fitness functions, linters — under `./spec`).
- Lifecycle: `espec init` generates `espec.json` + `./.espec` (git-ignored, SQLite). **PlanTask** (PLAN conversation → PlanGate → CreateJobTask) co-authors PlanDoc, `.feature` (Gherkin, business language) and per-rule markdown docs. **JobTask** runs **RED** (human+agent co-author failing specs in a sandbox mounted on tests dir, read-only src — tests must "fail for the right reason"), **GREEN** (autonomous implementation in sandbox mounted on src, read-only spec), **PROVE** (host-configured global verification, no agent), gates (**PlanGate**, **RedGate**, **ProveGate**), then **PromoteTask** (e.g. git merge). Subagent types: Librarian (knowledge base), Researcher (web), Scout (codebase recon), Worker (implementation). MVP client: TUI on pi-tui with dashboard + active conversation tabs.
- Owner's reference material from a past project lives locally at:
  - `/Users/aleksrdvn/Projects/lt-api/docs/spec/gherkin-style.md`
  - `/Users/aleksrdvn/Projects/lt-api/docs/spec/features/game/ride_lifecycle.feature`
  - `/Users/aleksrdvn/Projects/lt-api/docs/spec/rules.schema.md`
  - `/Users/aleksrdvn/Projects/lt-api/docs/spec/rules/game/R-GAME-001.md`
  - `/Users/aleksrdvn/Projects/lt-api/internal/spec/steps_ride_test.go`

**Why this phase exists:** the owner explicitly forbids relying on LLM pretrained knowledge for tool/API facts. Every decision in Phases 2–3 must be backed by evidence in `docs/research/`. Later sessions will NOT re-research — if it isn't written here, it doesn't exist.

## Mission

Gather decision-grade knowledge, store it under `docs/research/` (conventions in `docs/research/README.md`), and synthesize `docs/research/INDEX.md`.

## Execution protocol

1. Read `docs/OVERVIEW.md`, `docs/sessions/README.md` (ground rules), and `docs/research/README.md` (output conventions). Follow the orchestration rules: researcher subagent = only web access; scout = read-only local recon; worker = all file writes. You (the orchestrator) never write files yourself.
2. **Local inventory first.** Dispatch a `scout` to inventory local pi resources:
   - `/Users/aleksrdvn/.pi/agent/install/releases/1.11.0/node_modules/@earendil-works/pi-coding-agent/` — `README.md`, `docs/`, `examples/`.
   - Check for locally installed `pi-durable` or other `@earendil-works/*` packages: `/Users/aleksrdvn/.pi/agent/npm/node_modules/`, and `node_modules` dirs under the install path.
   - Search the local filesystem (`~/Projects`) for other repos that use pi-durable or espec-like patterns.
   - Read the owner's lt-api reference files listed above and summarize their structure (they are the seed of the Feature/Rule/test formats).
3. **Parallel web research.** Dispatch `researcher` subagents — batch in parallel where independent — one per topic brief below. Each brief must instruct the researcher: target latest state as of late December 2026; return dense summaries with source URLs and publication/version dates; include code examples where relevant; end with "fit assessment for espec" and "open questions". Researchers return text; then dispatch a `worker` to write each result to its `docs/research/RNN-slug.md` file per the README conventions.
4. **Gap-filling pass.** After all topics land, dispatch a `scout` to review `docs/research/` for contradictions, gaps, and stale sources; run follow-up researcher briefs to fill gaps.
5. **Synthesis.** Dispatch a `worker` to write `docs/research/INDEX.md`: comparison tables (pi-durable vs alternatives; sbx vs alternatives), key takeaways per topic, and a consolidated **Open Questions** list explicitly designed to drive the Phase 2 interview.
6. Verify every planned file exists and meets conventions; report a concise summary to the owner, including the gap report (what could not be verified).

## Research topics (R01–R12)

**R01 — pi-durable core.** Architecture and API as of Dec 2026: tasks, conversations, sleeps, gates/approval waits, durable state documents, subagents, snapshots/persistence (Durable Objects?), client/TUI story, config. Sources: local install first, then `https://github.com/earendil-works/pi/tree/main/packages/durable`. Record the exact package version and anything about remote (Cloudflare DO) vs local spawning.

**R02 — pi-durable examples.** `https://github.com/earendil-works/pi/tree/main/packages/durable/test/examples` — enumerate every example, what pattern it demonstrates, and which ones to copy for: human approval gates, interactive conversations, job/task state machines, clients/dashboards, git integration. If examples exist locally, prefer local reads.

**R03 — pi ecosystem clients.** pi-tui capabilities (tabs, dashboards, live conversation views, keybindings, embedding), the pi agent SDK, extension points. What can the espec TUI realistically build on today? Local docs: `/Users/aleksrdvn/.pi/agent/install/releases/1.11.0/node_modules/@earendil-works/pi-coding-agent/docs/` (see `docs/tui.md`, `docs/sdk.md`, `docs/extensions.md`, `docs/codemode.md`).

**R04 — projects built on pi-durable.** Web/GitHub search for real users and projects on top of pi-durable (and adjacent pi packages). What did they build, what problems hit them, what patterns emerged. Also look for write-ups/talks/posts by earendil-works.

**R05 — Docker MicroVM sandboxes (sbx).** State as of late 2026: what "sbx" is today (Docker Desktop sandboxing / sbx CLI), how to script it: building sandbox images, mounting host dirs (read-only vs read-write), running local vs remote/cloud, resource limits, network/egress isolation, snapshotting, CI/headless usage, pricing/limits. Exact current commands and flags — we will build mount-per-conversation sandboxes on this.

**R06 — sbx alternatives.** E2B, Cloudflare Sandbox (Durable Objects-based), Modal, Fly Machines, Firecracker, gVisor, Kata Containers, Daytona, Nucleus, and anything newer. Compare on: local+remote execution, directory mounts ro/rw, image customization, startup latency, cost, automation-friendliness. Deliver a comparison table.

**R07 — pi-durable alternatives.** Durable execution/agent-orchestration engines as of late 2026: Temporal, Restate, DBOS, Inngest, Trigger.dev, XState, LangGraph durable execution, agent SDKs with durable threads. Focus: durable conversations with human-in-the-loop gates, long sleeps, subagents, state documents, TUI/HTTP clients. Deliver a comparison table and a "is pi-durable actually the right base?" assessment.

**R08 — executable specification tooling.** BDD ecosystems (Cucumber family, Gauge, SpecFlow; Gherkin tooling per language), architecture/fitness tests (ArchUnit, dependency-cruiser, ts-arch, Go arch test libs), mutation testing (Stryker, go-mutesting etc.) as a candidate mechanism to mechanically validate "tests fail for the right reason", UI-level spec testing (Playwright + BDD). What's current and maintained as of Dec 2026.

**R09 — spec-driven development with agents.** The 2025–2026 wave: GitHub Spec Kit, Kiro (AWS), OpenSpec, Tesseral, and similar "spec → plan → tasks → implement" harnesses; any "agentic TDD" / RED-GREEN agent workflows; research/blog findings on separating the test-writing agent from the implementation agent. What worked, what failed, what's hype. Deliver a comparison of their spec formats and gate models against ours.

**R10 — mechanical enforcement & agent guardrails.** Hook systems (Claude Code hooks and equivalents), file-boundary/permission enforcement, deny-rules as code, "prove it" verification patterns outside the agent loop, eval harnesses that mechanically check agent output. We want prior art for enforcing that GREEN physically cannot touch `./spec`.

**R11 — human-in-the-loop workflow patterns.** Approval queues, gate state machines, multi-approver flows, audit trails, timeout/escalation policies in durable workflow engines; job lifecycle state machines worth copying (including failure loops and retry policies).

**R12 — git-centric task automation.** Worktree-per-task, branch-per-job, merge automation tools/patterns (graphite, gh-ost-style flows, AI PR automation), handling parallel jobs touching the same repo, conflict policies. Deliver a recommended default model for espec's PromoteTask + parallel JobTasks.

## Rules for researchers (embed in every brief)

- No claims from pretrained memory: every external fact needs a source URL and a date. If unverifiable, output it under "Open questions" instead.
- Prefer sources from 2026; explicitly mark anything older as potentially stale.
- Density over volume: 200–600 lines per file, decision-grade summaries, not raw dumps.

## Acceptance criteria (verify before ending the session)

- [ ] `docs/research/` contains R01–R12 files, each with Summary / Facts with sources / Fit assessment / Open questions.
- [ ] `docs/research/INDEX.md` exists with: two comparison tables (durable-engine alternatives, sandbox alternatives), per-topic takeaways, consolidated open-questions list for Phase 2.
- [ ] lt-api reference files summarized into a research file (formats for Feature/Rule/test docs).
- [ ] Gap report delivered to the owner (topics or facts that could not be verified as of late 2026).
- [ ] No product decisions made — evidence only.

## Ending the session

Report the summary and gap report to the owner. The owner will start a new session with: `Read ./docs/sessions/PHASE-2-INTERVIEW.md and execute it end to end. Interview me one question at a time.`
