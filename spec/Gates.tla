----------------------------- MODULE Gates -----------------------------
(*
 * The gate machine: how a job waits for a human decision, and why no wake can be taken twice.
 *
 * What is modelled (design ledger D22, `docs/DESIGN_FROM_ZERO.md` §10.3). One job's gate-and-park machine as committed
 * state: the gate entry it sleeps on, the receipt a consumed signal leaves, the park round, the memoized deadline, the
 * per-key signal state, and the routing decision a wake produces. Actions:
 *
 *   Deliver(k)         a signal value arrives under key k and is held until a sleep on k wakes on it.
 *   CommitDeadline     the first pass of a wait memoizes `now + Timeout` and commits it as the sleep's `until`.
 *   RerunCommit        a second pass at the same wait re-commits the memoized deadline (it cannot slide).
 *   Tick               the Harness clock advances.
 *   WakeGate           a held gate answer is consumed, the receipt is written, the phase advances.
 *   ExpireGate         the gate's deadline comes first: the key is marked expired and the job parks.
 *   ExpirePark         the park's deadline comes first: the keys are marked expired and the job re-parks one round out.
 *   WakeParkHuman      a HumanIntervention wakes the park (its key is consumed).
 *   WakeParkRetry      a RetryRequest wakes the park (its key is consumed).
 *   RouteHuman         the wake routes back to the phase the park receipt names, one gate entry outward.
 *   RouteRetry         the wake routes to the retried scope, which re-opens the gate one entry outward.
 *   CrashAndRestart    the process dies with a wake taken and its route uncommitted; the route is re-derived from the
 *                      durable keys (a crash after the wake cannot produce a second wake).
 *
 * Which code each action mirrors (`src/workflow/needs-human.ts`): CommitDeadline/RerunCommit <- `waitUntil` (the
 * `gate.until.<key>` memo read by `gateSleep`/`parkForHuman`); WakeGate/ExpireGate <- `gateAnswer` plus the gate
 * handlers in `job.ts`; WakeParkHuman/WakeParkRetry/ExpirePark/RouteHuman/RouteRetry <- `routeParkedJob`/`resumeAt`/`parkForHuman`;
 * CrashAndRestart <- the re-read of the two park signals `routeParkedJob` performs on a rerun; Deliver <- the engine's
 * `deliverSignal`, whose duplicate-delivery invariant this spec assumes rather than models.
 *
 * What is deliberately NOT modelled: agents, model calls, conversations, check tasks, the job backend and its git
 * effect, the plan document and its digest, and the multiple gates a real job has (the `Gates` constant abstracts them;
 * the configuration uses one to bound TLC). The spec is about the machine's crash-critical interleavings only.
 *
 * Two abstractions are load-bearing and honest about their cost:
 *   - Duplicate delivery of a held key is a *disabled* action here (`Deliver` requires `memo[k] = "none"`), where the
 *     engine returns `"duplicate"` and leaves the state untouched. A no-op step and a disabled action are equivalent for
 *     every invariant below.
 *   - The memo write and the sleep commit are one action (`CommitDeadline`). The crash window between them is
 *     `RerunCommit`, which is exactly the window the deadline invariance is about.
 *
 * A wake marks its key consumed atomically with taking it, so there is no state where a wake is taken and the key is
 * still available: that is the pi-durable-bot bug shape (a crash between the wake and the journaled decision produced a
 * second submission), and `NoSecondWake` is the invariant that forbids it.
 *
 * Mutation validation (run where a JDK exists; not part of `pnpm test`). Replace `RouteRetry` below with the broken
 * variant at the end of this file — it re-opens the gate on the entry it just answered instead of one outward — and
 * TLC reports `EntryMonotonic` and `NoSecondWake` violated. Restore it before committing; the spec was
 * mutation-validated on introduction and must be re-validated whenever this mechanism changes.
 *)
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS Gates,      \* the gates this model interleaves, e.g. {"spec"}
          MaxEntry,   \* the highest gate entry the model explores
          MaxPark,    \* the highest park round the model explores
          MaxTime,    \* the highest clock value the model explores
          Timeout     \* `gateTimeoutMs`: the deadline a first wait pass memoizes

