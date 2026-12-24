# Phase 2 — Interview STATE (fresh-session handoff, self-contained)

**You are starting a session with a clean context.** This document is self-contained. Execute it end to end.

---

## CURRENT STATUS (read this first)

**ARCHITECTURE ROUND IN PROGRESS — D18, D19, D20 are owner-approved; the NEXT decision is D21 Storage.**

- **The next session starts with exactly:**
  `Read ./docs/sessions/PHASE-2-STATE.md and execute it end to end.`
- `docs/sessions/PHASE-2-ARCHITECTURE.md` remains authoritative for the architecture agenda, protocol, session challenge list, and acceptance criteria — but **its researcher-first step is COMPLETE** (R24 persisted, indexed, and cited). **Do NOT repeat the initial researcher dispatch** unless a new, specific evidence gap emerges; if one does, dispatch a focused researcher and persist findings as a new `RNN` or an addendum to R24.
- Do not restart or re-litigate the architecture round from the beginning. D17–D20 are settled; continue from D21.
- **The architecture round is NOT complete:** D21–D27 remain, full-grain §5 is not written, the final 14-section PROJECT.md restructure is not done, and the owner has not signed off.

---

## Read first (in order)

1. **This file** (`docs/sessions/PHASE-2-STATE.md`) — live state and exact next action.
2. `docs/sessions/PHASE-2-ARCHITECTURE.md` — authoritative for the **remaining** protocol, agenda, challenge list, and architecture acceptance criteria (skip/ignore its now-complete researcher-first step).
3. `docs/PROJECT.md` — all decisions D1–D20. Read **in full before composing any question**; **re-read before every question**.
4. `docs/research/INDEX.md` — evidence map; then the relevant topic files before each decision, especially **R24** and **R01, R03, R06, R07, R11, R19, R23** as relevant to the item at hand.
5. `docs/OVERVIEW.md` — owner intent (**read-only background**).

`docs/sessions/PHASE-2-INTERVIEW.md` defines the original interview mission, the §Deliverable 14-section structure, and the final Phase-2 acceptance criteria; consult it for the final restructure. `docs/sessions/PHASE-2-ARCHITECTURE.md` defines the architecture session's acceptance criteria.

---

## Architecture round — research status (COMPLETE for initial dispatch)

