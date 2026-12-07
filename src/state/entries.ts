/**
 * Entry tokens — the typed, data-only evidence the workflow leaves in a conversation.
 *
 * Why: every workflow verb is exactly one commit, and that commit carries a typed, data-only entry
 * so a human can audit "what was decided, under which signal key, with which payload" without
 * reading task internals or trusting a model's prose. Phase conversations get the same treatment for
 * the one effect a model performs there: `ToolAudit` records each audited tool call where it ran.
 * Entries name no task ids and hold no behavior; they are evidence only.
 *
 * Depends on: the signal payload type, the proof verdict type, and pi-durable's JSON vocabulary.
 * Consumers: the controller verbs and ProveTask (append on root), the audit wrap (append in the phase
 * conversation), and UI projections (read).
 */
import { defineEntry, type JsonObject } from "@earendil-works/pi-durable";
import type { ProofVerdict } from "./proof.ts";
import type { SignalPayload } from "./signals.ts";

/**
 * The controller verbs that act on an admitted job; `start`/`approve`/`promote`/`retry`/`intervene` deliver a signal,
 * and the abort pair records its intent before the engine's own abort commit.
 */
export type GateVerb = "start" | "approve" | "promote" | "retry" | "intervene" | "abort" | "cancel";

/** One verb invocation: the signal key it used and the payload it delivered, verbatim. */
export type GateDecisionData = {
  planId: string;
  verb: GateVerb;
  /** Deterministic signal key; derived from the planId (and attempt, where relevant). */
  key: string;
  /** The delivered payload, or null for verbs that only abort (abort, cancel). */
  payload: SignalPayload | null;
};

export const GateDecision = defineEntry<GateDecisionData>("espec.gate-decision");

/** A plan was admitted or amended; the PlanDoc holds the content itself. */
export type PlanEventData = {
  planId: string;
  event: "committed" | "amended";
  at: number;
};

export const PlanEvent = defineEntry<PlanEventData>("espec.plan-event");

/** A proof verdict was reached, announced so the main conversation can render it. */
export type ProofEventData = {
  planId: string;
  verdict: ProofVerdict;
  attempt: number;
  at: number;
};

export const ProofEvent = defineEntry<ProofEventData>("espec.proof-event");

/**
 * One tool call a phase's audit wrap journaled, in the phase conversation it ran in.
 *
 * Why: GREEN's coding tools are the only place a model changes the worktree, so what it called (with which
 * arguments) and what came back is evidence a human can inspect without trusting the transcript. The
 * arguments are stored verbatim: for a write that includes the content, which is the point of the audit.
 */
export type ToolAuditData = {
  /** The role pack whose wrap journaled the call, e.g. `green`. */
  phase: string;
  /** The tool that ran, by its registered name. */
  tool: string;
  /** The engine's call id, so an audit entry can be matched to its tool-result entry. */
  callId: string;
  /** The validated arguments the tool executed with. */
  arguments: JsonObject;
  /** Whether the result was an error, and a one-line excerpt of its output. */
  outcome: { isError: boolean; summary: string };
  at: number;
};

export const ToolAudit = defineEntry<ToolAuditData>("espec.tool-audit");
