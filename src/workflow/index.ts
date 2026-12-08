/**
 * The Workflow zone's public surface, and the only way into `src/workflow/`.
 *
 * What: the durable task tree — the job supervisor, the phase tasks (red, green, prove), the evidence checks
 * under `checks/`, and promote — expressed in pi-durable's task DSL. Why: the RED/GREEN/PROVE loop is engine
 * code, not a prompt, so its spawn/join decisions, gates, and parks live here and nowhere else; this barrel
 * is how composition and the ui boundary see them. May import state, context, and the pi-durable DSL; owns
 * the `JobDoc`/`ProofDoc` writers and is the only zone that defines tasks (`espec.*`) or runs verification
 * commands. Consumers: composition, and the guard suite that asserts the zone's boundaries.
 *
 * Empty until Phase 2: no task exists yet, and a barrel exports nothing its zone does not own.
 */
export {};
