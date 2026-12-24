# Phase 2 — Structured Interview (session handoff)

**You are starting a session with a clean context.** This document is self-contained. Execute it end to end.

## Context

We are defining **espec** — an "Executable Specification" harness that mechanically enforces agent-workflow rules. The owner wrote the initial intent in `docs/OVERVIEW.md` (read it first, in full — it is read-only). Phase 1 produced an evidence base in `docs/research/` (start with `docs/research/INDEX.md`). The owner's own reference material from a past project is at:

- `/Users/aleksrdvn/Projects/lt-api/docs/spec/gherkin-style.md`
- `/Users/aleksrdvn/Projects/lt-api/docs/spec/features/game/ride_lifecycle.feature`
- `/Users/aleksrdvn/Projects/lt-api/docs/spec/rules.schema.md`
- `/Users/aleksrdvn/Projects/lt-api/docs/spec/rules/game/R-GAME-001.md`
- `/Users/aleksrdvn/Projects/lt-api/docs/spec/steps_ride_test.go`

Read all of these before asking anything.

## Mission

Produce **`docs/PROJECT.md`** — the definitive product/project requirements document — by interviewing the owner **one question at a time**, challenging everything in the overview, and recording every decision as owner-approved.

## Interview protocol (strict)

1. **One question per turn.** Never batch. Each turn:
   - state the topic and why it matters,
   - present the options found in research (with sources/dates from `docs/research/`),
   - give YOUR recommendation with rationale, including a challenge where warranted,
   - ask exactly one decision-forcing question.
2. **Back questions with evidence.** Before asking about a topic, re-read the relevant `docs/research/` file. If evidence is missing, dispatch a `researcher` subagent to fill the gap BEFORE asking (researchers are the only web path; scouts are read-only recon; workers write all files — you never write files yourself).
3. **Record decisions continuously.** After each answered question, dispatch a `worker` to update `docs/PROJECT.md`. Re-read `docs/PROJECT.md` before composing the next question so you never lose state.
4. **Silence is not approval.** If the owner is vague, propose a default with rationale and ask for explicit confirm/reject.
5. **Challenge, don't obey.** The owner explicitly asked to be challenged. Where the overview looks underspecified, contradictory, or risky, say so and force a decision.
6. **Work the question bank top to bottom, adapting** — don't ask verbatim; skip resolved items, add new ones as they emerge. When the bank and the challenge list are exhausted, draft the final `docs/PROJECT.md` and ask for sign-off.

## Question bank (topics to resolve, in priority order)

1. **Identity & audience.** Is espec an internal tool, an OSS product, or both? Target users (solo dev, team, agency)? Does the harness itself live in this repo as a TS package on the pi ecosystem?
2. **MVP cut.** Which parts are MVP vs post-MVP: TUI-only clients? PROVE + Promote in MVP? remote (Cloudflare DO) spawning in MVP? kits/recipes? multi-workspace?
3. **Git & concurrency model** — likely the biggest unresolved hole. How do parallel JobTasks avoid clobbering `./src`? Worktree-per-job? branch-per-job? Does GREEN commit? What does PromoteTask actually merge, into what, with whose review? What happens on conflict?
4. **"Fail for the right reason" — mechanically validated or human-validated?** Candidates from research (e.g. mutation testing, rule-ID coverage in failure messages, human review of the RED summary). What exactly does the RedGate human approve?
5. **RED/GREEN contract problem.** GREEN can't see how tests are written but src must satisfy them. Who defines interfaces/type stubs/contracts — does RED generate scaffolding? Does GREEN run the read-only spec inside its sandbox? How are clean failure messages guaranteed to be meaningful to GREEN?
6. **GREEN↔PROVE failure loop control.** Max retries before human escalation? Budget caps (tokens/cost/time)? What summary does PROVE hand back to GREEN?
7. **Rules schema.** Frontmatter fields (module, entity, authority, scope, mechanism, enforcement, verification…?) — decide the actual RuleSchema, and the traceability model: rule ID ↔ feature block ↔ test file ↔ PROVE check. Is traceability mechanically enforced (e.g. every rule ID must appear in a test)?
8. **Knowledge base.** Where does it live, what format, who curates it, how does Librarian access it, what about secrets/PII inside it?
9. **PlanDoc lifecycle.** Frozen plans; mid-job change requests (abort? new PlanDoc version?); JobTask restart after crash — what exactly does durability guarantee? Is human state (gates) also durable?
10. **Sandbox topology.** Local sbx default with remote DO option? What runs on host vs in sandbox — overview says checks are "configured on host": are `checks.red` / `verify_green` / `prove` executed inside the conversation sandbox, on host, or in a third "prove sandbox"? Mount semantics: can GREEN's sandbox really get read-only `./spec` and writable `./src` simultaneously?
11. **Storage & audit.** SQLite per workspace — single user assumed? What history/audit trail must exist (plan versions, gate approvals, PROVE runs)?
12. **Approvals & roles.** Single human? Multiple approvers/roles post-MVP? Abort semantics at every state; rollback after bad Promote?
13. **Naming & surface.** "espec" name check (collisions?), CLI verb set, config file schema for `espec.json` (validate it with a schema), `./plan` vs `./.espec` vs `./spec` directory layout.
14. **Kits/recipes (post-MVP).** Name, scope, distribution (npm packages?), what typescript-kit/go-kit actually install.
15. **Edge cases walkthrough** (below) — resolve each.

