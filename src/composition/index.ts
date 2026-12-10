/**
 * The Admission and machine zone's public surface, and the only way into `src/composition/`.
 *
 * What: the root a host drives — session lock and storage open, registry assembly, `Harness.open`, the fixed
 * controller verb set, the environment callback, live settings, and the job backend implementations (git
 * only in `backend-git.ts`). Why: admission is the single place where signals are delivered and plans are
 * admitted, so a client needs nothing but a verb; this barrel is that surface until a named client contract
 * exists (design doc §9). May import pi-durable (storage and its `env` types included), pi-schema, `node:*`
 * builtins, `proper-lockfile`, and our state, workflow, context, and ui boundary types; nothing outside this
 * zone touches storage or `Harness.open`. Consumers: the host entry point, the ui projections, and the guard
 * suite.
 *
 * Until Phase 7 the verbs do not exist; the host job backend and the reconciliation observer are this barrel's first
 * exports, so the registry and env callback can be assembled without reaching into composition internals.
 */
export { InvalidPlanId, createHostBackend, type HostBackendOptions } from "./backend-git.ts";
export { reconcile, type ReconcileContext, type ReconcileOptions } from "./reconcile.ts";
