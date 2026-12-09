/**
 * The Projection zone's public surface, and the only way into `src/ui/`.
 *
 * What: watches and observers only — a view source and the dashboard — rendered from committed state for a
 * human to look at. Why: a projection is never a writer and never a gate; keeping it here means a UI can be
 * added or dropped without the engine noticing. May import state types and the composition zone's boundary
 * types (plain values only); it must never import the engine or `pi-durable`, and no Harness object, watch
 * handle, or controller method crosses this boundary — a projection never calls a verb. Consumers: the host
 * entry point and the guard suite.
 *
 * Empty until Phase 8: no view exists yet, and a barrel exports nothing its zone does not own.
 */
export {};
