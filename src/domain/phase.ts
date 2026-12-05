/**
 * The job phase field (MVP.md §2). This one line is the whole state machine:
 *
 *   red → awaiting_spec → green → proving → proved → done
 *   side exits: needs_human · aborted
 *
 * Transitions belong to `workflow/job.ts` in later phases. This module is pure:
 * types and predicates only, no I/O, no transition functions.
 */
export const PHASES = [
  "red",
  "awaiting_spec",
  "green",
  "proving",
  "proved",
  "done",
  "needs_human",
  "aborted",
] as const;

export type Phase = (typeof PHASES)[number];

/** MVP.md §9: "phase needs a human" is one predicate, not a conditions table. */
const ATTENTION_PHASES: ReadonlySet<Phase> = new Set<Phase>(["awaiting_spec", "needs_human", "proved"]);

const TERMINAL_PHASES: ReadonlySet<Phase> = new Set<Phase>(["done", "aborted"]);

export function needsHuman(phase: Phase): boolean {
  return ATTENTION_PHASES.has(phase);
}

export function isTerminal(phase: Phase): boolean {
  return TERMINAL_PHASES.has(phase);
}