## Challenge list — holes spotted in the first read of the overview (walk through ALL of these)

- **Parallel jobs, one repo.** Many JobTasks in parallel on the same working tree is a direct contradiction unless each job gets its own git worktree/branch/copy. The overview hand-waves this ("we can discuss").
- **"Fail for the right reason" is asserted, never verified.** What stops RED from writing trivially failing tests, or tests that fail for the wrong reason? This is the core quality lever of the whole system and it's currently a hope.
- **GREEN's blind spot.** GREEN sees read-only spec but cannot write scaffolding/contracts; who owns types/interfaces the tests compile against? In typed languages RED tests won't even compile against non-existent src — is a compile failure "red for the right reason"?
- **Pre-existing tests in ./spec.** Real repos already have test suites. Does RED own all of `./spec` including legacy tests? Migration story for existing repos?
- **GREEN "claims" done.** The claim/prove split is good, but nothing stops GREEN claiming done after a shallow pass; the PROVE→GREEN loop needs a bounded retry + escalation policy or it can spin forever and burn budget.
- **Human in PLAN and RED is on the critical path.** What happens when a gate sits unapproved for days — do sandboxes/snapshots stay warm? Cost? Timeouts?
- **PlanDoc freezing vs reality.** Requirements change mid-job. Abort-and-replan is the only path in the overview — is that acceptable for the MVP? What about a small in-flight change policy?
- **Host-configured checks trust model.** `checks.red` / `prove` run on host with host env — secrets, DB access. Is that acceptable for GREEN (which "physically can't reach" spec but might reach host env via its sandbox)?
- **Two agents, two sandboxes, one job** — latency and state sync: RED writes `./spec`, GREEN reads it; who copies spec into GREEN's sandbox, when, and is it the frozen RED-approved version?
- **The Librarian/Researcher/Scout/Worker taxonomy.** Scout and Worker overlap with pi's existing subagent types — are we re-implementing or configuring? Which of these are actually needed in MVP (Librarian presumes a knowledge base that may not exist yet)?
- **Workspace scoping.** `espec --workspace ./path` implies multi-project/monorepo support — is that MVP? `espec init` in a monorepo — where do plan/spec/src roots live?
- **PROVE runs "no agent"** — but someone must interpret a PROVE failure into a GREEN-restart brief. Who writes that summary — a script, or a trivial non-writing agent?
- **Feature files go to domain experts for review** — is there a mechanical link from Gherkin blocks to rule docs so review comments can be traced back?
- **SQLite "local storage"** vs remote DO spawning — remote jobs need state remote too; where does the truth live when both exist?
- **Naming: "espec" is a common spec-tooling word** (check collisions during interview with a researcher brief if needed).

## Deliverable: `docs/PROJECT.md` required structure

Dispatch a `worker` to maintain it continuously; final draft at the end:

1. Overview & problem statement (owner-approved wording)
2. Goals / Non-goals
3. Users & personas
4. Glossary (PlanDoc, Feature, Rule, JobTask, gates, checks, kits…)
5. System architecture (harness components, clients, storage)
6. Workflow state machines (PlanTask, JobTask incl. GREEN↔PROVE loop with retry/escalation)
7. Document formats: PlanDoc, `.feature`, Rule frontmatter schema, traceability model
8. CLI & TUI specification (commands, dashboard tabs, approval UX)
9. Configuration: `espec.json` schema
10. Sandbox & git policy (topology, mounts, worktrees/branches, PromoteTask semantics)
11. Failure & edge-case catalogue (from the challenge list + anything raised in interview — each with resolution)
12. MVP scope (explicit in/out list)
13. Post-MVP roadmap sketch
14. Open items (explicitly unresolved, with owner's disposition)

## Acceptance criteria (verify before ending)

- [ ] Every claim/feature in `docs/OVERVIEW.md` is either confirmed, changed (rationale recorded), or dropped in `docs/PROJECT.md`.
- [ ] The entire challenge list above is resolved with owner decisions or explicitly parked as open items.
- [ ] Edge-case catalogue has ≥ 15 resolved items covering at least: parallel jobs, RED quality, GREEN blind spot, failure loops, gate timeouts, mid-job changes, existing-repo migration, secrets.
- [ ] MVP scope is an explicit list that a third party could scope an implementation from, with no undefined terms.
- [ ] Owner has explicitly signed off on the final `docs/PROJECT.md`.

## Ending the session

Report a summary of decisions, dropped items, and open questions. The owner will start a new session with: `Read ./docs/sessions/PHASE-3-PLAN.md and execute it end to end.`
