----------------------------- MODULE Gates -----------------------------
(*
 * The gate machine: how a job waits for a human decision, and why no wake can be taken twice.
 *
 * What is modelled (design ledger D22 and D26, `docs/DESIGN_FROM_ZERO.md` §10.3). One job's gate-and-park machine as
 * committed state: the gate entry it sleeps on, the receipt and verdict a consumed signal leaves, the park round, the
 * per-key signal state, and the routing decision a wake produces. Actions:
 *
 *   Deliver(k)         a signal value arrives under key k and is held until a sleep on k wakes on it.
 *   WakeGate           a held gate answer is consumed, the receipt and verdict are committed, the phase advances.
 *   DisapprovePark     an "advance" state whose verdict is disapproved moves to the park (next round, from = gate).
 *   NextGate           an "advance" state whose verdict is approved continues to the next gate entry (receipt + 1).
 *   WakeParkHuman      a HumanIntervention wakes the park (its key is consumed) and takes its routing decision.
 *   WakeParkRetry      a RetryRequest wakes the park (its key is consumed) and takes its routing decision.
 *   RouteHuman         the wake routes back to the phase the park receipt names, one gate entry outward.
 *   RouteRetry         the wake routes to the retried scope, which re-opens the gate one entry outward.
 *   CrashAndRestart    the process dies with a park wake taken and its route uncommitted; the route is re-derived from
 *                      the durable consumed keys (a crash after the wake cannot produce a second wake).
 *
 * There is no deadline dimension (D26): no `until` is ever committed, so no key can be marked expired and no wake can
 * be a time/expired wake. A park wakes only on the human or retry key, and a consumed key therefore always names a real
 * answer — which is what makes `entryOf = receipt + 1` sound on both the sleeping and the answering side.
 *
 * Which code each action mirrors (`src/workflow/needs-human.ts`): WakeGate <- `gateAnswer`; DisapprovePark/NextGate <-
 * the spec-gate handler's approval branch and `parkForHuman`; WakeParkHuman/WakeParkRetry/RouteHuman/RouteRetry <-
 * `routeParkedJob`/`resumeAt` (which route by `task.state.wake.signal`, never by re-reading both keys);
 * CrashAndRestart <- the re-read of the consumed park signals on a rerun; Deliver <- the engine's `deliverSignal`,
 * whose duplicate-delivery invariant this spec assumes rather than models.
 *
 * What is deliberately NOT modelled: agents, model calls, conversations, check tasks, the job backend and its git
 * effect, the plan document and its digest, and the multiple gates a real job has (the `Gates` constant abstracts them;
 * the configuration uses one to bound TLC). The spec is about the machine's crash-critical interleavings only.
 *
 * Two abstractions are load-bearing and honest about their cost:
 *   - Duplicate delivery of a held key is a *disabled* action here (`Deliver` requires `memo[k] = "none"`), where the
 *     engine returns `"duplicate"` and leaves the state untouched. A no-op step and a disabled action are equivalent for
 *     every invariant below.
 *   - A wake consumes its key and commits the receipt in one action (`WakeGate`), while the engine consumes at the
 *     reservation and the handler commits next. The park's split (WakePark<kind> -> routed -> Route<kind>) is the
 *     modelled crash window, because that is where `routeParkedJob` re-reads durable state on a rerun.
 *
 * A wake marks its key consumed atomically with taking it, so there is no state where a wake is taken and the key is
 * still available: that is the pi-durable-bot bug shape (a crash between the wake and the journaled decision produced a
 * second submission), and `NoSecondWake` is the invariant that forbids it.
 *
 * Liveness is adapted to the park's two-key wake: a key held on the current wait is eventually consumed, or the job
 * routes away from that wait (a park route consumes one key and drops the other; both are progress, and the drop is the
 * interleaving the router's wake-signal rule resolves in code).
 *
 * Mutation validation (run where a JDK exists; not part of `pnpm test`). Replace `RouteRetry` below with the broken
 * variant at the end of this file — it re-opens the gate on the entry it just answered instead of one outward — and
 * TLC reports `EntryMonotonic` and `NoSecondWake` violated on a reachable state. Hand trace of that state
 * (Gates = {"spec"}, MaxEntry = 2):
 *
 *   Init                         entryOf[spec] = 1, receipt[spec] = 0, round = 0, memo all "none"
 *   Deliver(<<spec,1>>)          memo[<<spec,1>>] = "held"
 *   WakeGate                     consumes <<spec,1>>; receipt[spec] = 1; verdict[spec] = "disapproved"; phase = advance
 *   DisapprovePark               round = 0; everParked = TRUE; phase = park
 *   Deliver(<<"retry",0>>)       memo[<<"retry",0>>] = "held"
 *   WakeParkRetry                consumes <<retry,0>>; decision = <<"retry",0>>; phase = routed
 *   RouteRetryBroken             phase = gate; entryOf[spec] stays 1 (the answered entry)
 *     => WaitKeys = {<<spec,1>>} and memo[<<spec,1>>] = "consumed"  => NoSecondWake violated
 *     => phase = gate and entryOf[spec] = 1 # receipt[spec] + 1 = 2 => EntryMonotonic violated
 *
 * The correct `RouteRetry` instead sets entryOf[spec] = 2, so both invariants hold. Restore the correct body before
 * committing. The spec was not parseable at introduction: the header comment closed early, `decision = "none"` compared
 * a tuple to a string, and `Gates.cfg` lacked the `CHECK_DEADLOCK FALSE` its own comment documents. It was first
 * model-checked and mutation-validated on this change, under TLC 2.0 (tla2tools.jar v1.8.0, JDK 21): the correct spec
 * explores 6465 generated / 1536 distinct states at depth 16 clean, and the broken variant violates `EntryMonotonic`
 * and `NoSecondWake` on the state traced above. Any change to this mechanism re-runs `pnpm tla` plus the broken-variant
 * check; TLC is not part of `pnpm test`.
 *)
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS Gates,      \* the gates this model interleaves, e.g. {"spec"}
          MaxEntry,   \* the highest gate entry the model explores
          MaxPark     \* the highest park round the model explores

ASSUME Gates # {}
ASSUME "human" \notin Gates
ASSUME "retry" \notin Gates
ASSUME MaxEntry \in Nat /\ MaxEntry >= 1
ASSUME MaxPark \in Nat

VARIABLES
  phase,        \* "gate" (sleeping at a gate), "advance" (a gate decision taken), "park" (sleeping in needs-human), "routed"
  gate,         \* the gate currently open
  entryOf,      \* the gate entry the job sleeps on (or last slept on), per gate
  receipt,      \* the entry a committed receipt answers, per gate (0 = none)
  verdict,      \* the committed gate decision, per gate: "none" | "approved" | "disapproved"
  round,        \* the committed park round
  everParked,   \* whether a park receipt exists: the next park's round derives from it (parkForHuman)
  memo,         \* per key: "none" | "held" | "consumed" (the engine's signal memos)
  decision      \* the routing decision a park wake took: <<kind, round>>, or NoDecision while none is pending

vars == <<phase, gate, entryOf, receipt, verdict, round, everParked, memo, decision>>

\* A gate entry's key is <<gate kind, entry>>; a park's keys are <<"human", round>> and <<"retry", round>>. Distinct
\* tokens on the same key string are distinct addresses in the engine, and the model keeps that by keying signals by
\* <<kind, position>> where the kind is the token's role.
GateKey(g, e) == <<g, e>>
HumanKey(r) == <<"human", r>>
RetryKey(r) == <<"retry", r>>
Keys == (Gates \X (1 .. MaxEntry)) \cup ({"human", "retry"} \X (0 .. MaxPark))

\* Every key the current wait sleeps on: the gate's one entry key, or a park's two decision keys.
WaitKeys ==
  CASE phase = "gate" -> {GateKey(gate, entryOf[gate])}
    [] phase = "park" -> {HumanKey(round), RetryKey(round)}
    [] OTHER -> {}

\* No route is pending. The sentinel is a pair like every taken decision, so `decision` never mixes a tuple with a
\* string: TLC 2.0 rejects an equality between the two instead of answering FALSE, so `decision = "none"` is unwritable.
NoDecision == <<"none", 0>>

\* The round the next park commits: the committed receipt plus one, or 0 when the job has never parked.
NextRound == IF everParked THEN round + 1 ELSE 0
CanPark == IF everParked THEN round < MaxPark ELSE TRUE

Init ==
  /\ phase = "gate"
  /\ gate \in Gates
  /\ entryOf = [g \in Gates |-> 1]
  /\ receipt = [g \in Gates |-> 0]
  /\ verdict = [g \in Gates |-> "none"]
  /\ round = 0
  /\ everParked = FALSE
  /\ memo = [k \in Keys |-> "none"]
  /\ decision = NoDecision

\* A signal value arrives from outside and is held until a sleep on that key wakes on it. A key that already holds a
\* value refuses the delivery: the engine answers "duplicate" and writes nothing.
Deliver(k) ==
  /\ memo[k] = "none"
  /\ memo' = [memo EXCEPT ![k] = "held"]
  /\ UNCHANGED <<phase, gate, entryOf, receipt, verdict, round, everParked, decision>>

\* The gate's answer was delivered: the key is consumed, the receipt records the entry it answered, and the decision is
\* committed nondeterministically approved or disapproved. The phase advances; the next action interprets the verdict.
WakeGate ==
  /\ phase = "gate"
  /\ memo[GateKey(gate, entryOf[gate])] = "held"
  /\ memo' = [memo EXCEPT ![GateKey(gate, entryOf[gate])] = "consumed"]
  /\ receipt' = [receipt EXCEPT ![gate] = entryOf[gate]]
  /\ \E v \in {"approved", "disapproved"} :
       verdict' = [verdict EXCEPT ![gate] = v]
  /\ phase' = "advance"
  /\ decision' = NoDecision
  /\ UNCHANGED <<gate, entryOf, round, everParked>>

\* The gate disapproved: the job parks on a fresh round, `from` = the gate it was answering. The receipt already names
\* the answered entry, so a later retry re-opens the gate one entry outward.
DisapprovePark ==
  /\ phase = "advance"
  /\ verdict[gate] = "disapproved"
  /\ CanPark
  /\ round' = NextRound
  /\ everParked' = TRUE
  /\ phase' = "park"
  /\ decision' = NoDecision
  /\ UNCHANGED <<gate, entryOf, receipt, verdict, memo>>

\* The gate approved: the loop continues to its next gate entry, one past the committed receipt (R-2.2).
NextGate ==
  /\ phase = "advance"
  /\ verdict[gate] = "approved"
  /\ receipt[gate] < MaxEntry
  /\ entryOf' = [entryOf EXCEPT ![gate] = receipt[gate] + 1]
  /\ phase' = "gate"
  /\ decision' = NoDecision
  /\ UNCHANGED <<gate, receipt, verdict, round, everParked, memo>>

\* A person intervenes: the intervention key is consumed and the routing decision is taken.
WakeParkHuman ==
  /\ phase = "park"
  /\ memo[HumanKey(round)] = "held"
  /\ memo' = [memo EXCEPT ![HumanKey(round)] = "consumed"]
  /\ decision' = <<"human", round>>
  /\ phase' = "routed"
  /\ UNCHANGED <<gate, entryOf, receipt, verdict, round, everParked>>

\* A retry is asked for: the retry key is consumed, with its own decision.
WakeParkRetry ==
  /\ phase = "park"
  /\ memo[RetryKey(round)] = "held"
  /\ memo' = [memo EXCEPT ![RetryKey(round)] = "consumed"]
  /\ decision' = <<"retry", round>>
  /\ phase' = "routed"
  /\ UNCHANGED <<gate, entryOf, receipt, verdict, round, everParked>>

\* An intervention resumes the phase the park receipt names; the next gate entry is one past the receipt (R-2.2).
RouteHuman ==
  /\ phase = "routed"
  /\ decision = <<"human", round>>
  /\ receipt[gate] < MaxEntry
  /\ entryOf' = [entryOf EXCEPT ![gate] = receipt[gate] + 1]
  /\ phase' = "gate"
  /\ decision' = NoDecision
  /\ UNCHANGED <<gate, receipt, verdict, round, everParked, memo>>

\* A retry re-runs its scope; the gate that follows answers on a fresh entry, again one past the receipt.
RouteRetry ==
  /\ phase = "routed"
  /\ decision = <<"retry", round>>
  /\ receipt[gate] < MaxEntry
  /\ entryOf' = [entryOf EXCEPT ![gate] = receipt[gate] + 1]
  /\ phase' = "gate"
  /\ decision' = NoDecision
  /\ UNCHANGED <<gate, receipt, verdict, round, everParked, memo>>

\* The process dies with a park wake taken and its route uncommitted. The consumed key is durable, so the router
\* re-derives the decision from evidence — never from nothing (the tightened review note).
DeriveRoute ==
  IF memo[HumanKey(round)] = "consumed" THEN <<"human", round>>
  ELSE IF memo[RetryKey(round)] = "consumed" THEN <<"retry", round>>
  ELSE NoDecision

CrashAndRestart ==
  /\ phase = "routed"
  /\ decision' = DeriveRoute
  /\ UNCHANGED <<phase, gate, entryOf, receipt, verdict, round, everParked, memo>>

Next ==
  \/ \E k \in Keys : Deliver(k)
  \/ WakeGate \/ DisapprovePark \/ NextGate
  \/ WakeParkHuman \/ WakeParkRetry
  \/ RouteHuman \/ RouteRetry \/ CrashAndRestart

Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

\* One receipt per key: a receipt is only minted for an entry whose key actually woke a wait, so the same address can
\* never be answered twice.
OneReceiptPerKey == \A g \in Gates : receipt[g] # 0 => memo[GateKey(g, receipt[g])] = "consumed"

\* Entry monotonicity: a gate that is waiting sleeps exactly one entry past its committed receipt, never on or behind it.
EntryMonotonic == phase = "gate" => entryOf[gate] = receipt[gate] + 1

\* No second wake from a consumed signal: every key the current wait sleeps on is unanswered (the engine refuses to
\* sleep on a key a wake consumed, which is why every re-park moves one key outward).
NoSecondWake == \A k \in WaitKeys : memo[k] \in {"none", "held"}

\* A route always rests on evidence: a gate verdict on a committed receipt, a park route on a consumed key. The crash
\* path cannot route from nothing.
NoRoutingFromNothing ==
  /\ \A g \in Gates : verdict[g] # "none" => receipt[g] # 0
  /\ IF decision[1] = "none" THEN TRUE
     ELSE IF decision[1] = "human" THEN memo[HumanKey(decision[2])] = "consumed"
     ELSE memo[RetryKey(decision[2])] = "consumed"

\* Liveness for an admitted decision: a signal held on the wait the job sleeps on is eventually consumed, or the job
\* routes away from that wait (a park route consumes one key and drops the other; both are progress).
HeldOnWait(k) == k \in WaitKeys /\ memo[k] = "held"
Liveness == \A k \in Keys : (HeldOnWait(k) ~> (memo[k] = "consumed" \/ ~HeldOnWait(k)))

\* ----------------------------------------------------------------------------------------------------------------
\* The broken variant used for mutation validation. Replace the `EntryMonotonic`-preserving body of `RouteRetry` above
\* with this one (it forgets to move the entry outward), then TLC must report `EntryMonotonic` and `NoSecondWake`
\* violated on the reachable state traced in the header. Not part of the shipped spec: TLA+ has no way to comment out an
\* operator, so the variant lives as a definition that nothing references and `Next` above never names.
\*
\* RouteRetryBroken ==
\*   /\ phase = "routed"
\*   /\ decision = <<"retry", round>>
\*   /\ phase' = "gate"
\*   /\ decision' = NoDecision
\*   /\ UNCHANGED <<gate, entryOf, receipt, verdict, round, everParked, memo>>
\* ----------------------------------------------------------------------------------------------------------------

=============================================================================
