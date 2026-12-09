/**
 * The Workflow zone's public surface, and the only way into `src/workflow/`.
 *
 * What: the durable task tree — the job supervisor, the phase tasks (red, green, prove), promote, and the evidence
 * checks under `checks/` — expressed in pi-durable's task DSL, plus the gate and park key helpers the controller verbs
 * derive their signal addresses with.
 * Why: the RED/GREEN/PROVE loop is engine code, not a prompt, so its spawn/join decisions, gates, and parks live here
 * and nowhere else. This barrel is how composition sees them: the task tokens a registry installs, the `JobInput`
 * admission freezes, and exactly the key derivation the Phase-7 verbs need (R-7.5) — `gateEntryKey`/`nextEntry` for
 * `approve`/`promote`, `humanKey`/`retryKey` for `intervene`/`retry` — so a sleeping gate or park and the verb that
 * answers it compute one address from one committed receipt. The spawn/join/park helpers stay private: nothing outside
 * this zone may make a job wait.
 * Consumers: composition (the registry and the verbs) and the guard suite that asserts the zone's boundaries.
 */
export { JobTask, type JobInput } from "./job.ts";
export { RedTask } from "./red.ts";
export { GreenTask } from "./green.ts";
export { ProveTask } from "./prove.ts";
export { PromoteTask, type PromoteInput } from "./promote.ts";
export { gateEntryKey, humanKey, nextEntry, retryKey } from "./needs-human.ts";
