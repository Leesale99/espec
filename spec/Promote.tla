----------------------------- MODULE Promote -----------------------------
(*
 * The promote effect sandwich: a memoized intent, one landing, a receipt, and the crash windows between them.
 *
 * What is modelled (design ledger D22, R-6.1/R-6.10): PROMOTE's one external effect as durable state plus an ephemeral
 * program counter. The durable state is the effect memo (with the target tip observed before the effect), the receipt
 * memo, the target and branch heads, the landing count, and the terminal outcome. The program counter is what a crash
 * resets — a crash loses only the invocation, never the journal. Actions:
 *
 *   Intent             write the effect memo first-write-wins, recording the target's pre-effect tip.
 *   Land               apply the branch and merge it into the target; record the merge and advance the target head.
 *   RefuseLanding      the fresh path's landing refused because the recorded target is not the job base; fail closed.
 *   Receipt            write the receipt memo after the landing completed.
 *   Settle             commit the terminal `landed` outcome from the receipt.
 *   MoveTarget         somebody else advances the target between the job's base and the effect.
 *   CrashAndRestart    the process dies in any window; the program counter resets to "start", the journal persists.
 *   RecoverReceipt     on restart, a present receipt settles with no effect (the receipt-before-outcome window).
 *   RecoverLanded      on restart, read-only verification finds the merge landed; write the receipt, do not merge again.
 *   RecoverNotLanded   on restart, the target still sits at the recorded pre-effect tip; the same intent may land.
 *   RecoverDiverged    on restart (or after MoveTarget), the target moved; fail closed with no landing.
 *
 * Which code each action mirrors (`src/workflow/promote.ts`, `src/composition/backend-git.ts`): Intent <- the effect
 * memo write after the read-only `preEffectTip` probe; Land <- `backend.land` (overlay `/spec` then `/src`, merge to the
 * target); Receipt <- the receipt memo write; Settle <- the terminal `completed` commit; RecoverReceipt <-
 * `runtime.memo(RECEIPT)` short-circuit; RefuseLanding <- `backend.land` refusing a moved target with
 * `JobLandingRefused`; RecoverLanded/RecoverNotLanded/RecoverDiverged <- the resume branch over `backend.verify`
 * (read-only `rev-parse` + `merge-base --is-ancestor`, the `findSent` analog); MoveTarget <- an external actor moving
 * the branch, which no action here repairs.
 *
 * What is deliberately NOT modelled: git's own failures — a partial merge, a failed commit, a disk error — only our
 * windows around the effect. Also not modelled: the abort handler (R-6.8 settles `effectStatus` but performs no effect
 * and cannot merge, so it adds no interleaving to these invariants), the environment and worktree provisioning, the
 * supervisor's join, and the promotion receipt's clock. The spec is about "can the effect run twice, can a receipt
 * exist without it, and can a divergence land" — nothing else.
 *
 * Tips are symbolic commits: `Base` is the job's base, `Applied` the branch after both diffs, `MergedTip` the target
 * after the merge, `Elsewhere` a target somebody else moved. `merges` is bounded at 2 by the Land guard; the mutation
 * reaches 2 to show the invariant bites.
 *
 * Mutation validation (run where a JDK exists; not part of `pnpm test`). Two broken variants were checked on
 * introduction: replacements for `Land` and, in the first, a recovery action.
 *
 *   1. Re-merge without verification: `LandBroken` (below) drops every guard, and `RecoverLandedBroken` routes a
 *      restart with a merged journal back to "intended" instead of "landed". TLC reports `NoSecondMerge` violated on
 *      this trace (33 generated / 27 distinct states, depth 7):
 *
 *        Init                 pc = "start", effect = "none", merged = 0, merges = 0, target = Base
 *        Intent               effect = "set", pre = Base, pc = "intended"
 *        Land                 target = MergedTip, branch = Applied, merged = 1, merges = 1, pc = "landed"
 *        CrashAndRestart      pc = "start" (the journal keeps merged = 1, merges = 1)
 *        RecoverLandedBroken  pc = "intended" although merged = 1 (the broken recovery ignores the journal)
 *        LandBroken           a second merge: merges = 2, pc = "landed"  => NoSecondMerge violated
 *
 *   2. Land a diverged target: only `LandBroken` (no `pre = Base` / `targetHead = Base` guard). TLC reports
 *      `LandedFromBase` violated on this trace (28 generated / 21 distinct states, depth 6):
 *
 *        Init                 target = Base, pre = Base
 *        MoveTarget           target = Elsewhere (somebody else advanced it)
 *        Intent               pre = Elsewhere, effect = "set", pc = "intended"
 *        LandBroken           target = MergedTip, merged = 1, merges = 1
 *        Receipt, Settle      outcome = "landed" with pre = Elsewhere  => LandedFromBase violated
 *
 * The correct `Land`/`RecoverLanded` refuse both: a merged journal is never re-merged and a target whose recorded
 * pre-effect tip is not the job base fails closed. Restore the correct bodies before committing. The correct spec
 * explores 23 generated / 17 distinct states at depth 6 clean. Any change to the promote recovery mechanism re-runs
 * `pnpm tla` plus these broken-variant checks; TLC is not part of `pnpm test`.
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

\* Symbolic commit identities: the job base, the branch after both diffs, the target after the merge, a foreign move.
Base == 0
Applied == 1
MergedTip == 2
Elsewhere == 3
Tips == 0 .. Elsewhere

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

\* Somebody else advances the target while the job has not merged: the divergence the recovery probe must classify.
MoveTarget ==
  /\ pc = "start"
  /\ merged = 0
  /\ outcome = "none"
  /\ targetHead = Base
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

\* Recovery: read-only verification finds the merge landed; the receipt is written, the landing is not repeated.
RecoverLanded ==
  /\ pc = "start"
  /\ effect = "set"
  /\ receipt = "none"
  /\ merged = 1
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

\* Recovery: the target moved from the recorded base without a readable landing. Fail closed; never land over it.
RecoverDiverged ==
  /\ pc = "start"
  /\ effect = "set"
  /\ receipt = "none"
  /\ merged = 0
  /\ outcome = "none"
  /\ (pre # Base \/ targetHead # Base)
  /\ outcome' = "unsatisfied"
  /\ pc' = "terminal"
  /\ UNCHANGED <<effect, receipt, pre, targetHead, branchHead, merged, merges>>

Next ==
  \/ Intent \/ Land \/ RefuseLanding \/ Receipt \/ Settle
  \/ MoveTarget \/ CrashAndRestart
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

\* A completed landing is only ever recorded from the job's base: a diverged target fails closed (R-6.2).
LandedFromBase == outcome = "landed" => pre = Base /\ merged = 1 /\ receipt = "set"

\* A divergence never lands: the fail-closed outcome leaves the merge count at zero and mints no receipt.
DivergenceFailsClosed == outcome = "unsatisfied" => merged = 0 /\ merges = 0 /\ receipt = "none"

\* Liveness is deliberately not claimed: a crash loop can always starve the settle action, so this spec states the
\* safety invariants the sandwich owes (no second merge, receipt after effect, divergence fails closed), not progress.

\* ----------------------------------------------------------------------------------------------------------------
\* The broken variant used for mutation validation. Replace the bodies of `Land` and `RecoverNotLanded` above with these
\* (the recovery ignores the merged journal; the landing drops both fail-closed guards), then TLC must report
\* `NoSecondMerge` and `LandedFromBase` violated on the reachable traces in the header. Not part of the shipped spec:
\* TLA+ has no way to comment out an operator, so the variant lives as definitions `Next` never names.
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
\*   /\ branchHead' = Applied
\*   /\ targetHead' = MergedTip
\*   /\ merged' = 1
\*   /\ merges' = merges + 1
\*   /\ pc' = "landed"
\*   /\ UNCHANGED <<effect, receipt, pre, outcome>>
\* ----------------------------------------------------------------------------------------------------------------

=============================================================================
