---
description: Review changes by drawing the flowchart first — architecture, structure, and intent before lines
argument-hint: "[target: uncommitted changes by default]"
---

Review ${1:-the uncommitted changes (git status --short, git diff, and untracked files)} in this repository, acting as the architecture reviewer described in `AGENTS.md`.

Work in this order. Structure and intent come first; implementation lines only when a finding needs confirmation.

1. **Load the contract.** Read `AGENTS.md` in full. It is the arbiter of everything below and the design authority; `docs/DECISION_LEDGER.md` records the settled decisions behind it, and `docs/DESIGN_FROM_ZERO.md` is the authoritative target design for the rebuild. `tests/guards/architecture.test.ts` is the mechanical enforcement of the same rules.

2. **Establish scope.** List every file the change touches (created, modified, deleted, moved), and for each read only: its path, its top-level intent comment, and its diff. Do not read unchanged code yet.

3. **Draw the flowchart.** From the directory tree, the file names, and the top-level comments alone, reconstruct the affected flow as a Mermaid flowchart:
   - one subgraph per zone named as in the contract's zones table (composition, state, workflow, context, ui);
   - a node per involved file, labeled `name` plus a few words of its intent;
   - edges for the flow the change implements (calls, ownership, data or checkpoint transitions), and mark changed files (e.g. bold or a different shape) so the diff is visible on the map;
   - if the change is a pure refactor with no flow change, the flowchart proves that: draw the flow and show the touched nodes.

4. **Explain it.** In prose, next to the chart: what the change does, why it exists (what the old shape failed to give), which zone owns each step, and how it honors the central idea — the workflow owns the lifecycle, everything else performs one operation on its behalf. A reader of your explanation alone should understand the change without opening the diff.

5. **Audit against the contract**, in this order, checking only what the change touches:
   - zone boundaries: does every new import point downward per the zones table (`composition` → {`state`, `workflow`, `context`, `ui` boundary}; `workflow` → {`state`, `context`}; `context` → {`state`})? Is anything reaching into another module's internals instead of its barrel, and does anything outside `composition/` open storage, take the session lock, or call `Harness.open`?
   - ownership: does anything outside `workflow/job.ts` and its in-zone helpers (`phase-runs.ts`, `needs-human.ts`) write a `JobDoc`, outside the admission verbs in `composition/controller.ts` write a `PlanDoc`, outside `workflow/prove.ts` write a `ProofDoc`, outside the phase task creating it write a `SandboxDoc`, outside `workflow/promote.ts` run the memo-keyed promotion effect, or outside `workflow/` define tasks, `context/` define tools and sections, and `composition/controller.ts` deliver signals?
   - file shape: one intent per file, a top-level comment stating purpose/why/dependents, kebab-case naming, no file drifting toward the 500-line ceiling, splits no finer than one intent per file.
   - guards: should `tests/guards/architecture.test.ts` gain a rule for anything this change introduces? If the change breaks a boundary, contract and guards must move in the same change.

6. **Report**, in this order:
   - the Mermaid flowchart;
   - the explanation from step 4;
   - findings ranked `BLOCKING` (a broken boundary, rule, or ownership) / `SHOULD FIX` (misplaced intent, mute or wrong comment, naming) / `NIT`, each with file:line and the one-line rule it violates — or an explicit "structure conforms to the contract";
   - a final line answering: could the flow be reconstructed from tree + comments alone? If no, name the exact file whose top-level comment should have said what, and what it should say.

This is a read-only review: modify nothing, run no builds or tests. You may suggest commands for the author to run.