- **`docs/research/R24-architecture-plugins.md` is persisted and indexed** in `docs/research/INDEX.md` (focused re-verification **2026-12-28** against **pi-durable 1.11.0** and pi coding-agent extensions docs).
- **Key constraints established by R24 (verified against pi-durable 1.11.0):**
  - `HarnessOptions.env` is **conversation-keyed, not phase-keyed**: `(target: { conversationId, cwd?, read }, context) => ExecutionEnv`. Per-phase sandbox/mount selection must read a conversation-scoped app document via `target.read` or run through host-owned tool execution.
  - `ToolExecutionApi.env` is a **property** (the resulting `ExecutionEnv`), **not a hook**; the only env hook is `HarnessOptions.env`.
  - `onRunEnd` is **observe-only and not crash-durable** (called one microtask after the ending commit, never awaited, not redelivered on crash). Durable post-run work belongs in `afterRun` (returns `hookTask()` tasks).
  - **Extensions/adapters run with process-level trust** (in-process, full OS permissions; pi-durable's `Registry` is host-owned with no trust layer; "catalogue entries and permission descriptions are not a sandbox"). **Config-only kits and trusted host-registered adapters are the supported pattern**; capability flags are not a security boundary.
  - `ToolRegistration.subject()` is **nested-call UI metadata** (capped 1024 chars, settled nested calls only), **not test-report input** for report adapters.
  - Wider evidence: comparable local-first tools split manifest+process isolation (VS Code), in-process hook hosts (pytest/ESLint/Biome), and subprocess protocols (git/LSP); late-2026 agent harnesses converge on config-files + hooks + trust gates, not capability-sandboxed in-process plug-ins.
- R24 open questions are recorded in the file (trust mechanism, extension docs, etc.); no unresolved item blocks D21–D27.

---

## Architecture decisions recorded (owner-approved)

Full text with evidence lives in `docs/PROJECT.md`.

- **D17 — Workflow decomposition:** **two task kinds on one shared core substrate.** PlanTask and JobTask remain separate root task types with a physical 1:1 frozen-PlanDoc boundary (hash-verified at every gate), sharing one substrate (gate signal/decision machinery, audit ledger, retry/iteration counters, SandboxBackend, lifecycle verb framework). R11's single state machine is a **derived aggregate view** only. Binding gate naming: **PlanGate** (inside PlanTask), **RedGate** (post-RED), **ProveGate** (post-PROVE). Phase vocabulary: "Task" reserved for PlanTask/JobTask; internal steps are phases (PlanTask: PLAN → PlanGate → CREATE_JOB; JobTask: RED → RedGate → GREEN → PROVE → ProveGate → PROMOTE). Substrate is **CORE** (never a plug-in).
- **D18 — SandboxBackend (Option A):** espec-owned minimal backend-neutral port with **trusted host-registered adapters**; core computes/freezes mount topology, adapters are translation only. Interface: `create(spec)`, `exec(session, request)`, `stop(session)`, `ensureRunning(ref)`, `destroy(ref)`. `stop` confirms stopped state (may be stop-as-destroy); `ensureRunning` warm-resumes or cold-boots. `SandboxSpec` = espec conversation ID, phase, frozen mount topology, pinned image/template, network policy. `ExecRequest` carries D12 durable exec-session ID (reissue reaps stale processes). Pi bridge via conversation-scoped `HarnessOptions.env` + conversation-scoped app doc for phase/mount descriptors. **Snapshot demoted** (not in interface; no approved behavior uses it). **MVP default/fallbacks unchanged:** Docker `sbx` v0.57.0 SDK-first with CLI fallback; microsandbox v0.8.7 first fallback; BoxLite v0.17.3 second. Config selects adapter ID only; cannot load executable code. OUT of core: backend SDKs/CLIs, image/template caching, mount/network translation, VM process management, warm/cold mechanics, stop-as-destroy, stale-process reaping. Rejected: pi-durable `ExecutionEnv` as espec port; out-of-process protocol for MVP.
- **D19 — Check runner (Option A):** check orchestration is **core-owned** with two narrow adapter edges: `HostCommandExecutor` (start host commands) and `CheckEvidenceReader` (normalize raw results). Core interface `CheckRunner { runAgent(AgentCheckRequest): Promise<CheckRun>; runHost(HostCheckRequest): Promise<CheckRun> }`. Core binds agent calls to phase (RED → `checks.red` only; GREEN → `checks.green` only; `checks.prove` has no agent-facing tool; promote is outside `CheckRunner` and belongs to the Git/promotion architecture). Only strict-validated configured commands run; agent supplies allowed scope only — never command, cwd, env, or executable. Core owns success + D6 failure classes (`errored`/`test-failure`/`spec-defect`), deterministic classification, retry policy (**1s→2s→4s, max 3 attempts** for host-run infra errors, never burn a GREEN iteration, escalate when exhausted), audit under one durable check-run identity, and separate red-assertion vs red-compile digest classes. Same stream to agent and gate; raw result retained for evidence readers. **MVP adapter:** `LocalCommandExecutor` only required executor (worktree cwd, host env/credentials, process groups, cancellation, stdout/stderr); remote executor post-MVP. Structured readers come from D20 registry; fallback reader = process status + stdout/stderr with no language knowledge in core. OUT of core: OS spawn/reaping, shell/argv, env construction, checker installation, command text, scope-to-CLI translation, runner regexes/report parsing, language diagnostics.
- **D20 — Report adapters (Option A):** one `ReportAdapter` port extending `CheckEvidenceReader` with `readonly id: string` and `read(result: RawCheckResult): Promise<CheckEvidence>`. Adapters **normalize evidence only**; core computes D6 outcomes, red classifications, digests, coverage flags, and RedGate preconditions. `CheckEvidence` carries process termination/timeout, runner started/executed tests, normalized failures (stable test identity, optional file/location, rule IDs, excerpt), red-assertion/red-compile/generic failure evidence incl. adapter-extracted missing-symbol facts, adapter ID, report-format version, nonfatal diagnostics. Adapters never decide coverage, approve redness, select retries, or route jobs. Rejected: finished digest/classification per adapter (policy divergence); stdout-only universal parser (loses R19 metadata, regex bloat in core). **MVP adapters:** first structured adapter = **Vitest JSON tags/meta** (TS dogfooding / first future kit); fallback = process/stdout/stderr reader incl. existing rule-ID and missing-symbol conventions; other R19 formats join registry without core changes. Trusted host-registered adapters selected by strict config or kit output; no repo auto-discovery of executable adapters. **Golden fixtures required per structured adapter** (pass/fail/compile-red/malformed/truncated/version-drift). **Malformed declared report** (selected structured adapter + missing/malformed/truncated report) = evidence/adapter error, **not a silent stdout verdict**; stdout fallback only when no usable structured report was declared; diagnostics preserved in evidence/audit. OUT of core: JSON/XML/NDJSON parsers, report locations, runner versions, tag/meta joins, stdout regexes, per-language missing-symbol extraction. `ToolRegistration.subject()` excluded (nested-call UI metadata).

#### Earlier architecture context (already decided)

- **D16 — First principle:** "the harness stays pure" — SMALL CORE, ports & adapters, plug-in architecture wherever a boundary exists. One dedicated architecture round before final restructure (this round).
- **Q15 / E1–E24:** edge-case catalogue owner-approved 2026-12-24; currently marked approved in PROJECT.md as `## §11 DRAFT`; lands as §11 at the final restructure.

---

## Remaining architecture agenda — EXACT ORDER (next decisions)

Continue from **D21**; record each as `### Dn — title (owner-approved)` in `docs/PROJECT.md` via a worker after owner approval.

1. **D21 — Storage:** D11 two stores (pi-durable engine storage + espec-owned append-only `audit.db`). Is storage a port? What exactly is core? Interface sketch, MVP adapter/default/fallbacks, explicit OUT-of-core list (or explicit park with disposition).
2. **D22 — Git layer:** D3/D12 worktrees, per-subtask settlement commits, gate-boundary commits, archive tags, promote presets. Interface sketch, MVP adapter/default/fallbacks, explicit OUT-of-core list (or explicit park with disposition).
3. **D23 — Conversation/subagent configuration:** D8 pi-durable child-conversation patterns as configuration, never reimplementation. Interface sketch, MVP adapter/default/fallbacks, explicit OUT-of-core list (or explicit park with disposition).
4. **D24 — TUI client:** R03/D2 standalone pi-tui app over watch/transcript APIs as a client port. Interface sketch, MVP adapter/default/fallbacks, explicit OUT-of-core list (or explicit park with disposition).
5. **D25 — Kits:** D15 config+scaffolding plug-ins over the generic core; config-only vs code loading/trust per R24. Interface sketch, MVP adapter/default/fallbacks, explicit OUT-of-core list (or explicit park with disposition).
6. **D26 — CLI:** D14 thin shell over a core programmatic API. Interface sketch, MVP adapter/default/fallbacks, explicit OUT-of-core list (or explicit park with disposition).
7. **D27 — Mandatory explicit CORE list:** what can **NEVER** be a plug-in (candidates already signaled: task/gate state machines per D17, hash verification, audit-ledger writes, mount-topology policy, no-agent-PROVE, strict config validation; add/remove only by explicit owner approval).

**For EVERY remaining item (D21–D27)** require: interface sketch; MVP adapter/default/fallbacks; explicit OUT-of-core list **or** explicit park with disposition. No item is done without all three.

**After D27:** verify ALL architecture acceptance criteria in `PHASE-2-ARCHITECTURE.md` **before** starting the restructure. Then:

8. **Full-grain §5** (System architecture) content staged in `docs/PROJECT.md`.
9. **Final `docs/PROJECT.md` restructure** into the 14-section structure defined in `docs/sessions/PHASE-2-INTERVIEW.md` §Deliverable — every decision Dn lands in it; **E1–E24 become §11** (remove the draft section marker only at restructure); verify every `docs/OVERVIEW.md` claim is confirmed/changed/dropped.
10. **Owner sign-off** on the final `docs/PROJECT.md`.

Do **not** claim any of steps 8–10 (or D21–D27) are complete until actually done. After sign-off, Phase 3 starts with `Read ./docs/sessions/PHASE-3-PLAN.md and execute it end to end.`

---

## Architecture protocol (unchanged, binding)

1. **One decision-forcing question per turn.** State the topic and why it matters; present options grounded in `docs/research/` with citations/dates; give YOUR recommendation with rationale; include a challenge where warranted; ask exactly **one** decision-forcing question.
2. **Evidence-backed.** Re-read `docs/PROJECT.md` in full **before every question**, and the relevant `docs/research/` file(s) before each topic. **Do not repeat the R24 researcher dispatch** unless a specific new evidence gap emerges (then dispatch focused researcher; persist via worker).
3. **Record continuously.** After each explicit owner answer, dispatch a `worker` to append `### Dn — title (owner-approved)` to `docs/PROJECT.md`. Re-read PROJECT.md before composing the next question.
4. **Silence is not approval.** Ask for explicit confirm/reject. No proposed default is adopted without owner confirmation.
5. **No silent semantic changes to D1–D16** (nor to approved D17–D20). This round shapes STRUCTURE, not product semantics. If a port design forces a semantic change, stop and ask the owner explicitly.
6. **Challenge core bloat and plug-in trust.** Every "just this once" core addition is a D16 violation; verify code-level plug-ins are not introduced where config-only/host-registered adapters suffice; interface stability vs experimental pi-durable deps (R04).
7. **CLI/TUI are shells:** business logic belongs behind a core API, never in either shell.

---

## Acceptance progress

**Architecture round (per `PHASE-2-ARCHITECTURE.md`):**

- R24 research persisted in `docs/research/` and cited ✅ (2026-12-28, indexed in INDEX.md).
- D18, D19, D20 owner-approved ✅ (each with interface sketch, MVP adapter/default/fallbacks, explicit OUT-of-core list).
- **Pending:** D21–D27 (remaining ports + mandatory explicit CORE list) ❌ not started/done; full-grain §5 content ❌ not written; final 14-section PROJECT.md restructure ❌ not done; owner sign-off ❌ not done.
- No product semantics from D1–D16 intentionally changed (D18's snapshot demotion is interface refinement of an unused sketch; D17 vocabulary amendment only; D18–D20 shape structure, not behavior).

**Phase 2 final criteria (verbatim below)** — only the §11/edge-case catalogue (Q15) is approved; OVERVIEW coverage check and final owner sign-off remain after the restructure.

---

## Prior decisions D1–D16 (history; full text in `docs/PROJECT.md`)

- **D1 — Identity & audience:** personal-first OSS (MIT); owner is first/only MVP user; single TS package in this repo, Node ≥22.19.0, pinned `pi-durable@1.11.0` + `pi-tui@1.11.0`; `sbx` behind a `SandboxBackend` adapter.
- **D2 — MVP cut:** walking skeleton — full local loop (PLAN → RED → RedGate → GREEN → PROVE→GREEN retry → ProveGate → Promote), TUI client. Out: remote/cloud spawning, kits, multi-workspace, HTTP/WebUI, multi-approver quorum, mutation testing at PROVE.
- **D3 — Git & concurrency; checks topology:** branch + worktree per job on host; one fresh sandbox per phase (RED: spec RW / src `:ro`; GREEN: src RW / spec `:ro`); no agent git-write; `checks.{red,green,prove}` + `promote` all host-executed, agents call `run_check`; per-subtask host commits at subagent settlement (idempotent, NO event machinery) + two gate-boundary commits; frozen-spec hash verified by PROVE; `espec_git` read-only tool for agents; PROVE→GREEN retry brief includes failing paths' subtask commits; PROMOTE presets merge-to-main / open-PR, conflicts eject to human.
- **D4 — RED quality:** RED never verifies its own redness; RedGate artifact is host-computed (one `red digest` script: per-rule digest {rule, failing test, excerpt, flags}); single linking convention (rule file stem = ID, @rule: tag in feature, rule ID cited in failing tests); mutation-at-PROVE post-MVP; negative controls dropped; lt-api policy/checker apparatus explicitly NOT ported (owner: too complex).
- **D5 — RED/GREEN contract:** RED keeps ./src read-only (full-repo-RW challenged and rejected); compile-red is valid red when missing-symbol (classified red-compile vs red-assertion); GREEN owns ALL src incl. types/stubs; GREEN runs checks via host run_check; legacy tests stay in place, hash-frozen during GREEN, PROVE hard-refuses tampering; intentional legacy-test changes: RED proposes, host applies at RedGate.
- **D6 — Loop control:** deterministic 3-way check classification (errored→host retry 1s→2s→4s max 3; test-failure→GREEN feedback; spec-defect→back to RED); GREEN↔PROVE max 3 iterations, fresh conversation same worktree; per-iteration 60min wall clock; usage tracked not enforced; cap→ESCALATE gate (continue-with-guidance/abort/return-to-RED); RED↔RedGate rejection loop with feedback; Jev rejected as error classifier (R16 advisory-only).
- **D7 — Requirements capture (the core mechanism):** PlanTask outputs Feature + Rules + Skeleton + PlanDoc (kind-selective: `feature|refactor|infra|deps|config|migration|bugfix`); Skeleton = code-like implementation-intent doc (sites, signatures, data-model deltas, error taxonomy, global constraints, subtask sketch; tiered depth) — evidence: Skeleton Coding −48.4% error; always-on injection into GREEN (Microsoft 0/30 finding); PLAN procedure = harness-owned stage machine (Classify→Ground→Rules→Feature→Skeleton→Freeze review), structural-only stage validation, human semantic at PlanGate; plans at `./plan/[job-slug]/` git-tracked, frozen by PlanGate host commit + hash verification + git recovery; D4 amended: rule↔test binding via runner-native report metadata (R19). Deep research persisted as R18/R19/R20.
- **D8 — Knowledge base & subagent taxonomy:** KB = human-curated plain markdown in `./docs/knowledge/`, referenced by path (`expert-ref` convention, R13); NO Librarian in MVP — PLAN reads KB directly at stage 1 (Ground) and distills into the skeleton Context (R18 delivery finding: injected beats fetched, 0/30); RED/GREEN see only frozen plan artifacts, never live KB; KB is committed repo content = publishable (no secrets/PII — secrets stay host-only per D3/R10); MVP subagents = PLAN/RED conversations + GREEN orchestrator/workers (pi-durable child-conversation patterns 21/22/43, configured not reimplemented); Scout/Researcher/Librarian post-MVP (Researcher gated on Q10 network policy).
- **D9 — PlanDoc lifecycle:** mid-job changes = abort-and-replan only in MVP (D6 loops absorb small corrections; in-flight PlanDoc v2 amendments pre-declared post-MVP); crash contract: durable = PlanDoc/hashes/gate records/counters/transcripts, ephemeral = sandboxes only, resume = state replay + transcript resume + idempotent settlement commits; pi-durable-experimental caveat recorded (R04; D1 pinning mitigates); human gate decisions = durable structured records `{approver, decision, comments, timestamp, artifact_hash}` with hash-keyed auto-invalidation (R11; k=1 instance of quorum-capable shape).
- **D10 — Sandbox details:** Docker `sbx` 0.57.0 stays MVP default behind the `SandboxBackend` adapter — **owner directive: adapter architecture is important; backend choice is a plug-in decision, never an architectural commitment**; microsandbox 0.8.7 first fallback, BoxLite 0.17.3 second. Adversarial boundary-test suite = mandatory Phase-3 acceptance gate per backend (privileged remount, symlink/hardlink escape, `..` traversal from RW primary, single-file `:ro` holdout, root-write) — any failure swaps the default via adapter. Network: deny-all default for every agent sandbox; per-job opt-in allowlist in `espec.json`; MCP off, skills off, SSH forwarding off; resolves D8's dangling Researcher gate (network-dependent subagents post-MVP by construction). Images: one pinned base OCI template per harness version (`sandbox.template`), overridable per project; identical template across GREEN retries.
- **D11 — Storage & audit:** two stores in `./.espec/` — pi-durable's own storage (engine state) + a separate espec-owned append-only `audit.db` (SQLite, stable espec schema — survives pi-durable breaking migrations per R04; events recorded, positions held by engine; disagreement surfaced as bug). Minimum event set: lifecycle transitions w/ D6 counters, gate decisions (D9 record), host checks w/ three-way classification, PROVE runs + retry briefs, promote outcomes (merge SHA), settlement commits, aborts w/ reason+state, hash-verification trips. Single configured approver (k=1 shape); no pruning in MVP.
- **D12 — Gate policy & task verbs (amended twice):** gates hold forever by default; optional per-gate timeout is **notify-only** (never auto-reject/auto-approve — silence is not approval). Verb set: `start` (durable entry + eager git layer, lazy sandbox layer), `stop` (durable paused flag — paused≠crashed, suppresses auto-resume; parks at tool boundary; adapter suspend w/ confirmed-stop API rule + stop-as-destroy fallback for weak backends; within-phase only, fresh-VM-per-phase kept), `resume` (ensureRunning + boundary-continue — single resume path, warm optimization/cold fallback), `abort` (every state; processes killed, sandboxes destroyed, worktree removed, **branch → archive tag** `espec/archived/<job-id>` so D11 audit SHAs stay resolvable; `--purge` opt-in), `cancel` rejected (abort is the only destructive verb; hard-kill = the crash contract). Exec-session reaping rule (crash zombie race handled once in adapter). Rollback after bad promote: git-native + audit discoverability; `espec rollback` post-MVP. Parked: gate fatigue/Jev (R16 verdict). **Post-MPU remote-multiplayer sketch recorded as pre-declared direction** (WebUI, VPS-served, DO granularity open — leans one-DO-per-workspace per R01 single-writer, host-project location open — entangled with cloud no-bind-mounts, remote sandboxes; stopped cloud sandboxes bill nothing — owner-verified 2026-12-23, R05 corrected; **Pi Roam research task parked** for the post-MVP remote design session, not Phase 2).
- **D13 — Product name:** keep `espec` ("for now" — rename window open until first public launch); rejected ~60 rename candidates on R21/R22 gold-rush evidence (incl. `encode`); npm `espec` to be registered promptly (squatting risk); R22 free pool + metaphor map recorded if a rename is ever revisited.
- **D14 — Product surface (owner-approved 2026-12-24):** noun-first CLI verbs (`espec init`; bare `espec` TUI; `espec plan create|abort`; `espec job start|stop|resume|abort [--purge]`; `espec gate plan|red|proof approve|reject`; `espec gate escalate continue|return-red|abort`; `espec log [--job] [--format table|jsonl|md] [--events]` absorbing audit export); strict `espec.json` JSON Schema (unknown keys = hard error; trust boundary per D3/R10) with keys from D3–D12; directory rule singular-collective/plural-countable → `./spec` unchanged, **`./plans/` top-level amends D7's `./plan/`** (machine triad src/spec/plans vs live-human docs/ incl. KB — mounting docs/ into RED/GREEN would leak the live KB, D8 footgun); unscoped npm publish, bin `espec`, MIT, register promptly (owner action). `config.schemaVersion` resolved same day (R23): NO version field in MVP — `$schema` + strict load-time validation + errors naming key/path/binary-version; optional version field + migration machinery pre-declared as the trigger for the first breaking schema change.
- **D15 — Kits (owner-approved 2026-12-24):** `espec init` = GENERIC language-agnostic harness (checks unwired, fail-fast at `espec job start` pre-flight; harness core pure per OVERVIEW/D3); kits = opinionated, OPT-IN npm packages (`@espec/<lang>-kit` scoped); **typescript-kit is the first kit** (owner directive); install scope = pinned deps (R17 mapping) + `./spec` scaffolding w/ R19 report metadata + `espec.json` writes (strict-validated) + report-adapter selection + optional D10 template override; governance: kits never write src / relax mounts / touch network; jqwik ≥1.10 excluded (Anti-AI clause), Jazzer.js re-verify before JS fuzzing kit. MVP boundary resolved same day (Option A): kits stay post-MVP per D2 — owner hand-wires TS during MVP, captured in-repo as the documented TS wiring example that becomes typescript-kit's install content post-MPU; only packaging is deferred, not the work.
- **D16 — Architectural first principle + dedicated architecture session (owner-approved 2026-12-24):** "the harness stays pure" — SMALL CORE, ports & adapters, plug-in architecture wherever a boundary exists (instances already decided: SandboxBackend D10, report adapters D7/R19, kits D15, checks-as-commands D3, strict config D14b, TUI-as-client R03/D2). ONE dedicated architecture session to work the full core/ports/adapters decomposition before the final PROJECT.md restructure so §5 is full-grain. Researcher dispatch required before the session (COMPLETE — R24). Placement Option A: session runs after Q15 and before final restructure + sign-off, started in a fresh session via `docs/sessions/PHASE-2-ARCHITECTURE.md`.

---

## Question bank status (historical)

- **Q4–Q9** — resolved as D4–D9 (owner-approved).
- **Q10** — resolved as D10; **Q11** — as D11; **Q12** — as D12 (owner-approved; Q12 after two amendments incl. emergent verb-set expansion).
- **Q13** — resolved as D13 (name) + D14 (surface), incl. `config.schemaVersion` (dropped per R23).
- **Q14** — resolved as D15 (kits; MVP boundary Option A).
- **Q15** — resolved (owner-approved 2026-12-24): E1–E24 catalogue approved as drafted; marked approved in PROJECT.md (`## §11 DRAFT`); lands as §11 at final restructure.
- **Interview question bank is exhausted.** All remaining Phase-2 work is the architecture round (D21–D27, §5) + final restructure + sign-off. Do NOT restart the interview question bank.

---

## Challenge list status (historical)

Resolved by D1–D3: parallel jobs one repo ✅; host-configured checks trust ✅; two agents/two sandboxes state sync ✅; GREEN claims/shallow pass ✅; workspace scoping ✅; PROVE failure interpretation ✅.

Resolved by D4–D6: RED quality ✅; GREEN blind spot/typed languages ✅; pre-existing tests ✅; failure loops ✅.

Resolved by D7–D9: subagent taxonomy vs pi ✅; PlanDoc freezing vs mid-job changes ✅; secrets ✅ (D3 host-only creds; D8 KB publishable-only; D10 deny-all network).

Resolved by D10–D12: sandbox backend/network/image/boundary trust ✅; storage & audit trail ✅; gate timeouts/hold-vs-reject ✅; abort semantics at every state ✅; stop/resume/cancel ✅; rollback after bad promote ✅; SQLite vs remote truth ✅.

Architecture-round challenges (core bloat, interface stability vs experimental deps R04, plug-in trust, no semantics redesign, CLI/TUI shells): **in progress** — apply on every D21–D27 question; not yet fully adjudicated (CORE list D27 is the explicit closure).

Still parked: human on critical path / gate fatigue / Jev-assisted gates (R16: Jev never sole approver, P1 shadow-advisory only — disposition in D12); automated KB curation (D8 post-MVP); in-flight PlanDoc amendments (D9 post-MVP tier); mutation testing at PROVE (D4/D2 post-MVP); budget gates (D6 post-MVP); multi-approver quorum (D9/D11 k=1 shape carries it); remote/cloud spawning (D2 cut; D12 records post-MPU multiplayer sketch + open questions).

---

## Owner actions & repo state

- **Owner action still pending: register npm `espec` promptly** (free as of 2026-12-23; squatting risk acute — R21/R22). `which espec` PATH pre-flight goes into Phase 3 acceptance checks.
- **Owner action: docs/ git checkpoint** — `docs/` is tracked in git (checkpoint commit `26f5e4b` covered OVERVIEW, R01–R21, INDEX, and session docs through 2026-12-24 morning). A checkpoint commit before Phase 2 ends is still recommended (owner decision pending).
- **Current uncommitted working-tree changes (as of this handoff, NOT committed):** architecture work includes `docs/research/R24-architecture-plugins.md`, `docs/research/INDEX.md`, `docs/PROJECT.md`, and this `docs/sessions/PHASE-2-STATE.md`. Earlier uncommitted R22/R23/session-doc edits may also still be in the working tree; verify with `git status` before claiming anything is committed. **Do not claim any commit exists for this work.**
- Owner's standing instructions (in force): start simple, add complexity only if GREEN proves unpredictable; anything decided can change if a better solution is found; challenge all ideas; treat lt-api as reference only, aim for simpler. Adapter architecture is an owner directive (D10). Post-MVP remote-multiplayer direction recorded in D12 (Pi Roam research task stays parked for the post-MVP design session).

---

## Handover notes (chronological history)

- **2026-12-24 session end (interview session):** decided D14 (product surface + schemaVersion dropped per R23, trigger clause pre-declared), D15 (generic default harness, opt-in kits, typescript-kit first, MVP boundary Option A), D16 (pure small core / ports & adapters / plug-ins; dedicated architecture round, placement Option A), and Q15 (E1–E24 owner-approved). Research persisted: R23 indexed; R22 added earlier. Session doc created: `docs/sessions/PHASE-2-ARCHITECTURE.md`. [Historical pointer superseded: the architecture session has now started and D18–D20 are approved.]
- **Architecture round so far (to present):** R24 researcher dispatch completed, persisted, indexed (re-verified 2026-12-28 against pi-durable 1.11.0); **D18 SandboxBackend, D19 Check runner, D20 Report adapters owner-approved**; STATE updated for fresh-session continuation. Next decision: **D21 Storage**.
- Operational facts (carried): researcher subagents cannot write files — orchestrator persists their output via workers; oversized researcher returns preserved in the session jsonl under `~/.pi/agent/sessions/` (extract with python marker-search).

---

## Session protocol (unchanged — from PHASE-2-INTERVIEW.md)

1. **One question per turn.** State topic + why it matters; present options with sources/dates from `docs/research/`; give YOUR recommendation with rationale including a challenge where warranted; ask exactly one decision-forcing question.
2. **Back questions with evidence.** Re-read the relevant `docs/research/` file before each topic; dispatch a `researcher` subagent to fill gaps BEFORE asking (only if a real gap exists; the initial R24 dispatch is already complete).
3. **Record continuously.** After each answered question, dispatch a `worker` to append `### Dn — title (owner-approved)` to `docs/PROJECT.md`. Re-read it before composing the next question.
4. **Silence is not approval.** Propose a default with rationale; require explicit confirm/reject.
5. **Challenge, don't obey.**
6. **No silent semantic changes to D1–D16** (and approved D17–D20). If a design forces one, stop and ask the owner explicitly.
7. When the agenda is exhausted and all architecture acceptance criteria are verified: draft final PROJECT.md per the required structure; ask for sign-off.

---

## Phase-2 acceptance criteria (verbatim from PHASE-2-INTERVIEW.md — verify before ending Phase 2)

- [ ] Every claim/feature in `docs/OVERVIEW.md` is either confirmed, changed (rationale recorded), or dropped in `docs/PROJECT.md`.
- [ ] The entire challenge list is resolved with owner decisions or explicitly parked as open items.
- [ ] Edge-case catalogue has ≥ 15 resolved items covering at least: parallel jobs, RED quality, GREEN blind spot, failure loops, gate timeouts, mid-job changes, existing-repo migration, secrets.
- [ ] MVP scope is an explicit list that a third party could scope an implementation from, with no undefined terms.
- [ ] Owner has explicitly signed off on the final `docs/PROJECT.md`.

After sign-off, the owner starts Phase 3 with: `Read ./docs/sessions/PHASE-3-PLAN.md and execute it end to end.`

---

## Ending a session (do this BEFORE context fills)

Dispatch a `worker` to update this file: mark newly decided Dn numbers (D21+), prune the remaining agenda, update challenge-list and acceptance status, note anything emergent, and keep the ending pointer to THIS file. Never rely on conversation memory; every decision must already be in `docs/PROJECT.md`.

The next session starts with: `Read ./docs/sessions/PHASE-2-STATE.md and execute it end to end.`

(Do not point the next session at `PHASE-2-ARCHITECTURE.md` as its start command; that file is reference for the remaining protocol and acceptance criteria only.)