ASSUME Gates # {}
ASSUME "human" \notin Gates
ASSUME "retry" \notin Gates
ASSUME MaxEntry \in Nat /\ MaxEntry >= 1
ASSUME MaxPark \in Nat
ASSUME MaxTime \in Nat
ASSUME Timeout \in Nat /\ Timeout >= 1

VARIABLES
  phase,        \* "gate" (sleeping at a gate), "park" (sleeping in needs-human), "routed", "advance"
  gate,         \* the gate currently open
  entryOf,      \* the gate entry the job sleeps on (or last slept on), per gate
  receipt,      \* the entry a committed receipt answers, per gate (0 = none)
  round,        \* the committed park round
  everParked,   \* whether a park receipt exists: the next park's round derives from it (parkForHuman)
  memo,         \* per key: "none" | "held" | "consumed" | "expired" (the engine's signal memos)
  deadline,     \* the memoized deadline value ("none" until a wait memoizes one)
  deadlineKey,  \* which wait the memoized deadline belongs to
  until,        \* the committed sleep's `until` ("none" when the host set no gate timeout)
  now,          \* the session clock
  decision      \* the routing decision a taken wake produced: "none" or <<kind, round>>

vars == <<phase, gate, entryOf, receipt, round, everParked, memo, deadline, deadlineKey, until, now, decision>>

\* A gate entry's key is <<gate kind, entry>>; a park's keys are <<"human", round>> and <<"retry", round>>. Distinct
\* tokens on the same key string are distinct addresses in the engine, and the model keeps that by keying signals by
\* <<kind, position>> where the kind is the token's role.
GateKey(g, e) == <<g, e>>
HumanKey(r) == <<"human", r>>
RetryKey(r) == <<"retry", r>>
Keys == (Gates \X (1 .. MaxEntry)) \cup ({"human", "retry"} \X (0 .. MaxPark))

\* The deadline memo's name is the wait's key, so the key the job is sleeping on names its deadline.
SleepKey == IF phase = "gate" THEN GateKey(gate, entryOf[gate]) ELSE HumanKey(round)

\* Every key the current wait sleeps on: the gate's one entry key, or a park's two decision keys.
WaitKeys ==
  CASE phase = "gate" -> {GateKey(gate, entryOf[gate])}
    [] phase = "park" -> {HumanKey(round), RetryKey(round)}
    [] OTHER -> {}

\* The round the next park commits: the committed receipt plus one, or 0 when the job has never parked.
NextRound == IF everParked THEN round + 1 ELSE 0
CanPark == IF everParked THEN round < MaxPark ELSE TRUE

Init ==
  /\ phase = "gate"
  /\ gate \in Gates
  /\ entryOf = [g \in Gates |-> 1]
  /\ receipt = [g \in Gates |-> 0]
  /\ round = 0
  /\ everParked = FALSE
  /\ memo = [k \in Keys |-> "none"]
  /\ deadline = "none"
  /\ deadlineKey = "none"
  /\ until = "none"
  /\ now = 0
  /\ decision = "none"

\* A signal value arrives from outside and is held until a sleep on that key wakes on it. A key that already holds a
\* value, or whose value expired, refuses the delivery: the engine answers "duplicate" / "closed" and writes nothing.
Deliver(k) ==
  /\ memo[k] = "none"
  /\ memo' = [memo EXCEPT ![k] = "held"]
  /\ UNCHANGED <<phase, gate, entryOf, receipt, round, everParked, deadline, deadlineKey, until, now, decision>>

\* The first pass of a wait: the deadline is memoized first-write-wins and committed as the sleep's `until`.
CommitDeadline ==
  /\ phase \in {"gate", "park"}
  /\ deadlineKey # SleepKey
  /\ deadline' = now + Timeout
  /\ deadlineKey' = SleepKey
  /\ until' = now + Timeout
  /\ UNCHANGED <<phase, gate, entryOf, receipt, round, everParked, memo, now, decision>>

\* A second pass at the same wait (wake, registry publication, crash): it re-commits the memo, never a new instant.
RerunCommit ==
  /\ phase \in {"gate", "park"}
  /\ deadlineKey = SleepKey
  /\ until' = deadline
  /\ UNCHANGED <<phase, gate, entryOf, receipt, round, everParked, memo, deadline, deadlineKey, now, decision>>

Tick ==
  /\ now < MaxTime
  /\ now' = now + 1
  /\ UNCHANGED <<phase, gate, entryOf, receipt, round, everParked, memo, deadline, deadlineKey, until, decision>>

\* The gate's answer was delivered: the key is consumed, the receipt records the entry it answered, the phase advances.
WakeGate ==
  /\ phase = "gate"
  /\ memo[GateKey(gate, entryOf[gate])] = "held"
  /\ memo' = [memo EXCEPT ![GateKey(gate, entryOf[gate])] = "consumed"]
  /\ receipt' = [receipt EXCEPT ![gate] = entryOf[gate]]
  /\ phase' = "advance"
  /\ decision' = "none"
  /\ UNCHANGED <<gate, entryOf, round, everParked, deadline, deadlineKey, until, now>>

\* Nobody answered: the deadline came first, so the key expires and the job parks on a fresh round.
ExpireGate ==
  /\ phase = "gate"
  /\ until # "none"
  /\ now >= until
  /\ memo[GateKey(gate, entryOf[gate])] = "none"
  /\ CanPark
  /\ memo' = [memo EXCEPT ![GateKey(gate, entryOf[gate])] = "expired"]
  /\ round' = NextRound
  /\ everParked' = TRUE
  /\ phase' = "park"
  /\ until' = "none"
  /\ decision' = "none"
  /\ UNCHANGED <<gate, entryOf, receipt, deadline, deadlineKey, now>>

\* The park's own deadline came first: both keys expire and the job re-parks one round outward, which is a fresh
\* address by construction — the engine refuses to sleep on an expired key.
ExpirePark ==
  /\ phase = "park"
  /\ until # "none"
  /\ now >= until
  /\ round < MaxPark
  /\ memo[HumanKey(round)] = "none"
  /\ memo[RetryKey(round)] = "none"
  /\ memo' = [memo EXCEPT ![HumanKey(round)] = "expired", ![RetryKey(round)] = "expired"]
  /\ round' = round + 1
  /\ until' = "none"
  /\ decision' = "none"
  /\ UNCHANGED <<phase, gate, entryOf, receipt, everParked, deadline, deadlineKey, now>>

\* A person intervenes: the intervention key is consumed and the routing decision is taken.
WakeParkHuman ==
  /\ phase = "park"
  /\ memo[HumanKey(round)] = "held"
  /\ memo' = [memo EXCEPT ![HumanKey(round)] = "consumed"]
  /\ decision' = <<"human", round>>
  /\ phase' = "routed"
  /\ until' = "none"
  /\ UNCHANGED <<gate, entryOf, receipt, round, everParked, deadline, deadlineKey, now>>

\* A retry is asked for: the retry key is consumed, with its own decision.
WakeParkRetry ==
  /\ phase = "park"
  /\ memo[RetryKey(round)] = "held"
  /\ memo' = [memo EXCEPT ![RetryKey(round)] = "consumed"]
  /\ decision' = <<"retry", round>>
  /\ phase' = "routed"
  /\ until' = "none"
  /\ UNCHANGED <<gate, entryOf, receipt, round, everParked, deadline, deadlineKey, now>>

\* An intervention resumes the phase the park receipt names; the next gate entry is one past the receipt (R-2.2).
RouteHuman ==
  /\ phase = "routed"
  /\ decision = <<"human", round>>
  /\ receipt[gate] < MaxEntry
  /\ entryOf' = [entryOf EXCEPT ![gate] = receipt[gate] + 1]
  /\ phase' = "gate"
  /\ decision' = "none"
  /\ until' = "none"
  /\ UNCHANGED <<gate, receipt, round, everParked, memo, deadline, deadlineKey, now>>

\* A retry re-runs its scope; the gate that follows answers on a fresh entry, again one past the receipt.
RouteRetry ==
  /\ phase = "routed"
  /\ decision = <<"retry", round>>
  /\ receipt[gate] < MaxEntry
  /\ entryOf' = [entryOf EXCEPT ![gate] = receipt[gate] + 1]
  /\ phase' = "gate"
  /\ decision' = "none"
  /\ until' = "none"
  /\ UNCHANGED <<gate, receipt, round, everParked, memo, deadline, deadlineKey, now>>

\* The process dies with a wake taken and its route uncommitted. The consumed key and the receipts are durable, so the
\* router re-derives the decision from the keys it can still read — and only from a key that actually woke a wait.
DeriveRoute ==
  IF memo[HumanKey(round)] = "consumed" THEN <<"human", round>> ELSE <<"retry", round>>

CrashAndRestart ==
  /\ phase = "routed"
  /\ decision' = DeriveRoute
  /\ UNCHANGED <<phase, gate, entryOf, receipt, round, everParked, memo, deadline, deadlineKey, until, now>>

Next ==
  \/ \E k \in Keys : Deliver(k)
  \/ CommitDeadline \/ RerunCommit \/ Tick
  \/ WakeGate \/ ExpireGate \/ ExpirePark
  \/ WakeParkHuman \/ WakeParkRetry
  \/ RouteHuman \/ RouteRetry \/ CrashAndRestart

Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

\* One receipt per key: a receipt is only minted for an entry whose key actually woke a wait, so the same address can
\* never be answered twice.
OneReceiptPerKey == \A g \in Gates : receipt[g] # 0 => memo[GateKey(g, receipt[g])] = "consumed"

\* Entry monotonicity: a gate that is waiting sleeps exactly one entry past its committed receipt, never on or behind it.
EntryMonotonic == phase = "gate" => entryOf[gate] = receipt[gate] + 1

\* No second wake from a consumed signal: every key the current wait sleeps on is unanswered (the engine refuses to
\* sleep on a key a wake consumed or a deadline expired, which is why every re-park moves one key outward).
NoSecondWake == \A k \in WaitKeys : memo[k] \in {"none", "held"}

\* The committed deadline is always a memoized one: a rerun can re-commit it, never recompute it.
DeadlineIsMemoized == until # "none" => until = deadline

\* A route always rests on a signal that actually arrived; the crash path cannot route from nothing.
NoRoutingFromNothing ==
  IF decision = "none" THEN TRUE
  ELSE IF decision[1] = "human" THEN memo[HumanKey(decision[2])] = "consumed"
  ELSE memo[RetryKey(decision[2])] = "consumed"

\* Liveness for an admitted decision: a signal held on the key the job is waiting on is eventually consumed.
HeldOnWait(k) == k \in WaitKeys /\ memo[k] = "held"
Liveness == \A k \in Keys : (HeldOnWait(k) ~> (memo[k] = "consumed"))

\* ----------------------------------------------------------------------------------------------------------------
\* The broken variant used for mutation validation. Replace the `EntryMonotonic`-preserving body of `RouteRetry` above
\* with this one (it forgets to move the entry outward), then TLC must report `EntryMonotonic` and `NoSecondWake`
\* violated. Not part of the shipped spec: TLA+ has no way to comment out an operator, so the variant lives as a
\* definition that nothing references and `Next` above never names.
\*
\* RouteRetryBroken ==
\*   /\ phase = "routed"
\*   /\ decision = <<"retry", round>>
\*   /\ phase' = "gate"
\*   /\ decision' = "none"
\*   /\ until' = "none"
\*   /\ UNCHANGED <<gate, entryOf, receipt, round, everParked, memo, deadline, deadlineKey, now>>
\* ----------------------------------------------------------------------------------------------------------------

=============================================================================
