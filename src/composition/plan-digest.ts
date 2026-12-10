/**
 * The plan digest — sha-256 over the canonical JSON of plan content, the one hasher in the tree.
 *
 * What: `planDigest(content)` hashes `PlanContent` as canonical JSON: object keys sorted at every depth, arrays in
 * order, no whitespace, so the same plan value always produces the same hex digest and a reordered object cannot.
 * Why: Z3 binds a human decision to the bytes it decided about. Every `GateDecision` carries the digest of the plan
 * read (or written) in that commit, `SpecApproval` carries it to the spec gate, and the gate receipt records it beside
 * the frozen plan — so an audit can prove which plan content a decision acted on. One implementation, called only by
 * the controller verbs, is what makes those four digests comparable; `workflow/` never hashes, and no other file in
 * `src/` may import a hash function (guard rule 7).
 * Depends on: node's `crypto` only. Consumers: the nine verbs in `composition/controller.ts`, and the freeze tests.
 */
import { createHash } from "node:crypto";
import type { PlanContent } from "../state/index.ts";

/**
 * The canonical JSON of a plan value: object keys sorted, arrays kept in order, `JSON.stringify` scalars, no whitespace.
 *
 * `undefined` members are dropped exactly as `JSON.stringify` drops them, so a value normalized at admission and the
 * same value read back from the document hash identically.
 */
function canonicalJson(value: unknown): string {
	if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	const members = Object.entries(value as Record<string, unknown>)
		.filter(([, member]) => member !== undefined)
		.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
	return `{${members.map(([key, member]) => `${JSON.stringify(key)}:${canonicalJson(member)}`).join(",")}}`;
}

/** The sha-256 hex digest of one plan's content, in the canonical form defined above. */
export function planDigest(content: PlanContent): string {
	return createHash("sha256").update(canonicalJson(content)).digest("hex");
}
