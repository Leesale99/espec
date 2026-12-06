# espec — architecture contract for agents

Read this before changing `src/`. This file is the contract; `docs/MVP.md` is the
design spec; `tests/imports.test.ts` is the arbiter. The guards read the sources
and fail on violations — extend them with new rules, never weaken one without
updating this file first.

## The central idea

**The workflow owns the lifecycle. Everything else performs one specific
operation on behalf of the workflow.** No other layer decides what happens next,
when it happens, or what happens on failure.

## Layers

| Layer | Directory | Owns | May import |
|---|---|---|---|
| Domain | `src/domain/` | The business shapes and errors: `Job`, `Plan`, `Proof`, phases | nothing outside `domain/` |
| Config | `src/config.ts` | Reading and validating the project configuration | domain |
| Execution | `src/execution/` | Execution mechanics: prompt assembly, agent conversations, spawning commands, collecting exit codes and logs | domain, config |
| Operations | `src/operations/` | Complete procedures on behalf of the workflow: capture RED, prepare GREEN, prove a candidate, promote a candidate | domain, config, execution, git, runtime |
| Infrastructure | `src/git/`, `src/runtime/` | External interactions: Git, filesystem, Pi Durable persistence, locking | domain, config; `runtime/store/` additionally wires `execution/` (the agent runner) and `workflow/job/` (the task registry) |
| Workflow | `src/workflow/` | The lifecycle: what happens next, when, and on failure — start RED, wait for approval, start GREEN, retry, abort | domain, config, execution, git, operations, runtime |
| Interface | `src/app/`, `src/cli.ts`, `src/index.ts`, `src/export.ts` | Interaction: commands, conversations, dashboard, status, export | everything below; only `src/index.ts` re-exports it |

Ownership rules the guards enforce: only `workflow/job/` writes a job phase; only
`workflow/plan.ts` writes the `Plan` doc family; only `operations/prove.ts`
writes a `Proof`; only `runtime/store/` opens the harness storage; only
`git/promote.ts` moves `refs/heads/`.

One known, deliberate exception to the layer order: `runtime/store/open.ts`
imports `workflow/job/` to configure the task registry before it opens the
harness, and `workflow/job/` imports the store back. That cycle is a seam, not a
license — keep it to that pair.

## Files

- One file = one intent, responsibility, or use case. If the file needs a second
  heading, or its top comment needs an "and", it is two files.
- Every file starts with a top-level comment stating what it does, why it
  exists, and who depends on it. Write it for a reviewer who reads structure and
  intent, not lines.
- Keep code in one file while it stays coherent and single-purpose. 500 lines
  is a hard ceiling the guards enforce — not a target. Split when coherence
  breaks, never merely for length, and never finer than one intent per file.
- A module needing several files becomes a directory with a barrel `index.ts`
  exporting exactly its public surface. Inside `src/`, import another module only
  through its barrel; module internals are private. (Tests may reach internals
  deliberately.)
- Naming: lowercase kebab-case noun phrases naming the use case
  (`steps/spec-gate.ts`, `store/open.ts`), not the mechanism.

## Making changes

- Moving logic up a layer (an operation deciding phases, the app writing plans)
  is an architecture change, not a refactor. If a change must break a boundary,
  update this contract and the guards in the same change.
- A reviewer must be able to draw the flowchart of your change from the
  directory tree and the file comments alone. If it cannot be explained that
  way, the shape is wrong — reshape it before asking anyone to read the diff.
