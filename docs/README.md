# docs — index

Which documents are current. Everything else has been deleted: the repo is being rebuilt from zero on
`@earendil-works/pi-durable@1.8.0`, so only 1.8.0-accurate material is kept.

## Reading order

1. [`../AGENTS.md`](../AGENTS.md) — **the enforced contract. Read this first.** Zones, the eight ownership rules,
   file conventions; it supersedes every other document.
2. [`DESIGN_FROM_ZERO.md`](DESIGN_FROM_ZERO.md) — **the authoritative target design** for the clean-room rebuild:
   what it is (§1), scope (§2), the engine facts it rests on (§3), doc families, tasks, verbs, guards, and the
   hardening deltas Z1–Z7.
3. [`PLAN_FROM_ZERO.md`](PLAN_FROM_ZERO.md) — the eleven-phase build plan that operationalizes it. Corrected
   whenever it drifts from the design document.
4. [`DESIGN_RECORD.md`](DESIGN_RECORD.md) — historical v2 record and the decision ledger: D1–D6 (§4), the design
   inventory (§5), the deferred decisions D7–D21 (§6) that `DESIGN_FROM_ZERO.md` explicitly defers to, and the
   December 2026 research basis (§7).
5. [`HANDOFF.md`](HANDOFF.md) — v2 progress snapshot; its test-suite map is the coverage bar for the rebuild.
6. [`research/pi-durable/README.md`](research/pi-durable/README.md) — the 1.8.0 research corpus index and verified
   upstream status.
7. [`research/pi-durable/06-version-delta-v1-to-v1.8.md`](research/pi-durable/06-version-delta-v1-to-v1.8.md) —
   **the 1.8.0 API reference.**
8. [`research/pi-durable/07-examples-00-15.md`](research/pi-durable/07-examples-00-15.md) — examples 00–15, the
   layers underneath (sessions, documents, forks, watches, the Harness, tasks, recovery).
9. [`research/pi-durable/08-examples-16-31.md`](research/pi-durable/08-examples-16-31.md) — examples 16–31 (tools,
   inbox, subagents, child tasks, compaction, plan mode, reviewer, sandbox, transcript).
10. [`research/pi-durable/09-examples-32-47.md`](research/pi-durable/09-examples-32-47.md) — examples 32–47, the
    signal/park/gate wave. Every example is pinned to tag `v1.8.0` (`867444aa`, 2026-12-03) in the checkout
    `/Users/aleksrdvn/Projects/pi-v1.8.0`.
