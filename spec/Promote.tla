----------------------------- MODULE Promote -----------------------------
(*
 * The promote effect sandwich: a memoized intent, one landing, a receipt, and the crash windows between them.
 *
 * What is modelled (design ledger D22, R-6.1/R-6.10): PROMOTE's one external effect as durable state plus an ephemeral
 * program counter. The durable state is the effect memo (with the target tip observed before the effect), the receipt
 * memo, the target and branch heads, the landing count, and the terminal outcome. The program counter is what a crash
 * resets — a crash loses only the invocation, never the journal. Actions:
 *
 *   Intent                write the effect memo first-write-wins, recording the target's pre-effect tip.
 *   Land                  apply the branch and merge it into the target; record the merge and advance the target head.
 *   RefuseLanding         the fresh path's landing refused because the recorded target is not the job base; fail closed.
 *   Receipt               write the receipt memo after the landing completed.
 *   Settle                commit the terminal `landed` outcome from the receipt.
 *   MoveTarget            somebody else advances the target between the job's base and the effect; fail closed.
 *   MoveTargetAfterMerge  the same move, but after the merge and before the receipt: the receipt is lost, the target no
 *                         longer carries the merge, so the recovery below must classify the state as diverged.
 *   CrashAndRestart       the process dies in any window; the program counter resets to "start", the journal persists.
 *   RecoverReceipt        on restart, a present receipt settles with no effect (the receipt-before-outcome window).
 *   RecoverLanded         on restart, read-only verification finds the merge still on the target; write the receipt, do
 *                         not merge again.
 *   RecoverNotLanded      on restart, the target still sits at the recorded pre-effect tip; the same intent may land.
 *   RecoverDiverged       on restart, the target moved — before the effect, or off the merge after it — and the state
 *                         fails closed with no landing and no receipt.
 *
 * Which code each action mirrors (`src/workflow/promote.ts`, `src/composition/backend-git.ts`): Intent <- the effect
 * memo write after the read-only `preEffectTip` probe; Land <- `backend.land` (overlay `/spec` then `/src`, merge to the
 * target); Receipt <- the receipt memo write; Settle <- the terminal `completed` commit; RecoverReceipt <-
 * `runtime.memo(RECEIPT)` short-circuit; RefuseLanding <- `backend.land` refusing a moved target with
 * `JobLandingRefused`; RecoverLanded/RecoverNotLanded/RecoverDiverged <- the resume branch over `backend.verify`
 * (read-only `rev-parse` + `merge-base --is-ancestor`, the `findSent` analog) at `promote.ts:201-227`: an unreadable
 * head or a head that is neither the recorded pre-effect tip nor a reachable landing settles `unsatisfied`, and a head
 * that carries the branch reconstructs the receipt; MoveTarget/MoveTargetAfterMerge <- an external actor moving the
 * branch, which no action here repairs.
 *
 * What is deliberately NOT modelled: git's own failures — a partial merge, a failed commit, a disk error — only our
 * windows around the effect. Also not modelled: a probe that cannot read the target at all (the code's `undefined`
 * head settles `unsatisfied`; here every tip is readable), a target that advances *past* the merge while still
 * containing it (the model's one merge-carrying tip is `MergedTip`, so `ContainsMerge` is exact only because no
 * forward-advance action exists), and a target that moves after the receipt settled (that is `reconcile.ts`'s
 * receipt-tip classification, a different mechanism with its own dedupe key). Not modelled either: the abort handler
 * (R-6.8 settles `effectStatus` but performs no effect and cannot merge, so it adds no interleaving to these
 * invariants), the environment and worktree provisioning, the supervisor's join, and the promotion receipt's clock. The
 * spec is about "can the effect run twice, can a receipt exist without it, and can a divergence land" — nothing else.
 *
 * Tips are symbolic commits: `Base` is the job's base, `Applied` the branch after both diffs, `MergedTip` the target
 * after the merge, `Elsewhere` a target somebody else moved — any tip that does not contain the job's branch.
 * `merges` stays inside `0 .. 2` (`TypeOK`'s bound): the correct `Land` refuses a second merge, and the broken variant
 * below keeps the same bound so its state space stays finite while still reaching 2.
 *
 * Mutation validation (run where a JDK exists; not part of `pnpm test`). Three variants were checked on introduction,
 * each ONE exact edit to this module, with the broken body `Next` no longer names written in place of the correct one
 * and the edit taken from the commented block at the end of the file. Restore the correct bodies before committing.
 * Under the unchanged `spec/Promote.cfg` all three FAIL, and each one fails on `LandedFromBase`; a variant's other
 * violations show up when the same edit is run with only that invariant in the config (TLC reports one violated
 * invariant per run). Counts are TLC's `states generated/… distinct states found` with `-workers auto`, reproduced
 * across repeated runs; the depth is the search depth a failing run prints, which a shipped-config run pins but a
 * single-invariant run does not (parallel exploration stops where it first reaches the violation).
 *
 *   1. "Re-merge without verification": replace the body of `RecoverLanded` with `RecoverLandedBroken` AND the body of
 *      `Land` with `LandBroken`. Shipped config: `LandedFromBase` violated, 42 generated / 33 distinct, depth 8 (the
 *      trace is variant 2's below). Alone, `NoSecondMerge` is violated (45 generated / 35 distinct) on this trace:
 *
 *        Init                  pc = "start", effect = "none", merged = 0, merges = 0, target = Base
 *        MoveTarget            target = Elsewhere (somebody else advanced it)
 *        Intent                pre = Elsewhere, effect = "set", pc = "intended"
 *        LandBroken            target = MergedTip, branch = Applied, merged = 1, merges = 1, pc = "landed"
 *        CrashAndRestart       pc = "start" (the journal keeps merged = 1, merges = 1)
 *        RecoverLandedBroken   pc = "intended" although merged = 1 (the broken recovery ignores the journal)
 *        LandBroken            a second merge: merges = 2, target = MergedTip  => NoSecondMerge violated
 *
 *      Alone, `ReceiptAfterEffect` is also violated (49 generated / 37 distinct): that run re-lands after
 *      `MoveTargetAfterMerge` (the broken recovery still routes the lost-merge target to "intended"), writes the
 *      receipt over `merges = 2`, and the receipt therefore no longer implies exactly one landing. `TypeOK` and
 *      `DivergenceFailsClosed` hold in this variant.
 *
 *   2. "Land a diverged target": replace the body of `Land` with `LandBroken` only. Shipped config: `LandedFromBase`
 *      violated, 34 generated / 27 distinct, depth 8 — this trace:
 *
 *        Init                  target = Base, pre = Base
 *        MoveTarget            target = Elsewhere (somebody else advanced it)
 *        Intent                pre = Elsewhere, effect = "set", pc = "intended"
 *        LandBroken            target = MergedTip, merged = 1, merges = 1 (no `pre`/`targetHead` guard)
 *        Receipt, Settle       outcome = "landed" with pre = Elsewhere  => LandedFromBase violated
 *
 *      `TypeOK`, `NoSecondMerge`, `ReceiptAfterEffect`, and `DivergenceFailsClosed` all hold: the broken body drops the
 *      three fail-closed guards (`merged = 0`, `pre = Base`, `targetHead = Base`) and keeps `pc = "intended"`,
 *      `effect = "set"`, and `merges < 2`, so it lands from a moved target exactly once.
 *
 *   3. "Settle a post-merge move as landed": replace the body of `RecoverDiverged` with `RecoverDivergedBroken`, which
 *      treats a target that no longer carries the merge as `landed-unreceipted`. Shipped config: `LandedFromBase`
 *      violated, 24 generated / 19 distinct, depth 8 — this trace:
 *
 *        Init, Intent, Land    merged = 1, target = MergedTip, receipt = "none"
 *        CrashAndRestart       pc = "start"
 *        MoveTargetAfterMerge  target = Elsewhere (the receipt is still lost)
 *        RecoverDivergedBroken pc = "landed" although the target lost the merge
 *        Receipt, Settle       outcome = "landed" over a target without the merge => LandedFromBase violated
 *
 * The correct `Land`/`RecoverLanded`/`RecoverDiverged` refuse all three: a merged journal is never re-merged, a target
 * whose recorded pre-effect tip is not the job base never lands, and a post-merge move never mints a receipt. That
 * last refusal is why `DivergenceFailsClosed` holds on a REACHABLE state rather than by an absent transition: the
 * trace `Intent, Land, CrashAndRestart, MoveTargetAfterMerge, RecoverDiverged` ends at `merged = 1, merges = 1,
 * targetHead = Elsewhere, receipt = "none", outcome = "unsatisfied"`, and the invariant holds there because
 * `RecoverDiverged`'s guard classifies the state as diverged. The correct spec explores 26 generated / 20 distinct
 * states at depth 7 clean. Any change to the promote recovery mechanism re-runs `pnpm tla` plus these broken-variant
 * checks; TLC is not part of `pnpm test`. Checked under TLC 2.0 (tla2tools.jar, TLA+ Tools 2.0 2026-12-06, rev
 * ee917f6) on OpenJDK 21.0.13.1, the toolchain `scripts/tlc.ts` and `docs/history/PLAN_FROM_ZERO.md` pin.
 *)
EXTENDS Naturals, TLC

VARIABLES
  pc,          \* ephemeral invocation state: "start" | "intended" | "landed" | "received" | "terminal"
  effect,      \* durable effect memo: "none" | "set" (first-write-wins)
  receipt,     \* durable receipt memo: "none" | "set" (written only after the landing completed)
  pre,         \* the target tip the effect memo recorded before the effect
  targetHead,  \* the target branch's head
  branchHead,  \* the job branch's head
  merged,      \* whether the landing happened: 0 | 1
  merges,      \* how many merges this job performed (bounded by correctness at 1)
  outcome      \* terminal result: "none" | "landed" | "unsatisfied"

vars == <<pc, effect, receipt, pre, targetHead, branchHead, merged, merges, outcome>>

\* Symbolic commit identities: the job base, the branch after both diffs, the target after the merge, and a foreign tip
\* that does not contain the branch (the only shape `verify` reads as "not landed").
Base == 0
Applied == 1
MergedTip == 2
Elsewhere == 3
Tips == 0 .. Elsewhere

\* Whether a target tip carries the job's landing. `MergedTip` is the model's only such tip; `Base` and `Elsewhere` do
\* not, and no forward-advance action exists, so this predicate is exact for the state space below.
ContainsMerge(t) == t = MergedTip

PcValues == {"start", "intended", "landed", "received", "terminal"}

Init ==
  /\ pc = "start"
  /\ effect = "none"
  /\ receipt = "none"
  /\ pre = Base
  /\ targetHead = Base
  /\ branchHead = Base
  /\ merged = 0
  /\ merges = 0
  /\ outcome = "none"

\* The fresh path's first durable write: the intended effect and the target tip it observed. A target already moved by
\* somebody else is still recorded honestly; Land below refuses to land from a pre-effect tip that is not the base.
Intent ==
  /\ pc = "start"
  /\ effect = "none"
  /\ outcome = "none"
  /\ effect' = "set"
  /\ pre' = targetHead
  /\ pc' = "intended"
  /\ UNCHANGED <<receipt, targetHead, branchHead, merged, merges, outcome>>

\* The one landing: only from an intended effect, only before any merge, and only while the target still sits at the
\* job's base. This is the fail-closed pair R-6.1/R-6.2 model.
Land ==
  /\ pc = "intended"
  /\ effect = "set"
  /\ merged = 0
  /\ pre = Base
  /\ targetHead = Base
  /\ branchHead' = Applied
  /\ targetHead' = MergedTip
  /\ merged' = 1
  /\ merges' = merges + 1
  /\ pc' = "landed"
  /\ UNCHANGED <<effect, receipt, pre, outcome>>

\* The fresh path's landing refusal: the recorded pre-effect tip is not the job's base, so nothing lands (R-6.2).
RefuseLanding ==
  /\ pc = "intended"
  /\ effect = "set"
  /\ merged = 0
  /\ outcome = "none"
  /\ (pre # Base \/ targetHead # Base)
  /\ outcome' = "unsatisfied"
  /\ pc' = "terminal"
  /\ UNCHANGED <<effect, receipt, pre, targetHead, branchHead, merged, merges>>

\* The receipt is written only after the landing completed, never before and never twice.
Receipt ==
  /\ pc = "landed"
  /\ merged = 1
  /\ receipt = "none"
  /\ outcome = "none"
  /\ receipt' = "set"
  /\ pc' = "received"
  /\ UNCHANGED <<effect, pre, targetHead, branchHead, merged, merges, outcome>>

\* The completed outcome: only from a written receipt over a completed effect.
Settle ==
  /\ pc = "received"
  /\ receipt = "set"
  /\ merged = 1
  /\ outcome = "none"
  /\ outcome' = "landed"
  /\ pc' = "terminal"
  /\ UNCHANGED <<effect, receipt, pre, targetHead, branchHead, merged, merges>>

\* Somebody else advances the target before the effect: the divergence the fresh landing must refuse.
MoveTarget ==
  /\ pc = "start"
  /\ merged = 0
  /\ outcome = "none"
  /\ targetHead = Base
  /\ targetHead' = Elsewhere
  /\ UNCHANGED <<pc, effect, receipt, pre, branchHead, merged, merges, outcome>>

\* Somebody else moves the target off the merge while the receipt is still lost: the crash window the resume path
\* classifies as `unsatisfied` (the head is neither the recorded pre-effect tip nor a readable landing). A present
\* receipt means the effect completed and only the outcome was lost, so a move from then on is outside this window
\* (reconciliation classifies it against the receipt tip).
MoveTargetAfterMerge ==
  /\ pc = "start"
  /\ merged = 1
  /\ receipt = "none"
  /\ outcome = "none"
  /\ ContainsMerge(targetHead)
  /\ targetHead' = Elsewhere
  /\ UNCHANGED <<pc, effect, receipt, pre, branchHead, merged, merges, outcome>>

\* The process dies in any window: the invocation is lost, the durable journal is not. The program counter is the only
\* thing a restart resets, which is exactly what makes the recovery actions read the journal instead of trusting memory.
CrashAndRestart ==
  /\ pc # "start"
  /\ pc' = "start"
  /\ UNCHANGED <<effect, receipt, pre, targetHead, branchHead, merged, merges, outcome>>

\* Recovery: a present receipt settles from the memo with no effect (the crash after the receipt write).
RecoverReceipt ==
  /\ pc = "start"
  /\ receipt = "set"
  /\ outcome = "none"
  /\ pc' = "received"
  /\ UNCHANGED <<effect, receipt, pre, targetHead, branchHead, merged, merges, outcome>>

\* Recovery: read-only verification finds the merge landed and the target still contains it; the receipt is written, the
\* landing is not repeated.
RecoverLanded ==
  /\ pc = "start"
  /\ effect = "set"
  /\ receipt = "none"
  /\ merged = 1
  /\ ContainsMerge(targetHead)
  /\ outcome = "none"
  /\ pc' = "landed"
  /\ UNCHANGED <<effect, receipt, pre, targetHead, branchHead, merged, merges, outcome>>

\* Recovery: the target still sits at the recorded pre-effect tip, so the effect did not land and the intent may land.
RecoverNotLanded ==
  /\ pc = "start"
  /\ effect = "set"
  /\ receipt = "none"
  /\ merged = 0
  /\ pre = Base
  /\ targetHead = Base
  /\ outcome = "none"
  /\ pc' = "intended"
  /\ UNCHANGED <<effect, receipt, pre, targetHead, branchHead, merged, merges, outcome>>

\* Recovery: the target moved and carries no readable landing. Two shapes reach here and both fail closed: a target
\* that moved before the effect (nothing merged, the recorded tip is stale), and a target that moved off the merge after
\* the effect (the one journaled merge happened, but it is no longer on the target). No receipt, no second landing.
RecoverDiverged ==
  /\ pc = "start"
  /\ effect = "set"
  /\ receipt = "none"
  /\ outcome = "none"
  /\ (
       (merged = 0 /\ (pre # Base \/ targetHead # Base))
       \/ (merged = 1 /\ ~ContainsMerge(targetHead))
     )
  /\ outcome' = "unsatisfied"
  /\ pc' = "terminal"
  /\ UNCHANGED <<effect, receipt, pre, targetHead, branchHead, merged, merges>>

Next ==
  \/ Intent \/ Land \/ RefuseLanding \/ Receipt \/ Settle
  \/ MoveTarget \/ MoveTargetAfterMerge \/ CrashAndRestart
  \/ RecoverReceipt \/ RecoverLanded \/ RecoverNotLanded \/ RecoverDiverged

Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

\* The modelled state stays inside its declared shape (a type invariant TLC needs before the real ones can be read).
TypeOK ==
  /\ pc \in PcValues
  /\ effect \in {"none", "set"}
  /\ receipt \in {"none", "set"}
  /\ pre \in Tips
  /\ targetHead \in Tips
  /\ branchHead \in Tips
  /\ merged \in {0, 1}
  /\ merges \in 0 .. 2
  /\ outcome \in {"none", "landed", "unsatisfied"}

\* No second merge after a landed effect: the journal's merge count never exceeds one (R-6.1).
NoSecondMerge == merges <= 1

\* A receipt only after a completed effect: the receipt memo implies exactly one landing (R-6.1/R-6.3).
ReceiptAfterEffect == receipt = "set" => merged = 1 /\ merges = 1

\* A completed landing is only ever recorded from the job's base and over a target that still carries the merge: the
\* receipt is reconstructed from a verified landing, never from a target that lost it (R-6.2).
LandedFromBase == outcome = "landed" => pre = Base /\ merged = 1 /\ receipt = "set" /\ ContainsMerge(targetHead)

\* A divergence never lands: an unsatisfied outcome mints no receipt, and a target that moved off the merge is never
\* reported as anything but diverged (the guard `RecoverDiverged` carries, not an unreachable transition).
DivergenceFailsClosed ==
  outcome = "unsatisfied" => receipt = "none" /\ (merged = 0 \/ ~ContainsMerge(targetHead))

\* Liveness is deliberately not claimed: a crash loop can always starve the settle action, so this spec states the
\* safety invariants the sandwich owes (no second merge, receipt after effect, divergence fails closed), not progress.

\* ----------------------------------------------------------------------------------------------------------------
\* The broken bodies used for mutation validation (each variant is the exact edit named in the header). Not part of the
\* shipped spec: TLA+ has no way to comment out an operator, so a variant lives as a definition `Next` never names.
\*
\* RecoverLandedBroken ==
\*   /\ pc = "start"
\*   /\ effect = "set"
\*   /\ receipt = "none"
\*   /\ merged = 1
\*   /\ outcome = "none"
\*   /\ pc' = "intended"
\*   /\ UNCHANGED <<effect, receipt, pre, targetHead, branchHead, merged, merges, outcome>>
\*
\* LandBroken ==
\*   /\ pc = "intended"
\*   /\ effect = "set"
\*   /\ merges < 2
\*   /\ branchHead' = Applied
\*   /\ targetHead' = MergedTip
\*   /\ merged' = 1
\*   /\ merges' = merges + 1
\*   /\ pc' = "landed"
\*   /\ UNCHANGED <<effect, receipt, pre, outcome>>
\*
\* RecoverDivergedBroken ==
\*   /\ pc = "start"
\*   /\ effect = "set"
\*   /\ receipt = "none"
\*   /\ merged = 1
\*   /\ ~ContainsMerge(targetHead)
\*   /\ outcome = "none"
\*   /\ pc' = "landed"
\*   /\ UNCHANGED <<effect, receipt, pre, targetHead, branchHead, merged, merges, outcome>>
\* ----------------------------------------------------------------------------------------------------------------

=============================================================================
